"""按套系提供候选，已生成的专属母图只来自对应历史批次。"""
import json
import re

from . import database as db, scenes

PREVIEWS = db.MOTHER_LIB_DIR.parent / "_预处理"
GROUPS = scenes.GROUPS


def library(conn=None, *, include_hidden=False):
    if conn is None:
        with db.get_conn() as c:
            yield from library(c, include_hidden=include_hidden)
        return
    for entry in scenes.catalog(conn):
        for item in entry["items"]:
            if include_hidden or not item["hidden"]:
                yield item


def options(conn, sku_id, mother_id):
    if mother_id:
        rows = conn.execute("""SELECT t.*, m.recipe_json,m.reference_meta,m.shot_hint,a.shot_type,a.pose_block
            FROM MotherCandidate m JOIN MotherBatch b ON b.id=m.batch_id
            JOIN Template t ON t.id=m.template_id LEFT JOIN PromptAtom a ON a.id=m.atom_id
            WHERE b.id=? AND b.sku_id=? AND m.decision='kept' AND m.status='done' ORDER BY m.id""",
            (mother_id, sku_id))
        for r in rows:
            recipe = json.loads(r["recipe_json"] or "{}")
            shot = r["shot_hint"] or r["shot_type"] or "中景"
            group = "全身穿搭" if "全身" in shot else "人物姿态" if "中景" in shot else "上脚角度"
            if shot in GROUPS:
                group = shot
            meta = json.loads(r["reference_meta"])
            yield dict(meta=meta, observed=recipe.get("observed",{}), key="m" + str(r["id"]), group=group, angle=r["angle_required"],
                       pose=r["pose_block"] or shot, scene=recipe.get("scene") or "专属母图",
                       outfit=recipe.get("outfit", ""), url=r["base_image_url"], template_id=r["id"])
    else:
        yield from library(conn)


def check_color(color_url):
    if not re.fullmatch(r"/uploads/[0-9]{8}/[a-f0-9]{10}_[^/\\]+\.(jpg|jpeg|png|bmp|webp)", color_url):
        raise ValueError("多色对比需要上传同款异色实拍图")
    if not (db.UPLOAD_DIR / color_url.removeprefix("/uploads/")).is_file():
        raise ValueError("请重新上传同款异色实拍图")


def resolve(conn, sku, keys, mother_id, color_url):
    """在建批事务内校验来源并固定配图，重做时沿用当时的机位、场景及异色参考。"""
    choices = {r["key"]: r for r in options(conn, sku["id"], mother_id)}
    if not keys or len(set(keys)) != len(keys) or any(k not in choices for k in keys):
        raise ValueError("底图已变更或重复，请刷新后重新选择")
    shots = [choices[k] for k in keys]
    scenes.validate(shots)
    if any(r["group"] == "多色对比" for r in shots):
        check_color(color_url)
    anchor = next((r for group in ("全身穿搭","人物姿态","上脚角度","单款陈列")
                   for r in shots if r["group"] == group), shots[0])
    prepared = []
    for r in shots:
        tid = r.get("template_id")
        if not tid:
            existing = conn.execute("SELECT id FROM Template WHERE category=? AND base_image_url=? AND angle_required=?",
                                    (sku["category"], r["url"], r["angle"])).fetchone()
            tid = existing[0] if existing else conn.execute(
                "INSERT INTO Template(category,angle_required,base_image_url,prompt_preset) VALUES(?,?,?,?)",
                (sku["category"], r["angle"], r["url"], "套图参考 · " + r["group"])).lastrowid
        plan = dict(pose=r["pose"], scene=anchor["scene"], outfit=anchor["outfit"],
                    anchor=anchor["url"], color=color_url if r["group"] == "多色对比" else "")
        if r.get("meta"):
            plan = dict(visual=True, set_id=r["meta"].get("set_id",""), layout=r["observed"].get("姿势") or r["meta"].get("pose",""),
                        color=plan["color"])
        prepared.append((tid, r["group"], json.dumps(plan, ensure_ascii=False)))
    return prepared


