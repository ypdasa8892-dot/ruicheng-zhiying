"""母图配方、抽样、判片与专属模板交接。"""
import json
import random
import re
import secrets
import time
from collections import Counter
from dataclasses import dataclass
from comfyui_client import clean_reference

from app import database as db


FIELDS = ("shot_type", "angle", "pose_block", "outfit_block", "scene_block")
SHOTS = ("中景", "近景", "全身", "特写")
ANGLES = ("侧面45度", "正面", "纯侧面", "俯视")
SHOES = dict(zip(db.CATEGORIES, ("单带玛丽珍鞋", "乐福鞋", "贴踝短靴", "浅口单鞋")))


def view_angle(text):
    for pattern, label in (("俯", "俯视"), ("背|后方", "背面"), ("45|斜", "侧面45度"),
                           ("侧", "纯侧面"), ("正面|平视", "正面")):
        if re.search(pattern, text):
            return label
    return "侧面45度"


# 每条动作都明确承重点。脚位只做小幅变化，不能替代身体姿势本身。
POSES = {
    "坐": (
        "坐稳在樱桃木长凳上，臀部由凳面承托，屈膝向前伸腿",
        "侧坐于浅石灰岩低台阶边缘，臀部贴实阶面，双膝顺势转向一侧",
        "坐在奶油色矮凳中央，身体微微前倾，双膝轻松弯曲",
        "侧坐在四脚实木方凳上，臀部靠近椅边，双膝屈起朝同一侧",
        "坐入深棕皮革单人椅，背部轻贴椅背，双小腿斜向前方",
    ),
    "站": (
        "轻迈半步后自然站定，重心留在后腿，双肩放松",
        "微微错步站立，重心落在前腿，后膝放松",
        "侧身站立，近镜头一腿自然承重，另一膝微屈",
        "双脚分开与髋同宽站稳，身体轻转，手指自然搭在腰侧",
        "转身后停步，重心平稳落在左腿，右膝略弯",
    ),
    "倚": (
        "侧肩轻倚窗边墙面站立，双脚稳固承重，近侧膝微屈",
        "背部轻靠浅色墙面站稳，脚跟离墙半步，双膝放松",
        "一手轻扶实木栏杆，身体微向前倾，重心落在靠栏一腿",
        "侧髋轻靠稳固窗台边缘，外侧腿承重，肩颈松弛",
    ),
    "蹲": (
        "侧身屈髋浅蹲，一手扶稳低矮扶手，脚跟贴地，膝盖对准脚尖",
        "斜侧浅蹲，一手支撑在稳固台面，髋部向后，重心在两脚之间",
    ),
}
@dataclass(frozen=True)
class Style:
    style_id: str
    name: str
    categories: tuple[str, ...]
    scene_pool: tuple[str, ...]
    outfit_pool: tuple[str, ...]
    sock_options: tuple[str, ...]
    framing_rules: str
    shoe_shape: str = ""
    db_id: int | None = None


