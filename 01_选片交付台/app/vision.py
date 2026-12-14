"""仅在本机分析白底图配色，提供可修订的商品描述。"""
import asyncio
from pathlib import Path


def _detect_dominant_shoe_color(img_paths: list[Path]) -> tuple[str, str]:
    """从白底图中剔除近白背景像素，提取鞋体主色名称与明暗质感提示。"""
    try:
        from PIL import Image

        r_sum = g_sum = b_sum = count = 0
        hi_count = 0
        for p in img_paths[:2]:
            with Image.open(p) as im:
                small = im.convert("RGB").resize((96, 96))
                for r, g, b in small.getdata():
                    # 排除白底及近白阴影像素
                    if r > 232 and g > 232 and b > 232:
                        continue
                    r_sum += r
                    g_sum += g
                    b_sum += b
                    count += 1
                    if max(r, g, b) > 210:
                        hi_count += 1
        if count < 30:
            return "深色系（请核对具体色名）", "自然哑光皮质"

        ar, ag, ab = r_sum / count, g_sum / count, b_sum / count
        lum = 0.299 * ar + 0.587 * ag + 0.114 * ab
        gloss = "带有明显高光反射（偏漆皮/亮面或含金属亮饰）" if (hi_count / count) > 0.08 else "细腻哑光/微纹质感"

        if lum < 48:
            color = "经典黑色"
        elif lum > 178 and abs(ar - ag) < 22 and (ar - ab) < 32:
            color = "奶白色 / 米白浅灰系"
        elif ar > ag + 22 and ag > ab + 12:
            color = "暖棕色 / 焦糖棕系" if lum > 95 else "深咖啡棕色"
        elif ar > ag + 35 and ar > ab + 35:
            color = "酒红 / 复古红棕系"
        elif abs(ar - ag) < 16 and abs(ag - ab) < 16:
            color = "中性炭灰 / 银灰系"
        elif ag >= ar - 10 and ag > ab + 25:
            color = "芥末黄 / 暖卡其系"
        else:
            color = "柔和米杏 / 低饱和藕粉系"
        return color, gloss
    except Exception:
        return "实拍原色（请核对具体色名）", "细腻皮面质感"


def _local_fallback_truth_card(sku_code: str, category: str, img_paths: list[Path]) -> str:
    color_name, gloss_hint = _detect_dominant_shoe_color(img_paths)
    presets = {
        "玛丽珍/浅口单鞋": (
            "圆润或微尖浅口轮廓，前帮线条利落不臃肿",
            "脚背横跨纤细一字扣带（请核对外侧针扣形状、蝴蝶结或铆钉颗数），带尾收贴于外侧",
            "轻薄平底或低跟结构，深色贴地外底，鞋沿包边走线规整",
        ),
        "勃肯/乐福": (
            "宽适圆方头/圆头包头前掌，前端弧度饱满",
            "鞋面宽幅扣带或乐福马衔扣/搭扣结构（请核对金属扣形状与表面纹理）",
            "厚实软木/橡胶复合平底，边缘外露压线清晰，全掌厚底贴地",
        ),
        "短靴": (
            "立体挺括鞋头轮廓（请确认方圆头或微尖头几何边线），踝上自然堆褶",
            "靴筒外侧扣带或五金装饰（请确认扣环形状、铆钉排布及拉链位置）",
            "稳固粗跟/厚底靴底结构，后跟垂直度端正，底纹防滑齿清晰",
        ),
        "高跟/猫跟": (
            "修长纤巧尖头浅口轮廓，前端收窄利落，V口/浅口露脚背比例修长",
            "鞋头蝴蝶结、纤细T带或踝带金属小方扣（请核对具体装饰件数量与位置）",
            "纤细猫跟/高跟立柱支撑稳定，前掌薄底贴地，鞋跟高度比例准确",
        ),
    }
    toe_desc, buckle_desc, sole_desc = presets.get(
        category,
        ("标准实拍鞋头几何轮廓", "按实拍图保留帮面扣件与装饰细节", "按实拍图保留鞋底厚度与跟高比例"),
    )
    tag = f"（{sku_code} · {category}）" if sku_code else f"（{category}）"
    return (
        f"1. 配色与材质：{tag}帮面主色为{color_name}，呈现{gloss_hint}，暗部保留真实材质层次。\n"
        f"2. 鞋头轮廓：{toe_desc}。\n"
        f"3. 扣件与装饰：{buckle_desc}。\n"
        f"4. 鞋底与跟型：{sole_desc}。\n"
        f"5. 左右脚对称：左右两只严格互为镜像，外侧扣针/带尾朝向车身外侧，内侧保持干净收边。"
    )


async def generate_truth_card(
    sku_code: str,
    category: str,
    slot_paths: list[tuple[str, Path]],
) -> dict[str, str]:
    """异步提取商品事实描述文本。"""
    text = await asyncio.to_thread(_local_fallback_truth_card, sku_code, category, [p for _, p in slot_paths])
    return {"truth_card": text, "source": "local_analysis"}
