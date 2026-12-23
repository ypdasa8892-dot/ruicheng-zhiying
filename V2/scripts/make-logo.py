"""
把设计稿 LOGO 处理成网页可用的透明 PNG 与 favicon。

用法：
  1. 把设计原图放到 图标/ 目录（任意尺寸 PNG/JPG 均可）
  2. 运行： python scripts/make-logo.py
  3. 产物在 public/img/，页面会自动使用（无需改代码）

处理逻辑：
  - 从四角取背景色（原图通常是灰色）
  - 用 flood fill 只把"从边缘连通进来的背景"变透明，
    这样 LOGO 内部的白色部分不会被误删
  - 边缘按色差做软过渡，保留抗锯齿
  - 自动裁掉多余透明边 + 补成正方形，保证不同尺寸不变形
"""

from PIL import Image, ImageFilter
import numpy as np
from collections import deque
import os
import sys
import glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.join(ROOT, "图标")
OUT_DIR = os.path.join(ROOT, "public", "img")

# 允许用命令行指定源文件
if len(sys.argv) > 1:
    SRC = sys.argv[1]
else:
    cands = sorted(glob.glob(os.path.join(SRC_DIR, "*")),
                   key=os.path.getmtime, reverse=True)
    cands = [c for c in cands if c.lower().endswith((".png", ".jpg", ".jpeg", ".webp"))]
    if not cands:
        print("图标/ 目录里没有找到图片")
        sys.exit(1)
    SRC = cands[0]

os.makedirs(OUT_DIR, exist_ok=True)

img = Image.open(SRC).convert("RGB")
w, h = img.size
print(f"源文件：{os.path.basename(SRC)}  {w}x{h}")

arr = np.asarray(img).astype(np.int16)

# ---------- 1. 估计背景色（四角取样中位数） ----------
k = max(4, min(20, w // 20, h // 20))
corners = [
    arr[:k, :k].reshape(-1, 3),
    arr[:k, -k:].reshape(-1, 3),
    arr[-k:, :k].reshape(-1, 3),
    arr[-k:, -k:].reshape(-1, 3),
]
bg = np.median(np.vstack(corners), axis=0)
print(f"背景色：RGB({bg[0]:.0f}, {bg[1]:.0f}, {bg[2]:.0f})")

diff = np.sqrt(((arr - bg) ** 2).sum(axis=2))

# ---------- 2. 从四边 flood fill，只标记"连通的背景" ----------
TOL = 26
is_bg_like = diff < TOL

outside = np.zeros((h, w), dtype=bool)
dq = deque()

for x in range(w):
    for y in (0, h - 1):
        if is_bg_like[y, x] and not outside[y, x]:
            outside[y, x] = True
            dq.append((y, x))
for y in range(h):
    for x in (0, w - 1):
        if is_bg_like[y, x] and not outside[y, x]:
            outside[y, x] = True
            dq.append((y, x))

while dq:
    y, x = dq.popleft()
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        ny, nx = y + dy, x + dx
        if 0 <= ny < h and 0 <= nx < w and not outside[ny, nx] and is_bg_like[ny, nx]:
            outside[ny, nx] = True
            dq.append((ny, nx))

print(f"外部背景占比：{outside.mean() * 100:.1f}%")

# ---------- 3. alpha：内部全不透明，外部按色差软过渡 ----------
alpha = np.ones((h, w), dtype=np.float32)
FULL = TOL * 2.2
edge_alpha = np.clip((diff - TOL * 0.35) / (FULL - TOL * 0.35), 0.0, 1.0)
alpha[outside] = edge_alpha[outside]

rgba = np.dstack([np.asarray(img), (alpha * 255).astype(np.uint8)])
out = Image.fromarray(rgba, "RGBA")

# 轻微模糊 alpha，消除锯齿
a = out.split()[3].filter(ImageFilter.GaussianBlur(radius=0.6))
out.putalpha(a)

# ---------- 4. 裁掉多余透明边 + 补成正方形 ----------
bbox = out.split()[3].point(lambda v: 255 if v > 8 else 0).getbbox()
if bbox:
    out = out.crop(bbox)

cw, ch = out.size
side = max(cw, ch)
pad = int(side * 0.04)
canvas_side = side + pad * 2
canvas = Image.new("RGBA", (canvas_side, canvas_side), (0, 0, 0, 0))
canvas.paste(out, ((canvas_side - cw) // 2, (canvas_side - ch) // 2), out)
out = canvas

# ---------- 5. 导出多尺寸 ----------
out.resize((1024, 1024), Image.LANCZOS).save(os.path.join(OUT_DIR, "logo-1024.png"), optimize=True)
out.resize((1024, 1024), Image.LANCZOS).save(os.path.join(OUT_DIR, "logo.png"), optimize=True)
out.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT_DIR, "logo-256.png"), optimize=True)
out.resize((128, 128), Image.LANCZOS).save(os.path.join(OUT_DIR, "logo-128.png"), optimize=True)
out.resize((64, 64), Image.LANCZOS).save(os.path.join(OUT_DIR, "logo-64.png"), optimize=True)
out.resize((64, 64), Image.LANCZOS).save(
    os.path.join(OUT_DIR, "favicon.ico"), sizes=[(32, 32), (48, 48), (64, 64)]
)

print("\n已导出到 public/img/：")
for f in ["logo-1024.png", "logo-256.png", "logo-128.png", "logo-64.png", "favicon.ico"]:
    p = os.path.join(OUT_DIR, f)
    print(f"  {f:16s} {os.path.getsize(p) / 1024:7.1f} KB")
print("\n刷新浏览器即可看到新 LOGO（无需改代码）。")
