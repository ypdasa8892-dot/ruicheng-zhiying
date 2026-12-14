# -*- coding: utf-8 -*-
"""SQLite 数据库初始化与数据访问层。

基础业务表及母图生产与配方统计。
1. Template (底图模板表)
2. SkuRecord (SKU 档案表)
3. TaskBatch (批次生成表)
4. GeneratedImage (成图记录表)
"""
from __future__ import annotations

import datetime as dt
import sqlite3
import json
import os
import time
from urllib.parse import urlsplit
from contextlib import contextmanager
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("STUDIO_DATA_DIR") or PROJECT_ROOT / "data").resolve()
UPLOAD_DIR = DATA_DIR / "uploads"
TEMPLATE_ASSET_DIR = DATA_DIR / "templates"
MOTHER_LIB_DIR = PROJECT_ROOT.parent / "02_底图素材库" / "历史归档" / "底图母库"
EXCLUSIVE_LIB_DIR = PROJECT_ROOT.parent / "02_底图素材库" / "历史归档" / "独家模特底图库"
MODEL_LIB_DIR = PROJECT_ROOT.parent / "02_底图素材库" / "模特库"
DB_PATH = DATA_DIR / "studio.db"

DEFAULT_MODEL_PROFILE = (
    "亚洲年轻女模特，深棕色微卷中分长发，戴黑色做旧刺绣鸭舌帽（帽檐微压低露出精致下巴与红唇），"
    "穿中灰色宽松圆领灯笼袖针织毛衣、同色中灰色针织包臀短裙、胸前挂深棕复古长串珠流苏项链，"
    "纤细白皙裸腿不穿袜（绝不继承模特参考图脚上原本的深灰波点蝴蝶结平底鞋与纯灰棚拍背景）。"
)


def get_default_model_asset() -> tuple[Path | None, str]:
    """返回 02_底图素材库/模特库 下的默认固定模特图与穿搭特征描述。"""
    if not MODEL_LIB_DIR.is_dir():
        return None, ""
    img_path: Path | None = None
    preferred = MODEL_LIB_DIR / "默认女模_正面定稿.png"
    if preferred.is_file():
        img_path = preferred
    else:
        for p in sorted(MODEL_LIB_DIR.iterdir()):
            if p.is_file() and p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
                img_path = p
                break
    desc_file = MODEL_LIB_DIR / "模特描述.txt"
    profile = desc_file.read_text(encoding="utf-8").strip() if desc_file.is_file() else DEFAULT_MODEL_PROFILE
    return img_path, profile

CATEGORIES = (
    "玛丽珍/浅口单鞋",
    "勃肯/乐福",
    "短靴",
    "高跟/猫跟",
)

ANGLE_SLOTS = (
    ("image_front", "正面"),
    ("image_angle45", "侧面45度"),
    ("image_side", "纯侧面"),
    ("image_back", "背面"),
    ("image_top", "俯视"),
    ("image_detail", "细节"),
)
VALID_SLOT_FIELDS = {field for field, _ in ANGLE_SLOTS}


def now_iso() -> str:
    return dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    TEMPLATE_ASSET_DIR.mkdir(parents=True, exist_ok=True)


