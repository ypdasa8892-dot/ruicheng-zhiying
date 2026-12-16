# -*- coding: utf-8 -*-
"""本地 ComfyUI API 客户端（驱动 01_换鞋核心.json）。

特点：
- 纯 Python 标准库实现（asyncio + urllib），零额外第三方依赖。
- 直接读取清洗后的 `01_换鞋核心.json`，自动转换为 ComfyUI `/prompt` API 执行图：
  - 上传底图（节点 54 -> <image1>）与 1~5 张实拍鞋图（节点 127/129/141/138/137 -> <image2>~<image6>）至 `/upload/image`。
  - 未使用的可选参考图槽位自动裁剪，避免 ComfyUI 报 `None` 文件不存在错误。
  - 将随机 seed 精准写入节点 67 (`RandomNoise.noise_seed`)，支持前端【重做这张】单张重新抽卡。
  - 将提示词写入节点 83 / 125 (`TextEncodeQwenImage21GH.prompt`)。
  - 提交 `/prompt` 后异步轮询 `/history/{prompt_id}`，下载成图保存至交付台目录。
"""
from __future__ import annotations

import asyncio
import json
import os
import logging
import subprocess
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

DEFAULT_COMFYUI_URL = "http://127.0.0.1:8188"


PROJECT_DIR = Path(__file__).resolve().parent.parent


def comfy_home():
    """只接受本机配置的安装路径，不允许网页指定可执行文件。"""
    path_file = PROJECT_DIR / "ComfyUI路径.txt"
    configured = os.environ.get("SOLEFRAME_COMFY_HOME")
    if not configured and path_file.is_file():
        configured = next((line.strip().strip('"') for line in path_file.read_text("utf-8-sig").splitlines()
                           if line.strip() and not line.strip().startswith("#")), "")
    if configured:
        path = Path(configured).expanduser()
        return path if path.is_absolute() else PROJECT_DIR / path
    candidates = [PROJECT_DIR / "ComfyUI", PROJECT_DIR.parent / "ComfyUI", Path.home() / "ComfyUI",
                  Path.home() / "Documents/ComfyUI"]
    if os.name == "nt":
        candidates.extend(Path(f"{drive}:/{folder}") for drive in "DCEFG"
                          for folder in ("ComfyUI","ComfyUI_windows_portable"))
    for candidate in candidates:
        for root in (candidate / "ComfyUI", candidate):
            if (root / "main.py").is_file():
                return root
    return candidates[0]


def vision_files():
    root = comfy_home()
    folder = root / "models/LLM"
    model = folder / "pe_t2i_heretic-Q4_K_M.gguf"
    if not model.is_file():
        model = folder / "qwenimage-pe" / model.name
    runtimes = [root / venv / ("Scripts/python.exe" if os.name=="nt" else "bin/python")
                for venv in ("venv",".venv")]
    runtimes.append(root.parent / "python_embeded/python.exe")
    python = next((p for p in runtimes if p.is_file()),runtimes[0])
    return python, model, folder / "pe_i2i_heretic.mmproj-bf16.gguf"


def local_report(url):
    python, model, projector = vision_files()
    missing = [desc for desc, path in (("Python 环境",python), ("Qwen 模型",model), ("视觉投影文件",projector))
               if not path.is_file()]
    report = dict(root=str(comfy_home()), missing=missing, render="未连接")
    client = ComfyUIClient(base_url=url)
    try:
        stats = client._http_json("/system_stats",timeout=3)
        device = next(iter(stats.get("devices") or []),{})
        if device.get("type")=="cuda" and not device.get("vram_free"):
            report["render"]="显存不可用，请重启出图服务"
        else:
            report["render"]="已连接 · "+(device.get("name") or "ComfyUI")
    except (ComfyUIError, ValueError, AttributeError):
        report["render"]="未连接，请启动 ComfyUI 或选择其他出图服务"
    return report

DEFAULT_WORKFLOW_PATH = (
    PROJECT_DIR / "03_工作流与工具" / "01_换鞋核心.json"
)
if not DEFAULT_WORKFLOW_PATH.is_file():
    DEFAULT_WORKFLOW_PATH = Path(__file__).resolve().parent / "workflows" / "01_换鞋核心.json"