BARE = "裸踝，露出双侧脚踝"
SOCK = "干净白色细竖纹短袜，平整贴合脚踝，袜口低于小腿肚，鞋口与扣件完全外露"
STYLES = (
    Style("korean_wood", "韩系轻复古学院风", db.CATEGORIES[:3],
          ("蜂蜜色人字拼木地板，奶油白法式石膏线墙面，浅米木门框",
           "暖橡木地板与白色护墙板，窗边有简线条实木餐椅",
           "榉木拼花地板，奶白色百叶窗旁一角胡桃木书架"),
          ("深海军蓝高腰百褶短裙搭配象牙白修身短款针织衫",
           "浅蓝直筒牛仔裤利落卷边搭配黑白条纹短开衫",
           "巧克力色高腰A字短裙搭配奶白镶边粗花呢短外套",
           "深靛蓝牛仔短裙搭配樱桃红圆领细针织衫"),
          (BARE, SOCK), "明亮清新的韩系校刊构图，木纹引导视线"),
    Style("boutique", "法式轻熟买手店风", db.CATEGORIES,
          ("浅米石灰岩低台阶衔接浅橡木地板，后方中古实木扶手椅",
           "温润浅橡木地板，象牙色布艺休闲椅与拱形试衣间入口",
           "法国老公寓式精品店，黄铜收边的奶白木门与深浅相间拼木地板"),
          ("黑色垂感九分西裤搭配奶白真丝衬衫，肩搭深咖针织披肩",
           "焦糖色侧开叉直筒中裙搭配象牙白短款上衣",
           "深丹宁九分直筒裤搭配米白小方领针织衫",
           "象牙白九分烟管裤搭配黑色短西装"),
          (BARE,), "克制的法式时装编辑构图，空间层次自然"),
    Style("cafe_street", "城市街角咖啡馆画报风", db.CATEGORIES,
          ("街角咖啡馆外摆区，浅灰天然石板路面，深色金属户外椅与石材花槽",
           "城市街角浅米石阶，咖啡馆通透玻璃橱窗与窄黑钢框",
           "沿街咖啡店门廊，浅色花岗岩铺地，远处胡桃木户外椅与玻璃橱窗"),
          ("复古水洗蓝九分直筒牛仔裤搭配修身黑色短款针织上衣",
           "米白高腰短裙搭配深棕廓形西装与白色背心",
           "干净的深蓝直筒牛仔裤微卷边搭配奶白短外套",
           "黑色高腰短裙搭配浅蓝精纺衬衫与藏蓝西装"),
          (BARE, BARE, SOCK), "松弛的街拍瞬间，石板接缝形成斜向引导线"),
    Style("gallery", "现代极简艺术画廊风", db.CATEGORIES,
          ("建筑感暖白洞石宽台阶，米白微肌理几何墙面，侧后方胡桃木长凳",
           "当代艺术画廊，奶油色石灰岩地面与弧形白墙，墙上小幅抽象画",
           "浅米色大板石材地面，立体建筑门洞旁的深色雕塑台"),
          ("黑色剪裁利落的高腰九分西裤搭配白色不对称短上衣",
           "象牙白高腰A字短裙搭配微廓形直筒黑色西装内搭简洁白色针织衫",
           "深酒红短款合体上衣搭配奶白色九分阔腿西裤",
           "黑色侧开叉直筒中裙搭配奶油白立领短夹克"),
          (BARE,), "极简现代品牌画报，建筑线条与人物轮廓形成清晰对比"),
)

FRAMES = {
    "全身": "远距离平视，完整全身人像，从头到脚完整入画，头顶自然留白，人物占画幅约80%，脚下留出地面。"
          "清晰完整的脸和发型，目光看向镜头一侧，手臂自然放松，双臂可见，一手自然垂落握紧小包提手，另一手自然放松或微插兜，绝不无头裁切或僵直立正",
    "中景": "腿部中景，画面从腰部到脚下地面，利落裁切，展现下装剪裁与腿部线条",
    "近景": "低机位双鞋近景，画面上沿切在膝盖，只拍摄小腿与双脚，鞋占画面下半部，鞋头鞋跟完整",
    "特写": "穿在双脚上的女鞋大特写，双鞋占画幅宽度约85%，画面上沿切在小腿中段，只见两只鞋与脚踝，完整鞋头鞋跟四周留白",
}


SHAPES = dict(zip(db.CATEGORIES, ("圆头薄平底", "厚底圆头", "方头低跟", "尖头细跟")))
LASTS = {
    "圆头薄平底": "鞋头短圆饱满，前掌宽润，极薄柔软平底从前到后贴地，后跟与前掌等厚，无独立鞋跟",
    "方头低跟": "前端微方，后部独立矮跟支撑",
    "厚底圆头": "圆润宽鞋头，前后厚实一体底",
    "尖头细跟": "鞋头收尖，细长鞋跟垂直承重",
}
SOCKS = {"bare": (BARE,), "white_rib": (SOCK,), "mixed": (BARE, SOCK)}


