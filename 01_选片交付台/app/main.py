# -*- coding: utf-8 -*-
"""鞋靴电商“内部批量生图与选片交付台” FastAPI 主服务。

严格遵循架构红线：
- 无任何注册、登录、鉴权、多租户或支付逻辑（纯内部高效率交付工作台）。
- 所有生图任务均入库由后台异步工作器轮询消费，前端绝不同步阻塞等待生图。
"""
from __future__ import annotations

import datetime as dt
import io
import json
import hashlib
from typing import Literal
from PIL import Image
from fastapi.responses import JSONResponse
from app import mother, database as db, shot_library, reference, scenes
from app.database import Conflict, get_conn, enqueue_hd
import re
import urllib.parse
import uuid
import tempfile
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.database import (
    ANGLE_SLOTS,
    CATEGORIES,
    EXCLUSIVE_LIB_DIR,
    MOTHER_LIB_DIR,
    UPLOAD_DIR,
    VALID_SLOT_FIELDS,
    create_sku_record,
    create_task_batch,
    ensure_dirs,
    get_batch_with_images,
    get_generated_image,
    get_sku_record,
    init_db,
    list_batches_by_sku,
    list_sku_records,
    list_templates_by_category,
    replace_generated_image_url,
    requeue_single_generated_image,
    set_generated_image_selected,
    update_sku_record,
)
from app.vision import generate_truth_card
from app.worker import batch_worker

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"
TEMPLATES_DIR = APP_DIR / "templates"

ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
SLOT_FIELD_TO_LABEL = dict(ANGLE_SLOTS)


@asynccontextmanager
async def lifespan(_: FastAPI):
    ensure_dirs()
    init_db()
    batch_worker.start()
    try:
        yield
    finally:
        await batch_worker.stop()


app = FastAPI(
    title="睿成智盈 · 鞋履图片工作台",
    version="0.1.0",
    docs_url="/api/docs",
    lifespan=lifespan,
)

ensure_dirs()
STATIC_DIR.mkdir(parents=True, exist_ok=True)
MOTHER_LIB_DIR.mkdir(parents=True, exist_ok=True)
EXCLUSIVE_LIB_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")
app.mount("/scene-assets", StaticFiles(directory=str(scenes.ROOT), check_dir=False), name="scene_assets")
app.mount("/shot-assets", StaticFiles(directory=str(shot_library.PREVIEWS), check_dir=False), name="shot_assets")
app.mount("/template-assets", StaticFiles(directory=str(MOTHER_LIB_DIR)), name="template_assets")
app.mount("/exclusive-templates", StaticFiles(directory=str(EXCLUSIVE_LIB_DIR)), name="exclusive_templates")


# -------------------- 请求数据模型 --------------------
class SkuCreatePayload(BaseModel):
    sku_code: str = Field(..., min_length=1, max_length=64)
    category: str = Field(..., min_length=1, max_length=64)
    truth_card: str = ""
    image_front: str = ""
    image_angle45: str = ""
    image_side: str = ""
    image_back: str = ""
    image_top: str = ""
    image_detail: str = ""


class SkuUpdatePayload(BaseModel):
    sku_code: str | None = None
    category: str | None = None
    truth_card: str | None = None
    image_front: str | None = None
    image_angle45: str | None = None
    image_side: str | None = None
    image_back: str | None = None
    image_top: str | None = None
    image_detail: str | None = None


class TruthCardRequest(BaseModel):
    sku_id: int | None = None
    sku_code: str = ""
    category: str = CATEGORIES[0]
    images: dict[str, str] = Field(default_factory=dict)


class BatchCreatePayload(BaseModel):
    provider: str | None = None
    sku_id: int
    template_ids: list[int] = Field(..., min_length=1, max_length=50)


class SelectImagePayload(BaseModel):
    is_selected: bool


# -------------------- 页面路由（3 个核心页面） --------------------
@app.get("/", include_in_schema=False)
async def root_redirect():
    return RedirectResponse(url="/sku/new", status_code=307)


@app.get("/sku/new", include_in_schema=False)
async def page_sku_new():
    return FileResponse(TEMPLATES_DIR / "sku_new.html")


@app.get("/generate/{sku_id}", include_in_schema=False)
async def page_generate(sku_id: int):
    sku = get_sku_record(sku_id)
    if not sku:
        return RedirectResponse(url="/sku/new", status_code=307)
    return FileResponse(TEMPLATES_DIR / "generate.html")