# 节点 125 (TextEncodeQwenImage21GH) 对应的 6 路参考图链：(LoadImage ID, 缩放节点 ID, 滑块节点 ID, 125输入名)
IMAGE_SLOT_CHAINS: tuple[tuple[int, int, int, str], ...] = (
    (54, 318, 328, "image_01"),   # 底图（必选）
    (127, 319, 329, "image_02"),  # 主参考白底鞋图（必选）
    (129, 320, 330, "image_03"),  # 补充参考图 1（如细节图）
    (141, 321, 331, "image_04"),  # 补充参考图 2
    (138, 322, 332, "image_05"),  # 补充参考图 3
    (137, 323, 333, "image_06"),  # 补充参考图 4
)

# UI widgets_values 中仅用于前端控制、不对应 API input 的辅助值（如 RandomNoise 的 'randomize'）
_CONTROL_AFTER_GENERATE = {"fixed", "increment", "decrement", "randomize"}

_MIME_MAP = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
}


def clean_reference(text):
    """对新反推和历史缓存使用相同清理规则，保留同句中独立的服装、空间信息。"""
    pieces = re.split(r"[，。；、,;\n]+|(?:并且|以及|同时|搭配|和)(?=[^，。]{0,10}[鞋靴袜])", text.replace("*", ""))
    kept = []
    for piece in pieces:
        piece = re.sub(r"^(景别|视角|姿势|服装|穿搭|场景|背景)\s*[:：]", "", piece.strip())
        piece = re.split(r"脚上|脚穿|足蹬|配以?[一双黑白]*[鞋靴袜]", piece)[0]
        piece = re.sub(r"^(?:强烈的?)?(?:阳光|强光|硬光|光斑)(?:照射|照耀|直射)?下的?", "", piece)
        piece = re.sub(r"(?:上的?|有|带有|布满)(?:强烈的?)?(?:光斑|硬影|水印|文字|阴影).*$", "", piece)
        if not piece or re.search(r"鞋|袜|靴|阳光|光斑|直射|强光|阴影|硬影|投影|水印|文字|白边|遮挡|赤脚|赤足|杂乱|凌乱|黄调|素陶花瓶|亚麻及膝褶裙", piece):
            continue
        kept.append(piece)
    return "，".join(kept)


class ComfyUIError(Exception):
    """本地 ComfyUI 调用异常（面向内部交付台返回清晰中文提示）。"""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _encode_multipart(fields: dict[str, str], file_field: str, filename: str, content_type: str, data: bytes) -> tuple[bytes, str]:
    boundary = f"----ComfyWB{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for k, v in fields.items():
        chunks.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{k}"\r\n\r\n'
            f"{v}\r\n".encode("utf-8")
        )
    chunks.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n".encode("utf-8")
    )
    chunks.append(data)
    chunks.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


