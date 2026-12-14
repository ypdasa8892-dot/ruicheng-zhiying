# -*- coding: utf-8 -*-
"""轻量级异步换鞋生图客户端 ShoeSwapClient（对接 apiyi.com OpenAI 兼容图像接口）。

基于 `shoe-swap-studio` (vendor/genlib/gpt.py & base.py) 核心逻辑提炼封装：
- 纯 Python 标准库实现（asyncio + urllib），零第三方依赖，开箱即用。
- 自动发现 `gpt_image_config.json` 或环境变量 `APIYI_API_KEY`，不在代码中硬编码密钥。
- 支持异步并发拉取（底图 URL、鞋图 URL、遮罩图 URL），构造 `multipart/form-data` 发送至 `/edits`。
- 严格继承计费安全重试策略：仅对 429(限流，排除余额不足)、5xx(上游异常)、400(内容审核偶发拦截) 做 5s -> 15s 退避重试；
  读超时/响应截断不自动重试，防止重复扣费。
- 同时兼容上游「同步直接返回 data[0].url / b64_json」与「异步返回 task_id 后轮询任务状态直到产出成图 URL」两种响应模式。
"""
from __future__ import annotations

import asyncio
import base64
import http.client
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

VALID_SIZES = ("1024x1536", "1024x1024", "1536x1024")
VALID_QUALITIES = ("low", "medium", "high", "xhigh", "max")
DEFAULT_BASE_URL = "https://api.apiyi.com/v1/images"
DEFAULT_MODEL = "gpt-image-2.5-sunburst"

_MIME_MAP = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
}


class ShoeSwapError(Exception):
    """统一的生图客户端异常（保留中文错误分类与是否可安全重试标记）。"""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        hint: str = "",
        http_status: int | None = None,
        raw: str = "",
        retry_ok: bool = False,
    ):
        super().__init__(f"[{code}] {message}" + (f" ({hint})" if hint else ""))
        self.code = code
        self.message = message
        self.hint = hint
        self.http_status = http_status
        self.raw = (raw or "")[:800]
        self.retry_ok = retry_ok


@dataclass
class _ImagePart:
    field_name: str
    filename: str
    content_type: str
    data: bytes


def _classify_http_error(status: int, body: str) -> ShoeSwapError:
    """复刻 genlib.base._from_http 的错误分类与重试准入判定。"""
    low = (body or "").lower()
    if any(k in low for k in ("balance", "arrear", "insufficient", "quota", "not enough")) or (
        "欠费" in body or "余额" in body
    ):
        return ShoeSwapError(
            "BALANCE", "账户余额不足或配额耗尽",
            hint="请前往平台控制台充值，充值前不重试", http_status=status, raw=body, retry_ok=False,
        )
    if status in (401, 403):
        return ShoeSwapError(
            "AUTH", "API Key 无效、已禁用或无模型权限",
            hint="请核对 gpt_image_config.json 中的 api_key 与 model", http_status=status, raw=body,
        )
    if status == 404 or "InvalidEndpointOrModel" in body:
        return ShoeSwapError(
            "MODEL", "模型或接口端点不存在",
            hint="核对 base_url 与 model 名称", http_status=status, raw=body,
        )
    if status == 429:
        return ShoeSwapError(
            "RATE", "触发上游限流 (429)",
            hint="自动退避重试，建议降低并发", http_status=status, raw=body, retry_ok=True,
        )
    if status == 400:
        if any(k in low for k in ("moderation", "sensitive", "policy", "risk")):
            return ShoeSwapError(
                "POLICY", "触发内容审核拦截",
                hint="自动原样重试，仍失败请微调提示词", http_status=status, raw=body, retry_ok=True,
            )
        return ShoeSwapError(
            "BAD_REQUEST", "请求参数被上游拒绝 (400)",
            hint="请检查图片格式、遮罩尺寸是否与底图一致及参数取值", http_status=status, raw=body,
        )
    if status >= 500:
        return ShoeSwapError(
            "UPSTREAM", f"上游服务异常 (HTTP {status})",
            hint="自动退避重试", http_status=status, raw=body, retry_ok=True,
        )
    return ShoeSwapError("HTTP", f"HTTP 请求失败 ({status})", http_status=status, raw=body)