@app.get("/batch/{batch_id}", include_in_schema=False)
async def page_batch(batch_id: int):
    batch = get_batch_with_images(batch_id)
    if not batch:
        return RedirectResponse(url="/sku/new", status_code=307)
    return FileResponse(TEMPLATES_DIR / "batch.html")


@app.get("/delivery/{batch_id}", include_in_schema=False)
async def page_delivery(batch_id: int):
    batch = get_batch_with_images(batch_id)
    if not batch:
        return RedirectResponse(url="/sku/new", status_code=307)
    return FileResponse(TEMPLATES_DIR / "delivery.html")


# -------------------- 核心业务 API --------------------
@app.get("/api/meta")
async def api_meta() -> dict[str, Any]:
    return {
        "categories": list(CATEGORIES),
        "shoe_shapes": mother.SHAPES,
        "mother_pause": True,
        "keep_shoes": True,
        "scene_policy": reference.SCENE_POLICY,
        "scene_guidance": {"70%": "边缘点缀可换成色系相近的日常物品。",
                           "75%": "在原色系内适度调整深浅或款式。",
                           "80%": "尽量沿用原物，只微调局部细节。"},
        "slots": [{"field": f, "label": lbl} for f, lbl in ANGLE_SLOTS],
    }


@app.post("/api/uploads")
async def api_upload_slot_image(
    file: UploadFile = File(...),
    slot: str = Form(""),
    sku_id: int | None = Form(None),
) -> dict[str, Any]:
    """接收单张拍照机白底图，持久化至本地 data/uploads/ 并可选即时同步至 SkuRecord。"""
    orig_name = file.filename or "upload.jpg"
    ext = Path(orig_name).suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        raise HTTPException(status_code=400, detail=f"仅支持上传图片格式：{', '.join(sorted(ALLOWED_IMAGE_EXTS))}")
    if slot and slot not in VALID_SLOT_FIELDS:
        raise HTTPException(status_code=400, detail=f"无效的视角槽位：{slot}")

    day_folder = dt.date.today().strftime("%Y%m%d")
    target_dir = UPLOAD_DIR / day_folder
    target_dir.mkdir(parents=True, exist_ok=True)

    safe_stem = re.sub(r"[^0-9A-Za-z_\-\u4e00-\u9fa5]+", "_", Path(orig_name).stem)[:32] or "shoe"
    stored_name = f"{uuid.uuid4().hex[:10]}_{safe_stem}{ext}"
    dest_path = target_dir / stored_name

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的文件内容为空")
    dest_path.write_bytes(raw_bytes)

    public_url = f"/uploads/{day_folder}/{stored_name}"
    updated_sku = None
    if sku_id and slot:
        existing = get_sku_record(sku_id)
        if existing:
            updated_sku = update_sku_record(sku_id, {slot: public_url})

    return {
        "ok": True,
        "url": public_url,
        "slot": slot,
        "filename": orig_name,
        "sku": updated_sku,
    }


@app.post("/api/skus")
async def api_create_sku(payload: SkuCreatePayload) -> dict[str, Any]:
    if payload.category not in CATEGORIES:
        raise HTTPException(status_code=400, detail="请选择预设的标准鞋型分类")
    slots = {
        "image_front": payload.image_front,
        "image_angle45": payload.image_angle45,
        "image_side": payload.image_side,
        "image_back": payload.image_back,
        "image_top": payload.image_top,
        "image_detail": payload.image_detail,
    }
    record = create_sku_record(
        sku_code=payload.sku_code,
        category=payload.category,
        truth_card=payload.truth_card,
        slots=slots,
    )
    return {"ok": True, "sku": record}


@app.get("/api/skus")
async def api_list_skus(limit: int = Query(30, ge=1, le=100)) -> dict[str, Any]:
    return {"ok": True, "items": list_sku_records(limit=limit)}


@app.get("/api/skus/{sku_id}")
async def api_get_sku(sku_id: int) -> dict[str, Any]:
    sku = get_sku_record(sku_id)
    if not sku:
        raise HTTPException(status_code=404, detail="未找到对应的商品档案")
    templates = list_templates_by_category(sku["category"])
    return {"ok": True, "sku": sku, "matched_template_count": len(templates)}


