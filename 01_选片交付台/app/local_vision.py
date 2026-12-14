"""每张图单独启动，由 ComfyUI 的 Python 读取本机 GGUF，不载入工作流或聊天记录。"""
import base64
import io
import json
import sys
from contextlib import closing

from PIL import Image, ImageOps
from llama_cpp import Llama
from llama_cpp.llama_chat_format import Qwen35ChatHandler


def analyze(request):
    with Image.open(request["path"]) as image:
        image = ImageOps.exif_transpose(image).convert("RGB")
        image.thumbnail((768, 768))
        buf = io.BytesIO()
        image.save(buf, format="JPEG", quality=93)
    url = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    keys = ("景别", "视角", "姿势", "服装", "场景", "光线")
    schema = {"type": "object", "properties": {k: {"type": "string"} for k in keys},
              "required": list(keys), "additionalProperties": False}
    instruction = request["instruction"].replace(
        "在 rewritten_prompt 中按以下六个标签逐行输出，每行用中文冒号", "用 JSON 逐项回答，使用六个中文标签为键")
    messages = [
        {"role": "system", "content": instruction},
        {"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": url}},
            {"type": "text", "text": "用简体中文逐项回答。即使只有手臂也要描述衣袖。姿势一项请按要求描述手脚与商品的空间关系，逐只说明摆放位置、朝向和接触点。不要抄写文字或品牌。禁止英文。"}
        ]},
    ]
    handler = Qwen35ChatHandler(mmproj_path=request["projector"], use_gpu=True, add_vision_id=True,
                                enable_thinking=False, verbose=False)
    with closing(Llama(model_path=request["model"], n_ctx=4096, n_batch=512, n_gpu_layers=-1,
                       chat_handler=handler, verbose=False)) as llm:
        result = llm.create_chat_completion(messages=messages, temperature=0.2, max_tokens=800,
            reasoning_budget=0, response_format={"type": "json_object", "schema": schema})
        fields = json.loads(result["choices"][0]["message"]["content"])
        return {k: fields[k].strip() for k in keys}


if __name__ == "__main__":
    # llama.cpp 可能在标准输出中写入动态库加载信息。
    print("SOLEFRAME_RESULT=" + json.dumps(analyze(json.load(sys.stdin))), flush=True)