def style_dict(row):
    item = dict(row)
    item["categories"] = json.loads(item.pop("categories_json"))
    return item


def list_styles(conn, category=None):
    items = [style_dict(r) for r in conn.execute("SELECT * FROM StyleTemplate ORDER BY id")]
    return [item for item in items if not category or category in item["categories"]]


def as_style(item):
    return Style(item["code"], item["name"], tuple(item["categories"]),
                 tuple(item["scenes_text"].splitlines()), tuple(item["outfits_text"].splitlines()),
                 SOCKS[item["sock_policy"]], item["framing_note"], item["shoe_shape"], item["id"])


def seed_styles(conn):
    for style in STYLES:
        policy = "mixed" if SOCK in style.sock_options else "bare"
        conn.execute("""INSERT INTO StyleTemplate(code,name,categories_json,outfits_text,scenes_text,
                     sock_policy,shoe_shape,framing_note,is_builtin,updated_at) VALUES(?,?,?,?,?,?,?,?,1,?)""",
                     (style.style_id, style.name, json.dumps(style.categories, ensure_ascii=False),
                      "\n".join(style.outfit_pool), "\n".join(style.scene_pool), policy,
                      "", style.framing_rules, db.now_iso()))


def get_style(conn, sid):
    row = conn.execute("SELECT * FROM StyleTemplate WHERE id=?", (sid,)).fetchone()
    if not row:
        raise db.Conflict("这套模板已不存在，请刷新列表")
    return style_dict(row)


def save_style(data, sid=None, *, duplicate=False):
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        item = get_style(conn, sid) if sid is not None else dict(sock_policy="bare", framing_note="",
                                                     shoe_shape="圆头薄平底", cover_image_url="")
        if duplicate:
            sid = None
            item["name"] = item["name"][:95] + " · 副本"
        item.update(data)
        cats = list(dict.fromkeys(item.get("categories", [])))
        if not cats or not set(cats).issubset(db.CATEGORIES):
            raise db.Conflict("请至少选择一种适用鞋型")
        if item["sock_policy"] not in SOCKS:
            raise db.Conflict("请选择袜子方式")
        for k in ("name", "outfits_text", "scenes_text", "shoe_shape", "framing_note"):
            item[k] = "\n".join(line.strip() for line in item.get(k, "").splitlines() if line.strip())
        if not all(item[k] for k in ("name", "outfits_text", "scenes_text")):
            raise db.Conflict("名称、穿搭和场景不能为空")
        item.update(categories_json=json.dumps(cats, ensure_ascii=False), updated_at=db.now_iso())
        keys = ("name","categories_json","outfits_text","scenes_text","sock_policy","shoe_shape",
                "framing_note","cover_image_url","updated_at")
        if sid is None:
            item["code"] = "custom_" + secrets.token_hex(8)
            cols = ("code", *keys)
            sid = conn.execute(f"INSERT INTO StyleTemplate({','.join(cols)}) VALUES(:{',:'.join(cols)})",
                               item).lastrowid
        else:
            setters = ",".join(k+"=:"+k for k in keys)
            conn.execute(f"UPDATE StyleTemplate SET {setters} WHERE id=:id", item)
        return get_style(conn, sid)


def delete_style(sid):
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        get_style(conn, sid)
        if conn.execute("SELECT count(*) FROM StyleTemplate").fetchone()[0] <= 1:
            raise db.Conflict("至少保留 1 套可用模板")
        conn.execute("DELETE FROM StyleTemplate WHERE id=?", (sid,))