@app.patch("/api/skus/{sku_id}")
async def api_patch_sku(sku_id: int, payload: SkuUpdatePayload) -> dict[str, Any]:
    existing = get_sku_record(sku_id)
    if not existing:
        raise HTTPException(status_code=404, detail="未找到对应的商品档案")
    data = payload.model_dump(exclude_none=True)
    if "category" in data and data["category"] not in CATEGORIES:
        raise HTTPException(status_code=400, detail="无效的鞋型分类")
    if "sku_code" in data and not data["sku_code"].strip():
        raise HTTPException(status_code=400, detail="SKU 编号不能为空")
    updated = update_sku_record(sku_id, data)
    return {"ok": True, "sku": updated}


@app.post("/api/skus/truth-card")
async def api_extract_truth_card(payload: TruthCardRequest) -> dict[str, Any]:
    """读取已上传的白底鞋图，在本机提取商品配色并生成描述草稿。"""
    slot_paths: list[tuple[str, Path]] = []
    # 优先顺序：正面 -> 侧面45度 -> 细节 -> 纯侧面 -> 俯视 -> 背面
    priority = ("image_front", "image_angle45", "image_detail", "image_side", "image_top", "image_back")
    for field in priority:
        url = (payload.images or {}).get(field) or ""
        if url.startswith("/uploads/"):
            rel = url[len("/uploads/"):]
            local_file = (UPLOAD_DIR / rel).resolve()
            if local_file.is_file() and UPLOAD_DIR.resolve() in local_file.parents:
                slot_paths.append((SLOT_FIELD_TO_LABEL[field], local_file))

    if not slot_paths:
        raise HTTPException(status_code=400, detail="请至少先拖入 1 张实拍白底鞋图，再提取商品事实描述")

    category = payload.category if payload.category in CATEGORIES else CATEGORIES[0]
    res = await generate_truth_card(
        sku_code=payload.sku_code.strip(),
        category=category,
        slot_paths=slot_paths,
    )

    if payload.sku_id:
        if get_sku_record(payload.sku_id):
            update_sku_record(payload.sku_id, {"truth_card": res["truth_card"]})

    return {"ok": True, **res}


class ShotBatchPayload(BaseModel):
    sku_id: int
    provider: str | None = None
    mother_id: int | None = None
    shot_keys: list[str] = Field(min_length=1, max_length=50)
    color_url: str = ""


@app.get("/api/shot-library")
def shot_options(sku_id: int, mother_id: int | None = None, set_id: str | None = None):
    if not get_sku_record(sku_id):
        raise HTTPException(404, "商品档案不存在")
    with get_conn() as conn:
        if not mother_id:
            scene = scenes.get(conn,set_id)
            return {**scene, "items":[t for t in scene["items"] if not t["hidden"]]}
        items = list(shot_library.options(conn, sku_id, mother_id))
    return {"groups": {k:v for k,v in shot_library.GROUPS.items() if any(t["group"]==k for t in items)}, "items": items}


@app.post("/api/shot-batches")
def create_shot_batch(payload: ShotBatchPayload):
    try:
        batch = create_task_batch(template_ids=[], **payload.model_dump())
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    return {"ok": True, "batch": batch}


@app.get("/api/templates")
def api_list_templates(category: str = Query(...), mother_id: int | None = None, sku_id: int | None = None) -> dict[str, Any]:
    if mother_id is not None:
        with get_conn() as c:
            rows = c.execute("""SELECT t.* FROM MotherCandidate m JOIN MotherBatch b ON b.id=m.batch_id
                JOIN Template t ON t.id=m.template_id WHERE b.id=? AND b.sku_id=? AND t.category=?
                AND m.decision='kept' ORDER BY m.id""", (mother_id, sku_id, category))
            return {"ok": True, "items": [dict(r) for r in rows]}
    return {"ok": True, "items": []}  # 旧模板只供历史批次回看