def _discover_config(config_path: str | os.PathLike | None = None) -> dict:
    """按优先级加载 gpt_image_config.json，并支持环境变量 APIYI_API_KEY 覆盖。"""
    candidates: list[Path] = []
    if config_path:
        candidates.append(Path(config_path))
    env_dir = os.environ.get("SHOE_SWAP_CONFIG") or os.environ.get("MODEL_SHOOT_CONFIG")
    if env_dir:
        candidates.append(Path(env_dir) / "gpt_image_config.json")
    candidates.extend([
        Path(__file__).resolve().parent / "gpt_image_config.json",
        Path.cwd() / "gpt_image_config.json",
        Path.cwd() / "config" / "gpt_image_config.json",
        Path.cwd() / "scripts" / "gpt_image_config.json",
        Path.home() / ".dsh" / "skills" / "shoe-swap-studio" / "config" / "gpt_image_config.json",
        Path.home() / ".shoe-swap-studio" / "gpt_image_config.json",
    ])

    cfg: dict = {}
    for p in candidates:
        if p.is_file():
            try:
                cfg = json.loads(p.read_text(encoding="utf-8"))
                if cfg:
                    break
            except Exception:
                continue

    if os.environ.get("APIYI_API_KEY"):
        cfg["api_key"] = os.environ["APIYI_API_KEY"]
    return cfg


def _build_multipart(fields: dict[str, str], parts: list[_ImagePart]) -> tuple[bytes, str]:
    """构造 multipart/form-data 请求体（与 genlib.gpt._multipart 协议保持一致）。"""
    boundary = uuid.uuid4().hex
    body = bytearray()
    for k, v in fields.items():
        if v is None:
            continue
        body.extend(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8")
        )
    for part in parts:
        body.extend(
            (
                f'--{boundary}\r\n'
                f'Content-Disposition: form-data; name="{part.field_name}"; filename="{part.filename}"\r\n'
                f'Content-Type: {part.content_type}\r\n\r\n'
            ).encode("utf-8")
        )
        body.extend(part.data)
        body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode("ascii"))
    return bytes(body), f"multipart/form-data; boundary={boundary}"


