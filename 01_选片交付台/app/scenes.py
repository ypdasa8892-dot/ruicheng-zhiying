"""场景根目录的一层文件夹即一个套系，子目录只提供同套的不同版本。"""
import csv
import hashlib
from urllib.parse import quote

from . import database as db

ROOT = db.PROJECT_ROOT.parent / "场景模板"
if not ROOT.exists():
    ROOT = db.PROJECT_ROOT.parent / "示例模板"
INDEX = ROOT / "套系索引.csv"
GROUPS = {"全身穿搭": 2, "上脚角度": 6, "人物姿态": 4, "人鞋互动": 2,
          "单款陈列": 4, "多色对比": 2, "细节特写": 2, "套内参考": 20}
EXT = {".jpg",".jpeg",".webp",".png",".bmp"}


def uid(text):
    return hashlib.sha256(text.encode("utf8")).hexdigest()[:20]


def catalog(conn):
    rows = {}
    if INDEX.exists():
        with INDEX.open(encoding="utf-8-sig",newline="") as src:
            rows = {r["相对路径"]:r for r in csv.DictReader(src)}
    hidden = {r[0] for r in conn.execute("SELECT key FROM ReferenceHidden")}
    inner = ROOT / "场景模板"
    folders = [p for parent in (ROOT,inner) if parent.is_dir()
               for p in parent.iterdir() if p.is_dir() and p != inner and not p.name.startswith(".")]
    for folder in sorted(folders):
        if not folder.resolve().is_relative_to(ROOT.resolve()):
            continue
        scene_id = uid(folder.relative_to(ROOT).as_posix())
        compositions, boards = {}, []
        info = {}
        count = 0
        for file in sorted(folder.rglob("*")):
            if file.suffix.lower() not in EXT or not file.is_file() or not file.resolve().is_relative_to(folder.resolve()):
                continue
            count += 1
            path = file.relative_to(ROOT).as_posix()
            meta = rows.get(file.relative_to(folder.parent).as_posix(),{}) if folder.parent == inner else {}
            if meta:
                info = meta
            url = "/scene-assets/" + quote(path)
            group = meta.get("用途","套内参考")
            if group=="白底商品" or meta.get("完全重复")=="是":
                continue
            variant = dict(url=url, role=meta.get("版本","原图"),size=meta.get("尺寸",""),name=file.name)
            key = "s"+uid(scene_id+"/"+meta.get("对应构图",path))
            if group=="详情版式":
                if meta["序号"]==meta["对应构图"]:
                    boards.append(variant)
                continue
            if group not in GROUPS:
                continue
            position = int(meta.get("对应构图",count))
            versions = compositions.setdefault(key,dict(key=key, set_id=scene_id, group=group,
                angle=meta.get("角度","侧面45度"), pose=group+" "+str(position).zfill(2),
                scene=meta.get("场景",folder.name), outfit=meta.get("穿搭",""),order=position,
                hidden=key in hidden, cover=0, variants=[]))
            if meta.get("序号")==meta.get("对应构图"):
                versions["cover"] = int(meta.get("封面顺序",0))
                versions["variants"].insert(0,variant)
            else:
                versions["variants"].append(variant)
        if not compositions:
            continue
        items = sorted(compositions.values(),key=lambda x:x["order"])
        for item in items:
            item["url"] = item["variants"][0]["url"]
        visible = [r for r in items if not r["hidden"]]
        covers = sorted(visible,key=lambda x:x["cover"] or 100)
        groups = {k:min(n,sum(t["group"]==k for t in visible)) for k,n in GROUPS.items()
                  if any(t["group"]==k for t in visible)}
        title = (info["品牌"]+" · "+info["款号"]) if info else folder.name
        yield dict(id=scene_id, title=title, kind=info.get("鞋型","新增套系"),
                   scene=info.get("场景",folder.name), total=count, count=len(visible),
                   covers=[t["url"] for t in covers[:3]], groups=groups, boards=boards, items=items)


def get(conn, scene_id):
    for entry in catalog(conn):
        if entry["id"]==scene_id:
            return entry
    raise db.Conflict("该场景模板已变更，请重新选择套系")


def validate(items, requested=None):
    ids = {t.get("set_id") or t.get("meta",{}).get("set_id","") for t in items}
    if len(ids)>1 or (requested and ids!={requested}):
        raise db.Conflict("每批只可使用同一套场景模板，不能混用其他套系或上传图")
    return next(iter(ids),"")