@app.get("/api/templates/placeholder/{slug}.svg", include_in_schema=False)
async def api_template_placeholder(slug: str):
    clean = re.sub(r"[^0-9A-Za-z_\-]", "", slug)[:16] or "01"
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800">
      <rect width="600" height="800" fill="#ECECE8"/>
      <rect x="36" y="36" width="528" height="728" fill="none" stroke="#D5D5CF" stroke-width="1.5"/>
      <text x="300" y="388" text-anchor="middle" fill="#6E6E69" font-family="sans-serif" font-size="22" letter-spacing="3">SCENE TEMPLATE</text>
      <text x="300" y="432" text-anchor="middle" fill="#9A9A94" font-family="monospace" font-size="18">#{clean}</text>
    </svg>"""
    return Response(content=svg, media_type="image/svg+xml")


@app.get("/api/skus/{sku_id}/batches")
async def api_list_sku_batches(sku_id: int) -> dict[str, Any]:
    return {"ok": True, "items": list_batches_by_sku(sku_id)}


@app.post("/api/batches")
async def api_create_batch(payload: BatchCreatePayload) -> dict[str, Any]:
    """创建异步生图批次：仅写库入队并立即返回 batch_id，由后台串行消费。"""
    sku = get_sku_record(payload.sku_id)
    if not sku:
        raise HTTPException(status_code=404, detail="商品档案不存在")
    try:
        batch = create_task_batch(payload.sku_id, payload.template_ids, payload.provider)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    return {"ok": True, "batch": batch}


@app.get("/api/batches/{batch_id}")
async def api_get_batch(batch_id: int) -> dict[str, Any]:
    batch = get_batch_with_images(batch_id)
    if not batch:
        raise HTTPException(status_code=404, detail="未找到对应的生成批次")
    imgs = batch.get("images") or []
    done_cnt = sum(1 for it in imgs if it.get("status") == "done")
    failed_cnt = sum(1 for it in imgs if it.get("status") == "failed")
    finished_cnt = done_cnt + failed_cnt
    total_cnt = max(1, batch.get("total_count") or len(imgs))
    selected_cnt = sum(1 for it in imgs if it.get("is_selected"))
    batch["progress"] = {
        "done": done_cnt,
        "failed": failed_cnt,
        "finished": finished_cnt,
        "total": total_cnt,
        "percent": int(round(finished_cnt * 100.0 / total_cnt)),
        "selected": selected_cnt,
    }
    return {"ok": True, "batch": batch}


@app.patch("/api/generated-images/{gen_id}/select")
async def api_select_generated_image(gen_id: int, payload: SelectImagePayload) -> dict[str, Any]:
    item = set_generated_image_selected(gen_id, payload.is_selected)
    if not item:
        raise HTTPException(status_code=404, detail="未找到该成图记录")
    return {"ok": True, "item": item}


@app.post("/api/generated-images/{gen_id}/redo")
async def api_redo_generated_image(gen_id: int) -> dict[str, Any]:
    """单张重做：替换随机种子并重新推入异步队列，不影响批次内其余图片。"""
    item = requeue_single_generated_image(gen_id)
    if not item:
        raise HTTPException(status_code=404, detail="未找到该成图记录")
    return {"ok": True, "item": item}


@app.post("/api/generated-images/{gen_id}/replace")
async def api_replace_generated_image(gen_id: int, file: UploadFile = File(...)) -> dict[str, Any]:
    """接收人工 PS 微调后的本地成图，持久化覆盖该张成图记录。"""
    existing = get_generated_image(gen_id)
    if not existing:
        raise HTTPException(status_code=404, detail="未找到该成图记录")

    orig_name = file.filename or "retouched.png"
    ext = Path(orig_name).suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        raise HTTPException(status_code=400, detail=f"仅支持上传图片格式：{', '.join(sorted(ALLOWED_IMAGE_EXTS))}")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的文件内容为空")

    target_dir = UPLOAD_DIR / "replaced" / f"batch_{existing['batch_id']}"
    target_dir.mkdir(parents=True, exist_ok=True)
    stored_name = f"retouch_{gen_id}_{uuid.uuid4().hex[:8]}{ext}"
    (target_dir / stored_name).write_bytes(raw_bytes)

    public_url = f"/uploads/replaced/batch_{existing['batch_id']}/{stored_name}"
    updated = replace_generated_image_url(gen_id, public_url)
    return {"ok": True, "item": updated}


@app.get("/api/batches/{batch_id}/download.zip")
def api_download_batch_zip(
    batch_id: int,
    selected_only: bool = Query(True),
):
    """将当前批次已入选（或全部已完成）的成图按标准电商命名打包为 ZIP 下载。"""
    batch = get_batch_with_images(batch_id)
    if not batch:
        raise HTTPException(status_code=404, detail="未找到对应的生成批次")

    sku = batch.get("sku") or {}
    sku_code = re.sub(r"[^0-9A-Za-z_\-\u4e00-\u9fa5]+", "_", sku.get("sku_code") or f"SKU_{batch['sku_id']}")
    imgs = batch.get("images") or []
    targets = [
        it for it in imgs
        if it.get("status") == "done" and it.get("image_url") and (it.get("is_selected") or not selected_only)
    ]
    if not targets:
        raise HTTPException(status_code=400, detail="当前没有可打包下载的入选成图，请先勾选至少一张成图")

    buf = tempfile.SpooledTemporaryFile(max_size=16 * 1024 * 1024)
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for idx, it in enumerate(targets, start=1):
            url = it["image_url"]
            if url.startswith("/uploads/"):
                local_file = (UPLOAD_DIR / url[len("/uploads/"):]).resolve()
                if local_file.is_file() and UPLOAD_DIR.resolve() in local_file.parents:
                    ext = local_file.suffix.lower() or ".png"
                    angle = re.sub(r"[^0-9A-Za-z_\-\u4e00-\u9fa5]+", "", it.get("angle_required") or "场景")
                    arcname = f"{sku_code}_deliver/{sku_code}_slot_{idx:02d}_{angle}{ext}"
                    zf.write(local_file, arcname=arcname)
    size = buf.tell()
    buf.seek(0)

    def chunks():
        with buf:
            while block := buf.read(512 * 1024):
                yield block

    filename_ascii = f"batch_{batch_id}_delivery.zip"
    filename_utf8 = urllib.parse.quote(f"{sku_code}_选片交付包_批次{batch_id}.zip")
    headers = {
        "Content-Disposition": f"attachment; filename=\"{filename_ascii}\"; filename*=UTF-8''{filename_utf8}"
    }
    headers["Content-Length"] = str(size)
    return StreamingResponse(chunks(), media_type="application/zip", headers=headers)


@app.exception_handler(Conflict)
async def conflict_handler(request, exc):
    return JSONResponse({"detail": str(exc)}, status_code=409)


@app.get("/mother-studio", include_in_schema=False)
def mother_page():
    return FileResponse(TEMPLATES_DIR / "mother.html")


@app.get("/api/mother/batches")
def mother_list():
    with get_conn() as c:
        rows = c.execute("""SELECT b.id,b.category,b.mode,b.sku_id,b.status,b.created_at,b.provider,b.ref_strategy,s.sku_code FROM MotherBatch b LEFT JOIN SkuRecord s
                            ON b.sku_id=s.id ORDER BY b.id DESC""")
        return {"items": [dict(r) for r in rows],
                "skus": [dict(r) for r in c.execute("SELECT id,sku_code,category FROM SkuRecord ORDER BY id DESC")],
                "atom_count": c.execute("SELECT count(*) FROM PromptAtom").fetchone()[0]}


@app.post("/api/mother/batches")
def mother_create(category: str = Form(...), mode: Literal["from_refs", "auto_derive"] = Form(...),
                  sku_id: int | None = Form(None), count: int = Form(20, ge=1, le=50),
                  style_ids: list[str] | None = Form(None),
                  ref_strategy: Literal["keep_ref", "apply_styles"] = Form("keep_ref"),
                  provider: str | None = Form(None), files: list[UploadFile] | None = File(None)):
    if (mode == "from_refs") != bool(files) or len(files or []) > 50:
        raise HTTPException(400, "参考图模式需上传 1 至 50 张图片，自动搭配无需上传")
    try:
        raw_ids = style_ids or []
        if len(raw_ids) == 1 and raw_ids[0].strip().startswith("["):
            raw_ids = json.loads(raw_ids[0])
        selected = [int(x) for x in raw_ids if str(x).strip()]
    except (TypeError, ValueError):
        raise HTTPException(400, "请选择有效的风格模板") from None
    if mode == "from_refs" and ref_strategy == "apply_styles" and not selected:
        raise HTTPException(400, "请至少选择 1 套风格模板")
    paths = []
    for file in files or []:
        path = store_reference(file)
        paths.append(str(path))
    return {"id": mother.create(category, sku_id, paths, count, provider, selected, ref_strategy)}


@app.get("/api/mother/batches/{bid}")
def mother_detail(bid: int):
    batch = mother.detail(bid)
    if not batch:
        raise HTTPException(404, "找不到这套母图")
    return batch


class PauseBatch(BaseModel):
    paused: bool


@app.post("/api/mother/batches/{bid}/pause")
def pause_batch(bid: int, payload: PauseBatch):
    return mother.set_paused(bid, payload.paused)


class RetryFailed(BaseModel):
    scope: Literal["one", "all"]


@app.post("/api/mother/batches/{bid}/retry")
def retry_mothers(bid: int, payload: RetryFailed):
    return {"queued": mother.retry_failed(bid, payload.scope)}


class Review(BaseModel):
    action: Literal["pending", "kept", "rejected", "redo"]


@app.post("/api/mother/candidates/{cid}")
def mother_review(cid: int, payload: Review):
    return {"id": mother.decide(cid, payload.action)}


@app.post("/api/mother/batches/{bid}/transfer")
def mother_transfer(bid: int, sku_id: int):
    return {"url": mother.transfer(bid, sku_id)}


@app.post("/api/batches/{batch_id}/hd")
def hd_request(batch_id: int):
    if not get_batch_with_images(batch_id):
        raise HTTPException(404, "未找到该批次")
    return {"queued": enqueue_hd(batch_id)}


class ChannelUpdate(BaseModel):
    base_url: str | None = None
    model_name: str | None = None
    api_key: str | None = None
    enabled: bool | None = None
    is_default: bool | None = None


@app.get("/channels", include_in_schema=False)
def channels_page():
    return FileResponse(TEMPLATES_DIR / "channels.html")


@app.get("/api/channels")
def channels():
    return {"items": db.providers()}


@app.put("/api/channels/{provider}")
def update_channel(provider: str, payload: ChannelUpdate):
    db.save_provider(provider, payload.model_dump(exclude_none=True))
    return agents() if provider.startswith("vision_") else channels()


class StyleFields(BaseModel):
    name: str | None = Field(None, max_length=100)
    categories: list[str] | None = None
    outfits_text: str | None = None
    scenes_text: str | None = None
    sock_policy: Literal["bare", "white_rib", "mixed"] | None = None
    shoe_shape: str | None = Field(None, max_length=120)
    framing_note: str | None = None


@app.get("/api/styles")
def styles_list(category: str | None = None):
    with get_conn() as conn:
        return {"items": mother.list_styles(conn, category)}


@app.post("/api/styles")
def styles_create(payload: StyleFields):
    return {"item": mother.save_style(payload.model_dump(exclude_none=True))}


@app.put("/api/styles/{style_id}")
def styles_update(style_id: int, payload: StyleFields):
    return {"item": mother.save_style(payload.model_dump(exclude_none=True), style_id)}


@app.post("/api/styles/{style_id}/duplicate")
def styles_duplicate(style_id: int):
    return {"item": mother.save_style({}, style_id, duplicate=True)}


@app.delete("/api/styles/{style_id}")
def styles_delete(style_id: int):
    mother.delete_style(style_id)
    return {"ok": True}


@app.get("/api/mother/candidates/{cid}/save-style")
def style_preview(cid: int):
    return {"item": mother.candidate_recipe(cid)}


class CandidateStyle(BaseModel):
    name: str | None = Field(None, max_length=100)
    shoe_shape: str | None = Field(None, max_length=120)
    image_url: str | None = None


@app.post("/api/mother/candidates/{cid}/save-style")
def style_from_candidate(cid: int, payload: CandidateStyle | None = None):
    recipe = mother.candidate_recipe(cid)
    if payload:
        if payload.image_url and payload.image_url != recipe["cover_image_url"]:
            raise Conflict("母图已更新，请刷新后再保存")
        recipe.update(payload.model_dump(exclude_none=True, exclude={"image_url"}))
    return {"item": mother.save_style(recipe)}


def store_reference(file):
    folder = UPLOAD_DIR / "references"
    folder.mkdir(exist_ok=True)
    data = file.file.read()
    try:
        with Image.open(io.BytesIO(data)) as im:
            ext = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "BMP": ".bmp"}[im.format]
            im.verify()
    except (OSError, ValueError, KeyError, SyntaxError, Image.DecompressionBombError):
        raise HTTPException(400, "请上传有效的 JPG、PNG、WEBP 或 BMP 图片") from None
    path = folder / (hashlib.sha256(data).hexdigest() + ext)
    if not path.exists():
        path.write_bytes(data)
    return path


@app.get("/api/agents")
def agents():
    return {"items":db.providers(vision=True)}


@app.get("/api/local-device")
def local_device():
    from comfyui_client import local_report
    with get_conn() as c:
        url = c.execute("SELECT base_url FROM ProviderConfig WHERE provider='comfyui'").fetchone()[0]
    return local_report(url)


@app.get("/api/references")
def reference_list(set_id: str):
    with get_conn() as c:
        return scenes.get(c,set_id)


@app.get("/api/scene-sets")
def scene_sets():
    with get_conn() as c:
        return {"items":[{k:v for k,v in s.items() if k not in ("items","boards")} for s in scenes.catalog(c)]}


@app.put("/api/references/{key}")
def edit_reference(key: str, hidden: bool):
    with get_conn() as c:
        if not any(r["key"]==key for r in shot_library.library(c,include_hidden=True)):
            raise HTTPException(404,"找不到参考图")
        if hidden:
            c.execute("INSERT OR IGNORE INTO ReferenceHidden(key) VALUES(?)",(key,))
        else:
            c.execute("DELETE FROM ReferenceHidden WHERE key=?",(key,))
    return {"hidden":hidden}


@app.post("/api/reference-upload")
def reference_upload(file: UploadFile = File(...)):
    return {"url":"/uploads/references/"+store_reference(file).name}


class VisualBatch(BaseModel):
    category: str
    sku_id: int | None = Field(default=None,ge=1)
    references: list[str] = Field(min_length=1, max_length=50)
    provider: str
    agent: str
    socks: Literal["keep","bare","plain"] = "keep"  # 兼容旧客户端，统一保留鞋位
    fidelity: Literal[70,75,80] = 70
    color_url: str = ""
    upload_group: str = "全身穿搭"
    unify: bool = False
    set_id: str | None = None
    variants: dict[str,str] = Field(default_factory=dict)


@app.post("/api/reference-batches")
def build_references(payload: VisualBatch):
    return {"id":reference.create(**payload.model_dump())}


class ApplyShoes(BaseModel):
    sku_id: int
    provider: str
    include_all: bool = True
    color_url: str = ""


@app.post("/api/mother/batches/{bid}/swap")
def swap_mothers(bid: int,payload: ApplyShoes):
    try:
        result = db.create_task_batch(template_ids=[],mother_id=bid,**payload.model_dump())
    except ValueError as exc:
        raise HTTPException(400,str(exc)) from None
    return {"id":result["id"]}


class LocalModelQuery(BaseModel):
    base_url: str
    api_key: str = ""


@app.post("/api/agents/local-models")
def local_models(payload: LocalModelQuery):
    """仅查询指定的本机兼容服务，不发图、不探测其他地址。"""
    import urllib.request
    from app.engines import NoRedirect
    url = payload.base_url.strip().rstrip("/").removesuffix("/chat/completions")
    try:
        parts = urllib.parse.urlsplit(url)
        if (parts.hostname not in ("localhost","127.0.0.1","::1") or parts.scheme not in ("http","https")
                or parts.username is not None or parts.query or parts.fragment):
            raise ValueError()
        _ = parts.port
    except ValueError:
        raise Conflict("请填写本机模型服务的地址") from None
    key = payload.api_key.strip()
    with get_conn() as c:
        cfg = c.execute("SELECT base_url,api_key FROM ProviderConfig WHERE provider='vision_local'").fetchone()
        if not key and cfg["base_url"].removesuffix("/chat/completions")==url:
            key = cfg["api_key"]
    try:
        request = urllib.request.Request(url+"/models", headers={"Authorization":"Bearer "+key} if key else {})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect)
        with opener.open(request,timeout=4) as resp:
            result = json.loads(resp.read(1024*1024))
        models = [row["id"] for row in result["data"] if isinstance(row.get("id"),str)]
    except Exception:
        raise Conflict("未读取到本机模型。请启动视觉服务，或在高级设置中检查地址和密钥。") from None
    return {"models":models}
