# -*- coding: utf-8 -*-
"""后台异步任务队列与数据库轮询工作器。

设计约束：
- 严禁前端同步等待生图完成；
- 所有批次与单张重做任务均先写入 SQLite (TaskBatch / GeneratedImage, status='pending')，
  由本后台常驻协程异步轮询消费并回写进度与结果。
"""
from __future__ import annotations

import asyncio
import logging
import json
import sys
import urllib.parse

from pathlib import Path

from app import database as db, mother, shot_library, reference
from app.engines import Engine
from app.database import (
    ANGLE_SLOTS,
    EXCLUSIVE_LIB_DIR,
    MOTHER_LIB_DIR,
    UPLOAD_DIR,
    get_conn,
    get_default_model_asset,
)
from comfyui_client import ComfyUIClient, ComfyUIError, DEFAULT_COMFYUI_URL

ANGLE_LABEL_TO_FIELD = {label: field for field, label in ANGLE_SLOTS}

DEFAULT_NEGATIVE_PROMPT = (
    "半截袜子，断袜，脚踝残留袜筒，断层袜圈，露脚背留袜边，袜子与脚背断裂，"
    "白边, 画框, 边框, 水印, 文字, logo, 吊牌, 拼图, 多格图, 悬浮鞋底, "
    "多指, 粘连指, 双腿融合, 动态模糊, 畸形脚趾, 第二个人, 深灰波点蝴蝶结旧鞋, "
    "立正僵直站姿, 双臂垂直僵硬, 证件照站姿, 重心后倒悬空蹲, 凭空空气椅子"
)

# 按景别内置的自然松弛画报动作库（彻底解决全身僵直立正、中景违背人体重心的悬空假蹲）
FULL_BODY_NATURAL_POSES: tuple[str, ...] = (
    "自然松弛的日常画报站姿：模特身体微侧约30度，重心自然落在左腿、右脚向前轻迈半步微斜展示鞋头与外侧金扣，肩颈放松微微侧头，一只手自然微曲轻提小巧手包或轻搭裙侧、另一臂自然放松，整体充满真实街拍松弛感；严禁双臂僵直垂放、双腿笔直并拢的立正军姿。",
    "自然松弛的台阶坐姿：模特侧身约25度优雅坐在极简浅暖灰微水泥低台阶边缘（台阶坐面清晰入画承托臀部），上半身微倾松弛，右手自然轻撑台阶、左手轻搭大腿，双腿自然斜向一侧前后微错落、双脚全掌稳稳贴地，充分展示鞋款轮廓。",
    "慵懒法式画报倚靠姿：模特微侧身轻靠在干净奶油色落地窗旁墙面，一只腿自然承重、另一只腿略微前伸微屈展示鞋款立体侧面，双手自然松弛轻垂微曲，柔和窗光勾勒轮廓，松弛自然绝不呆板。",
)

MID_SHOT_SUPPORTED_POSES: tuple[str, ...] = (
    "有真实支撑的台阶坐姿（中景无头裁切）：模特自然坐在干净的极简浅暖灰微水泥低台阶边缘（画面后侧清晰可见稳固的台阶坐面承托臀部，重心扎实绝不悬空），露出中灰色针织短裙摆与纤细白皙裸腿，双腿自然微斜并拢垂落，一只手自然轻搭膝侧，双脚全掌稳稳平放于下方柔和浅米灰地毯/地面。",
    "符合人体力学的真实优雅侧蹲（中景无头裁切）：模特自然低蹲在浅米灰柔和地毯上，臀部压低贴近脚后跟、大腿自然贴近小腿后侧、上半身微微前倾保持重心完全稳定（绝不是臀部悬在半空的假蹲！），一只手自然轻撑地面或轻搭膝盖辅助平衡，双脚一前一后微错落稳踏地面，自然清晰展示棕色铆钉玛丽珍鞋面与外侧金扣。",
    "舒适席地侧坐姿（中景无头裁切）：模特自然侧坐在厚实柔软的浅米白编织地毯上，臀部与大腿外侧稳稳贴实地面承重，双膝自然曲起斜靠一侧、双脚稳贴地毯展示鞋头与一字带金扣，姿态松弛真实无任何违和感。",
)

