"""每张图单独启动，由 ComfyUI 的 Python 读取本机 GGUF，不载入工作流或聊天记录。"""
import base64
import io
import json
import sys
from contextlib import closing

from PIL import Image, ImageOps


def response_schema(group_scene):
    fields = {k: {"type": "string"} for k in ("景别", "视角", "姿势", "服装", "场景", "光线")}
    if group_scene:
        props = {k: {"type": "string"} for k in ("物品", "位置", "固有色", "材质")}
        props["面积百分比"] = {"type": "integer"}
        item = {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}
        groups = {k: {"type": "array", "items": item} for k in ("大占比", "小占比")}
        fields["场景"] = {"type": "object", "properties": groups, "required": list(groups),
                        "additionalProperties": False}
    return {"type": "object", "properties": fields, "required": list(fields), "additionalProperties": False}


def format_scene(groups):
    parts = []
    for key in ("大占比", "小占比"):
        items = []
        for obj in groups[key]:
            pct = obj["面积百分比"]
            area = f"约{pct}%" if 0 <= pct <= 100 else "占比不确定"
            items.append(f'{obj["物品"]}（{obj["位置"]}、{area}、{obj["固有色"]}、{obj["材质"]}）')
        parts.append(key + "：" + ("；".join(items) or "无"))
    return "；".join(parts)


def analyze(request):
    from llama_cpp import Llama
    from llama_cpp.llama_chat_format import Qwen35ChatHandler

    with Image.open(request["path"]) as image:
        image = ImageOps.exif_transpose(image).convert("RGB")
        image.thumbnail((768, 768))
        buf = io.BytesIO()
        image.save(buf, format="JPEG", quality=93)
    url = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    group_scene = "大占比" in request["instruction"] and "小占比" in request["instruction"]
    schema = response_schema(group_scene)
    instruction = request["instruction"].replace(
        "在 rewritten_prompt 中按以下六个标签逐行输出，每行用中文冒号", "用 JSON 逐项回答，使用六个中文标签为键")
    task = ("只描述陈列的鞋，服装写无，不要推测画面外的手脚。" if "本张用途：单款陈列。" in instruction
            else "仅在确实可见时描述手脚、衣袖与商品接触点。")
    if group_scene:
        task += ("场景为大占比和小占比两个数组。逐个物体独立估算可见面积，百分比填整数，空组用空数组。"
                 "不要把边角小物和承托它的背景合并。主背景和居中物件归大占比，零星边角道具归小占比。"
                 "物品只写具体品名，位置简述方位，固有色与材质分开。")
    messages = [
        {"role": "system", "content": instruction},
        {"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": url}},
            {"type": "text", "text": "用简体中文回答。逐只说明摆放位置和朝向，不抄写文字或品牌。" + task}
        ]},
    ]
    handler = Qwen35ChatHandler(mmproj_path=request["projector"], use_gpu=True, add_vision_id=True,
                                enable_thinking=False, verbose=False)
    with closing(Llama(model_path=request["model"], n_ctx=4096, n_batch=512, n_gpu_layers=-1,
                       chat_handler=handler, verbose=False)) as llm:
        result = llm.create_chat_completion(messages=messages, temperature=0.2, max_tokens=1200 if group_scene else 800,
            reasoning_budget=0, response_format={"type": "json_object", "schema": schema})
        fields = json.loads(result["choices"][0]["message"]["content"])
        if group_scene:
            fields["场景"] = format_scene(fields["场景"])
        return {k: fields[k].strip() for k in schema["required"]}


if __name__ == "__main__":
    # llama.cpp 可能在标准输出中写入动态库加载信息。
    print("SOLEFRAME_RESULT=" + json.dumps(analyze(json.load(sys.stdin))), flush=True)
