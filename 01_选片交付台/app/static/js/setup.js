async function checkDevice() {
  const button=document.getElementById("recheck");
  const report=document.getElementById("device-report");
  const root=document.getElementById("device-root");
  button.disabled=true;
  root.textContent="";
  report.textContent="正在检查本机文件和出图连接…";
  try {
    const res=await fetch("/api/local-device",{cache:"no-store"});
    if(!res.ok) throw new Error();
    const data=await res.json();
    root.textContent="当前目录　"+data.root;
    report.textContent="视觉反推　"+(data.missing.length?"缺少"+data.missing.join("、"):"Qwen 文件齐全")+
      "\n本地出图　"+data.render;
  } catch {
    report.textContent="未能读取本机环境。请确认工作台已重启，稍后再检查。";
  } finally {button.disabled=false;}
}
document.getElementById("recheck").onclick=checkDevice;
checkDevice();

window.configureChannels=(agents,providers)=>{
  const area=document.getElementById("channels");
  area.replaceChildren();
  const builtin={provider:"comfyui",label:"本机视觉 · Qwen",available:true};
  const setup=(vision,items)=>{
    const form=document.getElementById("channel-card").content.firstElementChild.cloneNode(true);
    const q=selector=>form.querySelector(selector);
    const {provider,base_url,secret,service}=form.elements;
    const advanced=q(".advanced"), fields=q(".config-fields"), discover=q(".discover");
    const modelField=q(".model-field"), keyField=q(".key-field"), status=q("output");
    const submit=q('[value="default"]'), disable=q('[value="disable"]');
    const key=vision?"soleframe-agent":"soleframe-default";
    let active=vision ? localStorage.getItem(key)||"comfyui" : items.find(i=>i.is_default)?.provider;
    if (!items.some(i=>i.provider===active&&i.available)) active="comfyui";
    const lookup=()=>items.find(i=>i.provider===provider.value);
    q("h2").textContent=vision?"01　看图反推":"02　制作母图与换鞋";
    const datalist=document.createElement("datalist");
    datalist.id=vision?"vision-list":"image-list";
    service.setAttribute("list",datalist.id);
    form.append(datalist);
    for (const item of items) provider.add(new Option(item.label,item.provider));
    provider.value=active;
    function draw() {
      const c=lookup();
      const local=c.provider==="comfyui", agent=c.provider==="vision_local", custom=c.provider==="gateway";
      const ready=active===c.provider;
      const flag=q(".setup-state");
      flag.textContent=ready?"当前使用":c.available?"已配置":"待配置";
      flag.classList.toggle("configured",ready);
      status.textContent="";
      q("p").textContent=local?(vision?"逐张读取参考图，优先独立运行本机 Qwen 视觉模型，无需密钥。":"使用本机 ComfyUI，默认连接 8188 端口。"):
        agent?"启动本机视觉服务后读取列表，选择能看图的模型。":
        custom?"填写服务商提供的地址、模型名与密钥。":"已预填服务地址和模型，粘贴 API Key 即可。";
      q("details").open=custom;
      fields.hidden=vision&&local;
      base_url.disabled=vision&&local;
      base_url.value=c.base_url||"";
      service.value=c.model_name||"";
      secret.value="";
      secret.placeholder=c.has_key?"已保存 "+c.api_key+"，留空保留":"粘贴 API Key";
      keyField.hidden=modelField.hidden=local;
      discover.hidden=!agent;
      datalist.replaceChildren();
      if(agent||custom) fields.insertBefore(modelField,q("details"));
      else advanced.append(modelField);
      if(agent) advanced.append(keyField);
      else fields.prepend(keyField);
      q("small").textContent=local?"出图前请确认 ComfyUI 已启动且显存可用。":
        agent?"使用本机 OpenAI 兼容接口，地址以 /v1 结尾。无需鉴权可留空密钥。":
        custom?"支持 /v1、/images/edits、/chat/completions 和 /v1beta。":
        "仅在需要更换服务地址或模型时修改。";
      disable.hidden=local||!c.available||(!vision&&ready);
      submit.disabled=vision&&local&&ready;
      submit.textContent=submit.disabled?"已使用本机视觉":"保存并使用";
      if (!vision&&local&&ready) submit.textContent="保存本机设置";
    }
    provider.onchange=draw;
    form.addEventListener("invalid",()=>{q("details").open=true;},true);
    async function request(url,method,body) {
      form.inert=true;
      try {
        const res=await fetch(url,{method,body:JSON.stringify(body),headers:{"Content-Type":"application/json"}});
        const data=await res.json();
        if (!res.ok) throw Error(typeof data.detail==="string"?data.detail:"请检查设置");
        return data;
      } finally {form.inert=false;}
    }
    discover.onclick=async()=>{
      status.textContent="正在连接本机服务…";
      try {
        const {models}=await request("/api/agents/local-models","POST",{base_url:base_url.value,api_key:secret.value});
        datalist.replaceChildren(...models.map(m=>new Option(m,m)));
        if (models.length && !models.includes(service.value)) service.value=models[0];
        status.textContent=models.length?"已读取 "+models.length+" 个模型，请确认所选模型支持图片。":"服务已连接，请先加载视觉模型。";
        service.focus();
      } catch(e) {status.textContent=e.message;q("details").open=true;}
    };
    form.onsubmit=async e=>{
      e.preventDefault();
      const c=lookup(), use=e.submitter!==disable;
      status.textContent="正在保存…";
      try {
        if (c!==builtin) {
          const data=await request("/api/channels/"+c.provider,"PUT",{base_url:base_url.value,
            api_key:secret.value,model_name:service.value,enabled:use,is_default:!vision&&use});
          for (const update of data.items) Object.assign(items.find(i=>i.provider===update.provider),update);
        }
        if (use) active=c.provider;
        else if (active===c.provider) active="comfyui";
        localStorage.setItem(key,active);
        localStorage.setItem("soleframe-channels-updated",String(Date.now()));
        draw();
        status.textContent=use?"已保存，返回工坊即可使用。":"已停用。";
      } catch(e) {status.textContent=e.message;}
    };
    draw();area.append(form);
  };
  setup(true,[builtin,...agents]);
  setup(false,providers);
};