# 按鞋型分桶的易翻车硬约束（避免一套通用词通吃所有鞋型）
CATEGORY_HARD_RULES: dict[str, str] = {
    "玛丽珍/浅口单鞋": "重点锁死浅口露脚背比例、圆/方头弧度、一字扣带条数与外侧金属扣位置、鞋面铆钉/蝴蝶结等装饰细节不得遗漏或变形；严格保持裸腿脚踝与浅口鞋口自然贴合，不继承底图旧袜子。",
    "勃肯/乐福": "重点锁死宽头包脚轮廓、软木/厚底中底厚度与鞋床层次、宽搭扣金属件或马衔扣结构，严禁改细变尖。",
    "短靴": "重点锁死靴筒高度、筒口包裹脚踝的贴合度、拉链/松紧带位置及跟型比例。",
    "高跟/猫跟": "重点锁死细跟/猫跟高度与倾角、足弓悬空弧度及鞋尖线条，确保重心与脚踝受力自然。",
}


def _detect_shot_type(job: dict) -> str:
    raw = urllib.parse.unquote(job.get("base_image_url") or "") + " " + (job.get("prompt_preset") or "")
    for shot in ("全身", "特写", "中景"):
        if shot in raw:
            return shot
    return "中景"


def _build_structured_prompt(
    sku: dict,
    job: dict,
    has_detail_ref: bool,
    model_profile: str = "",
) -> str:
    """全自动「六块式」原创合成指令（融合迁移包实测骨架：借底图姿势 + 换自家模特穿搭 + 重构干净背景 + 精准换鞋）。"""
    category = sku.get("category") or "玛丽珍/浅口单鞋"
    angle = job.get("angle_required") or "侧面45度"
    shot = _detect_shot_type(job)
    truth_card = (sku.get("truth_card") or "").strip()
    scene_preset = (job.get("prompt_preset") or "").strip()
    cat_rule = CATEGORY_HARD_RULES.get(category, "严格保持鞋头轮廓、材质肌理、五金扣件与鞋底厚度与参考图完全一致。")

    has_model = bool(model_profile)
    shoe_main_tag = "<image3>" if has_model else "<image2>"
    shoe_detail_tag = "<image4>" if has_model else "<image3>"

    # 按 template_id + seed 挑选自然画报动作，同时确保【重做这张】抽卡时也会微调动作更松弛
    pose_idx = abs(int(job.get("template_id") or 0) + int(job.get("seed") or 0))
    full_pose_desc = FULL_BODY_NATURAL_POSES[pose_idx % len(FULL_BODY_NATURAL_POSES)]
    mid_pose_desc = MID_SHOT_SUPPORTED_POSES[pose_idx % len(MID_SHOT_SUPPORTED_POSES)]

    # 块1：参考分工（明确每张图只借什么、严禁继承什么）
    if has_model:
        if shot == "全身":
            model_scope = (
                f"<image2> = 自家固定模特身份与全套穿搭基准（仅提取人物长相、黑鸭舌帽、长卷发与灰色针织毛衣短裙穿搭，严禁继承<image2>的呆板直立军姿站法与灰底棚拍背景！）：{model_profile}"
                f" 彻底替换掉<image1>里的原人物、原服装、原袜子及原旧鞋。"
            )
            shot_pose_rule = (
                f"{full_pose_desc}"
                " 镜头采用自然电商时尚画报全身构图（人物占画幅高约80%，脚下留白自然）。"
                "背景为全新干净的高级奶油风极简室内实景（柔和米白墙面、浅暖灰微水泥地面/低台阶、自然落地纱帘柔光），彻底去掉任何白边边框与杂物。"
            )
        elif shot == "特写":
            model_scope = (
                f"<image2> = 自家模特腿部肤质与穿搭基准：{model_profile}"
                f" 保持<image1>的脚部近景特写裁切（不强行画头），彻底去掉<image1>原来的旧鞋、旧袜子、原裙摆与杂物背景，改用<image2>的纤细白皙裸腿脚踝（若有裙摆入画则统一为中灰色针织短裙摆）。"
            )
            shot_pose_rule = (
                "保持<image1>的脚部特写机位与双脚自然站立/迈步角度，双腿为<image2>的纤细白皙裸腿不穿袜，脚掌承重真实、重心自然。"
                "背景地面重构为干净低饱和的极简浅暖灰微水泥/细腻米灰地毯质感，柔和漫射自然光，无任何杂物、无白边边框。"
            )
        else:  # 中景
            model_scope = (
                f"<image2> = 自家模特穿搭与腿部质感基准：{model_profile}"
                f" 保持<image1>的无头中景腿部裁切构图（不强行画头），将<image1>原来的旧裙子、旧袜子、原旧鞋与杂乱家具全部替换掉，统一穿<image2>的中灰色针织包臀短裙 + 纤细白皙裸腿不穿袜。"
            )
            shot_pose_rule = (
                f"{mid_pose_desc}"
                " 整体背景与地面为干净高级的极简奶油风室内实景（柔和暖白墙面、浅米灰微水泥低台阶或柔光地毯、自然漫射光），彻底无白边边框、无杂物，人体力学与重心100%真实可信。"
            )

        ref_block = "\n".join(
            [
                "编辑合成任务（photorealistic 单张原创电商时尚实拍照片，非拼图，无边框）：",
                f"<image1> = 仅作为【镜头景别 + 拍摄角度方向（{angle}）】参考。严禁继承<image1>中的原模特人物、原棕色裙子/原上衣、原白色/米色堆堆袜、原旧鞋、杂乱家具及四周白色画框边框。",
                model_scope,
                f"{shoe_main_tag} = 目标鞋款（{category}，{angle}主视角）白底实拍图；"
                + (f"{shoe_detail_tag} = 同款鞋微距细节实拍图。" if has_detail_ref else "")
                + f"模特双脚所穿鞋子唯一只认{shoe_main_tag}" + (f"与{shoe_detail_tag}" if has_detail_ref else "")
                + "，严禁继承<image2>脚上原本的深灰波点蝴蝶结平底鞋！",
            ]
        )
    else:
        ref_block = "\n".join(
            [
                "编辑合成任务（photorealistic 单张原创电商实拍照片，非拼图，无边框）：",
                "<image1> = 仅作为【姿势动作 + 镜头机位 + 构图景别】参考，重构为干净高级的极简奶油室内实景，严禁继承原旧鞋与白边画框。",
                f"{shoe_main_tag} = 目标鞋款（{category}，{angle}主视角）白底实拍图。"
                + (f"\n{shoe_detail_tag} = 同款鞋微距细节实拍图。" if has_detail_ref else ""),
            ]
        )
        shot_pose_rule = "保持<image1>的构图景别与双脚姿势，背景重构为干净柔和的极简奶油室内实景。"

    sections = [
        "【块1 · 参考分工】\n" + ref_block,
        f"【块2 · 目标鞋款商品硬事实（唯一依据，不可篡改）】\n{truth_card or scene_preset}",
        f"【块3 · 鞋型与真实感专项】\n{cat_rule}每只鞋必须真实穿在脚上、鞋口随脚背自然贴合；全脚掌平放或自然承重贴合地面无缝隙，鞋底正下方投射真实深色接触阴影，严禁鞋底悬空。",
        "【块4 · 左右脚镜像硬约束（违反即作废）】\n两只鞋必须是互为镜像的一左一右，绝不是同一只脚复制两次；一字扣带金属扣与短扣尾均位于每只鞋的外侧（远离另一条腿的那一侧），鞋面微铆钉/装饰疏密对称均匀，透视方向与各自脚型完全一致。",
        f"【块5 · 姿态、景别与全新场景融合】\n{shot_pose_rule}整体光线采用柔和高级的室内自然漫射光，模特肤色、灰色针织毛衣质感与目标鞋款的帮面绒面/五金高光处于同一套真实光影下。",
        "【块6 · 严格禁止与输出】\n严禁出现：呆板立正军姿、双臂垂直僵硬贴身、无物理支撑的凭空悬坐或空气深蹲、四周白色画框边框、任何文字/水印/logo/吊牌、<image1>的原人物原棕色短裙原白袜原旧鞋、<image2>脚上原有的深灰波点蝴蝶结平底鞋与纯灰棚拍背景、第二个人、多指或断指、双腿融合、鞋底悬浮、拼图多格。输出：3:4 竖版无边框单张高清电商实拍照片。",
    ]
    return "\n\n".join(sections)


