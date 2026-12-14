"""仅为工作台启动本机 ComfyUI。使用独立目录，不动日常工作流和启动配置。"""
import os
import socket
import subprocess
import sys
from pathlib import Path

from comfyui_client import comfy_home, vision_files


def command(directory):
    python, _, _ = vision_files()
    root = comfy_home()
    if not python.is_file() or not (root / "main.py").is_file():
        raise SystemExit("找不到 ComfyUI，请将 SOLEFRAME_COMFY_HOME 设置为 main.py 所在目录。")
    args = [str(python), "-s", "main.py", "--port", "8188", "--offline",
            "--disable-all-custom-nodes", "--whitelist-custom-nodes", "Goohaitools-comfyui",
            "--disable-auto-launch", "--cache-none", "--disable-cuda-malloc", "--fast-disk"]
    for name in ("user", "input", "output", "temp"):
        path = directory / name
        path.mkdir(parents=True, exist_ok=True)
        args.extend([f"--{name}-directory", str(path)])
    return args, root


def main():
    with socket.socket() as sock:
        sock.settimeout(1)
        if sock.connect_ex(("127.0.0.1", 8188)) == 0:
            raise SystemExit("8188 端口已被占用，请先关闭原来的 ComfyUI 再启动兼容模式。")
    args, root = command(Path(os.environ["LOCALAPPDATA"]) / "SoleFrame" / "ComfyUI")
    print("正在启动工作台专用出图服务，首次加载请稍候。出现 127.0.0.1:8188 后即可重试母图。", flush=True)
    return subprocess.call(args, cwd=root, env={**os.environ, "PYTHONUTF8": "1"})


if __name__ == "__main__":
    sys.exit(main())
