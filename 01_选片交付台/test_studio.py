"""隔离的 SQLite + Uvicorn 回归测试。仅替代显卡推理，手动推进每次认领。"""
import asyncio
import base64
import csv
from unittest.mock import patch
import io
import json
import os
import re
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

import uvicorn
from PIL import Image

sandbox = tempfile.TemporaryDirectory()
os.environ["STUDIO_DATA_DIR"] = sandbox.name
from app import database as db, mother, scenes


def create_test_scenes(root):
    """用临时图覆盖跨套、同构图多版本和缺少全身图，不依赖实际商品库。"""
    scenes.ROOT = root
    scenes.INDEX = root / "套系索引.csv"
    root.mkdir()
    with scenes.INDEX.open("w", encoding="utf8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["相对路径", "品牌", "款号", "用途", "序号", "对应构图", "封面顺序"])
        for name, groups in [("A", ["单款陈列"]), ("B", ["全身穿搭", "全身穿搭"]),
                             ("C", [g for g in scenes.GROUPS if g != "套内参考"])]:
            folder = root / "场景模板" / name
            folder.mkdir(parents=True)
            for n, group in enumerate(groups, 1):
                Image.new("RGB", (32, 32), (n * 10, 64, 128)).save(folder / f"{n}.jpg")
                writer.writerow([f"{name}/{n}.jpg", "测试", name, group, n, 1 if name=="B" else n, n])


create_test_scenes(Path(sandbox.name) / "scenes")
from app import main
from app.worker import AsyncBatchWorker
from app.engines import Engine
from comfyui_client import ComfyUIClient, _encode_multipart

CAT = db.CATEGORIES[0]
ROOT = Path(sandbox.name)
assert db.DATA_DIR == ROOT.resolve()


class LocalFixture:
    calls = 0

    async def reverse_prompt_from_image(self, path, category):
        self.calls += 1
        return ComfyUIClient._describe("近景，略微俯视，双脚并拢，穿着长裙，强烈阳光", category)

    async def generate_mother_image(self, text, seed, out):
        out.mkdir(parents=True, exist_ok=True)
        file = out / f"{seed}.png"
        Image.new("RGB", (32, 48), "gray").save(file)
        return file

    async def swap_shoes(self, **kw):
        self.last_refs = kw["shoe_image_paths"]
        self.last_negative = kw.get("negative_prompt", "")
        assert kw["model_image_path"] is None and kw["shoe_image_paths"]
        return await self.generate_mother_image("", kw["seed"], kw["out_dir"])

    async def upscale_image_seedvr2(self, path, out):
        out.mkdir(parents=True, exist_ok=True)
        f = out / path.name
        Image.new("RGB", (64, 96), "blue").save(f)
        return f


class Studio(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        db.MOTHER_LIB_DIR = ROOT / "library"
        db.MOTHER_LIB_DIR.mkdir()
        cls.worker = AsyncBatchWorker(concurrency=8)
        cls.worker._comfy = LocalFixture()
        cls.server = uvicorn.Server(uvicorn.Config(main.app, host="127.0.0.1", port=0,
                                      lifespan="off", log_level="error"))
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()
        for _ in range(100):
            if cls.server.started:
                break
            time.sleep(.05)
        cls.url = "http://127.0.0.1:" + str(cls.server.servers[0].sockets[0].getsockname()[1])

    @classmethod
    def tearDownClass(cls):
        cls.server.should_exit = True
        cls.thread.join(5)
        sandbox.cleanup()

    def setUp(self):
        db.DB_PATH = ROOT / (self._testMethodName + ".db")
        db.init_db()
        self.worker._comfy = LocalFixture()
        self.shoe = db.UPLOAD_DIR / "shoe.png"
        Image.new("RGB", (16,16), "brown").save(self.shoe)
        self.sku = db.create_sku_record("sample", CAT, slots={"image_front":"/uploads/shoe.png"})["id"]

    def request(self, path, data=None, method=None, file=None, status=200):
        content = "application/json"
        if file:
            body, content = _encode_multipart(data, file, "ref.png", "image/png", self.shoe.read_bytes())
        else:
            body = json.dumps(data).encode() if data is not None else None
        req = urllib.request.Request(self.url + path, body, {"Content-Type":content}, method=method)
        try:
            response = urllib.request.urlopen(req, timeout=5)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            result = response.read()
            self.assertEqual(response.status, status, result[:200])
            return json.loads(result) if "json" in response.headers["Content-Type"] else result

    def run_one(self, kind):
        job = self.worker.claim()
        self.assertEqual(job["kind"], kind)
        asyncio.run(self.worker.process(job))
        return job

    def ref(self):
        bid = self.request("/api/mother/batches", {"mode":"from_refs","category":CAT}, file="files")["id"]
        self.run_one("mother")
        return bid, self.request(f"/api/mother/batches/{bid}")["items"][0]["id"]

    def atom(self):
        with db.get_conn() as c:
            return dict(c.execute("SELECT * FROM PromptAtom").fetchone())

    def test_upgrade_preserves_legacy(self):
        with db.get_conn() as c:
            c.execute("INSERT INTO TaskBatch(sku_id,created_at) VALUES(?,?)", (self.sku,db.now_iso()))
            c.execute("INSERT INTO GeneratedImage(batch_id,template_id,image_url) VALUES(1,1,'old')")
            c.execute("ALTER TABLE TaskBatch DROP COLUMN error_msg")
            c.executescript("DROP TABLE MotherCandidate;DROP TABLE MotherBatch;DROP TABLE PromptAtom;DROP INDEX idx_hd;")
            for name in ("hd_status","hd_image_url","orig_image_url","hd_error","queued_at","hd_queued_at"):
                c.execute("ALTER TABLE GeneratedImage DROP COLUMN " + name)
        db.init_db()
        db.init_db()
        batch = db.get_batch_with_images(1)
        self.assertEqual(batch["error_msg"], "")
        self.assertEqual(batch["sku"]["sku_code"],"sample")
        self.assertEqual(batch["images"][0]["image_url"],"old")
        self.assertEqual(batch["images"][0]["hd_status"],"none")
        self.assertEqual(len(db.list_templates_by_category(CAT)),22)

    def test_style_library(self):
        db.init_db()
        items = self.request("/api/styles")["items"]
        self.assertEqual([s["code"] for s in items],["korean_wood","boutique","cafe_street","gallery"])
        self.assertTrue(all(s["is_builtin"] for s in items))
        self.assertIn("微廓形直筒黑色西装",items[3]["outfits_text"])
        self.assertNotRegex(str(items),"曲木椅|藤编椅|双扣收腰")
        self.request("/api/styles",dict(name="未填写"),status=409)
        s = self.request("/api/styles",dict(name="晴窗",categories=[CAT],outfits_text="蓝裙\n \n红裙",
                                          scenes_text="窗台",shoe_shape=""))["item"]
        self.assertEqual(s["outfits_text"],"蓝裙\n红裙")
        url = "/api/styles/" + str(s["id"])
        s = self.request(url,dict(name="晴窗新款",sock_policy="mixed"),"PUT")["item"]
        copy = self.request(url+"/duplicate",method="POST")["item"]
        self.assertNotEqual(s["code"],copy["code"])
        self.assertEqual(copy["sock_policy"],"mixed")
        self.assertFalse(copy["is_builtin"])
        db.init_db()
        def filtered(cat):
            return self.request("/api/styles?"+urllib.parse.urlencode(dict(category=cat)))["items"]
        self.assertIn(s,filtered(CAT))
        self.assertNotIn(s,filtered(db.CATEGORIES[-1]))
        for item in items + [copy]:
            self.request("/api/styles/"+str(item["id"]),method="DELETE")
        self.assertIn("至少保留",self.request(url,method="DELETE",status=409)["detail"])
        db.init_db()
        self.assertEqual(self.request("/api/styles")["items"],[s])

    def new_style(self, name):
        return self.request("/api/styles",dict(name=name,categories=[CAT],outfits_text=name+"蓝呢短裙",
                            scenes_text=name+"拱窗茶室",shoe_shape="方头低跟",sock_policy="white_rib",
                            framing_note="左侧留出空间"))["item"]["id"]

    def auto_batch(self, ids, count):
        data = urllib.parse.urlencode(dict(category=CAT,mode="auto_derive",style_ids=ids,count=count),doseq=True)
        with urllib.request.urlopen(self.url+"/api/mother/batches",data.encode(),timeout=5) as response:
            return json.load(response)["id"]

    def test_selected_styles_in_queue(self):
        self.ref()
        a,b = self.new_style("月白"),self.new_style("海盐")
        bid = self.auto_batch([a,b],4)
        self.request(f"/api/styles/{a}",dict(outfits_text="替换搭配",shoe_shape="尖头细跟"),"PUT")
        self.request(f"/api/styles/{b}",method="DELETE")
        for name in ["月白","海盐"]*2:
            prompt = self.run_one("mother")["prompt_used"]
            for word in [name+"蓝呢短裙",name+"拱窗茶室","方头低跟",mother.SOCK,"左侧留出空间"]:
                self.assertIn(word,prompt)
            self.assertNotRegex(prompt,"替换搭配|尖头细跟")
        data = self.request(f"/api/mother/batches/{bid}")
        self.assertEqual(data["style_ids"],[a,b])
        self.assertEqual([s["name"] for s in data["selected_styles"]],["月白","海盐"])
        self.assertEqual([s["style_template_id"] for s in data["items"]],[a,b]*2)
        self.assertEqual([s["style_name"] for s in data["items"]],["月白","海盐"]*2)
        self.assertTrue(all(s["status"]=="done" for s in data["items"]))

    def test_reference_strategy_save_and_reuse(self):
        raw = "景别：中景；视角：侧面45度；姿势：坐在红木椅上；服装：酒红色针织衫；场景：巴黎书店，强烈阳光。"
        async def reverse(*args):
            return ComfyUIClient._describe(raw,CAT)
        self.worker._comfy.reverse_prompt_from_image = reverse
        sid = self.new_style("初春")
        url = "/api/mother/batches"
        body = dict(category=CAT,mode="from_refs",ref_strategy="apply_styles")
        self.assertEqual(self.request(url,body,file="files",status=400)["detail"],"请至少选择 1 套风格模板")
        for strategy in ("keep_ref","apply_styles"):
            body.update(style_ids=str(sid),ref_strategy=strategy)
            bid = self.request(url,body,file="files")["id"]
            job = self.run_one("mother")
            prompt = job["prompt_used"]
            self.assertIn("方头低跟",prompt)
            self.assertIn("侧面45度",prompt)
            self.assertIn("坐",prompt)
            self.assertNotIn("强烈阳光",prompt)
            if strategy == "keep_ref":
                self.assertIn("酒红色针织衫",prompt)
                self.assertIn("巴黎书店",prompt)
                self.assertNotRegex(prompt,"茶室|蓝呢短裙|竖纹短袜")
            else:
                self.assertNotRegex(prompt,"巴黎书店|酒红色针织衫|红木椅")
                self.assertIn("初春蓝呢短裙",prompt)
                self.assertIn("初春拱窗茶室",prompt)
        item = self.request(f"{url}/{bid}")["items"][0]
        path = f"/api/mother/candidates/{item['id']}/save-style"
        self.assertEqual(self.request(path)["item"]["cover_image_url"],item["image_url"])
        self.request(path,dict(image_url="/obsolete"),status=409)
        saved = self.request(path,dict(name="春日",shoe_shape="厚底圆头"))["item"]
        self.assertEqual(saved["cover_image_url"],item["image_url"])
        self.assertTrue(self.request(saved["cover_image_url"]))
        self.assertEqual(saved["outfits_text"],"初春蓝呢短裙")
        self.auto_batch([saved["id"]],1)
        prompt = self.run_one("mother")["prompt_used"]
        for word in ("春日","厚底圆头","初春蓝呢短裙","初春拱窗茶室",mother.SOCK):
            self.assertIn(word,prompt)

    def test_style_legacy_migration(self):
        bid,cid = self.ref()
        with db.get_conn() as conn:
            conn.execute("DROP TABLE StyleTemplate")
            for table, cols in (("MotherBatch",("style_ids_json","ref_strategy","styles_snapshot")),
                                ("MotherCandidate",("style_template_id","recipe_json"))):
                for col in cols:
                    conn.execute(f"ALTER TABLE {table} DROP COLUMN {col}")
        db.init_db()
        db.init_db()
        detail = self.request(f"/api/mother/batches/{bid}")
        self.assertEqual(detail["style_ids"],[])
        self.assertEqual(detail["ref_strategy"],"keep_ref")
        self.assertEqual(detail["items"][0]["id"],cid)
        self.assertIsNone(detail["items"][0]["style_template_id"])
        self.assertEqual(detail["items"][0]["status"],"done")
        self.assertEqual(len(self.request("/api/styles")["items"]),4)

    def test_apply_pose_and_edited_builtin(self):
        self.request("/api/styles/2",dict(outfits_text="松石绿短裙搭配白衬衫",shoe_shape=""),"PUT")
        for pose in ("轻倚","浅蹲","站立","坐姿"):
            atom = dict(category=CAT,shot_type="近景",angle="纯侧面",pose_block=pose+"在红砖墙旁")
            text = mother.derive(atom,5,style_id="boutique",mode="from_refs",ref_strategy="apply_styles")
            self.assertIn(pose,text)
            self.assertIn("松石绿短裙搭配白衬衫",text)
            self.assertIn("圆头薄平底",text)
            self.assertNotIn("红砖墙",text)

    def test_interface_copy(self):
        root = Path(__file__).parent / "app"
        for file in [*root.glob("templates/*.html"), *root.glob("static/js/*.js")]:
            # 排除传输协议和浏览器序列化调用，保留界面文字。
            text = re.sub(r'application/json|\.json\(\)|JSON\.(stringify|parse)', '', file.read_text("utf8"))
            self.assertNotRegex(text,r'(?i)(?<![a-z_])(prompt|seed|cfg|lora|token|atom|style id|json|seedvr2)(?![a-z_])|种子',file.name)
        page = self.request("/mother-studio").decode()
        for label in ("参考图库","视觉 Agent","逐张反推","白底图换鞋"):
            self.assertIn(label,page)

    def test_25_distinct_derivations(self):
        # 固定同一张坐姿参考、同一景别与机位，单纯鞋尖变化不计入姿势数。
        atom = ComfyUIClient._describe("中景，双腿屈膝坐在长凳上，浅色长裙，远处木柜", CAT)
        prompts = [mother.derive(atom, n, "中景", "正面") for n in range(25)]
        poses = {pose for group in mother.POSES.values() for pose in group
                 if any(pose in p for p in prompts)}
        props = {scene for style in mother.STYLES for scene in style.scene_pool
                 if any(scene in p for p in prompts)}
        styles = {style.name for style in mother.STYLES if any(style.name in p for p in prompts)}
        self.assertEqual(len(styles), 4)
        outfits = {p.split("。穿")[1].split("，")[0] for p in prompts}
        self.assertEqual(len(set(prompts)), 25)
        self.assertGreaterEqual(len(poses), 4)
        self.assertGreaterEqual(len(props), 5)
        self.assertGreaterEqual(len(outfits), 5)
        for p in prompts:
            self.assertTrue(all(key in p for key in ("双腿不交叠", "脚踝", "鞋口", "均匀柔和平光", "远离鞋区")))

            self.assertNotRegex(p, "素陶花瓶|亚麻及膝褶裙|一位成年女性|浅灰针织开衫|灰微水泥|托特包")
            self.assertTrue(mother.BARE in p or mother.SOCK in p)

        print(f"25 distinct / {len(styles)} styles / {len(poses)} poses / {len(props)} props / {len(outfits)} outfits")

    def test_reference_style_and_worker(self):
        raw = ("景别：中景；视角：侧面45度；姿势：侧坐在红木椅上；"
               "服装：短款酒红色针织衫、米白百褶短裙和黑色皮鞋；"
               "场景：法式咖啡馆，奶油色墙面，拱形落地窗，强烈阳光，白边，水印。")
        atom = ComfyUIClient._describe(raw, CAT)
        async def reverse(*args):
            return atom
        self.worker._comfy.reverse_prompt_from_image = reverse
        _, cid = self.ref()
        with db.get_conn() as c:
            actual = c.execute("SELECT prompt_used FROM MotherCandidate WHERE id=?", (cid,)).fetchone()[0]
        for prompt in (actual, mother.derive(atom, 87, mode="from_refs")):
            for word in ("酒红色针织衫","米白百褶短裙","法式咖啡馆","拱形落地窗","红木椅"):
                self.assertIn(word, prompt)
            self.assertNotRegex(prompt, "黑色皮鞋|强烈阳光|素陶花瓶")
        self.assertNotIn("酒红色针织衫", mother.derive(atom, 87))
        near = ComfyUIClient._describe("近景，服装：墨绿丝绒马甲和米白烟管裤；场景：阳光下的巴黎书店，带有水印", CAT)
        prompt = mother.derive(near, 2, mode="from_refs")
        self.assertIn("墨绿丝绒马甲", prompt)
        self.assertIn("巴黎书店", prompt)
        self.assertNotIn("阳光下", prompt)

    def test_style_choice_and_framing(self):
        atom = ComfyUIClient._describe("全身，正面，站立", CAT)
        for style in mother.STYLES:
            prompt = mother.derive(atom, 87, style_id=style.style_id)
            self.assertIn(style.name, prompt)
            self.assertTrue(any(scene in prompt for scene in style.scene_pool))
            self.assertTrue(any(outfit in prompt for outfit in style.outfit_pool))
            for rule in ("从头到脚完整入画", "头顶自然留白", "手臂自然放松", "80%"):
                self.assertIn(rule, prompt)
        with self.assertRaises(ValueError):
            mother.derive(atom, 1, style_id="unknown")

    def test_pose_mapping_and_safe_support(self):
        atom = ComfyUIClient._describe("中景，轻倚墙面，远处有绿植", CAT)
        self.assertIn("倚", atom["pose_block"])
        for text, group in (("台阶坐姿", "坐"), ("墙边轻倚", "倚"), ("侧蹲", "蹲"), ("错步站立", "站")):
            examples = [mother.derive(dict(atom, pose_block=text), i) for i in range(25)]
            mapped = sum(any(p in t for p in mother.POSES[group]) for t in examples)
            self.assertGreater(mapped, len(examples) // 2)
        for category in ("高跟/猫跟", "短靴"):
            for i in range(25):
                self.assertNotIn("浅蹲", mother.derive(dict(atom, pose_block="侧蹲", category=category), i))

    def test_shot_plan_persists_through_queue(self):
        from app import shot_library
        color = db.UPLOAD_DIR / "20261213" / "0123456789_blue.jpg"
        color.parent.mkdir(exist_ok=True)
        color.write_bytes(self.shoe.read_bytes())
        refs = [dict(key=str(i), group=g, angle="正面", pose="动作"+str(i),
                     scene="布景"+str(i), outfit="穿搭"+str(i), url="/uploads/shoe.png")
                for i,g in enumerate(shot_library.GROUPS)]
        body = dict(sku_id=self.sku, shot_keys=[r["key"] for r in refs])
        with patch.object(shot_library,"library",return_value=refs):
            self.request("/api/shot-batches",body,status=400)
            body["color_url"] = "/uploads/20261213/" + color.name
            self.request("/api/shot-batches",dict(body,shot_keys=["0","0"]),status=400)
            self.request("/api/shot-batches",dict(body,shot_keys=["missing"]),status=400)
            batch = self.request("/api/shot-batches",body)["batch"]
        self.assertEqual([t["shot_group"] for t in batch["images"]],list(shot_library.GROUPS))
        for name in shot_library.GROUPS:
            job = self.run_one("swap")
            self.assertEqual(job["shot_group"],name)
            self.assertIn("断袜",self.worker._comfy.last_negative)
            self.assertIn(name,job["prompt_used"])
            self.assertEqual(json.loads(job["shot_plan"])["scene"],"布景0")
            paths = self.worker._comfy.last_refs
            if name == "多色对比":
                self.assertEqual(paths[1],color)
            else:
                self.assertNotIn(color,paths)
            if name == "单款陈列":
                self.assertIn("不出现人物或脚",job["prompt_used"])
            if name in ("单款陈列","细节特写"):
                self.assertNotIn("袜面",job["prompt_used"])
            else:
                self.assertIn("伸入新鞋内",job["prompt_used"])
        self.assertEqual(db.get_batch_with_images(batch["id"])["status"],"done")

    def test_detail_is_second_reference(self):
        slots = {}
        for field, _ in db.ANGLE_SLOTS:
            (db.UPLOAD_DIR / (field + ".png")).write_bytes(self.shoe.read_bytes())
            slots[field] = "/uploads/" + field + ".png"
        db.update_sku_record(self.sku, slots)
        directory = db.UPLOAD_DIR / "mothers"
        directory.mkdir(exist_ok=True)
        (directory / "base.png").write_bytes(self.shoe.read_bytes())
        job = dict(sku_id=self.sku, base_image_url="/uploads/mothers/base.png",
                   seed=100, id=10, batch_id=1, mask_image_url="")
        for field, angle in db.ANGLE_SLOTS:
            job["angle_required"] = angle
            asyncio.run(self.worker.swap(job))
            for word in ("伸入新鞋内","<image2>","<image3>","重塑鞋楦轮廓","旧鞋跟","鞋底厚度与跟型","扣框","扣针","斜出带尾","外侧镜像","装饰点阵","清透平光"):
                self.assertIn(word,job["prompt_used"])
            primary = "image_angle45" if field == "image_detail" else field
            self.assertEqual([p.stem for p in self.worker._comfy.last_refs], [primary, "image_detail"])
        db.update_sku_record(self.sku, {"image_front": ""})
        job["angle_required"] = "正面"
        asyncio.run(self.worker.swap(job))
        self.assertEqual([p.stem for p in self.worker._comfy.last_refs], ["image_angle45", "image_detail"])

    def test_derivation_and_cache(self):
        self.ref()
        self.ref()
        self.assertEqual(self.worker._comfy.calls,1)
        atom = self.atom()
        self.assertIn("浅橡木地板",atom["scene_block"])
        self.assertEqual(mother.derive(atom,123), mother.derive(atom,123))
        prompts = {mother.derive(atom,n) for n in range(30)}
        self.assertGreater(len(prompts),25)
        self.assertTrue(all("平光" in t and "脚踝" in t and "强烈阳光" not in t for t in prompts))
        self.assertGreater(mother.weight(dict(atom,keep_count=3)),mother.weight(dict(atom,reject_count=3)))
        self.request("/api/mother/batches", {"mode":"auto_derive","category":CAT,"count":"30"},
                           method="POST",status=422)  # 此接口只接收表单
        form = urllib.parse.urlencode({"mode":"auto_derive","category":CAT,"count":"30"}).encode()
        with urllib.request.urlopen(self.url + "/api/mother/batches", form) as response:
            bid = json.load(response)["id"]
        rows = self.request(f"/api/mother/batches/{bid}")["items"]
        self.assertEqual(len(rows),30)
        self.assertEqual(len({r["angle"] for r in rows}),4)
        self.assertEqual(len({r["shot"] for r in rows}),4)
        self.assertEqual(self.run_one("mother")["id"], rows[0]["id"])
        self.assertEqual(self.worker._comfy.calls,1)
        self.assertEqual(self.worker.concurrency,1)

    def test_review_swap_hd_and_delivery(self):
        bid, cid = self.ref()
        self.assertEqual(self.request("/api/mother/batches")["atom_count"],1)
        route = f"/api/mother/candidates/{cid}"
        for action in ["kept","kept","rejected","redo"]:
            self.request(route,{"action":action})
        self.assertEqual(self.atom()["keep_count"],0)
        self.assertEqual(self.atom()["reject_count"],0)
        self.run_one("mother")
        self.request(route,{"action":"kept"})
        self.assertEqual(self.atom()["keep_count"],1)
        transfer = f"/api/mother/batches/{bid}/transfer?sku_id={self.sku}"
        self.assertEqual(self.request(transfer,{})["url"],f"/generate/{self.sku}?mother={bid}")
        self.request(transfer,{})
        self.request(route,{"action":"redo"},status=409)
        query = urllib.parse.urlencode(dict(mother_id=bid,sku_id=self.sku,category=CAT))
        templates = self.request("/api/templates?"+query)["items"]
        self.assertEqual(len(templates),1)
        tid = templates[0]["id"]
        other = db.create_sku_record("other",CAT)["id"]
        self.request("/api/batches",dict(sku_id=other,template_ids=[tid]),status=400)
        result = self.request("/api/batches",dict(sku_id=self.sku,template_ids=[tid,tid]))["batch"]
        batch = "/api/batches/" + str(result["id"])
        self.run_one("swap")
        self.run_one("swap")
        gid = result["images"][0]["id"]
        path = "/api/generated-images/" + str(gid)
        for selected in (True,True,False,True):
            self.request(path+"/select",{"is_selected":selected},"PATCH")
        self.assertEqual(self.atom()["swap_pass_count"],1)
        self.assertEqual(self.request(batch+"/hd",{})["queued"],1)
        self.assertEqual(self.request(batch+"/hd",{})["queued"],0)
        self.worker.claim()
        self.worker._recover_interrupted_jobs()
        self.run_one("hd")
        one,two = self.request(batch)["batch"]["images"]
        self.assertEqual(two["hd_status"],"none")
        self.assertTrue(self.request(one["orig_image_url"]))
        with zipfile.ZipFile(io.BytesIO(self.request(batch+"/download.zip"))) as z:
            self.assertEqual(len(z.namelist()),1)
            self.assertEqual(z.read(z.namelist()[0]),self.request(one["hd_image_url"]))
        self.request(path+"/replace",{},file="file")
        self.request(batch+"/hd",{})
        stale = self.worker.claim()
        replacement = self.request(path+"/replace",{},file="file")["item"]
        self.worker.finish(stale,"/uploads/obsolete.png","")
        self.assertEqual(db.get_generated_image(gid)["image_url"],replacement["image_url"])
        self.request(path+"/redo",{})
        self.assertEqual(self.atom()["swap_redo_count"],1)
        self.assertEqual(self.atom()["swap_pass_count"],0)
        self.assertEqual(db.get_generated_image(gid)["hd_status"],"none")
        for page in ["/mother-studio","/sku/new",f"/generate/{self.sku}","/batch/1","/delivery/1"]:
            html = self.request(page).decode()
            self.assertNotRegex(html,r"(?i)\b(seed|cfg|lora|prompt|token|model|AI|ComfyUI|SeedVR2)\b|提示词|模型|种子")

    def test_missing_details_and_failure_isolation(self):
        info = ComfyUIClient._describe("特写，俯视，双脚自然站立", CAT)
        self.assertIn("浅橡木地板", info["scene_block"])
        self.assertIn("低饱和", info["prompt_text"])
        self.assertNotIn("远景点缀", ComfyUIClient._describe("室内有矮柜，坐姿", CAT)["prompt_text"])
        bid = mother.create(CAT, None, ["bad","good"], 2)
        first = self.worker.claim()
        self.worker.finish(first, "", "参考图损坏")
        self.run_one("mother")
        self.assertEqual([i["status"] for i in mother.detail(bid)["items"]], ["failed","done"])
        mother.decide(first["id"], "redo")
        retry = self.run_one("mother")
        self.assertNotEqual(first["seed"],retry["seed"])
        self.assertEqual(mother.detail(bid)["status"],"done")

    def test_local_library_auto_derive(self):
        folder = db.MOTHER_LIB_DIR / "玛丽珍"
        folder.mkdir(exist_ok=True)
        file = folder / "MLZ_中景_45度_奶油室内_01.png"
        file.write_bytes(self.shoe.read_bytes())
        try:
            bid = mother.create(CAT, self.sku, [], 2)
            first = self.run_one("mother")
            second = self.run_one("mother")
            self.assertEqual(self.worker._comfy.calls,1)
            self.assertNotEqual(first["prompt_used"],second["prompt_used"])
            self.assertEqual(mother.detail(bid)["atom_count"],1)
        finally:
            file.unlink()

    def test_channel_settings(self):
        db.init_db()
        channels = self.request("/api/channels")["items"]
        self.assertEqual(len(channels), 5)
        self.assertEqual([r["provider"] for r in channels if r["available"]], ["comfyui"])
        self.assertIn("API Key", self.request("/channels").decode())
        path = "/api/channels/gpt_image"
        self.request(path, dict(enabled=True), "PUT", status=409)
        key = "sk-test-1234"
        self.request(path, dict(enabled=True, api_key=key, is_default=True), "PUT")
        db.init_db()
        items = self.request(path, dict(api_key="", model_name="fixture"), "PUT")["items"]
        self.assertNotIn(key, str(items))
        default, = [r for r in items if r["is_default"]]
        self.assertTrue(default["has_key"])
        self.assertEqual(default["api_key"], "***1234")
        self.assertEqual(Engine("gpt_image", None).config["api_key"], key)
        self.assertEqual(db.create_task_batch(self.sku, [1])["provider"], "gpt_image")
        self.assertEqual(mother.detail(mother.create(CAT, None, ["ref"], 1))["provider"], "gpt_image")
        self.request(path, dict(base_url="https://other.invalid"), "PUT", status=409)

    @patch("app.engines._send")
    def test_channel_protocols(self, send):
        out = db.UPLOAD_DIR / "fixture"
        encoded = base64.b64encode(self.shoe.read_bytes()).decode()
        with self.assertRaises(db.Conflict):
            Engine("seedream", self.worker._comfy)
        send.assert_not_called()
        image = {"data":[{"b64_json": encoded}]}
        gemini = {"candidates":[{"content":{"parts":[{"inlineData":{"data":encoded}}]}}]}
        chat = {"choices":[{"message":{"images":[{"image_url":{"url":"data:image/png;base64," + encoded}}]}}]}
        for key, endpoint, response in (
            ("comfyui", "", None), ("seedream", "/images/generations", image),
            ("gpt_image", "/images/edits", image), ("banana", ":generateContent", gemini),
            ("banana", "/chat/completions", chat), ("banana", "/images/edits", image)):
            if key != "comfyui":
                config = dict(enabled=True, api_key="fixture-secret")
                if key == "banana" and endpoint.startswith("/"):
                    config["base_url"] = "https://gateway.invalid/v1" + endpoint
                db.save_provider(key, config)
            engine = Engine(key, self.worker._comfy)
            send.reset_mock()
            send.return_value = json.dumps(response).encode()
            a = asyncio.run(engine.generate_mother_image("scene", 1, out))
            b = asyncio.run(engine.swap_shoes(prompt_text="swap", seed=2, out_dir=out,
                base_image_path=a, model_image_path=None, shoe_image_paths=[self.shoe, self.shoe]))
            self.assertTrue(a.exists() and b.exists())
            if key == "comfyui":
                send.assert_not_called()
                continue
            self.assertEqual(send.call_count, 2)
            self.assertEqual(b.read_bytes(), self.shoe.read_bytes())
            first, second = [call.args[0] for call in send.call_args_list]
            self.assertTrue(second.full_url.endswith(endpoint))
            self.assertIn(b"scene", first.data)
            if endpoint == "/images/edits":
                self.assertTrue(first.full_url.endswith("/images/generations"))
                self.assertEqual(second.data.count(b'name="image[]"'), 3)
            elif key == "seedream":
                self.assertNotIn("image",json.loads(first.data))
                self.assertEqual(len(json.loads(second.data)["image"]),3)
            elif response is gemini:
                self.assertEqual(len(json.loads(second.data)["contents"][0]["parts"]),4)
            else:
                self.assertEqual(len(json.loads(second.data)["messages"][0]["content"]),4)
        send.reset_mock()
        send.side_effect = TimeoutError()
        with self.assertRaises(RuntimeError):
            asyncio.run(engine.generate_mother_image("scene", 3, out))
        send.assert_called_once()

    @patch("app.engines._send")
    def test_channel_jobs(self, send):
        for key in ("seedream","gpt_image"):
            db.save_provider(key, dict(api_key="test", enabled=True))
        send.return_value = json.dumps({"data":[{"b64_json":base64.b64encode(self.shoe.read_bytes()).decode()}]}).encode()
        bid = self.request("/api/mother/batches", dict(mode="from_refs",category=CAT,provider="seedream"),file="files")["id"]
        self.assertEqual(self.run_one("mother")["provider"],"seedream")
        self.assertIn("volces.com",send.call_args.args[0].full_url)
        cid = mother.detail(bid)["items"][0]["id"]
        mother.decide(cid,"kept")
        mother.transfer(bid,self.sku)
        template = mother.detail(bid)["items"][0]["template_id"]
        batch = self.request("/api/batches",dict(sku_id=self.sku,template_ids=[template],provider="gpt_image"))["batch"]
        self.assertEqual(self.run_one("swap")["provider"],"gpt_image")
        self.assertTrue(send.call_args.args[0].full_url.endswith("/images/edits"))
        self.assertEqual(db.get_batch_with_images(batch["id"])["status"],"done")
        db.create_task_batch(self.sku,[template],"gpt_image")
        job = self.worker.claim()
        self.worker._recover_interrupted_jobs()
        self.assertEqual(db.get_generated_image(job["id"])["status"],"failed")
        self.assertIsNone(self.worker.claim())

    @patch("app.engines._send")
    def test_visual_isolation_and_handoff(self, send):
        upload = self.request("/api/reference-upload",{},file="file")["url"]
        path = "/api/channels/vision_local"
        self.request(path,dict(enabled=True,model_name="local",base_url="https://external.invalid"),"PUT",status=409)
        self.request(path,dict(enabled=True,model_name="local"),"PUT")
        data = dict(category=CAT, references=[upload,upload],provider="comfyui",agent="vision_local",
                    socks="plain",fidelity=75)
        bid = self.request("/api/reference-batches",data)["id"]
        self.request("/api/mother/batches/%s/swap"%bid, dict(sku_id=self.sku,provider="comfyui"),status=400)
        seen = []
        async def produce(**kw):
            seen.append(kw)
            return await self.worker._comfy.generate_mother_image("",kw["seed"],kw["out_dir"])
        self.worker._comfy.swap_shoes = produce
        for i in range(2):
            description = f"景别：全身 视角：正面 姿势：错步{i} 服装：针织衫 场景：白墙 光线：柔光"
            send.return_value = json.dumps({"choices":[{"message":{"content":description}}]}).encode()
            job = self.run_one("mother")
            self.assertIn(f"错步{i}",job["prompt_used"])
            self.assertIn("保留全部原鞋占位",job["prompt_used"])
            self.assertNotIn("普通纯色短袜",job["prompt_used"])
            self.assertEqual(seen[-1]["reference_fidelity"],75)
            self.assertIn("斜射窗光",seen[-1]["negative_prompt"])
            self.assertIn("75%",job["prompt_used"])
            self.assertFalse(seen[-1]["shoe_image_paths"])
            self.assertEqual(seen[-1]["base_image_path"].name,Path(upload).name)
        self.assertEqual(send.call_count,2)
        for call in send.call_args_list:
            body=json.loads(call.args[0].data)
            self.assertEqual(set(body),{"model","messages"})
            self.assertEqual(len(body["messages"]),1)
            self.assertEqual(len(body["messages"][0]["content"]),2)
            self.assertNotIn("错步",str(body))
        task=self.request("/api/mother/batches/%s/swap"%bid,dict(sku_id=self.sku,provider="comfyui"))["id"]
        db.update_sku_record(self.sku,{"image_front":"/uploads/changed.png","truth_card":"后来改的款"})
        for _ in range(2):
            job=self.run_one("swap")
            self.assertNotIn("后来改的款",job["prompt_used"])
            self.assertIn("原位替换",job["prompt_used"])
            self.assertNotIn("reference_fidelity",seen[-1])
            self.assertIn("脚踝残留袜筒",seen[-1]["negative_prompt"])
            self.assertEqual(seen[-1]["shoe_image_paths"],[self.shoe])
            self.assertEqual(seen[-1]["base_image_path"].parent,db.UPLOAD_DIR/"mothers")
        self.assertEqual(db.get_batch_with_images(task)["status"],"done")
        data.update(category=db.CATEGORIES[2],references=[upload],socks="bare")
        self.request("/api/reference-batches",data)
        send.return_value=json.dumps({"choices":[{"message":{"content":"景别：近景 视角：正面 姿势：抬腿 服装：牛仔裤 场景：绿墙 光线：斜光"}}]}).encode()
        job=self.run_one("mother")
        self.assertNotIn("白墙",job["prompt_used"])
        self.assertIn("绿墙",job["prompt_used"])
        self.assertIn("牛仔裤",job["prompt_used"])
        self.assertNotIn("赤脚",job["prompt_used"])

    def test_batch_pause_and_resume(self):
        from app import reference
        upload=self.request("/api/reference-upload",{},file="file")["url"]
        def new():
            return self.request("/api/reference-batches",dict(category=CAT,references=[upload]*2,
                    provider="comfyui",agent="comfyui",socks="bare",fidelity=75))["id"]
        bid=new()
        url=f"/api/mother/batches/{bid}/pause"
        self.request(url,dict(paused=True))
        self.assertIsNone(self.worker.claim())
        self.worker._recover_interrupted_jobs()
        self.assertTrue(mother.detail(bid)["is_paused"])
        self.assertIsNone(self.worker.claim())
        other=new()
        self.worker._comfy.describe_photo=lambda *_:"景别：特写 视角：侧面 姿势：抬腿 服装：长裤 场景：街角 光线：窗光"
        async def render(**kw):
            return await self.worker._comfy.generate_mother_image("",kw["seed"],kw["out_dir"])
        self.worker._comfy.swap_shoes=render
        self.assertEqual(self.run_one("mother")["batch_id"],other)
        self.assertEqual(self.run_one("mother")["batch_id"],other)
        self.request(url,dict(paused=False))
        calls=[]
        def pause_at_vision(path,instruction):
            calls.append(path)
            self.request(url,dict(paused=True))
            return "景别：特写 视角：侧面 姿势：抬腿 服装：长裤 场景：街角 光线：窗光"
        self.worker._comfy.describe_photo=pause_at_vision
        j=self.run_one("mother")
        self.assertTrue(j["prompt_used"])
        self.assertIsNone(self.worker.claim())
        self.assertEqual(mother.detail(bid)["items"][0]["status"],"pending")
        self.request(url,dict(paused=False))
        async def pause_at_render(**kw):
            self.request(url,dict(paused=True))
            return await render(**kw)
        self.worker._comfy.swap_shoes=pause_at_render
        self.assertEqual(self.run_one("mother")["id"],j["id"])
        self.assertEqual(len(calls),1)
        self.assertIsNone(self.worker.claim())
        self.assertEqual(mother.detail(bid)["items"][0]["status"],"done")
        self.request(url,dict(paused=False))
        self.worker._comfy.describe_photo=lambda *_:"景别：远景 视角：正面 姿势：跨步 服装：长裙 场景：台阶 光线：柔光"
        self.run_one("mother")
        self.assertFalse(mother.detail(bid)["is_paused"])
        self.request(url,dict(paused=True),status=409)

    def test_reference_defaults_and_flat_light(self):
        from app import reference as ref
        page=self.request("/mother-studio").decode()
        self.assertIn("<option selected>70%</option>",page)
        self.assertNotIn('id="socks"',page)
        self.assertIn("大面积或居中的物品保留原色",page)
        for rule in ("同色系相近色","多件一起调整时配色统一","保持原曝光和地面灰阶"):
            self.assertIn(rule,page)
        self.assertEqual(set(self.request("/api/meta")["scene_guidance"]),{"70%","75%","80%"})
        self.assertEqual(self.request("/api/meta")["scene_policy"],ref.SCENE_POLICY)
        upload=self.request("/api/reference-upload",{},file="file")["url"]
        data=dict(category=CAT, references=[upload],provider="comfyui",agent="comfyui")
        bid=self.request("/api/reference-batches",data)["id"]
        settings=mother.detail(bid)["settings"]
        self.assertEqual((settings["fidelity"],settings["socks"]),(70,"keep"))
        obs=dict(zip(ref.LABELS,("半身，背景为深色置物架，右侧有包包","平视","手指轻托鞋跟，窗光斜射","衬衫","木柜","左侧暖色窗光")))
        for group in scenes.GROUPS:
            with self.subTest(group=group):
                instruction=ref.instruction_for(group)
                self.assertIn("保留鞋的占位",instruction)
                self.assertIn("自然漫射平光",instruction)
                prompt=ref.compose(obs,dict(group=group),settings,1,obs)
                for word in ["整体观感与原图约70%相似","只保留原有陈列关系" if group=="单款陈列" else "手指轻托鞋跟","原鞋占位","不额外遮挡","均匀柔和","自然漫射平光",
                             "中性白平衡","原始灰阶","接触阴影","不复刻","清除文字"]:
                    self.assertIn(word,prompt)
                self.assertNotRegex(prompt,"侧窗光影|左侧暖色|窗光斜射|镜头略|降低约|赤脚|脱鞋|留白区域|燕麦|浅灰蓝|深色置物架|包包")
                for word in ["直射光束","斜射窗光","条纹光斑","强对比","硬阴影","过曝高光","死黑","偏色","乱码"]:
                    self.assertIn(word,ref.negative_for(group))

    def test_fidelity_targets_overall_resemblance(self):
        from app import reference as ref
        obs=dict(景别="近景",视角="侧视",姿势="手指轻托鞋跟",服装="衬衫",场景="桌面",光线="左侧暖色窗光")
        for group in scenes.GROUPS:
            for pct in (70,75,80):
                with self.subTest(group=group, fidelity=pct):
                    text=ref.compose(obs,dict(group=group),dict(fidelity=pct),1,None)
                    self.assertEqual(re.findall(r"\d+%",text),[f"{pct}%"])
                    self.assertIn(f"整体观感与原图约{pct}%相似",text)
                    self.assertNotRegex(text,"锁定|距画面四边|完全不变|不移动或缩放|左侧暖色窗光")
                    for term in ("保留原有固有色","构图关系","只保留原有陈列关系" if group=="单款陈列" else "手指轻托鞋跟","保留全部原鞋占位",ref.FLAT_LIGHT):
                        self.assertIn(term,text)

    def test_legacy_resume_reuses_observation(self):
        upload=self.request("/api/reference-upload",{},file="file")["url"]
        data=dict(category=CAT, references=[upload],provider="comfyui",agent="comfyui")
        bid=self.request("/api/reference-batches",data)["id"]
        obs=dict(景别="中景",视角="平视",姿势="抬腿",服装="长裤",场景="街角",光线="旧窗光")
        with db.get_conn() as c:
            c.execute("""UPDATE MotherBatch SET vision_settings=json_set(vision_settings,'$.socks','bare')
                         WHERE id=?""",(bid,))
            c.execute("UPDATE MotherCandidate SET recipe_json=?,prompt_used=? WHERE batch_id=?",
                      (json.dumps(dict(observed=obs)),"赤脚，左侧暖色窗光",bid))
        async def render(**kw):
            self.assertIn("保留全部原鞋占位",kw["prompt_text"])
            self.assertNotIn("左侧暖色窗光",kw["prompt_text"])
            return await self.worker._comfy.generate_mother_image("",kw["seed"],kw["out_dir"])
        self.worker._comfy.swap_shoes=render
        with patch("app.reference.describe") as describe:
            job=self.run_one("mother")
            describe.assert_not_called()
        self.assertIn("抬腿",job["prompt_used"])
        self.assertEqual(mother.detail(bid)["status"],"done")

    def test_resume_updates_rigid_prompt_without_another_vision_call(self):
        upload=self.request("/api/reference-upload",{},file="file")["url"]
        data=dict(category=CAT,references=[upload],provider="comfyui",agent="comfyui",fidelity=75)
        bid=self.request("/api/reference-batches",data)["id"]
        obs=dict(景别="全身",视角="平视",姿势="错步",服装="长裙",场景="街角",光线="自然光")
        with db.get_conn() as c:
            c.execute("UPDATE MotherCandidate SET recipe_json=?,prompt_used=? WHERE batch_id=?",
                      (json.dumps(dict(observed=obs)),"锁定约75%核心构图",bid))
        async def render(**kw):
            return await self.worker._comfy.generate_mother_image("",kw["seed"],kw["out_dir"])
        self.worker._comfy.swap_shoes=render
        with patch("app.reference.describe") as describe:
            job=self.run_one("mother")
            describe.assert_not_called()
        self.assertIn("整体观感与原图约75%相似",job["prompt_used"])
        self.assertIn("错步",job["prompt_used"])
        self.assertNotIn("锁定",job["prompt_used"])
        self.assertEqual(mother.detail(bid)["status"],"done")

    def test_handheld_shoe_lining_is_not_a_foot(self):
        from app import reference as ref
        obs=dict(景别="俯拍特写，主体为一只脚穿拖鞋",视角="俯拍，强调脚背",姿势="脚跟隐于鞋口内，手指按在鞋头边缘",
                 服装="深色衣袖，脚趾露在鞋内",场景="浅灰色桌面与黑色包装盒",光线="暖色调")
        text=ref.compose(obs,dict(group="人鞋互动"),{},123,None)
        self.assertIn("手指轻触鞋头边缘",text)
        self.assertIn("空鞋保留完整鞋垫",text)
        self.assertNotRegex(text,"脚穿|脚背|脚跟隐于|脚趾|暖色调")
        self.assertIn("不能把鞋垫或手指当作脚",ref.instruction_for("人鞋互动"))

    def test_local_scene_schema_and_still_life(self):
        from app import local_vision, reference as ref
        self.assertEqual(local_vision.response_schema(False)["properties"]["场景"],{"type":"string"})
        self.assertEqual(local_vision.response_schema(True)["properties"]["场景"]["required"],["大占比","小占比"])
        box=dict(物品="鞋盒",位置="居中",固有色="黑色",材质="纸板",面积百分比=20)
        bag=dict(物品="手提包",位置="左上角",固有色="棕色",材质="皮革",面积百分比=2)
        scene=local_vision.format_scene({"大占比":[box],"小占比":[bag]})
        self.assertIn("居中、约20%",scene)
        self.assertIn("这件手提包",ref.decor_edit(scene,12))
        misplaced=local_vision.format_scene({"大占比":[bag],"小占比":[dict(box,面积百分比=4)]})
        corrected=ref.visual_groups(misplaced)
        self.assertTrue(corrected.startswith("大占比：鞋盒"))
        self.assertIn("小占比：手提包",corrected)
        self.assertEqual(ref.visual_groups(corrected),corrected)
        self.assertIn("这件手提包",ref.decor_edit(misplaced.replace("左上角","右侧黑色台面上"),12))
        self.assertIn("这件手提包",ref.decor_edit(misplaced,12))
        self.assertTrue(local_vision.format_scene({"大占比":[box],"小占比":[]}).endswith("小占比：无"))
        obs=dict(景别="近景",视角="俯视",姿势="两只鞋并排，右手握住鞋跟，手腕处露出衣袖",
                 服装="无",场景=scene,光线="自然光")
        text=ref.compose(obs,dict(group="单款陈列"),{},123,None)
        self.assertIn("两只鞋并排",text)
        self.assertNotRegex(text,"右手握住|手腕处露出")
        self.assertIn("右手握住鞋跟",ref.compose(obs,dict(group="人鞋互动"),{},123,None))

    def test_visual_area_and_position_override_category(self):
        from app import reference as ref
        scene="大占比：黑色鞋盒（上方居中、25%）；米色地毯（左侧、30%）；小占比：手提包（左上角、3%）；杂志（右下角、5%）"
        obs=dict(景别="特写",视角="侧面",姿势="手指轻触鞋跟",服装="无",
                 场景=scene+"，左侧暖色窗光，建议换成金属圆环",光线="斜光")
        for pct in (70,75,80):
            text=ref.compose(obs,dict(group="人鞋互动"),dict(fidelity=pct),42,dict(obs,场景="紫色砖墙"))
            for rule in (scene,"视觉中心","色相、明度、饱和度不变","同色微调纹理","颜色不可扩散","浅压字母","纸纤维"):
                self.assertIn(rule,text)
            self.assertNotRegex(text,"紫色砖墙|左侧暖色窗光|金属圆环|这件鞋盒|不得跨品类|小件装饰")
        for word in ("大占比","小占比","居中鞋盒","百分比","固有色"):
            self.assertIn(word,ref.instruction_for("单款陈列"))
        for word in ("居中鞋盒变色","包面压纹乱码","纯白空白纸卷"):
            self.assertIn(word,ref.negative_for("单款陈列"))

    def test_decor_edits_require_explicit_secondary_role(self):
        from app import reference as ref
        for scene in ("灰墙，小件为黑色鞋盒","大占比：鞋盒；小占比：无",
                      "大占比：台面；小占比：居中鞋盒（3%）","大占比：台面；小占比：边缘鞋盒（28％）",
                      "大占比：台面；小占比：疑似陶罐","大占比：手提包；小占比：手提包"):
            self.assertEqual(ref.decor_edit(scene,42),"")
        for name,choices in [("书本",("杂志","报纸")),("杂志",("书本","报纸")),("报纸",("杂志","书本")),
                             ("挂饰",("编绳","圆环")),("陶罐",("香薰","摆件")),("小卡片",("折页","便签")),
                             ("干花",("同色干燥枝叶",)),("手提包",("中性灰近色",)),("鞋盒",("中性灰近色",))]:
            scene="大占比：深灰色展示台；小占比："+name+"（左上角、约2.5%）"
            edits=" ".join(ref.decor_edit(scene,i) for i in range(7))
            for choice in choices:
                self.assertIn(choice,edits)
            self.assertIn("相近体量与原位置",edits)
            self.assertNotIn("展示台",edits)
            self.assertNotIn("这件"+name,ref.variation({"场景":scene},dict(group="细节特写"),70,2))

    def test_tone_preserves_original_family_across_seeds(self):
        from app import reference as ref
        for original, expected in [("深咖","暖灰褐"),("焦糖色","暖灰褐"),("浅驼","暖灰褐"),
                                   ("灰褐色","暖灰褐"),("黑色","中性灰"),("炭灰","中性灰"),
                                   ("奶油色","米白"),("白色","米白"),("深蓝","原蓝色系"),
                                   ("草绿","原绿色系"),("暗红","原红色系")]:
            with self.subTest(original=original):
                scene=f"大占比：柜子（背景、约55%、黑色、木质）；小占比：手提包（右侧黑色台面上、约5%、{original}、皮质）"
                edits={ref.decor_edit(scene,seed) for seed in range(28)}
                self.assertEqual(len(edits),1)
                self.assertIn(expected,edits.pop())
        self.assertEqual(ref.color_family("手提包（左侧、棕色、皮革）"),"棕褐")
        self.assertEqual(ref.color_family("鞋盒（右侧、浅灰、硬纸板）"),"中性灰")
        self.assertEqual(ref.color_family("小包（右侧黑色台面上、8%、咖色、皮革）"),"棕褐")
        for base, tone in [("棕色","棕褐"),("奶油色","米白"),("紫色","中性灰")]:
            scene=f"大占比：{base}地板（下方、60%）；灰墙（左侧、20%）；小占比：鞋盒（右下角、约3%、未知、纸质）"
            edit=ref.decor_edit(scene,1)
            self.assertIn(tone+"近色",edit)
            self.assertNotRegex(edit,"绿|紫|青|豆沙|粉|蓝")

    def test_multiple_decor_share_one_palette(self):
        from app import reference as ref
        large="大占比：墙面（背景、约50%、暖灰、石材）；棕色地板（下方、25%）"
        self.assertEqual(ref.scene_tone(large),"中性灰")
        scene=large+"；小占比：棕色手提包（左上角、4%）；咖色挂饰（左侧、1%）；白色书本（右侧、3%）"
        obs=dict(景别="中景",视角="俯视",姿势="一双鞋",服装="无",场景=scene,光线="明亮通透，整体提亮")
        for pct in (70,75,80):
            text=ref.compose(obs,dict(group="单款陈列"),dict(fidelity=pct),5,None)
            for cue in ("同色系相近色","两件及以上调整共用同一协调色系","中性灰色调为协调基准","原色系不变"):
                self.assertIn(cue,text)
            self.assertNotRegex(text,"明亮通透|鼠尾草绿|灰蓝色|豆沙色|雾紫色|深青色")
        edit=ref.decor_edit(scene,5)
        self.assertEqual(edit.count("暖灰褐"),2)
        self.assertIn("这件书本换成折叠报纸，保留原色",edit)
        self.assertIn("多件点缀共用同一协调色系",edit)
        self.assertNotIn("这件手提包",ref.variation(obs,dict(group="细节特写"),70,5))

    def test_surface_material_does_not_override_exposure(self):
        from app import reference as ref
        scene="大占比：白色展示台面（承托鞋子、约30%、白色、光滑台面）；深灰色鞋盒（右侧、10%）；小占比：白色毛绒垫（右下角、4%）"
        text=ref.variation({"场景":scene},dict(group="上脚角度"),70,2)
        self.assertIn("保持原图灰阶",text)
        self.assertNotIn("白色展示台面",text)
        self.assertIn("白色毛绒垫",text)
        self.assertIn("深灰色鞋盒",text)
        for original in ("米白色台面","暖白色墙面","棕色手提包（白色台面上、3%、棕色、皮革）"):
            self.assertEqual(ref.surface_tone(original),original)

    def test_flat_light_preserves_exposure(self):
        from app import reference as ref
        for text in (ref.INSTRUCTION,ref.FLAT_LIGHT):
            self.assertNotRegex(text,"明亮通透|低反差")
            for word in ("整体曝光明度","明暗基调","原始灰阶","漂白地板","拉高浅色表面亮度","自然漫射平光"):
                self.assertIn(word,text)
        for word in ("地板过亮","地面漂白","整体提亮过曝","背景泛白","突兀跳色","跨色系杂色"):
            self.assertIn(word,ref.negative_for("单款陈列"))

    def test_footwear_continuity_and_negative_guidance(self):
        from app import reference as ref, shot_library, worker
        for category in ("勃肯/乐福","玛丽珍/浅口单鞋"):
            for group in ("上脚角度","全身穿搭","人物姿态","套内参考","人鞋互动","多色对比"):
                job=dict(shot_group=group,shot_plan=json.dumps(dict(visual=True,color="blue")))
                text,_=ref.final_prompt(job,dict(category=category,truth_card=""),["white"])
                for rule in ("脚踝","整个脚背","脚跟","同色同纹理","伸入新鞋内","空鞋仍为空鞋"):
                    self.assertIn(rule,text)
        for rule in ("袜筒","木耳边","皮肤","不残留袜圈"):
            self.assertIn(rule,shot_library.BARE_FEET)
        for rule in ("半截袜子","断袜","脚踝残留袜筒","断层袜圈","露脚背留袜边","袜子与脚背断裂"):
            self.assertIn(rule,worker.DEFAULT_NEGATIVE_PROMPT)

    def test_empty_or_ambiguous_scene(self):
        from app import reference as ref
        for seed in range(10):
            text=ref.variation({"场景":"直射光斑，建议添加花瓶"},dict(group="细节特写"),80,seed)
            self.assertNotRegex(text,"直射光斑|花瓶|协调配色")
            self.assertIn("没有点缀不添加",text)
            self.assertIn("无法判断的物品保持原样",text)
            self.assertIn("不增加道具",text)

    def test_resume_discards_previous_scene_palette(self):
        from app import reference as ref
        upload=self.request("/api/reference-upload",{},file="file")["url"]
        data=dict(category=CAT,references=[upload],provider="comfyui",agent="comfyui",fidelity=80)
        bid=self.request("/api/reference-batches",data)["id"]
        obs=dict(景别="中景",视角="侧面",姿势="抬腿",服装="长裤",场景="黑色书柜，右侧有手提包",光线="柔光")
        old=dict(observed=obs,scene_policy="visual_share_v1",scene="青瓷砖台面")
        with db.get_conn() as c:
            c.execute("UPDATE MotherCandidate SET recipe_json=?,prompt_used=? WHERE batch_id=?",
                      (json.dumps(old),"换成青瓷砖台面和金属圆环",bid))
        async def render(**kw):
            return await self.worker._comfy.generate_mother_image("",kw["seed"],kw["out_dir"])
        self.worker._comfy.swap_shoes=render
        with patch("app.reference.describe") as describe:
            job=self.run_one("mother")
            describe.assert_not_called()
        self.assertIn("黑色书柜，右侧有手提包",job["prompt_used"])
        self.assertNotRegex(job["prompt_used"],"青瓷砖|金属圆环")
        with db.get_conn() as c:
            recipe=json.loads(c.execute("SELECT recipe_json FROM MotherCandidate WHERE batch_id=?",(bid,)).fetchone()[0])
        self.assertEqual(recipe["scene_policy"],ref.SCENE_POLICY)
        self.assertEqual(recipe["observed"],obs)

    def test_reference_workflow_guidance(self):
        from app import reference as ref
        client=ComfyUIClient()
        from app.worker import DEFAULT_NEGATIVE_PROMPT
        for pct,expected in [(70,1.35),(75,1.25),(80,1.15),(None,1.2)]:
            neg=ref.negative_for("全身穿搭") if pct else DEFAULT_NEGATIVE_PROMPT
            graph=client.build_api_prompt(uploaded_images=["scene.png"] if pct else ["base.png","shoe.png"],
                prompt_text="保留鞋位",negative_prompt=neg,seed=11,reference_fidelity=pct)
            self.assertEqual(graph["62"]["inputs"]["cfg"],expected)
            self.assertEqual(graph["62"]["inputs"]["negative"],["125",1])
            self.assertEqual(graph["125"]["inputs"]["negative_prompt"],neg)
            self.assertEqual(graph["122"]["inputs"]["比例"],"原始比例")

    def test_unrelated_workflows_keep_original_guidance(self):
        client=ComfyUIClient()
        for images,neg in [(["base.png"],"模糊"),(["base.png","shoe.png"],"")]:
            graph=client.build_api_prompt(uploaded_images=images,prompt_text="原工作流",negative_prompt=neg,seed=1)
            self.assertEqual(graph["62"]["inputs"]["cfg"],1)

    def test_product_positions_and_prompt(self):
        from app import reference
        obs=dict(zip(reference.LABELS,("特写","侧面","一只手托棕色绒面乐福鞋，另一只在鞋盒上","针织衫","灰色桌面与黑色鞋盒","斜光")))
        for group in reference.PRODUCT:
            prompt=reference.compose(obs,dict(group=group,order=0),dict(socks="bare",fidelity=75),1,None)
            self.assertIn("保留全部原鞋占位",prompt)
            self.assertIn("另一只在鞋盒上",prompt)
            self.assertIn("灰色桌面与黑色鞋盒",prompt)
            self.assertNotIn("赤脚",prompt)
            self.assertNotIn("鞋子",reference.negative_for(group))
            text,_=reference.final_prompt(dict(shot_group=group,shot_plan=json.dumps(dict(
                layout=obs["姿势"],color="blue"))),dict(category=CAT,truth_card=""),["white"])
            self.assertNotIn("棕色",text)
            self.assertIn("原位",text)

    def test_device_discovery(self):
        import comfyui_client as client
        with tempfile.TemporaryDirectory() as directory,patch.object(client,"PROJECT_DIR",Path(directory)), \
             patch.dict(os.environ,{"SOLEFRAME_COMFY_HOME":""}),patch.object(client.ComfyUIClient,"_http_json",return_value={"devices":[{"name":"local"}]}):
            root=Path(directory)/"自定义位置"
            root.mkdir()
            (Path(directory)/"ComfyUI路径.txt").write_text("# 路径\n自定义位置",encoding="utf-8")
            self.assertEqual(client.comfy_home(),root)
            self.assertTrue(self.request("/api/local-device")["missing"])
            for path in client.vision_files():
                path.parent.mkdir(exist_ok=True,parents=True)
                path.touch()
            self.assertFalse(self.request("/api/local-device")["missing"])

    def test_vision_retry(self):
        from comfyui_client import ComfyUIError
        upload = self.request("/api/reference-upload",{},file="file")["url"]
        data = dict(category=CAT, references=[upload]*23, provider="comfyui", agent="comfyui",
                    socks="bare", fidelity=75)
        bid = self.request("/api/reference-batches",data)["id"]
        def fail(*_):
            raise ComfyUIError("VISION_MODEL","无法加载视觉模型")
        self.worker._comfy.describe_photo=fail
        with self.assertLogs(level="ERROR"):
            self.run_one("mother")
        self.assertIsNone(self.worker.claim())
        self.assertEqual(sum(i["paused"] for i in mother.detail(bid)["items"]),22)
        url = f"/api/mother/batches/{bid}/retry"
        self.assertEqual(self.request(url,dict(scope="one"))["queued"],1)
        self.request(url,dict(scope="all"),status=409)
        self.worker._comfy.describe_photo=lambda *_:"景别：特写 视角：俯视 姿势：手托棕色绒面乐福鞋 服装：针织衫 场景：灰色鞋盒 光线：柔光"
        async def render(**kw):
            return await self.worker._comfy.generate_mother_image("",kw["seed"],kw["out_dir"])
        self.worker._comfy.swap_shoes=render
        job=self.run_one("mother")
        self.assertNotIn("棕色",job["prompt_used"])
        self.assertIn("手托",job["prompt_used"])
        self.assertIn("灰色鞋盒",job["prompt_used"])
        self.assertIsNone(self.worker.claim())
        mother.decide(job["id"],"kept")
        self.assertEqual(self.request(url,dict(scope="all"))["queued"],22)
        first=mother.detail(bid)["items"][0]
        self.assertEqual((first["status"],first["decision"]),("done","kept"))

    def test_vision_preflight_and_child(self):
        from comfyui_client import ComfyUIError
        client = ComfyUIClient()
        with patch.object(client,"_http_json",return_value={"devices":[dict(type="cuda",vram_free=0)]}):
            with self.assertRaisesRegex(ComfyUIError,"显存"):
                client.check_render_ready()
        with patch("comfyui_client.vision_files",return_value=(self.shoe,)*3), \
             patch("comfyui_client.subprocess.run") as run, patch.object(client,"_http_json",return_value={}):
            run.return_value.returncode=0
            run.return_value.stdout='DLL\nSOLEFRAME_RESULT={"角度":"俯视"}\n'.encode()
            self.assertEqual(client.describe_photo(self.shoe,"只看本图"),"角度：俯视")
            self.assertEqual(json.loads(run.call_args.kwargs["input"])["path"],str(self.shoe))

    def test_fifty_reference_batch(self):
        from app import shot_library
        pictures=[r for r in shot_library.library() if "/C/" in r["url"]]
        color=db.UPLOAD_DIR/"20261213"/"0123456789_blue.jpg"
        color.parent.mkdir(exist_ok=True)
        color.write_bytes(self.shoe.read_bytes())
        available={r["group"] for r in pictures}
        self.assertEqual(available,set(shot_library.GROUPS)-{"套内参考"})
        refs=[next(t["key"] for t in pictures if t["group"]==g) for g in sorted(available)]
        req=dict(category=CAT, references=(refs*8)[:50],provider="comfyui",agent="comfyui",socks="bare",
                 fidelity=80,color_url="/uploads/20261213/"+color.name,unify=True)
        calls=[]
        def observe(path,instruction):
            calls.append(instruction)
            return "景别：中景 视角：侧面 姿势：侧身 服装：衬衫 场景：台阶 光线：自然光"
        async def generate(**kw):
            if kw["shoe_image_paths"]:
                self.assertIn("mothers",str(kw["base_image_path"]))
                if "两种颜色" in kw["prompt_text"]:
                    self.assertIn(color,kw["shoe_image_paths"])
                else:
                    self.assertNotIn(color,kw["shoe_image_paths"])
            else:
                self.assertNotIn("实拍",kw["prompt_text"])
            return await self.worker._comfy.generate_mother_image("",kw["seed"],kw["out_dir"])
        self.worker._comfy.describe_photo=observe
        self.worker._comfy.swap_shoes=generate
        bid=self.request("/api/reference-batches",req)["id"]
        for _ in range(50):
            self.run_one("mother")
        self.assertEqual(len(set(calls)),50)
        self.assertTrue(all(r["status"]=="done" for r in mother.detail(bid)["items"]))
        tid=self.request(f"/api/mother/batches/{bid}/swap",dict(sku_id=self.sku,provider="comfyui",color_url=req["color_url"]))["id"]
        for _ in range(50):
            self.run_one("swap")
        images=db.get_batch_with_images(tid)["images"]
        self.assertEqual(len(images),50)
        self.assertTrue(all(r["status"]=="done" for r in images))
        self.assertEqual(set(r["shot_group"] for r in images),available)

    def test_scene_boundaries(self):
        sets=self.request("/api/scene-sets")["items"]
        self.assertEqual(len(sets),3)
        first=next(s for s in sets if s["title"]=="测试 · A")
        self.assertNotIn("全身穿搭",first["groups"])
        second=next(s for s in sets if s["title"]=="测试 · B")
        self.assertEqual(second["groups"]["全身穿搭"],1)
        a=self.request("/api/references?set_id="+first["id"])["items"][0]
        b=next(r for r in self.request("/api/references?set_id="+second["id"])["items"] if len(r["variants"])>1)
        payload=dict(category=CAT,provider="comfyui",agent="comfyui",socks="bare",fidelity=75)
        uploaded=self.request("/api/reference-upload",{},file="file")["url"]
        for other in (a["key"],uploaded):
            self.request("/api/reference-batches",dict(payload,references=[b["key"],other]),status=409)
        self.request("/api/reference-batches",dict(payload,references=[b["key"]],set_id=first["id"]),status=409)
        self.request("/api/reference-batches",dict(payload,references=[b["key"]],variants={b["key"]:a["url"]}),status=409)
        self.request("/api/shot-batches",dict(sku_id=self.sku,shot_keys=[b["key"],a["key"]]),status=400)
        url=b["variants"][1]["url"]
        bid=self.request("/api/reference-batches",dict(payload,references=[b["key"]],variants={b["key"]:url}))["id"]
        result=mother.detail(bid)
        self.assertEqual(result["settings"]["set_id"],second["id"])
        self.assertEqual(result["items"][0]["ref_url"],url)
        self.request("/api/agents/local-models",dict(base_url="https://outside.invalid"),status=409)

    def test_manage_reference(self):
        sid=self.request("/api/scene-sets")["items"][0]["id"]
        rows=self.request("/api/references?set_id="+sid)["items"]
        item=next(r for r in rows if r["group"]=="单款陈列")
        self.assertFalse({"r22","r23","r25","r27","r29","r35","r63"} & {r["key"] for r in rows})
        route="/api/references/"+item["key"]
        for hidden in (True,False):
            self.request(route+"?hidden="+str(hidden),{},"PUT")
            live=self.request("/api/shot-library?set_id="+sid+"&sku_id="+str(self.sku))["items"]
            self.assertEqual(item["key"] in {r["key"] for r in live}, not hidden)

    def test_no_recipe_fallback(self):
        from app import reference
        from app import shot_library
        data=dict(category=CAT, references=[next(shot_library.library())["key"]],provider="comfyui",agent="comfyui",socks="bare",fidelity=70)
        bid=self.request("/api/reference-batches",data)["id"]
        self.worker._comfy.describe_photo=lambda *args:"空白"
        with self.assertLogs(level="ERROR"):
            self.run_one("mother")
        item=mother.detail(bid)["items"][0]
        self.assertEqual(item["status"],"failed")
        self.assertFalse(item["prompt_used"])

    def test_priority_and_recovery(self):
        bid,cid = self.ref()
        mother.decide(cid,"redo")
        task = db.create_task_batch(self.sku,[1])
        self.assertEqual(self.worker.claim()["kind"],"swap")
        self.assertEqual(self.worker.claim()["kind"],"mother")
        self.worker._recover_interrupted_jobs()
        self.assertEqual(mother.detail(bid)["status"],"pending")
        self.assertEqual(db.get_batch_with_images(task["id"])["images"][0]["status"],"pending")
        self.assertEqual(self.worker.claim()["kind"],"swap")


if __name__ == "__main__":
    unittest.main()