def _build_exclusive_put_on_shoe_prompt(sku: dict, job: dict, has_detail_ref: bool) -> str:
    """Stage-2 专属穿鞋指令：当底图已是「独家自家模特赤脚母库」时，100% 锁死人/衣/姿/景，专注极致还原鞋款。"""
    category = sku.get("category") or "玛丽珍/浅口单鞋"
    angle = job.get("angle_required") or "侧面45度"
    truth_card = (sku.get("truth_card") or "").strip()
    scene_preset = (job.get("prompt_preset") or "").strip()
    cat_rule = CATEGORY_HARD_RULES.get(category, "严格保持鞋头轮廓、材质肌理、五金扣件与鞋底厚度与参考图完全一致。")

    ref_lines = [
        "<image1> = 自家独家赤脚模特实拍底图。除双脚穿上新鞋及鞋底接触阴影外，完整锁死<image1>的人物相貌、姿势动作、服装穿搭、腿部曲线、场景家具、构图比例与自然光影，严禁改动任何其他区域。",
        f"<image2> = 目标鞋款（{category}，{angle}主视角）白底实拍图，是新鞋轮廓、颜色、鞋底与版型的唯一依据。",
    ]
    if has_detail_ref:
        ref_lines.append("<image3> = 同款鞋微距细节实拍图，用于精确还原帮面材质纹理、微铆钉/装饰排布与金属扣件质感。")

    sections = [
        "【1 · 参考分工（高精度穿鞋）】\n" + "\n".join(ref_lines),
        f"【2 · 目标鞋款商品硬事实（不可篡改）】\n{truth_card or scene_preset}",
        f"【3 · 鞋型与真实穿戴约束】\n将<image2>展示的实拍鞋款自然穿在<image1>模特赤脚双脚上。{cat_rule}鞋口与裸脚背、脚踝自然贴合包裹，双脚全掌自然承重贴合地面无缝隙，鞋底正下方投射真实柔和深色接触阴影，杜绝悬空或露脚趾。",
        "【4 · 左右脚镜像硬约束】\n两只鞋严格互为镜像的一左一右（绝非同一只脚复制两次）；不对称扣件与短扣尾均位于每只鞋的外侧（远离另一条腿的一侧），鞋面装饰疏密对称、透视完全贴合<image1>双脚的真实角度。",
        "【5 · 光影融合与输出】\n鞋面高光、暗部绒面/皮质层次与<image1>的室内柔和漫射光方向完全一致，无白边、无文字水印、无多余袜子，输出 3:4 竖版高清电商实拍原图。",
    ]
    return "\n\n".join(sections)