class ComfyUIClient:
    """异步本地 ComfyUI 换鞋客户端。"""

    def __init__(
        self,
        base_url: str | None = None,
        workflow_path: str | Path | None = None,
        timeout_sec: float = 360.0,
        poll_interval_sec: float = 1.2,
        target_megapixels: float | None = None,
    ):
        self.base_url = (base_url or os.environ.get("COMFYUI_URL") or DEFAULT_COMFYUI_URL).rstrip("/")
        env_wf = os.environ.get("COMFYUI_WORKFLOW_PATH", "").strip()
        self.workflow_path = Path(workflow_path or env_wf or DEFAULT_WORKFLOW_PATH)
        self.timeout_sec = timeout_sec
        self.poll_interval_sec = poll_interval_sec
        if target_megapixels is None:
            env_mp = os.environ.get("COMFYUI_MEGAPIXELS", "1.5").strip()
            target_megapixels = float(env_mp) if env_mp else 1.5
        self.target_megapixels = target_megapixels
        self._workflow_cache: dict[str, Any] | None = None
        self._object_info_cache: dict[str, Any] | None = None

    def _load_workflow_ui(self) -> dict[str, Any]:
        if self._workflow_cache is None:
            if not self.workflow_path.is_file():
                raise ComfyUIError("NO_WORKFLOW", f"找不到清洗后的工作流文件：{self.workflow_path}")
            self._workflow_cache = json.loads(self.workflow_path.read_text(encoding="utf-8"))
        return self._workflow_cache

    def _http_json(self, path: str, method: str = "GET", payload: dict | None = None, timeout: float = 15.0) -> Any:
        url = f"{self.base_url}{path}"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        headers = {"Content-Type": "application/json"} if data is not None else {}
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")[:500]
            raise ComfyUIError("HTTP_ERROR", f"本地 ComfyUI 返回 HTTP {exc.code}：{body}") from exc
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as exc:
            raise ComfyUIError(
                "OFFLINE",
                f"未检测到本地 ComfyUI 服务（{self.base_url}），请先启动 ComfyUI 后点击「重做这张」重试。",
            ) from exc

    def _fetch_object_info(self) -> dict[str, Any]:
        """尝试拉取本地 ComfyUI 的 /object_info 用于精确校验自定义节点字段名（离线时返回空字典）。"""
        if self._object_info_cache is None:
            try:
                self._object_info_cache = self._http_json("/object_info", timeout=5.0)
            except ComfyUIError:
                self._object_info_cache = {}
        return self._object_info_cache

    def check_health_sync(self) -> bool:
        try:
            self._http_json("/system_stats", timeout=2.0)
            return True
        except ComfyUIError:
            return False

    def check_render_ready(self):
        stats = self._http_json("/system_stats", timeout=5)
        devices = stats.get("devices") or []
        if devices and devices[0].get("type") == "cuda" and devices[0].get("vram_free") == 0:
            raise ComfyUIError("MODEL_LOAD", "ComfyUI 报告可用显存为 0。请关闭原服务，使用项目里的「启动本机出图_兼容模式」后再试。")

    def _upload_image_sync(self, local_path: Path, subfolder: str = "shoe_workbench") -> str:
        if not local_path.is_file():
            raise ComfyUIError("NO_FILE", f"待上传图片不存在：{local_path}")
        ext = local_path.suffix.lower()
        mime = _MIME_MAP.get(ext, "application/octet-stream")
        # 用纯 ASCII 文件名避免 Windows/ComfyUI 中文路径编码问题
        safe_name = f"wb_{uuid.uuid4().hex[:12]}{ext or '.jpg'}"
        body, content_type = _encode_multipart(
            fields={"type": "input", "subfolder": subfolder, "overwrite": "true"},
            file_field="image",
            filename=safe_name,
            content_type=mime,
            data=local_path.read_bytes(),
        )
        req = urllib.request.Request(
            f"{self.base_url}/upload/image",
            data=body,
            headers={"Content-Type": content_type},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30.0) as resp:
                info = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:400]
            raise ComfyUIError("UPLOAD_FAILED", f"上传图片至 ComfyUI 失败 (HTTP {exc.code})：{detail}") from exc
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as exc:
            raise ComfyUIError(
                "OFFLINE",
                f"未检测到本地 ComfyUI 服务（{self.base_url}），请先启动 ComfyUI 后点击「重做这张」重试。",
            ) from exc

        name = info.get("name") or safe_name
        sub = info.get("subfolder") or ""
        return f"{sub}/{name}" if sub else name

    def build_api_prompt(
        self,
        *,
        uploaded_images: list[str],
        prompt_text: str,
        seed: int,
        filename_prefix: str = "shoe_wb",
        disable_mask: bool = True,
        negative_prompt: str = "",
        reference_fidelity: int | None = None,
        extra_lora: tuple[str, float] | None = None,
        object_info: dict[str, Any] | None = None,
    ) -> dict[str, dict[str, Any]]:
        """将 01_换鞋核心.json 转换为可直接提交给 ComfyUI /prompt 的 API 执行图。

        uploaded_images[0] 对应 <image1>（底图，节点 54）
        uploaded_images[1:] 对应 <image2>~<image6>（实拍鞋图，节点 127/129/141/138/137）
        """
        if not uploaded_images:
            raise ComfyUIError("BAD_INPUT", "至少需要一张参考图")

        wf = self._load_workflow_ui()
        obj_info = object_info if object_info is not None else {}

        # link_id -> (from_node_id, from_slot)
        link_map: dict[int, tuple[int, int]] = {}
        for lk in wf.get("links", []):
            # [link_id, origin_id, origin_slot, target_id, target_slot, type]
            link_map[int(lk[0])] = (int(lk[1]), int(lk[2]))

        # 确定启用的参考图槽位，裁剪未使用的可选 LoadImage 支路
        active_image_map: dict[int, str] = {}
        dropped_nodes: set[int] = set()
        dropped_125_inputs: set[str] = set()
        for idx, (load_id, scale_id, slider_id, port_name) in enumerate(IMAGE_SLOT_CHAINS):
            if idx < len(uploaded_images):
                active_image_map[load_id] = uploaded_images[idx]
            else:
                dropped_nodes.update((load_id, scale_id, slider_id))
                dropped_125_inputs.add(port_name)

        # 如果本地 ComfyUI 未注册 PrimitiveStringMultiline，则直接把 prompt 内联到节点 125
        inline_prompt = bool(obj_info) and ("PrimitiveStringMultiline" not in obj_info)
        if inline_prompt:
            dropped_nodes.add(83)

        api_graph: dict[str, dict[str, Any]] = {}

        for node in wf.get("nodes", []):
            nid = int(node["id"])
            if nid in dropped_nodes:
                continue
            ctype = node["type"]
            raw_inputs = node.get("inputs") or []
            widgets = list(node.get("widgets_values") or [])

            node_inputs: dict[str, Any] = {}
            w_idx = 0

            for inp in raw_inputs:
                iname = inp["name"]
                if nid == 125 and iname in dropped_125_inputs:
                    continue

                is_widget = isinstance(inp.get("widget"), dict)
                link_id = inp.get("link")

                if link_id is not None and int(link_id) in link_map:
                    src_id, src_slot = link_map[int(link_id)]
                    if src_id not in dropped_nodes:
                        node_inputs[iname] = [str(src_id), src_slot]
                    if is_widget and w_idx < len(widgets):
                        # UI 节点里被连线覆盖的 widget 仍占有一个 widgets_values 槽位
                        w_idx += 1
                    continue

                if is_widget:
                    # 跳过 LoadImage 的前端 'upload' 虚拟按钮
                    if ctype == "LoadImage" and iname == "upload":
                        if w_idx < len(widgets):
                            w_idx += 1
                        continue
                    if w_idx < len(widgets):
                        val = widgets[w_idx]
                        w_idx += 1
                        # 跳过仅前端使用的 control_after_generate（如 RandomNoise 的 'randomize'）
                        if w_idx < len(widgets) and isinstance(widgets[w_idx], str) and widgets[w_idx] in _CONTROL_AFTER_GENERATE:
                            w_idx += 1
                        node_inputs[iname] = val

            # 精准覆写业务动态输入
            if nid in active_image_map:
                node_inputs["image"] = active_image_map[nid]
            elif nid == 62 and reference_fidelity is not None:
                # 原 Turbo 图 CFG=1 时负向分支不参与引导。母图按相似度分档，换鞋仅在有商品图和负向词时启用引导。
                node_inputs["cfg"] = {70: 1.35, 75: 1.25, 80: 1.15}[reference_fidelity]
            elif nid == 62 and len(uploaded_images) > 1 and negative_prompt:
                node_inputs["cfg"] = 1.2
            elif nid == 67:
                node_inputs["noise_seed"] = int(seed)
            elif nid == 83:
                node_inputs["value"] = prompt_text
            elif nid == 122 and self.target_megapixels > 0:
                node_inputs["百万像素"] = float(self.target_megapixels)
            elif nid == 124:
                node_inputs["是否阻断"] = bool(disable_mask)
            elif nid == 64:
                node_inputs["filename_prefix"] = filename_prefix
            elif nid == 125:
                if inline_prompt:
                    node_inputs["prompt"] = prompt_text
                if negative_prompt:
                    node_inputs["negative_prompt"] = negative_prompt

            # 若 /object_info 可用，过滤掉节点不接受的多余键（防止前端 UI 虚拟字段引发 400）
            if ctype in obj_info:
                spec_in = obj_info[ctype].get("input", {})
                allowed_keys = set(spec_in.get("required", {}).keys()) | set(spec_in.get("optional", {}).keys())
                if allowed_keys:
                    node_inputs = {k: v for k, v in node_inputs.items() if k in allowed_keys}

            api_graph[str(nid)] = {
                "class_type": ctype,
                "inputs": node_inputs,
            }

        # 可选挂载额外 LoRA（例如 Stage-1 洗独家模特底图母库时挂载 bfs_body_swap_v1.0_qwen_2.1_3252381.safetensors）
        if extra_lora and "354" in api_graph and "62" in api_graph:
            lora_name, lora_strength = extra_lora
            api_graph["356"] = {
                "class_type": "LoraLoaderModelOnly",
                "inputs": {
                    "model": ["354", 0],
                    "lora_name": lora_name,
                    "strength_model": float(lora_strength),
                },
            }
            api_graph["62"]["inputs"]["model"] = ["356", 0]

        return api_graph

    def _run_swap_sync(
        self,
        *,
        base_image_path: Path,
        shoe_image_paths: list[Path],
        prompt_text: str,
        seed: int,
        out_dir: Path,
        gen_id: int,
        model_image_path: Path | None = None,
        negative_prompt: str = "",
        reference_fidelity: int | None = None,
        extra_lora: tuple[str, float] | None = None,
        disable_mask: bool = True,
    ) -> Path:
        # 1. 先检查服务并拉取 /object_info
        obj_info = self._fetch_object_info()
        if not obj_info and not self.check_health_sync():
            raise ComfyUIError(
                "OFFLINE",
                f"未检测到本地 ComfyUI 服务（{self.base_url}），请先启动 ComfyUI 后点击「重做这张」重试。",
            )

        # 2. 按顺序上传参考图：
        #    Stage-1 洗母库（仅传 base + model，shoe_image_paths=[]）：<image1>=底图姿势 -> <image2>=自家固定模特
        #    Stage-2 纯换鞋（传独家母库底图 + 鞋图）：<image1>=自家模特底图 -> <image2>=主鞋图 -> <image3>=细节图
        uploaded: list[str] = [self._upload_image_sync(base_image_path)]
        if model_image_path is not None and model_image_path.is_file():
            uploaded.append(self._upload_image_sync(model_image_path))
        max_shoes = 4 if (model_image_path is not None and model_image_path.is_file()) else 5
        for sp in shoe_image_paths[:max_shoes]:
            if sp.is_file():
                uploaded.append(self._upload_image_sync(sp))

        # 3. 构建 API 执行图并提交队列
        prefix = f"shoe_wb_{gen_id}_{seed}"
        api_prompt = self.build_api_prompt(
            uploaded_images=uploaded,
            prompt_text=prompt_text,
            seed=seed,
            filename_prefix=prefix,
            disable_mask=disable_mask,
            negative_prompt=negative_prompt,
            reference_fidelity=reference_fidelity,
            extra_lora=extra_lora,
            object_info=obj_info,
        )
        return self._save_result(self._execute(api_prompt), "64", out_dir, gen_id)

    def _execute(self, api_prompt: dict) -> dict:
        client_id = uuid.uuid4().hex
        queued = self._http_json(
            "/prompt",
            method="POST",
            payload={"prompt": api_prompt, "client_id": client_id},
            timeout=30.0,
        )
        if queued.get("node_errors"):
            raise ComfyUIError("NODE_ERROR", f"ComfyUI 节点校验失败：{json.dumps(queued['node_errors'], ensure_ascii=False)[:400]}")
        prompt_id = queued.get("prompt_id")
        if not prompt_id:
            raise ComfyUIError("QUEUE_FAILED", f"ComfyUI 未返回任务编号：{queued}")

        # 4. 轮询 /history/{prompt_id} 等待生图完成
        deadline = time.monotonic() + self.timeout_sec
        history_entry: dict[str, Any] | None = None
        while time.monotonic() < deadline:
            hist = self._http_json(f"/history/{prompt_id}", timeout=15.0)
            if isinstance(hist, dict) and prompt_id in hist:
                entry = hist[prompt_id]
                status_info = entry.get("status") or {}
                if status_info.get("status_str") == "error":
                    msgs = status_info.get("messages") or []
                    info = next((m[1] for m in reversed(msgs) if m[0] == "execution_error"), {})
                    message = info.get("exception_message", "")
                    logging.error("ComfyUI %s 节点 %s %s: %s", prompt_id, info.get("node_id"),
                                  info.get("node_type"), message[:1000])
                    if "Failed to load model from file" in message:
                        raise ComfyUIError("MODEL_LOAD", "ComfyUI 模型加载失败，请检查模型文件和可用显存。")
                    if "out of memory" in message.lower() or "OutOfMemory" in info.get("exception_type", ""):
                        raise ComfyUIError("MODEL_LOAD", "ComfyUI 可用内存不足，请释放内存或显存后重试。")
                    node = info.get("node_id", "未知")
                    raise ComfyUIError("EXEC_ERROR", f"ComfyUI 节点 {node} 执行失败，请查看服务日志。")
                if "outputs" in entry:
                    history_entry = entry
                    break
            time.sleep(self.poll_interval_sec)

        if not history_entry:
            raise ComfyUIError("TIMEOUT", f"本地 ComfyUI 出图超时（超过 {int(self.timeout_sec)} 秒），可点击「重做这张」重试。")

        return history_entry["outputs"]

    def _save_result(self, outputs: dict, node: str, out_dir: Path, gen_id: int | str) -> Path:
        img_meta: dict[str, Any] | None = None
        if outputs.get(node, {}).get("images"):
            img_meta = outputs[node]["images"][0]
        elif node == "64":
            for node_out in outputs.values():
                if isinstance(node_out, dict) and node_out.get("images"):
                    img_meta = node_out["images"][0]
                    break

        if not img_meta:
            raise ComfyUIError("NO_OUTPUT", "ComfyUI 执行完成但未产出图片，请检查工作流 SaveImage 节点。")

        query = urllib.parse.urlencode({
            "filename": img_meta["filename"],
            "subfolder": img_meta.get("subfolder", ""),
            "type": img_meta.get("type", "output"),
        })
        view_url = f"{self.base_url}/view?{query}"
        with urllib.request.urlopen(view_url, timeout=60.0) as resp:
            img_bytes = resp.read()

        out_dir.mkdir(parents=True, exist_ok=True)
        ext = Path(img_meta["filename"]).suffix.lower() or ".png"
        out_path = out_dir / f"gen_{gen_id}_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}{ext}"
        out_path.write_bytes(img_bytes)
        return out_path

    async def swap_shoes(
        self,
        *,
        base_image_path: Path,
        shoe_image_paths: list[Path],
        prompt_text: str,
        seed: int,
        out_dir: Path,
        gen_id: int,
        model_image_path: Path | None = None,
        negative_prompt: str = "",
        reference_fidelity: int | None = None,
        extra_lora: tuple[str, float] | None = None,
        disable_mask: bool = True,
    ) -> Path:
        return await asyncio.to_thread(
            self._run_swap_sync,
            base_image_path=base_image_path,
            shoe_image_paths=shoe_image_paths,
            prompt_text=prompt_text,
            seed=seed,
            out_dir=out_dir,
            gen_id=gen_id,
            model_image_path=model_image_path,
            negative_prompt=negative_prompt,
            reference_fidelity=reference_fidelity,
            extra_lora=extra_lora,
            disable_mask=disable_mask,
        )

    def _branch(self, ids: tuple[int, ...], overrides: dict[int, dict]) -> dict:
        """保留原工作流连线和控件，显式替换跨组、开关、重定向端口。"""
        source = self.workflow_path.with_name("Qwen_image_2.1-超强多合一.json")
        workflow = json.loads(source.read_text(encoding="utf-8-sig"))
        nodes = {n["id"]: n for n in workflow["nodes"]}
        links = {i: [str(src), slot] for i, src, slot, *_ in workflow["links"]}
        graph = {}
        for i in ids:
            node = nodes[i]
            values = iter(node.get("widgets_values") or [])
            inputs = {}
            for port in node["inputs"]:
                name = port["name"]
                if port.get("widget") and name != "upload":
                    value = next(values)
                    if name == "seed" or name == "noise_seed":
                        next(values)
                    inputs[name] = value
                if port.get("link") is not None:
                    inputs[name] = links[port["link"]]
            inputs.update(overrides.get(i, {}))
            graph[str(i)] = {"class_type": node["type"], "inputs": inputs}
        return graph

    def _reverse_sync(self, image_path: Path, category: str) -> dict[str, str]:
        instruction = (
            "观察照片，在 rewritten_prompt 内只写以下五项，按顺序用中文标签和冒号，每项一行。"
            "景别：近景或中景或全身；视角：镜头朝向与俯仰；姿势：腿和双脚位置；"
            "服装：逐件描述上下装颜色、剪裁、长度、材质与层次，不写鞋袜；场景：地点氛围、地面、墙面、家具和空间关系。"
            "只写视觉事实，省略光影、文字、边框、水印及装饰，不写分析。"
        )
        return self._describe(self.describe_photo(image_path, instruction), category)

    def describe_photo(self, image_path: Path, instruction: str) -> str:
        if urllib.parse.urlsplit(self.base_url).hostname in ("localhost", "127.0.0.1", "::1"):
            python, model, projector = vision_files()
            if python.is_file() and model.is_file() and projector.is_file():
                return self._isolated_vision(image_path, instruction, python, model, projector)
            if python.is_file() or os.environ.get("SOLEFRAME_COMFY_HOME") or model.is_file() or projector.is_file():
                raise ComfyUIError("VISION_MODEL", "本机视觉模型文件不完整，请检查 models/LLM 或改用其他视觉服务。")
        # 其他安装仍兼容原有的远端优化器。
        graph = self._branch((343, 344, 34, 36), {
            343: {"image": self._upload_image_sync(image_path)},
            34: {"用户提示词": "", "输出语言": "中文", "卸载模型": "运行前后自动卸载",
                 "自定义skill": ["33", 0]},
            36: {"Any": ["34", 0], "gh_input_type": "STRING"},
        })
        graph["33"] = {"class_type": "PrimitiveStringMultiline", "inputs": {"value": instruction}}
        settings = graph["34"]["inputs"]
        settings["文生图模型"] = os.path.normpath(settings["文生图模型"])
        outputs = self._execute(graph)
        raw = outputs["36"]["gh_display"][0]["text"]
        return raw

    def _isolated_vision(self, image_path, instruction, python, model, projector):
        # 上一张出图后 ComfyUI 可能仍缓存显存。仅在队列空闲且显存不足时释放缓存。
        try:
            stats = self._http_json("/system_stats")
        except ComfyUIError:
            stats = {}  # 选用外部出图时，本机反推可独立运行。
        if stats:
            devices = stats.get("devices", [])
            if devices and devices[0].get("torch_vram_total", 0) > 512 * 1024**2:
                queue = self._http_json("/queue")
                if queue.get("queue_running") or queue.get("queue_pending"):
                    raise ComfyUIError("VISION_BUSY", "ComfyUI 正在占用显存，请等当前任务结束再重试。")
                req = urllib.request.Request(self.base_url + "/free", b'{"unload_models":true,"free_memory":true}',
                                             {"Content-Type": "application/json"})
                try:
                    with urllib.request.urlopen(req, timeout=10):
                        pass
                except OSError as exc:
                    raise ComfyUIError("VISION_BUSY", "无法释放本机出图缓存，请重启 ComfyUI 后再试。") from exc
                for _ in range(20):
                    time.sleep(0.5)
                    if self._http_json("/system_stats")["devices"][0]["torch_vram_total"] < 512 * 1024**2:
                        break
        data = dict(path=str(image_path), instruction=instruction, model=str(model), projector=str(projector))
        script = Path(__file__).resolve().parent / "app/local_vision.py"
        try:
            proc = subprocess.run([str(python), "-I", "-X", "utf8", str(script)],
                input=json.dumps(data).encode(), capture_output=True, timeout=min(360, self.timeout_sec),
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ComfyUIError("VISION_MODEL", "本机视觉启动失败或超时，请检查运行环境和可用显存。") from exc
        result = next((line for line in proc.stdout.splitlines() if line.startswith(b"SOLEFRAME_RESULT=")), None)
        if proc.returncode or not result:
            logging.error("本机视觉退出 %s %s", proc.returncode, proc.stderr[-1600:].decode(errors="replace"))
            raise ComfyUIError("VISION_MODEL", "本机视觉未能完成反推，请检查模型文件和显存，或改用其他视觉服务。")
        fields = json.loads(result.split(b"=", 1)[1])
        return "\n".join(f"{k}：{v}" for k, v in fields.items())

    @staticmethod
    def _describe(raw: str, category: str) -> dict[str, str]:
        # 本机优化器常将标签合并为自然语言，按分句提取，避免直接复用原鞋和光影。
        # 有明确标签时按区段读取，避免丢掉不含“裙、裤、墙”等字样的款式与地点。
        labeled = re.split(r"(景别|视角|姿势|服装|穿搭|场景|背景)\s*[:：]", raw.replace("*", ""))
        sections = {k: clean_reference(v) for k, v in zip(labeled[1::2], labeled[2::2])}
        clean = clean_reference(raw).split("，")

        def extract(pattern, limit, default="", exclude=None):
            found = [s for s in clean if re.search(pattern, s)
                     and not (exclude and re.search(exclude, s))]
            return "，".join(found[:limit]) or default

        framing = re.search(r"中近景|近景|中景|全身|特写|远景", raw)
        shot = framing.group() if framing else "中景"
        angle = extract(r"俯视|俯拍|平视|仰拍|仰视|侧拍|正面|侧面|斜拍|平拍|角度", 1, "平视")
        pose = extract(r"坐|站|立姿|蹲|倚|靠墙|扶|迈|屈膝|双腿|双脚|交叠|交叉|弯曲|并拢|踮", 2)
        outfit = extract(r"裙|裤|衫|上衣|下装|外套|袖口|连衣|短袖|针织|开衫|风衣|西装|背心|牛仔|丹宁|夹克|披肩|高腰|卷边|领口|毛衣|卫衣|短款|条纹|粗花呢|皮带", 6, "深蓝九分牛仔裤搭配白色短衫")
        scene = extract(r"室内|户外|室外|地毯|地板|墙|柜|椅|沙发|桌|绿植|路面|街道|木门|咖啡|街角|石板|窗|买手店|画廊|阶|玻璃|石材|大理石|地面|拱门|石膏线|门廊|建筑|百叶|氛围|木质|木纹|凳|店铺|阳台",
                        6, exclude=r"手指|手掌|脚|腿")
        if not raw.strip():
            raise ComfyUIError("BAD_DESCRIPTION", "未读到参考图内容")
        outfit = sections.get("服装") or sections.get("穿搭") or outfit
        scene = sections.get("场景") or sections.get("背景") or scene
        scene = scene or "浅橡木地板与米白护墙板"
        pose = sections.get("姿势") or pose
        pose = pose or "自然站立，双脚轻微错落"
        prompt = (
            f"竖版时尚女鞋品牌Lookbook，24岁东亚女模特，{shot}，{angle}。{pose}。{outfit}。"
            f"双脚穿同款素色简洁基础款{category}，双侧脚踝裸露，裤脚或裙摆在脚踝以上，"
            f"双鞋完整清晰、鞋底自然贴地。{scene}。低饱和背景道具远离双脚，鞋区无遮挡。"
            "大面积漫射柔光，均匀平光，只有轻柔接触阴影，无直射光斑或硬投影，满版无白边无字无水印。"
        )
        return dict(category=category, shot_type=shot, angle=angle, pose_block=pose,
                    outfit_block=outfit, scene_block=scene, prompt_text=prompt, raw_text=raw)

    async def reverse_prompt_from_image(self, image_path: Path, category: str) -> dict[str, str]:
        return await asyncio.to_thread(self._reverse_sync, Path(image_path), category)

    def _mother_sync(self, prompt_text: str, seed: int, out_dir: Path) -> Path:
        graph = self._branch((1, 2, 3, 339, 9, 11, 14, 15, 16, 17, 19, 22, 24), {
            9: {"clip": ["2", 0], "vae": ["3", 0], "prompt": prompt_text},
            11: {"width": 1024, "height": 1536},
            14: {"vae": ["3", 0]},
            16: {"noise_seed": seed},
            17: {"model": ["339", 0]},
            22: {"filename_prefix": "wb_mother"},
            24: {"latent_image": ["11", 0]},
        })
        return self._save_result(self._execute(graph), "22", out_dir, "mother")

    async def generate_mother_image(self, prompt_text: str, seed: int, out_dir: Path) -> Path:
        return await asyncio.to_thread(self._mother_sync, prompt_text, seed, Path(out_dir))

    def _upscale_sync(self, image_path: Path, out_dir: Path) -> Path:
        graph = self._branch((343, 359, 360, 363, 364, 365, 368, 369, 370, 371, 372), {
            343: {"image": self._upload_image_sync(image_path)},
            360: {"input": ["343", 0], "resize_type.multiplier": 2},
            365: {"original_resized_images": ["360", 0]},
            368: {"vae": ["369", 0]},
            370: {"filename_prefix": "wb_hd"},
            372: {"unet_name": "seedvr2_3b_int8_convrot.safetensors"},
        })
        return self._save_result(self._execute(graph), "370", out_dir, "hd")

    async def upscale_image_seedvr2(self, image_path: Path, out_dir: Path) -> Path:
        return await asyncio.to_thread(self._upscale_sync, Path(image_path), Path(out_dir))