def candidate_recipe(cid):
    with db.get_conn() as conn:
        row = conn.execute("""SELECT m.*,b.category,a.outfit_block,a.scene_block FROM MotherCandidate m
            JOIN MotherBatch b ON b.id=m.batch_id LEFT JOIN PromptAtom a ON a.id=m.atom_id WHERE m.id=?""",
            (cid,)).fetchone()
        if not row or row["status"] != "done" or not row["image_url"]:
            raise db.Conflict("请等待母图完成后再保存")
        recipe = json.loads(row["recipe_json"])
        return dict(name=recipe.get("name", "参考搭配") + f" · {cid}", categories=[row["category"]],
                    outfits_text=recipe.get("outfit") or row["outfit_block"] or "",
                    scenes_text=recipe.get("scene") or row["scene_block"] or "",
                    sock_policy=recipe.get("sock_policy", "bare"), framing_note=recipe.get("note", ""),
                    shoe_shape=recipe.get("shoe_shape", SHAPES[row["category"]]),
                    cover_image_url=row["image_url"])


def style_for(category, seed, style_id=None):
    with db.get_conn() as conn:
        choices = [as_style(s) for s in list_styles(conn, category)]
    if style_id is None and choices:
        return choices[seed % len(choices)]
    for style in choices:
        if style_id in (style.style_id, style.db_id):
            return style
    raise db.Conflict("请先为当前鞋型配置风格模板")


def pose_group(atom):
    text = atom["pose_block"]
    preferred = next((group for pattern, group in (
        ("坐", "坐"), ("蹲", "蹲"), ("倚|靠|扶", "倚"), ("站|立|迈|走", "站"),
        ("屈膝|弯曲", "坐")) if re.search(pattern, text)), "站")
    if preferred == "蹲" and atom["category"] in ("高跟/猫跟", "短靴"):
        preferred = "坐"
    return preferred


def choose_pose(atom, rng):
    preferred = pose_group(atom)
    # 相近姿态之间变化，避免把站姿参考直接改成坐姿。
    adjacent = {"站": "倚", "倚": "站", "蹲": "坐"}
    if preferred in adjacent and rng.random() < 0.25:
        preferred = adjacent[preferred]
    return rng.choice(POSES[preferred])