@contextmanager
def get_conn():
    ensure_dirs()
    conn = sqlite3.connect(str(DB_PATH), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    d = dict(row)
    if "is_selected" in d:
        d["is_selected"] = bool(d["is_selected"])
    return d


def init_db() -> None:
    """初始化核心 4 表并注入预设底图模板池（若为空）。"""
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS Template (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category TEXT NOT NULL,
                angle_required TEXT NOT NULL,
                base_image_url TEXT NOT NULL,
                mask_image_url TEXT DEFAULT '',
                prompt_preset TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS SkuRecord (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sku_code TEXT NOT NULL,
                category TEXT NOT NULL,
                truth_card TEXT DEFAULT '',
                image_front TEXT DEFAULT '',
                image_angle45 TEXT DEFAULT '',
                image_side TEXT DEFAULT '',
                image_back TEXT DEFAULT '',
                image_top TEXT DEFAULT '',
                image_detail TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS TaskBatch (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sku_id INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                total_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (sku_id) REFERENCES SkuRecord(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS GeneratedImage (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_id INTEGER NOT NULL,
                template_id INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                image_url TEXT DEFAULT '',
                seed INTEGER,
                prompt_used TEXT DEFAULT '',
                is_selected INTEGER NOT NULL DEFAULT 0,
                error_msg TEXT DEFAULT '',
                FOREIGN KEY (batch_id) REFERENCES TaskBatch(id) ON DELETE CASCADE,
                FOREIGN KEY (template_id) REFERENCES Template(id)
            );

            CREATE TABLE IF NOT EXISTS PromptAtom (
                id INTEGER PRIMARY KEY, category TEXT NOT NULL, shot_type TEXT NOT NULL,
                angle TEXT NOT NULL, pose_block TEXT NOT NULL, outfit_block TEXT NOT NULL,
                scene_block TEXT NOT NULL, source_image_path TEXT NOT NULL,
                keep_count INTEGER NOT NULL DEFAULT 0, reject_count INTEGER NOT NULL DEFAULT 0,
                swap_pass_count INTEGER NOT NULL DEFAULT 0, swap_redo_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL, UNIQUE(category, source_image_path)
            );
            CREATE TABLE IF NOT EXISTS MotherBatch (
                id INTEGER PRIMARY KEY, sku_id INTEGER REFERENCES SkuRecord(id) ON DELETE SET NULL,
                category TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('from_refs','auto_derive')),
                status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS MotherCandidate (
                id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL REFERENCES MotherBatch(id),
                source_ref_path TEXT NOT NULL, atom_id INTEGER REFERENCES PromptAtom(id),
                status TEXT NOT NULL DEFAULT 'pending', prompt_used TEXT NOT NULL DEFAULT '',
                seed INTEGER NOT NULL, image_url TEXT NOT NULL DEFAULT '',
                decision TEXT NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','kept','rejected')),
                template_id INTEGER UNIQUE REFERENCES Template(id),
                error_msg TEXT NOT NULL DEFAULT '', queued_at INTEGER NOT NULL,
                shot_hint TEXT NOT NULL DEFAULT '', angle_hint TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_mother_status ON MotherCandidate(status,queued_at);
            CREATE INDEX IF NOT EXISTS idx_mother_batch ON MotherCandidate(batch_id);
            CREATE INDEX IF NOT EXISTS idx_template_category ON Template(category);
            CREATE INDEX IF NOT EXISTS idx_batch_sku ON TaskBatch(sku_id);
            CREATE INDEX IF NOT EXISTS idx_gen_batch ON GeneratedImage(batch_id);
            CREATE INDEX IF NOT EXISTS idx_gen_status ON GeneratedImage(status);
            """
        )

        conn.execute("BEGIN IMMEDIATE")
        conn.execute("""CREATE TABLE IF NOT EXISTS StyleTemplate (
            id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
            categories_json TEXT NOT NULL, outfits_text TEXT NOT NULL, scenes_text TEXT NOT NULL,
            sock_policy TEXT NOT NULL DEFAULT 'bare', shoe_shape TEXT NOT NULL DEFAULT '圆头薄平底',
            framing_note TEXT NOT NULL DEFAULT '', cover_image_url TEXT NOT NULL DEFAULT '',
            is_builtin INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)""")
        for table, fields in {
            "TaskBatch": {"sku_snapshot":"TEXT NOT NULL DEFAULT ''"},
            "MotherBatch": {"is_paused":"INTEGER NOT NULL DEFAULT 0",
                            "vision_settings":"TEXT NOT NULL DEFAULT '{}'", "style_ids_json": "TEXT NOT NULL DEFAULT '[]'",
                            "ref_strategy": "TEXT NOT NULL DEFAULT 'keep_ref'",
                            "styles_snapshot": "TEXT NOT NULL DEFAULT '[]'"},
            "MotherCandidate": {"reference_meta":"TEXT NOT NULL DEFAULT '{}'", "style_template_id": "INTEGER", "recipe_json": "TEXT NOT NULL DEFAULT '{}'"},
        }.items():
            existing = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
            for name, kind in fields.items():
                if name not in existing:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {kind}")
        if not conn.execute("SELECT 1 FROM StyleTemplate LIMIT 1").fetchone():
            from app.mother import seed_styles
            seed_styles(conn)
        conn.execute("""CREATE TABLE IF NOT EXISTS ProviderConfig (
            provider TEXT PRIMARY KEY, label TEXT NOT NULL, api_key TEXT NOT NULL DEFAULT '',
            base_url TEXT NOT NULL, model_name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
            is_default INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)""")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS one_default ON ProviderConfig(is_default) WHERE is_default=1")
        conn.execute("CREATE TABLE IF NOT EXISTS ReferenceHidden (key TEXT PRIMARY KEY)")
        for key, label, address, name in PROVIDERS + AGENTS:
            conn.execute("""INSERT OR IGNORE INTO ProviderConfig
                (provider,label,base_url,model_name,enabled,updated_at) VALUES(?,?,?,?,?,?)""",
                (key, label, address, name, key == "comfyui", now_iso()))
        conn.execute("""UPDATE ProviderConfig SET is_default=1 WHERE provider='comfyui'
                        AND NOT EXISTS(SELECT 1 FROM ProviderConfig WHERE is_default=1)""")
        for table in ("TaskBatch", "MotherBatch"):
            if "provider" not in {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN provider TEXT NOT NULL DEFAULT 'comfyui'")
        if "error_msg" not in {r["name"] for r in conn.execute("PRAGMA table_info(TaskBatch)")}:
            conn.execute("ALTER TABLE TaskBatch ADD COLUMN error_msg TEXT NOT NULL DEFAULT ''")
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(GeneratedImage)")}
        for key, definition in {
            "shot_group": "TEXT NOT NULL DEFAULT ''",
            "shot_plan": "TEXT NOT NULL DEFAULT ''",
            "hd_status": "TEXT NOT NULL DEFAULT 'none'",
            "hd_image_url": "TEXT NOT NULL DEFAULT ''",
            "orig_image_url": "TEXT NOT NULL DEFAULT ''",
            "hd_error": "TEXT NOT NULL DEFAULT ''",
            "queued_at": "INTEGER NOT NULL DEFAULT 0",
            "hd_queued_at": "INTEGER NOT NULL DEFAULT 0",
        }.items():
            if key not in columns:
                conn.execute(f"ALTER TABLE GeneratedImage ADD COLUMN {key} {definition}")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_hd ON GeneratedImage(hd_status,hd_queued_at)")

        count = conn.execute("SELECT COUNT(*) FROM Template").fetchone()[0]
        if count == 0:
            _seed_default_templates(conn)


def _seed_default_templates(conn: sqlite3.Connection) -> None:
    """为每个鞋型分类预置 22 张标准电商场景/姿势模板（支撑页面 2 默认勾选 20 张）。"""
    scenes = [
        ("正面", "灰调影棚双脚自然站姿主图"),
        ("侧面45度", "微水泥地面迈步半身特写"),
        ("侧面45度", "暖白画廊台阶驻足斜侧视角"),
        ("纯侧面", "极简石材长凳坐姿垂腿纯侧"),
        ("正面", "阔腿西裤垂落鞋头正面近景"),
        ("侧面45度", "午后窗影木地板行走抓拍"),
        ("纯侧面", "米白亚麻长裙提步侧面轮廓"),
        ("背面", "回眸跟部与后帮包裹感特写"),
        ("俯视", "第一人称低头试穿俯拍视角"),
        ("侧面45度", "法式街角石板路自然交叉站姿"),
        ("正面", "浅灰地毯双足对称静立展示"),
        ("侧面45度", "高脚凳轻搭脚尖立体透视"),
        ("纯侧面", "行进间鞋底贴地折弯动态特写"),
        ("细节", "脚踝系带与五金扣件近距微距"),
        ("侧面45度", "石灰岩展台微场景静物陈列"),
        ("正面", "九分直筒牛仔裤正面通勤穿搭"),
        ("侧面45度", "美术馆旋转楼梯拾级而上"),
        ("背面", "双脚前后错位后跟线条特写"),
        ("俯视", "阳光斑驳水磨石地面俯视构图"),
        ("侧面45度", "极简皮质沙发斜倚双足特写"),
        ("纯侧面", "建筑清水混凝土墙面纯侧站姿"),
        ("侧面45度", "柔光箱静物双鞋一立一卧摆拍"),
    ]

    rows: list[tuple[str, str, str, str, str]] = []
    for cat_idx, cat in enumerate(CATEGORIES, start=1):
        for idx, (angle, scene_desc) in enumerate(scenes, start=1):
            svg_url = f"/api/templates/placeholder/{cat_idx}_{idx:02d}.svg"
            prompt_preset = (
                f"【场景：{scene_desc}】将图1中模特脚部穿着的旧鞋完整替换为图2展示的{cat}实拍鞋款。"
                f"主参考视角：{angle}。严格保持商品事实描述中的鞋头轮廓、帮面材质、扣件结构与鞋底厚度，"
                f"左右脚互为镜像，全掌自然贴地并保留真实深色接触阴影。"
            )
            rows.append((cat, angle, svg_url, "", prompt_preset))

    conn.executemany(
        """
        INSERT INTO Template (category, angle_required, base_image_url, mask_image_url, prompt_preset)
        VALUES (?, ?, ?, ?, ?)
        """,
        rows,
    )


# -------------------- SkuRecord 数据操作 --------------------
def create_sku_record(
    sku_code: str,
    category: str,
    truth_card: str = "",
    slots: dict[str, str] | None = None,
) -> dict[str, Any]:
    slots = slots or {}
    created = now_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO SkuRecord (
                sku_code, category, truth_card,
                image_front, image_angle45, image_side,
                image_back, image_top, image_detail, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sku_code.strip(),
                category.strip(),
                truth_card.strip(),
                slots.get("image_front", ""),
                slots.get("image_angle45", ""),
                slots.get("image_side", ""),
                slots.get("image_back", ""),
                slots.get("image_top", ""),
                slots.get("image_detail", ""),
                created,
            ),
        )
        new_id = cur.lastrowid
        row = conn.execute("SELECT * FROM SkuRecord WHERE id = ?", (new_id,)).fetchone()
        return _row_to_dict(row) or {}


def update_sku_record(sku_id: int, fields: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {
        "sku_code",
        "category",
        "truth_card",
        "image_front",
        "image_angle45",
        "image_side",
        "image_back",
        "image_top",
        "image_detail",
    }
    clean = {k: (v.strip() if isinstance(v, str) else v) for k, v in fields.items() if k in allowed and v is not None}
    if not clean:
        return get_sku_record(sku_id)

    assignments = ", ".join(f"{k} = ?" for k in clean)
    params = list(clean.values()) + [sku_id]
    with get_conn() as conn:
        conn.execute(f"UPDATE SkuRecord SET {assignments} WHERE id = ?", params)
        row = conn.execute("SELECT * FROM SkuRecord WHERE id = ?", (sku_id,)).fetchone()
        return _row_to_dict(row)


def get_sku_record(sku_id: int) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM SkuRecord WHERE id = ?", (sku_id,)).fetchone()
        return _row_to_dict(row)


def list_sku_records(limit: int = 30) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM SkuRecord ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
        return [_row_to_dict(r) for r in rows if r is not None]


def list_templates_by_category(category: str) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM Template WHERE category = ? AND prompt_preset NOT LIKE '套图参考 · %' AND id NOT IN (SELECT template_id FROM MotherCandidate WHERE template_id IS NOT NULL) ORDER BY id ASC", (category,)
        ).fetchall()
        return [_row_to_dict(r) for r in rows if r is not None]


def get_batch_with_images(batch_id: int) -> dict[str, Any] | None:
    with get_conn() as conn:
        batch_row = conn.execute("SELECT * FROM TaskBatch WHERE id = ?", (batch_id,)).fetchone()
        if not batch_row:
            return None
        batch = _row_to_dict(batch_row) or {}
        sku = _row_to_dict(
            conn.execute("SELECT * FROM SkuRecord WHERE id = ?", (batch["sku_id"],)).fetchone()
        )
        imgs = conn.execute(
            """
            SELECT g.*, t.angle_required, t.base_image_url, t.category AS template_category
            FROM GeneratedImage g
            LEFT JOIN Template t ON g.template_id = t.id
            WHERE g.batch_id = ?
            ORDER BY g.id ASC
            """,
            (batch_id,),
        ).fetchall()
        batch["sku"] = json.loads(batch.pop("sku_snapshot") or "null") or sku
        batch["images"] = [_row_to_dict(r) for r in imgs if r is not None]
        return batch


def list_batches_by_sku(sku_id: int, limit: int = 12) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT b.*,
                   (SELECT COUNT(*) FROM GeneratedImage g WHERE g.batch_id = b.id AND g.status = 'done') AS done_count,
                   (SELECT COUNT(*) FROM GeneratedImage g WHERE g.batch_id = b.id AND g.is_selected = 1) AS selected_count
            FROM TaskBatch b
            WHERE b.sku_id = ?
            ORDER BY b.id DESC
            LIMIT ?
            """,
            (sku_id, limit),
        ).fetchall()
        return [_row_to_dict(r) for r in rows if r is not None]


def create_task_batch(sku_id: int, template_ids: list[int], provider: str | None = None, *,
                      include_all: bool | None = None, shot_keys: list[str] | None = None, mother_id: int | None = None, color_url: str = "") -> dict[str, Any]:
    """创建 TaskBatch 与对应数量的 pending GeneratedImage，严禁同步阻塞生图。"""
    import random

    created = now_iso()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        sku = conn.execute("SELECT * FROM SkuRecord WHERE id = ?", (sku_id,)).fetchone()
        if not sku:
            raise ValueError("SKU 档案不存在")

        if include_all is not None:
            from .mother import bind
            bind(conn,mother_id,sku_id,include_all)
            shot_keys = ["m"+str(r[0]) for r in conn.execute("""SELECT template_id FROM MotherCandidate
                          WHERE batch_id=? AND decision='kept' AND status='done' ORDER BY id""",(mother_id,))]
        if shot_keys is not None:
            from .shot_library import resolve
            prepared = resolve(conn, sku, shot_keys, mother_id, color_url)
            template_ids = [x[0] for x in prepared]
        else:
            prepared = [(tid, "", "") for tid in template_ids]
        q = ",".join("?" for _ in template_ids)
        tpl_rows = conn.execute(
            f"""SELECT t.*,m.batch_id AS mother_batch FROM Template t LEFT JOIN MotherCandidate m ON m.template_id=t.id
                LEFT JOIN MotherBatch b ON b.id=m.batch_id
                WHERE t.id IN ({q}) AND t.category=? AND (m.id IS NULL OR
                (b.sku_id=? AND m.decision='kept'))""", (*template_ids, sku["category"], sku_id)
        ).fetchall()
        if len({r["mother_batch"] for r in tpl_rows})>1:
            raise ValueError("不能跨母图批次混选参考")
        if shot_keys is None and any(r["base_image_url"].startswith(("/scene-assets/","/template-assets/","/exclusive-templates/","/shot-assets/")) for r in tpl_rows):
            raise ValueError("请从场景模板选择一套参考图")
        tpl_map = {r["id"]: dict(r) for r in tpl_rows}
        ordered_ids = [tid for tid in template_ids if tid in tpl_map]
        if not ordered_ids or len(ordered_ids) != len(template_ids):
            raise ValueError("未找到有效的场景模板")

        cur = conn.execute(
            "INSERT INTO TaskBatch (sku_id, status, total_count, created_at, provider, sku_snapshot) VALUES (?, 'pending', ?, ?, ?, ?)",
            (sku_id, len(ordered_ids), created, resolve_provider(conn, provider), json.dumps(dict(sku),ensure_ascii=False)),
        )
        batch_id = cur.lastrowid

        gen_rows = []
        queued = time.time_ns()
        for tid, group, plan in prepared:
            seed = random.randint(100000, 999999999)
            # prompt_used 留空，由后台异步工作器按最新固定模特与六块式结构化骨架动态生成并回写
            gen_rows.append((batch_id, tid, "pending", "", seed, "", 0, "", queued, group, plan))

        conn.executemany(
            """
            INSERT INTO GeneratedImage (
                batch_id, template_id, status, image_url, seed, prompt_used, is_selected, error_msg, queued_at, shot_group, shot_plan
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            gen_rows,
        )
    return get_batch_with_images(batch_id) or {}


def get_generated_image(gen_id: int) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT g.*, t.angle_required, t.base_image_url
            FROM GeneratedImage g
            LEFT JOIN Template t ON g.template_id = t.id
            WHERE g.id = ?
            """,
            (gen_id,),
        ).fetchone()
        return _row_to_dict(row)


class Conflict(ValueError):
    """用户操作与当前状态冲突。"""


def _feedback(conn, row, passes=0, redos=0):
    conn.execute("""UPDATE PromptAtom SET swap_pass_count=max(0,swap_pass_count+?),
                    swap_redo_count=swap_redo_count+?
                    WHERE id=(SELECT atom_id FROM MotherCandidate WHERE template_id=?)""",
                 (passes, redos, row["template_id"]))


def set_generated_image_selected(gen_id: int, is_selected: bool):
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM GeneratedImage WHERE id=?", (gen_id,)).fetchone()
        if not row:
            return None
        if row["status"] != "done":
            raise Conflict("请等待成图完成")
        _feedback(conn, row, int(is_selected) - row["is_selected"])
        conn.execute("""UPDATE GeneratedImage SET is_selected=?,
            hd_status=CASE WHEN ?=0 AND hd_status='pending' THEN 'none' ELSE hd_status END
            WHERE id=?""", (is_selected, is_selected, gen_id))
    return get_generated_image(gen_id)


def requeue_single_generated_image(gen_id: int):
    import secrets
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM GeneratedImage WHERE id=?", (gen_id,)).fetchone()
        if not row:
            return None
        if row["status"] in ("pending", "processing"):
            raise Conflict("这张图正在制作中")
        _feedback(conn, row, -row["is_selected"], 1)
        conn.execute("""UPDATE GeneratedImage SET status='pending', seed=?, queued_at=?,
            error_msg='', image_url='', is_selected=0, hd_status='none', hd_error='',
            hd_image_url='', orig_image_url='' WHERE id=?""", (secrets.randbits(48), time.time_ns(), gen_id))
        conn.execute("UPDATE TaskBatch SET status='pending',error_msg='' WHERE id=?", (row["batch_id"],))
    return get_generated_image(gen_id)


def replace_generated_image_url(gen_id: int, new_image_url: str):
    with get_conn() as conn:
        if not conn.execute("""UPDATE GeneratedImage SET status='done', image_url=?, error_msg='',
            hd_status='none', hd_error='', hd_image_url='', orig_image_url=''
            WHERE id=? AND status IN ('done','failed')""", (new_image_url, gen_id)).rowcount:
            raise Conflict("请等待成图完成再替换")
    return get_generated_image(gen_id)


def enqueue_hd(batch_id):
    with get_conn() as conn:
        return conn.execute("""UPDATE GeneratedImage SET hd_status='pending', hd_error='', hd_queued_at=?
            WHERE batch_id=? AND status='done' AND is_selected=1 AND image_url!=''
            AND hd_status IN ('none','failed')""", (time.time_ns(), batch_id)).rowcount

PROVIDERS = (
    ("comfyui", "本地 ComfyUI", "http://127.0.0.1:8188", ""),
    ("seedream", "Seedream", "https://ark.cn-beijing.volces.com/api/v3", "doubao-seedream-5-5-261028"),
    ("banana", "Nano Banana", "https://generativelanguage.googleapis.com/v1beta", "gemini-2.5-flash-image"),
    ("gpt_image", "GPT Image", "https://api.openai.com/v1", "gpt-image-1"),
    ("gateway", "自定义 · 兼容网关", "", ""),
)

AGENTS = (
    ("vision_local", "本机 Agent", "http://127.0.0.1:1234/v1", ""),
    ("vision_chat", "视觉 API · OpenAI 兼容", "https://api.openai.com/v1", "gpt-4.1-mini"),
    ("vision_google", "Gemini 视觉", "https://generativelanguage.googleapis.com/v1beta", "gemini-2.5-flash"),
)


def available(row):
    return bool(row["enabled"] and row["base_url"] and
                (row["provider"] == "comfyui" or ((row["api_key"] or row["provider"]=="vision_local") and row["model_name"])))


def resolve_provider(conn, provider):
    row = conn.execute("SELECT * FROM ProviderConfig WHERE is_default=1" if provider is None
                       else "SELECT * FROM ProviderConfig WHERE provider=?",
                       () if provider is None else (provider,)).fetchone()
    if not row or row["provider"].startswith("vision_") or not available(row):
        raise Conflict("请先启用出图通道并填写地址、密钥和服务名称")
    return row["provider"]


def providers(vision=False):
    with get_conn() as conn:
        items = []
        for row in conn.execute("SELECT * FROM ProviderConfig ORDER BY rowid"):
            if row["provider"].startswith("vision_") != vision:
                continue
            key = row["api_key"]
            masked = ("***" + key[-4:] if len(key) > 6 else "***") if key else ""
            items.append(dict(row, is_local=row["provider"] == "comfyui", api_key=masked, has_key=bool(key), available=available(row),
                              enabled=bool(row["enabled"]), is_default=bool(row["is_default"])))
        return items


def save_provider(provider, changes):
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        old = conn.execute("SELECT * FROM ProviderConfig WHERE provider=?", (provider,)).fetchone()
        if not old:
            raise Conflict("未知通道")
        local = provider == "comfyui"
        if provider.startswith("vision_") and changes.get("is_default"):
            raise Conflict("视觉服务不能设为出图通道")
        url = changes.get("base_url", old["base_url"]).strip().rstrip("/")
        try:
            parts = urlsplit(url)
            host = parts.hostname
            _ = parts.port
        except ValueError:
            raise Conflict("接口地址格式错误") from None
        loopback = host in ("127.0.0.1", "localhost", "::1")
        if (not host or parts.username is not None or parts.query or parts.fragment or
                parts.scheme not in ("http", "https") or ((local or provider=="vision_local") and not loopback)
                or (not loopback and parts.scheme != "https")):
            raise Conflict("本地地址须为本机，外部地址须使用 HTTPS，密钥请单独填写")
        key = changes.get("api_key", "").strip()
        if key.startswith("***"):
            key = ""
        if old["api_key"] and not key and parts.netloc != urlsplit(old["base_url"]).netloc:
            raise Conflict("更换服务地址后请重新填写密钥")
        config = dict(old, base_url=url, api_key="" if local else key or old["api_key"],
                      model_name=changes.get("model_name", old["model_name"]).strip(),
                      enabled=local or changes.get("enabled", old["enabled"]), updated_at=dt.datetime.now().isoformat(timespec="microseconds"))
        if config["enabled"] and not available(config):
            raise Conflict("启用前请填写密钥和服务名称")
        if changes.get("is_default"):
            if not available(config):
                raise Conflict("请先启用该通道")
            conn.execute("UPDATE ProviderConfig SET is_default=0 WHERE is_default=1")
            config["is_default"] = 1
        elif old["is_default"] and not config["enabled"]:
            raise Conflict("请先将其他通道设为默认")
        conn.execute("""UPDATE ProviderConfig SET api_key=:api_key,base_url=:base_url,
                     model_name=:model_name,enabled=:enabled,is_default=:is_default,updated_at=:updated_at
                     WHERE provider=:provider""", config)
