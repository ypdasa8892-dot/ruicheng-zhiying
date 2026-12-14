# -*- coding: utf-8 -*-
"""本地启动入口：鞋靴电商内部批量生图与选片交付台。"""
from __future__ import annotations

import os
import socket
import sys
import threading
import time
import urllib.request
import webbrowser

import uvicorn

HOST = "127.0.0.1"
PORT = 8000
URL = f"http://{HOST}:{PORT}/sku/new"


def _is_port_open(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex((host, port)) == 0


def _open_browser_when_ready() -> None:
    for _ in range(50):
        try:
            with urllib.request.urlopen(f"http://{HOST}:{PORT}/api/meta", timeout=1) as resp:
                if resp.status == 200:
                    webbrowser.open(URL)
                    return
        except Exception:
            time.sleep(0.3)
    webbrowser.open(URL)


def main() -> None:
    auto_open = "--open" in sys.argv and os.getenv("STUDIO_NO_BROWSER") != "1"

    # 若服务已在运行，直接打开浏览器，避免端口冲突闪退
    if _is_port_open(HOST, PORT):
        print(f"服务已在运行，正在打开浏览器：{URL}")
        webbrowser.open(URL)
        return

    print("==================================================")
    print("  睿成智盈 · 鞋靴影像工作台")
    print(f"  访问地址：{URL}")
    print("  关闭本窗口即可停止本地服务")
    print("==================================================")

    if auto_open:
        threading.Thread(target=_open_browser_when_ready, daemon=True).start()

    try:
        uvicorn.run("app.main:app", host=HOST, port=PORT, reload=False)
    except Exception as exc:
        print(f"\n[启动失败] {exc}")
        input("按回车键退出...")


if __name__ == "__main__":
    main()