def derive(atom, seed, shot="", angle="", style_id=None, *, mode="auto_derive", style=None, ref_strategy="keep_ref", recipe=None):
    """按批次快照组合搭配，沿用参考图时仅从所选模板取鞋楦。"""
    if mode not in ("auto_derive", "from_refs"):
        raise ValueError("未知母图制作方式")
    rng = random.Random(seed)
    category = atom["category"]
    keep_ref = mode == "from_refs" and ref_strategy == "keep_ref"
    if mode == "from_refs" and not keep_ref and style is None and style_id is None:
        raise db.Conflict("请至少选择 1 套风格模板")
    if style is None:
        style = STYLES[1] if keep_ref and style_id is None else style_for(category, seed, style_id)
    shape = style.shoe_shape or SHAPES[category]
    shot = shot or next((s for s in SHOTS if s in atom["shot_type"]), "中景")
    angle = angle or view_angle(atom["angle"])
    if shot == "全身" and angle == "俯视":
        angle = "正面"
    # 套用模板时只提取动作结构，不把参考图的座椅、道具或随机相邻姿势带入新场景。
    apply_ref = mode == "from_refs" and not keep_ref
    if apply_ref:
        pose = {
            "坐": "稳坐在与场景协调的坐面上，臀部有支撑，双膝自然弯曲",
            "站": "自然错步站立，重心落在承重腿上，膝盖放松",
            "倚": "侧身轻倚稳固支撑面，双脚自然承重",
            "蹲": "侧身屈髋浅蹲，一手扶稳，双膝对准脚尖，脚跟贴地",
        }[pose_group(atom)]
    else:
        pose = choose_pose(atom, rng)
    foot = rng.choice(("左脚前移半个鞋长", "右脚稍向外展", "右脚前移三分之一鞋长", "左脚略向外转"))
    if shot == "全身" and ("站" in pose or (style.style_id == "gallery" and not keep_ref)):
        foot = "双脚间隔一掌宽，自然前后错步，双脚斜向镜头30至45度展示鞋侧，膝盖间有清晰空隙"
    framing = rng.choice(("主体略偏左", "主体略偏右", "居中留白", "沿缓和对角线构图"))
    scene = rng.choice(style.scene_pool)
    outfit = rng.choice(style.outfit_pool)
    sock = rng.choice(style.sock_options)
    if mode == "auto_derive" and style_id is None and recipe is None:
        # 连续序号轮换风格、穿搭、场景，避免相邻组合碰撞。随机种子仍会打散顺序。
        cycle = seed // sum(category in s.categories for s in STYLES)
        scene_index, outfit_index = divmod(cycle, len(style.outfit_pool))
        outfit = style.outfit_pool[outfit_index]
        scene = style.scene_pool[scene_index % len(style.scene_pool)]
    art = style.name + "，" + style.framing_rules
    if keep_ref:
        art = "时尚杂志实景摄影，保留原有服装配色与空间气质"
        outfit = clean_reference(atom["outfit_block"]) or "深蓝九分牛仔裤搭配白色短衫"
        scene = clean_reference(atom["scene_block"]) or "浅橡木地板与米白护墙板"
        original = clean_reference(atom["pose_block"])
        if original and not re.search("交叉|交叠|踮|悬空|抬脚|蹲|翘|重叠", original):
            pose = original + ("，坐面稳固承重" if "坐" in original else "，身体自然承重")
        sock = BARE
    if recipe is not None:
        recipe.update(name="沿用参考图" if keep_ref else style.name, outfit=outfit, scene=scene,
                      sock_policy="bare" if sock == BARE else "white_rib", shoe_shape=shape,
                      note="" if keep_ref else style.framing_rules)
    if category == "短靴":
        sock = ("白色细竖纹短袜贴合靴口，" if sock == SOCK else "") + "靴口上方露出小腿，裤脚高于靴筒"
    if shot in ("近景", "特写") and not keep_ref:
        # 画外上装与手部动作会把镜头拉远，近景只写可见的下装与脚位。
        garments = re.split(r"搭配|，|配以", outfit)
        lower = next((g for g in garments if re.search("裤|裙", g)), "")
        if lower and any(style.style_id == s.style_id and outfit in s.outfit_pool for s in STYLES):
            outfit = lower
            if recipe is not None:
                recipe["outfit"] = lower
        if apply_ref and "坐" not in pose:
            foot = "两脚间隔一掌宽，前掌和后跟接地"
        elif "坐" in pose:
            pose = "坐姿双膝自然弯曲，小腿斜向一侧"
        else:
            pose = "放松站稳，双脚自然轻微前后错步，双脚均匀承重，两只平底鞋的鞋底从前掌到后跟完全平贴地面"
            if shape != "圆头薄平底":
                pose = "放松站稳，双脚自然轻微前后错步，双脚均匀承重，左右脚的前掌与后跟都稳稳触地"
            foot = "两脚之间留出一掌宽的间隔，脚尖自然朝向镜头斜前方"
        scene = "后景虚化，" + scene
    if not keep_ref and style.style_id == "cafe_street":
        foot += "，双脚自然轻微前后错步" + ("，裤管自然垂褶" if "裤" in outfit else "")
    if not keep_ref and style.style_id == "korean_wood" and "坐" in pose:
        pose = pose.replace("与场景协调的坐面", "四脚实木方凳")
        pose = re.sub("樱桃木长凳|浅石灰岩低台阶边缘|奶油色矮凳|深棕皮革单人椅", "简线条实木餐椅", pose)
    profile = LASTS.get(shape, "保持所述鞋楦的真实轮廓和比例")
    return (f"{FRAMES[shot]}。竖版时尚女鞋品牌Lookbook，{art}，24岁东亚女模特，{angle}拍摄，{framing}。"
            f"{pose}，{foot}。穿{outfit}，{sock}，衣摆高于脚踝。{scene}。"
            f"双脚穿同款素色简约{SHOES[category]}，{shape}，{profile}，双鞋完整入画，前掌与鞋跟自然接地，双腿不交叠，"
            "双脚左右分开，脚踝轮廓、鞋口和扣件清晰无遮挡。低饱和背景远离鞋区，前景地面干净。"
            "清透明亮的漫射自然日光，均匀柔和平光，白平衡中性，仅鞋底自然轻柔接触阴影，"
            "无直射条纹光斑、浓重黄调、生硬黑影、白边、文字或水印。")