BARE_FEET = ("双脚均裸踝穿新鞋。完整去除原袜，包括脚踝袜筒、袜口木耳边和花边，"
             "小腿至脚踝、脚背、脚跟均为连贯自然的皮肤，直接伸入鞋口，绝不残留袜圈。")
KEEP_FEET = ("原图穿袜的脚必须全脚穿原袜进新鞋。保留原袜口，从脚踝到整个脚背、脚跟连续包裹同色同纹理的袜面，"
             "一直伸入新鞋内。浅口、搭带下及后跟开口只露完整袜面，禁止脚踝留袜边而脚背露肤。"
             "原本裸穿的脚保持裸穿，皮肤连续至鞋内，不加袜边。")


def wear_rule(group):
    if group in ("单款陈列", "细节特写"):
        return ""
    return "仅处理原本上脚的鞋。" + KEEP_FEET + "空鞋仍为空鞋，保持开口和内里可见，不补画脚。"


def compose(job, sku, urls):
    plan = json.loads(job["shot_plan"])
    group = job["shot_group"]
    refs = [urls[0]]
    parts = [f"制作一张竖版 3:4 鞋履电商实拍。构图为{group}，{job['angle_required']}，{plan['pose']}。",
             "<image1>只提供构图、镜头方向、动作与物体位置，去掉旧鞋、文字、水印及边框。",
             "<image2>为目标款实拍，照实还原鞋楦、鞋面、鞋跟、材质与配件。鞋型：" + sku["category"] +
             "。商品核对信息：" + (sku["truth_card"] or "以实拍为准")]

    if wear := wear_rule(group):
        parts.append(wear)

    def add(url, meaning):
        if url and url not in refs:
            refs.append(url)
            parts.append(f"<image{len(refs)+1}>" + meaning)

    if group == "多色对比":
        add(plan["color"], "为同款第二种颜色的实拍，和主款分别呈现，勿混色或新增颜色。")
    add(sku.get("image_detail"), "仅参考真实材质、走线和五金。")
    if plan["anchor"] != job["base_image_url"] and group != "细节特写":
        add(plan["anchor"], "是同组环境和穿搭参考，勿复制其动作、鞋款和原构图。")
    rules = {
        "套内参考": "按本张的拍摄方式陈列或上脚，只替换原有产品，不添加其他人物或场景。",
        "全身穿搭": "完整展示头到鞋底，保留参考中的自然受力、手势和身姿，禁止僵直立正。坐姿必须有支撑。",
        "上脚角度": "保持原图脚部方向及前后关系，鞋子真实穿在脚上，鞋口贴合，脚底受力准确。",
        "人物姿态": "保持参考动作与裁切，换到同一场景的不同位置，保留自然支撑与重心，鞋款清晰。",
        "人鞋互动": "保留手指抓握或托举与鞋的接触点，手持和脚上出现的鞋都用目标款。",
        "单款陈列": "只展示一双目标鞋，左右成对，保持原摆法，用低台、鞋盒、书或小摆件点缀，不出现人物或脚。",
        "多色对比": "保留原图的陈列或试穿方式，同款不同颜色分开并列，主体完整，色差真实。",
        "细节特写": "微距展示指定部位，局部充满画面，禁止补画整个人物、虚构结构或文字排版。"
    }
    parts.append(rules[group])
    if group != "细节特写":
        parts.append("全套在同一个空间拍摄，统一环境、材质与自然光：" + plan["scene"])
    if group in ("全身穿搭", "人物姿态", "上脚角度", "人鞋互动") or "上脚" in plan["pose"]:
        parts.append("有人物入镜时保持同一成人模特及服装：" + (plan["outfit"] or "沿用参考穿搭"))
    parts.append("只输出单张照片，不做拼图。左右鞋镜像，保持接触阴影真实。")
    return "\n".join(parts), refs