def local(url):
    for prefix, root in (("/scene-assets/",shot_library.scenes.ROOT), ("/shot-assets/", shot_library.PREVIEWS), ("/uploads/", UPLOAD_DIR), ("/template-assets/", MOTHER_LIB_DIR),
                         ("/exclusive-templates/", EXCLUSIVE_LIB_DIR)):
        if url.startswith(prefix):
            path = (root / urllib.parse.unquote(url[len(prefix):])).resolve()
            if path.is_relative_to(root.resolve()) and path.is_file():
                return path
    raise ValueError("请使用本机已上传的图片或有效底图")


def public(path):
    return "/uploads/" + path.resolve().relative_to(UPLOAD_DIR.resolve()).as_posix()


class AsyncBatchWorker:
    """单进程串行消费。文件锁保护同一工作台，避免另一个实例重置活跃任务。"""
    def __init__(self, concurrency=1, poll_seconds=0.8):
        self.concurrency = 1
        self.poll_seconds = poll_seconds
        self._task = None
        self._comfy = ComfyUIClient(base_url=DEFAULT_COMFYUI_URL, timeout_sec=1800, target_megapixels=1.5)

    def start(self):
        if self._task and not self._task.done():
            return
        self._lock = db.DB_PATH.with_suffix(".worker.lock").open("a+b")
        try:
            if sys.platform == "win32":
                import msvcrt
                msvcrt.locking(self._lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self._lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._recover_interrupted_jobs()
            self._task = asyncio.create_task(self._run_loop())
        except Exception:
            self._lock.close()
            raise

    async def stop(self):
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            finally:
                self._lock.close()
                self._task = None

    @staticmethod
    def _recover_interrupted_jobs():
        with get_conn() as c:
            # 外部请求中断时无法判断是否已计费，留给用户核对，禁止自动重发。
            c.execute("""UPDATE MotherCandidate SET status='failed',error_msg='反推或出图中断，请检查服务记录后手动重做'
                WHERE status='processing' AND batch_id IN (SELECT id FROM MotherBatch WHERE ref_strategy='visual')""")
            for child, parent in (("GeneratedImage", "TaskBatch"), ("MotherCandidate", "MotherBatch")):
                c.execute(f"""UPDATE {child} SET status='failed',error_msg='外部请求中断，请核对服务记录后再重做'
                    WHERE status='processing' AND batch_id IN
                    (SELECT id FROM {parent} WHERE provider!='comfyui')""")
                c.execute(f"""UPDATE {parent} SET status=CASE WHEN EXISTS(
                    SELECT 1 FROM {child} WHERE batch_id={parent}.id AND status='done')
                    THEN 'done' ELSE 'failed' END WHERE status='processing'
                    AND NOT EXISTS(SELECT 1 FROM {child} WHERE batch_id={parent}.id AND status IN ('pending','processing'))""")
            for table in ("GeneratedImage", "MotherCandidate", "MotherBatch", "TaskBatch"):
                c.execute(f"UPDATE {table} SET status='pending' WHERE status='processing'")
            c.execute("UPDATE GeneratedImage SET hd_status='pending' WHERE hd_status='processing'")
            c.execute("""UPDATE MotherBatch SET is_paused=0 WHERE is_paused=1 AND NOT EXISTS
                         (SELECT 1 FROM MotherCandidate WHERE batch_id=MotherBatch.id AND status='pending')""")

    async def _run_loop(self):
        while True:
            try:
                job = await asyncio.to_thread(self.claim)
                if job:
                    await self.process(job)
                    continue
            except Exception:
                logging.exception("工作队列异常")
            await asyncio.sleep(self.poll_seconds)

    @staticmethod
    def claim():
        with get_conn() as c:
            c.execute("BEGIN IMMEDIATE")
            # 优先完成已选图，其次换鞋，最后生产候选。各类按入队时间排序。
            row = c.execute("""SELECT id,'hd' kind,1 priority,hd_queued_at stamp FROM GeneratedImage
                WHERE hd_status='pending' AND status='done' AND is_selected=1
                UNION ALL SELECT id,'swap',2,queued_at FROM GeneratedImage WHERE status='pending'
                UNION ALL SELECT m.id,'mother',3,m.queued_at FROM MotherCandidate m
                   JOIN MotherBatch b ON b.id=m.batch_id WHERE m.status='pending' AND b.is_paused=0
                ORDER BY priority,stamp,id LIMIT 1""").fetchone()
            if not row:
                return None
            kind, key = row["kind"], row["id"]
            if kind == "mother":
                job = c.execute("""SELECT m.*, b.category,b.provider,b.mode,b.ref_strategy,b.vision_settings,b.styles_snapshot FROM MotherCandidate m
                    JOIN MotherBatch b ON b.id=m.batch_id WHERE m.id=?""", (key,)).fetchone()
                c.execute("UPDATE MotherCandidate SET status='processing',error_msg='' WHERE id=?", (key,))
                c.execute("UPDATE MotherBatch SET status='processing' WHERE id=?", (job["batch_id"],))
            else:
                job = c.execute("""SELECT g.*,b.sku_id,b.sku_snapshot,b.provider,t.angle_required,t.base_image_url,t.prompt_preset,
                    t.mask_image_url FROM GeneratedImage g JOIN TaskBatch b ON b.id=g.batch_id
                    JOIN Template t ON t.id=g.template_id WHERE g.id=?""", (key,)).fetchone()
                if kind == "hd":
                    c.execute("UPDATE GeneratedImage SET hd_status='processing' WHERE id=?", (key,))
                else:
                    c.execute("UPDATE GeneratedImage SET status='processing',error_msg='' WHERE id=?", (key,))
                    c.execute("UPDATE TaskBatch SET status='processing' WHERE id=?", (job["batch_id"],))
            return dict(job, kind=kind)

    def local_client(self):
        with get_conn() as c:
            url = c.execute("SELECT base_url FROM ProviderConfig WHERE provider='comfyui'").fetchone()[0]
        if isinstance(self._comfy, ComfyUIClient) and self._comfy.base_url != url:
            self._comfy = ComfyUIClient(base_url=url, timeout_sec=1800, target_megapixels=1.5)
        return self._comfy

    async def process(self, job):
        url, error = "", ""
        try:
            if job["kind"] == "mother":
                path = await self.make_mother(job)
                if path is None and job["ref_strategy"] == "visual":
                    return  # 已在反推和出图之间暂停，数据库保留本张进度。
            elif job["kind"] == "swap":
                path = await self.swap(job)
            else:
                path = await self.local_client().upscale_image_seedvr2(local(job["image_url"]), UPLOAD_DIR / "hd")
            url = public(path)
        except Exception as exc:
            logging.exception("任务 %s #%s 失败", job["kind"], job["id"])
            error = (str(exc) or type(exc).__name__)[:500]
            if job["kind"] == "mother" and job["ref_strategy"] == "visual" and isinstance(exc, ComfyUIError):
                job["stop_batch"] = exc.code in {"VISION_MODEL","VISION_BUSY","MODEL_LOAD","OFFLINE",
                                                  "NO_WORKFLOW","NODE_ERROR","HTTP_ERROR","TIMEOUT"}
                if exc.code in {"HTTP_ERROR", "NODE_ERROR"}:
                    error = "ComfyUI 未接受工作流，请检查节点、模型及服务日志。"
        self.finish(job, url, error)

    @staticmethod
    def finish(job, url, error):
        status = "failed" if error else "done"
        with get_conn() as c:
            if job["kind"] == "hd":
                # 重做、精修可能在放大过程中发生，只回写本次认领的原图。
                c.execute("""UPDATE GeneratedImage SET hd_status=?,hd_error=?,hd_image_url=?,
                    orig_image_url=image_url,image_url=coalesce(nullif(?,''),image_url)
                    WHERE id=? AND hd_status='processing' AND image_url=? AND hd_queued_at=?""",
                    (status, error, url, url, job["id"], job["image_url"], job["hd_queued_at"]))
                return
            table, parent = (("MotherCandidate", "MotherBatch") if job["kind"] == "mother"
                             else ("GeneratedImage", "TaskBatch"))
            c.execute(f"""UPDATE {table} SET status=?,image_url=?,error_msg=?,prompt_used=? WHERE id=?""",
                      (status, url, error, job["prompt_used"], job["id"]))
            if error and job.get("stop_batch") and table == "MotherCandidate":
                c.execute("""UPDATE MotherCandidate SET status='failed',error_msg=?
                             WHERE batch_id=? AND status='pending'""", (mother.PAUSED + error, job["batch_id"]))
            states = {r[0] for r in c.execute(f"SELECT status FROM {table} WHERE batch_id=?", (job["batch_id"],))}
            overall = "processing" if states & {"pending", "processing"} else "done" if "done" in states else "failed"
            c.execute(f"UPDATE {parent} SET status=? WHERE id=?", (overall, job["batch_id"]))
            if parent == "MotherBatch" and overall != "processing":
                c.execute("UPDATE MotherBatch SET is_paused=0 WHERE id=?", (job["batch_id"],))

    async def make_mother(self, job):
        engine = Engine(job.get("provider", "comfyui"), self.local_client())
        if job["ref_strategy"] == "visual":
            if isinstance(engine.local, ComfyUIClient):
                await asyncio.to_thread(engine.local.check_render_ready)
            return await reference.produce(job,self.local_client(),engine,local(job["source_ref_path"]))
        key = (job["category"], job["source_ref_path"])
        query = "SELECT * FROM PromptAtom WHERE category=? AND source_image_path=?"
        with get_conn() as c:
            atom = c.execute(query, key).fetchone()
        if not atom:
            data = await self.local_client().reverse_prompt_from_image(Path(key[1]), key[0])
            with get_conn() as c:
                c.execute("""INSERT INTO PromptAtom(category,source_image_path,shot_type,angle,
                    pose_block,outfit_block,scene_block,created_at) VALUES(?,?,?,?,?,?,?,?)
                    ON CONFLICT(category,source_image_path) DO NOTHING""",
                    (*key, *(data[k] for k in mother.FIELDS), db.now_iso()))
                atom = c.execute(query, key).fetchone()
        snapshot = json.loads(job["styles_snapshot"])
        chosen = next((s for s in snapshot if s["id"] == job["style_template_id"]), None)
        if job["style_template_id"] and not chosen:
            raise db.Conflict("本批风格模板记录不完整")
        style = mother.as_style(chosen) if chosen else None
        recipe = {}
        with get_conn() as c:
            seed = job["seed"]
            for _ in range(50):
                prompt = mother.derive(atom, seed, job["shot_hint"], job["angle_hint"],
                                       style_id=job.get("style_id"), mode=job["mode"], style=style,
                                       ref_strategy=job["ref_strategy"], recipe=recipe)
                if not c.execute("SELECT 1 FROM MotherCandidate WHERE prompt_used=? AND id<>?",
                                 (prompt, job["id"])).fetchone():
                    break
                seed += 1
            job["prompt_used"] = prompt
            c.execute("UPDATE MotherCandidate SET atom_id=?,prompt_used=?,seed=?,recipe_json=? WHERE id=?",
                      (atom["id"], prompt, seed, json.dumps(recipe, ensure_ascii=False), job["id"]))
        return await engine.generate_mother_image(prompt, seed, UPLOAD_DIR / "mothers")

    async def swap(self, job):
        sku = json.loads(job.get("sku_snapshot") or "null") or db.get_sku_record(job["sku_id"])
        angle = job["angle_required"]
        field = ANGLE_LABEL_TO_FIELD.get(angle, "image_angle45")
        # 工作流共六个图像槽位，母图占一位。从六视角中按机位选主图与补充视角。
        fields = (field, "image_detail", "image_angle45", "image_side", "image_front", "image_top", "image_back")
        urls = list(dict.fromkeys(sku[f] for f in fields if sku[f]))
        # 机位图缺失或选择了细节机位时，优先用其他整鞋图做主参考。
        if len(urls) > 1 and urls[0] == sku.get("image_detail"):
            urls[0], urls[1] = urls[1], urls[0]
        if not urls:
            raise ValueError("缺少白底图")
        base = job["base_image_url"]
        model_path = None
        if json.loads(job.get("shot_plan") or "{}").get("visual"):
            prompt, refs = reference.final_prompt(job,sku,urls)
        elif base.startswith("/uploads/mothers/"):
            refs = urls[:2]
            detail = ("<image3>为同款局部细节，校准材质、走线和五金。" if len(refs) == 2 else "")
            prompt = (
                "【参照分工】<image1>只提供人物和环境。<image2>是目标鞋实拍整鞋。" + detail +
                shot_library.wear_rule(job.get("shot_group")) +
                "仅以商品实拍图为鞋款唯一依据。商品特征：" + (sku["truth_card"] or "依实拍还原") +
                "。\n【重塑轮廓】完整移除原鞋和旧鞋跟，在原双脚位置重新构建左右鞋。"
                "按实拍重塑鞋楦轮廓、鞋头宽度与体积、鞋口深浅、鞋底厚度与跟型，"
                "允许新鞋边缘合理外扩或内收，补齐旧轮廓露出的地面。禁止沿用原楦型仅换色贴皮。"
                "\n【材质与五金】还原实拍毛绒长短、织物纹理与真实色泽。按实拍还原扣框、扣针、"
                "穿过扣框的斜出带尾，左右脚外侧镜像，装饰点阵按原有密度和间距随鞋面透视排列，"
                "每颗轮廓清晰，实拍没有的装饰不得添加。"
                "\n【锁定画面】保留人物、腿脚位置和朝向、服装、背景、构图及清透平光，"
                "允许鞋口处延续原穿着，双鞋和鞋底接触阴影可变，前掌与后跟稳稳落地，阴影自然轻柔。")
        elif job.get("shot_plan"):
            prompt, refs = shot_library.compose(job, sku, urls)
        else:
            refs = list(dict.fromkeys([urls[0], sku.get("image_detail") or urls[0]]))
            if base.startswith("/exclusive-templates/"):
                prompt = _build_exclusive_put_on_shoe_prompt(sku, job, len(refs) > 1)
            else:
                model_path, profile = get_default_model_asset()
                prompt = _build_structured_prompt(sku, job, len(refs) > 1, model_profile=profile if model_path else "")
            prompt = shot_library.BARE_FEET + "\n" + prompt
        job["prompt_used"] = prompt
        engine = Engine(job.get("provider", "comfyui"), self.local_client())
        return await engine.swap_shoes(base_image_path=local(base), model_image_path=model_path,
            shoe_image_paths=[local(p) for p in refs], seed=job["seed"], gen_id=job["id"],
            prompt_text=prompt, negative_prompt=DEFAULT_NEGATIVE_PROMPT,
            out_dir=UPLOAD_DIR / "generated" / f"batch_{job['batch_id']}", disable_mask=not job["mask_image_url"])


batch_worker = AsyncBatchWorker()