def weight(atom):
    good = atom["keep_count"] + atom["swap_pass_count"]
    bad = atom["reject_count"] + atom["swap_redo_count"]
    return (good + 1) / (good + bad + 2)


def sample(conn, category, count):
    rng = random.SystemRandom()
    pool = {}
    for row in conn.execute("SELECT * FROM PromptAtom WHERE category=?", (category,)):
        pool[row["source_image_path"]] = (row["id"], row["shot_type"], view_angle(row["angle"]), weight(row))
    dirs = [d for d in db.MOTHER_LIB_DIR.iterdir() if d.is_dir() and d.name in category]
    # 缺少该鞋型的原图时只借用其他库的姿势与构图，按目标品类重新派生。
    if not dirs and not pool:
        dirs = [db.MOTHER_LIB_DIR]
    for directory in dirs:
        for p in sorted(directory.rglob("*")):
            if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"} and p.is_file():
                shot = next((s for s in SHOTS if s in p.name), "中景")
                pool.setdefault(str(p.resolve()), (None, shot, view_angle(p.name), 0.18))
    if not pool:
        raise db.Conflict("还没有可用素材，请先上传参考图")
    used = Counter()
    shots, angles = list(SHOTS), list(ANGLES)
    rng.shuffle(shots)
    rng.shuffle(angles)
    for i in range(count):
        shot, angle = shots[i % 4], angles[(i + i // 4) % 4]
        if shot == "全身" and angle == "俯视":
            angle = "正面"
        min_used = min(used[p] for p in pool)
        options = [p for p in pool if used[p] == min_used]
        # 在大量未解析的素材之间给已验证配方保留抽取机会。
        proven = [p for p in options if pool[p][0] and pool[p][3] > 0.5]
        if proven and i % 2 == 0:
            options = proven
        weights = [pool[p][3] * (4 if shot == pool[p][1] else 1) * (3 if angle == pool[p][2] else 1)
                   for p in options]
        path = rng.choices(options, weights)[0]
        used[path] += 1
        yield path, pool[path][0], shot, angle


def create(category, sku_id, paths, count, provider=None, style_ids=None, ref_strategy="keep_ref"):
    if category not in db.CATEGORIES:
        raise db.Conflict("请选择鞋型")
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if sku_id is not None and not conn.execute("SELECT 1 FROM SkuRecord WHERE id=? AND category=?",
                                                  (sku_id, category)).fetchone():
            raise db.Conflict("该款号与鞋型不匹配")
        mode = "from_refs" if paths else "auto_derive"
        ids = list(dict.fromkeys(style_ids or []))
        if ref_strategy not in ("keep_ref", "apply_styles"):
            raise db.Conflict("请选择参考图使用方式")
        if mode == "from_refs" and ref_strategy == "apply_styles" and not ids:
            raise db.Conflict("请至少选择 1 套风格模板")
        available = {s["id"]: s for s in list_styles(conn, category)}
        if not set(ids).issubset(available):
            raise db.Conflict("所选模板已删除或不适用于当前鞋型")
        pool = [available[k] for k in ids] if ids else list(available.values())
        if mode == "from_refs" and ref_strategy == "keep_ref" and not ids:
            pool = []
        elif not pool:
            raise db.Conflict("请先为当前鞋型新建风格模板")
        if not ids:
            random.SystemRandom().shuffle(pool)
        bid = conn.execute("""INSERT INTO MotherBatch(category,sku_id,mode,created_at,provider,
                           style_ids_json,ref_strategy,styles_snapshot) VALUES(?,?,?,?,?,?,?,?)""",
                           (category, sku_id, mode, db.now_iso(), db.resolve_provider(conn, provider),
                            json.dumps(ids), ref_strategy, json.dumps(pool, ensure_ascii=False))).lastrowid
        sources = ((p, None, "", "") for p in paths) if paths else sample(conn, category, count)
        conn.executemany("""INSERT INTO MotherCandidate(batch_id,source_ref_path,atom_id,shot_hint,
                         angle_hint,seed,queued_at,style_template_id) VALUES(?,?,?,?,?,?,?,?)""",
                         ((bid, p, aid, shot, angle, secrets.randbits(48), time.time_ns(),
                           pool[i % len(pool)]["id"] if pool else None)
                          for i, (p, aid, shot, angle) in enumerate(sources)))
        return bid


PAUSED = "未执行 · "


def set_paused(bid, paused):
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        changed = conn.execute("""UPDATE MotherBatch SET is_paused=?
            WHERE id=? AND ref_strategy='visual' AND EXISTS (
              SELECT 1 FROM MotherCandidate WHERE batch_id=? AND status IN ('pending','processing')
            )""", (int(paused),bid,bid))
        if not changed.rowcount:
            raise db.Conflict("本批已结束或没有可暂停的任务")
    return {"is_paused":paused}


def retry_failed(bid, scope):
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        batch = conn.execute("SELECT * FROM MotherBatch WHERE id=?", (bid,)).fetchone()
        if not batch or batch["ref_strategy"] != "visual":
            raise db.Conflict("请先选择参考图批次")
        if batch["status"] not in ("failed", "done"):
            raise db.Conflict("本套正在处理中，请等待本次制作结束")
        for provider, version in json.loads(batch["vision_settings"])["versions"].items():
            row = conn.execute("SELECT * FROM ProviderConfig WHERE provider=?", (provider,)).fetchone()
            if not row or not db.available(row) or row["updated_at"] != version:
                raise db.Conflict("通道配置已变更，请按新设置另建批次")
        rows = conn.execute("""SELECT id FROM MotherCandidate WHERE batch_id=? AND status='failed'
                               AND template_id IS NULL ORDER BY id LIMIT ?""", (bid, 1 if scope == "one" else -1)).fetchall()
        if not rows:
            raise db.Conflict("本套没有可重试的图片")
        conn.executemany("""UPDATE MotherCandidate SET queued_at=?,status='pending',error_msg='',
                            decision='pending',prompt_used='',recipe_json='{}' WHERE id=?""",
                         [(time.time_ns(), row["id"]) for row in rows])
        conn.execute("UPDATE MotherBatch SET status='pending' WHERE id=?", (bid,))
        return len(rows)


def detail(bid):
    with db.get_conn() as conn:
        batch = conn.execute("SELECT * FROM MotherBatch WHERE id=?", (bid,)).fetchone()
        if not batch:
            return None
        rows = conn.execute("""SELECT m.id,m.status,m.error_msg,m.reference_meta,m.prompt_used,m.decision,m.image_url,m.template_id,m.atom_id,m.style_template_id,
            coalesce(nullif(m.shot_hint,''),a.shot_type,'') shot,
            coalesce(nullif(m.angle_hint,''),a.angle,'') angle FROM MotherCandidate m
            LEFT JOIN PromptAtom a ON a.id=m.atom_id WHERE m.batch_id=? ORDER BY m.id""", (bid,))
        info = dict(batch)
        info["settings"] = json.loads(info.pop("vision_settings"))
        info["settings"].pop("versions",None)
        styles = {s["id"]: s["name"] for s in json.loads(info.pop("styles_snapshot"))}
        info["style_ids"] = json.loads(info.pop("style_ids_json"))
        info["selected_styles"] = [{"id": i, "name": styles[i]} for i in info["style_ids"]]
        items = []
        for r in rows:
            name = styles.get(r["style_template_id"], "")
            if info["mode"] == "from_refs" and info["ref_strategy"] == "keep_ref":
                name = "沿用参考图" + (f" · {name}鞋楦" if name else "")
            data = dict(r, style_name=name)
            error = data["error_msg"] or ""
            data["paused"] = error.startswith(PAUSED)
            if "Failed to load model from file" in error and "QwenImagePromptOptimizer" in error:
                data["error_msg"] = "上次反推时，ComfyUI 未能加载视觉模型。"
            elif "execution_error" in error:
                data["error_msg"] = "ComfyUI 执行失败，请查看服务日志。"
            meta = json.loads(data.pop("reference_meta"))
            if meta:
                data.update(ref_url=meta["url"], style_name=meta["pose"], color=meta.get("color",""))
            items.append(data)
        return {**info, "items": items,
                "atom_count": conn.execute("SELECT count(*) FROM PromptAtom").fetchone()[0]}


def decide(cid, action):
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM MotherCandidate WHERE id=?", (cid,)).fetchone()
        if not row or row["template_id"]:
            raise db.Conflict("该图不存在或已送入换鞋")
        redo = action == "redo"
        if row["status"] != "done" and not (redo and row["status"] == "failed"):
            raise db.Conflict("请等待制作完成")
        old = row["decision"]
        new = "pending" if redo else action
        conn.execute("""UPDATE PromptAtom SET keep_count=keep_count+?, reject_count=reject_count+?
                        WHERE id=?""", (int(new == "kept") - int(old == "kept"),
                                        int(new == "rejected") - int(old == "rejected"), row["atom_id"]))
        conn.execute("UPDATE MotherCandidate SET decision=? WHERE id=?", (new, cid))
        if redo:
            conn.execute("""UPDATE MotherCandidate SET seed=?,queued_at=?,status='pending',image_url='',
                            prompt_used='',recipe_json='{}',error_msg='' WHERE id=?""", (secrets.randbits(48), time.time_ns(), cid))
            conn.execute("UPDATE MotherBatch SET status='pending' WHERE id=?", (row["batch_id"],))
        return row["batch_id"]


def transfer(bid, sku_id):
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        bind(conn, bid, sku_id, False)
    return f"/generate/{sku_id}?mother={bid}"


def bind(conn, bid, sku_id, include_all):
    batch = conn.execute("SELECT * FROM MotherBatch WHERE id=?", (bid,)).fetchone()
    if not batch or (batch["sku_id"] and sku_id != batch["sku_id"]):
        raise db.Conflict("本套已绑定其他款号或不存在")
    sku = conn.execute("SELECT * FROM SkuRecord WHERE id=?", (sku_id,)).fetchone()
    if not sku or sku["category"] != batch["category"] or not any(sku[k] for k in db.VALID_SLOT_FIELDS):
        raise db.Conflict("请先选择同鞋型且已上传白底图的款号")
    if batch["ref_strategy"] == "visual" and batch["status"] != "done":
        raise db.Conflict("请等本批母图全部处理结束后再换鞋")
    if include_all:
        conn.execute("""UPDATE MotherCandidate SET decision='kept'
            WHERE batch_id=? AND status='done' AND decision='pending'""",(bid,))
    rows = conn.execute("""SELECT m.*,a.angle FROM MotherCandidate m LEFT JOIN PromptAtom a ON a.id=m.atom_id
        WHERE batch_id=? AND m.decision='kept' AND m.status='done' ORDER BY m.id""", (bid,)).fetchall()
    if not rows:
        raise db.Conflict("请先保留可用母图")
    conn.execute("UPDATE MotherBatch SET sku_id=? WHERE id=?", (sku_id, bid))
    for row in rows:
        if row["template_id"]:
            continue
        tid = conn.execute("""INSERT INTO Template(category,angle_required,base_image_url,prompt_preset)
            VALUES(?,?,?,?)""", (batch["category"], row["angle_hint"] or view_angle(row["angle"]),
                                 row["image_url"], "仅替换双脚鞋款，保留人物和环境")).lastrowid
        conn.execute("UPDATE MotherCandidate SET template_id=? WHERE id=?", (tid, row["id"]))