class ShoeSwapClient:
    """支持异步提交与轮询获取成图 URL 的通用换鞋生图客户端。"""

    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
        model: str | None = None,
        *,
        config_path: str | os.PathLike | None = None,
        size: str = "1024x1536",
        quality: str = "high",
        timeout: int = 300,
        retry_backoff: tuple[float, ...] = (5.0, 15.0),
        poll_interval: float = 2.0,
        fallback_save_dir: str | os.PathLike | None = None,
    ):
        cfg = _discover_config(config_path)
        self.api_key = api_key or cfg.get("api_key") or ""
        self.base_url = (base_url or cfg.get("base_url") or DEFAULT_BASE_URL).rstrip("/")
        self.model = model or os.environ.get("SHOE_SWAP_GPT_MODEL") or cfg.get("model") or DEFAULT_MODEL
        self.size = size if size in VALID_SIZES else "1024x1536"
        self.quality = quality if quality in VALID_QUALITIES else "high"
        self.timeout = timeout
        self.retry_backoff = retry_backoff
        self.poll_interval = poll_interval
        self.fallback_save_dir = Path(fallback_save_dir) if fallback_save_dir else None

        if not self.api_key:
            raise ShoeSwapError(
                "NO_CONFIG",
                "未找到有效的 API Key",
                hint="请传入 api_key、设置环境变量 APIYI_API_KEY 或配置 gpt_image_config.json",
            )

    # -------------------- 核心异步调用入口 --------------------
    async def swap_shoes(
        self,
        base_image_url: str,
        shoe_image_url: str | list[str],
        mask_url: str | None,
        prompt: str,
        *,
        size: str | None = None,
        quality: str | None = None,
        model: str | None = None,
        mask_mode: str = "mask_field",
        on_event: Callable[[str], None] | None = None,
    ) -> str:
        """异步传入（底图 URL、鞋图 URL、遮罩图 URL、提示词文本），轮询并返回最终成图 URL。

        参数:
            base_image_url: 底图（模特姿势/场景锚点，对应提示词中的 图1 / <image1>），支持 http(s) URL、本地路径或 data URL。
            shoe_image_url: 鞋款实拍图 URL（支持单张 URL，或 [主视角 URL, 辅助细节 URL] 列表，对应 图2、图3...）。
            mask_url: 遮罩图 URL（PNG 格式；为 None 时不传遮罩）。
            prompt: 结构化换鞋提示词文本。
            mask_mode: "mask_field"（默认，作为 OpenAI /edits 标准 `mask` 字段上传）或 "image_ref"（作为附加参考图上传）。
            on_event: 可选的状态进度回调。

        返回:
            成图 URL（优先返回上游产出的 https:// URL；若上游仅返回 b64_json，则在配置了 fallback_save_dir 时落盘返回 file:// URL，否则返回 data:image/png;base64,... URL）。
        """
        req_model = model or self.model
        req_size = size if (size in VALID_SIZES) else self.size
        req_quality = quality if (quality in VALID_QUALITIES) else self.quality
        shoe_urls = [shoe_image_url] if isinstance(shoe_image_url, str) else list(shoe_image_url)

        if not base_image_url or not shoe_urls:
            raise ShoeSwapError("BAD_REQUEST", "base_image_url 与 shoe_image_url 不能为空")

        # 1. 异步并发下载/读取所有输入图片字节流（顺序严格锁定：图1=底图，图2..N=鞋图）
        fetch_tasks = [self._fetch_image_part("image", base_image_url, default_name="image_01_base.png")]
        for idx, s_url in enumerate(shoe_urls, start=2):
            fetch_tasks.append(self._fetch_image_part("image", s_url, default_name=f"image_{idx:02d}_shoe.png"))
        if mask_url:
            m_field = "mask" if mask_mode == "mask_field" else "image"
            fetch_tasks.append(self._fetch_image_part(m_field, mask_url, default_name="mask.png"))

        if on_event:
            on_event(f"正在并发拉取输入素材（共 {len(fetch_tasks)} 张）...")
        parts: list[_ImagePart] = list(await asyncio.gather(*fetch_tasks))

        # 2. 构造 multipart/form-data 请求体
        fields = {
            "model": req_model,
            "prompt": prompt,
            "size": req_size,
            "quality": req_quality,
        }
        payload_bytes, content_type = _build_multipart(fields, parts)
        edits_url = f"{self.base_url}/edits"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": content_type,
        }

        if on_event:
            on_event(f"提交生图请求 -> {edits_url} (model={req_model}, size={req_size}, quality={req_quality})")

        # 3. 发送请求（带退避重试）
        resp_json = await self._call_with_retry(
            lambda: self._http_request(edits_url, data=payload_bytes, headers=headers, method="POST"),
            on_event=on_event,
        )

        # 4. 解析结果：若直接包含成图则立即提取；若返回异步任务 ID 则轮询直到完成
        direct_url = self._extract_image_url(resp_json)
        if direct_url:
            return direct_url

        task_id, poll_url = self._extract_async_task(resp_json)
        if task_id:
            return await self._poll_task_result(task_id, poll_url=poll_url, on_event=on_event)

        raise ShoeSwapError("EMPTY", "上游响应中既无图像数据也无异步任务 ID", raw=json.dumps(resp_json, ensure_ascii=False))

    # 兼容别名
    generate = swap_shoes

    # -------------------- 异步轮询逻辑 --------------------
    async def _poll_task_result(
        self,
        task_id: str,
        *,
        poll_url: str | None = None,
        on_event: Callable[[str], None] | None = None,
    ) -> str:
        """轮询上游异步生图任务状态，直至返回成图 URL 或超时失败。"""
        status_endpoint = poll_url or f"{self.base_url}/tasks/{task_id}"
        headers = {"Authorization": f"Bearer {self.api_key}", "Accept": "application/json"}
        deadline = time.monotonic() + self.timeout

        while True:
            if time.monotonic() > deadline:
                raise ShoeSwapError("TIMEOUT", f"轮询任务 {task_id} 超时 ({self.timeout}s)")

            body = await self._call_with_retry(
                lambda: self._http_request(status_endpoint, data=None, headers=headers, method="GET"),
                on_event=on_event,
            )

            status = str(
                body.get("status")
                or (body.get("data") if isinstance(body.get("data"), dict) else {}).get("status")
                or ""
            ).lower()

            if on_event and status:
                on_event(f"轮询任务 {task_id}: status={status}")

            if status in ("failed", "error", "cancelled", "canceled"):
                err_msg = body.get("error") or body.get("message") or str(body)
                raise ShoeSwapError("TASK_FAILED", f"异步生图任务失败: {err_msg}", raw=str(body))

            # 尝试提取成图（适用于 status 为 succeeded/completed/done 或 data 已就绪）
            url = self._extract_image_url(body)
            if url:
                return url

            if status and status not in ("queued", "pending", "processing", "running", "in_progress", "submitted"):
                raise ShoeSwapError("EMPTY", f"任务状态为 {status} 但未找到成图 URL", raw=str(body))

            await asyncio.sleep(self.poll_interval)

    # -------------------- 响应解析辅助 --------------------
    def _extract_image_url(self, body: dict) -> str | None:
        """从同步或轮询完成响应中提取成图 URL（兼容 url / b64_json / 嵌套 result）。"""
        if not isinstance(body, dict):
            return None

        candidates: list[dict] = []
        data_field = body.get("data")
        if isinstance(data_field, list) and data_field:
            if isinstance(data_field[0], dict):
                candidates.append(data_field[0])
        elif isinstance(data_field, dict):
            if isinstance(data_field.get("data"), list) and data_field["data"]:
                candidates.append(data_field["data"][0])
            candidates.append(data_field)

        if isinstance(body.get("output"), dict):
            candidates.append(body["output"])
        candidates.append(body)

        for item in candidates:
            for key in ("url", "image_url", "output_url", "result_url"):
                val = item.get(key)
                if isinstance(val, str) and val.startswith(("http://", "https://", "data:", "file://")):
                    return val
            if isinstance(item.get("urls"), list) and item["urls"]:
                return str(item["urls"][0])
            b64 = item.get("b64_json")
            if isinstance(b64, str) and b64:
                raw_b64 = b64.split(",", 1)[-1]
                if self.fallback_save_dir:
                    self.fallback_save_dir.mkdir(parents=True, exist_ok=True)
                    out_file = (self.fallback_save_dir / f"shoeswap_{int(time.time()*1000)}_{uuid.uuid4().hex[:6]}.png").resolve()
                    out_file.write_bytes(base64.b64decode(raw_b64))
                    return out_file.as_uri()
                return f"data:image/png;base64,{raw_b64}"
        return None

    @staticmethod
    def _extract_async_task(body: dict) -> tuple[str | None, str | None]:
        """识别异步任务 ID 与可选的状态查询 URL。"""
        if not isinstance(body, dict):
            return None, None
        inner = body.get("data") if isinstance(body.get("data"), dict) else {}
        task_id = body.get("task_id") or inner.get("task_id") or (
            body.get("id") if body.get("status") else None
        )
        poll_url = (
            body.get("status_url")
            or body.get("fetch_url")
            or inner.get("status_url")
            or inner.get("fetch_url")
        )
        return (str(task_id) if task_id else None), (str(poll_url) if poll_url else None)

    # -------------------- IO 与安全重试 --------------------
    async def _call_with_retry(self, coro_factory, on_event: Callable[[str], None] | None = None):
        for attempt in range(len(self.retry_backoff) + 1):
            try:
                return await coro_factory()
            except ShoeSwapError as exc:
                if not exc.retry_ok or attempt == len(self.retry_backoff):
                    raise
                wait_s = self.retry_backoff[attempt]
                if on_event:
                    on_event(f"{exc.message}，{wait_s}s 后第 {attempt + 1} 次重试...")
                await asyncio.sleep(wait_s)

    async def _http_request(
        self,
        url: str,
        *,
        data: bytes | None,
        headers: dict[str, str],
        method: str = "POST",
    ) -> dict:
        def _sync_call() -> dict:
            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    try:
                        raw = resp.read()
                    except http.client.IncompleteRead as exc:
                        raw = exc.partial
                        if not raw:
                            raise
                    return json.loads(raw.decode("utf-8", "replace"))
            except urllib.error.HTTPError as exc:
                err_body = exc.read().decode("utf-8", "replace")
                raise _classify_http_error(exc.code, err_body) from None
            except urllib.error.URLError as exc:
                # 读超时可能已产生上游计费，retry_ok=False 不自动重试
                raise ShoeSwapError(
                    "TIMEOUT", f"网络请求异常或超时: {exc.reason}",
                    hint="若为生图读超时可能已计费，请先核查记录再决定是否重发", retry_ok=False,
                ) from None
            except json.JSONDecodeError as exc:
                raise ShoeSwapError(
                    "DECODE", "上游返回非合法 JSON（可能大响应被截断）", raw=str(exc), retry_ok=False,
                ) from None

        return await asyncio.to_thread(_sync_call)

    async def _fetch_image_part(self, field_name: str, url_or_path: str, *, default_name: str) -> _ImagePart:
        """支持从 http(s) URL、data URL 或本地文件路径异步读取图片字节并推断 MIME。"""
        def _sync_fetch() -> _ImagePart:
            if url_or_path.startswith("data:"):
                header, b64_data = url_or_path.split(",", 1)
                mime = header.split(";")[0][5:] or "image/png"
                ext = ".png" if "png" in mime else ".jpg"
                fname = Path(default_name).with_suffix(ext).name
                return _ImagePart(field_name, fname, mime, base64.b64decode(b64_data))

            if url_or_path.startswith(("http://", "https://")):
                parsed = urllib.parse.urlparse(url_or_path)
                raw_name = os.path.basename(parsed.path) or default_name
                req = urllib.request.Request(url_or_path, headers={"User-Agent": "ShoeSwapClient/1.0"})
                with urllib.request.urlopen(req, timeout=min(self.timeout, 60)) as resp:
                    img_bytes = resp.read()
                    ct = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                ext = os.path.splitext(raw_name)[1].lower()
                mime = ct if ct.startswith("image/") else _MIME_MAP.get(ext, "image/png")
                if not ext:
                    raw_name += ".png" if "png" in mime else ".jpg"
                return _ImagePart(field_name, raw_name, mime, img_bytes)

            # 本地文件兼容（含 file:// URI）
            local_path = (
                Path(urllib.request.url2pathname(urllib.parse.urlparse(url_or_path).path))
                if url_or_path.startswith("file://")
                else Path(url_or_path)
            )
            if not local_path.is_file():
                raise ShoeSwapError("BAD_REQUEST", f"输入参考图不存在: {url_or_path}")
            ext = local_path.suffix.lower()
            mime = _MIME_MAP.get(ext, "image/png")
            return _ImagePart(field_name, local_path.name, mime, local_path.read_bytes())

        return await asyncio.to_thread(_sync_fetch)
