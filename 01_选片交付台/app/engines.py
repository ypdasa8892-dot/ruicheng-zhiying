"""本机及外部出图协议。每次调用只提交一次，不自动切换通道。"""
import asyncio
import base64
import json
import mimetypes
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from app import database as db
from shoe_swap_client import _ImagePart, _build_multipart


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _send(req):
    with urllib.request.build_opener(NoRedirect).open(req, timeout=300) as response:
        return response.read()


def _request(config, text, paths):
    provider, url, name = (config[k] for k in ("provider", "base_url", "model_name"))
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + config["api_key"]}
    images = [(mimetypes.guess_type(str(p))[0] or "image/png", Path(p).read_bytes()) for p in paths]
    urls = [f"data:{mime};base64," + base64.b64encode(raw).decode() for mime, raw in images]
    if provider == "seedream":
        if not url.endswith("/images/generations"):
            url += "/images/generations"
        payload = dict(model=name, prompt=text, size="1664x2496", response_format="b64_json", watermark=False)
        if urls:
            payload["image"] = urls
    elif provider in ("banana","gateway") and url.endswith("/chat/completions"):
        content = [{"type": "text", "text": text}]
        content.extend({"type": "image_url", "image_url": {"url": u}} for u in urls)
        payload = dict(model=name, messages=[dict(role="user", content=content)], modalities=["image","text"])
    elif provider in ("banana","gateway") and (url.endswith(":generateContent") or
                                   urllib.parse.urlsplit(url).hostname == "generativelanguage.googleapis.com"
                                   or url.endswith("/v1beta")):
        if not url.endswith(":generateContent"):
            url += "/models/" + urllib.parse.quote(name.removeprefix("models/"), safe="") + ":generateContent"
        headers = {"Content-Type": "application/json", "x-goog-api-key": config["api_key"]}
        parts = [{"inlineData": {"mimeType": mime, "data": base64.b64encode(raw).decode()}}
                 for mime, raw in images]
        parts.append({"text": text})
        payload = {"contents": [{"role": "user", "parts": parts}],
                   "generationConfig": {"responseModalities": ["TEXT","IMAGE"],
                                        "imageConfig": {"aspectRatio": "2:3"}}}
    else:
        url = re.sub(r"/images(?:/edits|/generations)?$", "", url) + "/images"
        payload = dict(model=name, prompt=text, size="1024x1536")
        if images:
            parts = [_ImagePart("image[]", f"ref{i}" + (mimetypes.guess_extension(mime) or ".png"), mime, raw)
                     for i, (mime, raw) in enumerate(images)]
            body, headers["Content-Type"] = _build_multipart(payload, parts)
            return urllib.request.Request(url + "/edits", body, headers)
        url += "/generations"
    return urllib.request.Request(url, json.dumps(payload).encode(), headers)


def _decode(result):
    for item in result.get("data", []):
        if item.get("b64_json"):
            return base64.b64decode(item["b64_json"])
        if item.get("url"):
            return _download(item["url"])
    for candidate in result.get("candidates", []):
        for part in candidate.get("content", {}).get("parts", []):
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                return base64.b64decode(inline["data"])
    for choice in result.get("choices", []):
        msg = choice["message"]
        content = msg.get("content") or []
        if isinstance(content, str):
            match = re.search(r"(?:data:image/[\w.+-]+;base64,|https://)[^\s)]+", content)
            if match:
                return _download(match[0])
            content = []
        for part in (msg.get("images") or []) + content:
            entry = part.get("image_url")
            if entry:
                return _download(entry if isinstance(entry, str) else entry["url"])
    raise ValueError("未返回图片")


def _download(url):
    if url.startswith("data:image/"):
        return base64.b64decode(url.split(",", 1)[1])
    if urllib.parse.urlsplit(url).scheme != "https":
        raise ValueError("返回地址无效")
    return _send(urllib.request.Request(url))


def _cloud(config, prompt, paths, out_dir):
    if not config["api_key"] or not db.available(config):
        raise db.Conflict("通道未启用或未配置密钥")
    request = _request(config, prompt, paths)
    try:
        data = _decode(json.loads(_send(request)))
        if data.startswith(b"\x89PNG"):
            ext = ".png"
        elif data.startswith(b"\xff\xd8"):
            ext = ".jpg"
        elif data[8:12] == b"WEBP":
            ext = ".webp"
        else:
            raise ValueError("图片格式错误")
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"出图服务返回 {exc.code}，未重试，请核对服务记录") from None
    except Exception:
        raise RuntimeError("未收到有效图片，可能已计费，请先核对服务记录，未自动重试") from None
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    dest = out_dir / (uuid.uuid4().hex + ext)
    dest.write_bytes(data)
    return dest


class Engine:
    def __init__(self, provider, local):
        with db.get_conn() as c:
            db.resolve_provider(c, provider)
            self.config = dict(c.execute("SELECT * FROM ProviderConfig WHERE provider=?", (provider,)).fetchone())
        self.local = local if provider == "comfyui" else None

    async def generate_mother_image(self, prompt_text, seed, out_dir):
        if self.local:
            return await self.local.generate_mother_image(prompt_text, seed, out_dir)
        return await asyncio.to_thread(_cloud, self.config, prompt_text, [], out_dir)

    async def swap_shoes(self, **kw):
        if self.local:
            return await self.local.swap_shoes(**kw)
        paths = [kw["base_image_path"]]
        if kw.get("model_image_path"):
            paths.append(kw["model_image_path"])
        paths.extend(kw["shoe_image_paths"])
        return await asyncio.to_thread(_cloud, self.config, kw["prompt_text"], paths, kw["out_dir"])
