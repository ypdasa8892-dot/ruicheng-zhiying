(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const base = "/api/mother/batches";
  const picked = new Set();
  let skus = [], photos = [], uploads = [], group = "全身穿搭", page = 0;
  let selected = false, managing = false, hidden = false, view = [], colorUrl = "";
  let current, revision = 0, timer, busy = false, swapping = false;
  let needsRestart=false;
  const size = () => matchMedia("(max-width:780px)").matches ? 6 : 12;
  const visible = () => photos.filter(t=>!t.hidden);
  const sceneId=SceneSets.id;
  const uploadMode=!sceneId && params.has("upload");
  let variants={};
  const draftKey = "ref-set-"+(sceneId||"upload")+"-"+(params.get("plan") || params.get("sku") || "new");
  const marks = new Map();
  async function api(url,options) {
    const res = await fetch(url,options);
    const data = await res.json();
    if (!res.ok) throw Error(typeof data.detail==="string" ? data.detail : "请检查提交的数据");
    return data;
  }
  const post = (url,data) => api(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  const button = (text,action) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn-compact";
    b.textContent = text;
    b.onclick = action;
    return b;
  };
  function picture(url,title) {
    const img = new Image();
    img.src=url;
    img.alt=title;
    img.loading="lazy";
    return img;
  }
  function zoom(url,title) {
    $("zoom-title").textContent=title;
    $("zoom").querySelector("img").src=url;
    $("zoom").showModal();
  }
  function skuOptions(el,category,id,placeholder) {
    el.replaceChildren(new Option(placeholder,""));
    for (const s of skus.filter(s=>s.category===category)) el.add(new Option(s.sku_code,s.id,false,s.id===Number(id)));
  }
  function setCategory(id) {
    const s=skus.find(x=>x.id===Number(id));
    if (s) $("category").value=s.category;
    skuOptions($("sku"),$("category").value,s?.id,"稍后添加");
    syncNavigation(s?.id);
  }
  function syncNavigation(id) {
    window.setStudioSku(id);
    if(id && sceneId) $("nav-step2").href="/generate/"+id+"?set="+sceneId;
    if (sceneId) {
      const back=$("scene-bar").querySelector("a");
      if (back) back.href="/mother-studio"+(id?"?sku="+id:"");
    }
  }
  $("category").onchange=()=>{ setCategory(); colorUrl=""; sync(); };
  $("sku").onchange=()=>{ syncNavigation($("sku").value); colorUrl=""; sync(); };
  const guidance={
    "70%":"加强材质纹理，适当调整大件家具款式。",
    "75%":"适度调整材质和局部款式。",
    "80%":"尽量沿用原款式，微调材质细节。"
  };
  let lastCount=0;
  function sync() {
    const amount=$("amount");
    if (picked.size!==lastCount && (!picked.size || Number(amount.value)<=Math.max(1,lastCount))) amount.value=Math.max(1,picked.size);
    lastCount=picked.size;
    amount.min=Math.max(1,picked.size);
    const count=Number(amount.value);
    $("repeat").hidden=!picked.size || count<=picked.size;
    $("repeat").textContent="按已选顺序轮换 "+picked.size+" 张参考图，每张独立反推，保留大景原色和小件品类。";
    $("stats").textContent=uploadMode?uploads.length+" 张上传图":visible().length+" 张可用";
    const needColor=photos.some(t=>picked.has(t.key)&&t.group==="多色对比") && !colorUrl;
    const optional=photos.some(t=>!t.hidden&&t.group==="多色对比");
    $("selection-tip").hidden=!optional;
    $("selection-tip").textContent=needColor?"已包含多色对比，换鞋时需要同款异色实拍。":colorUrl?"本套已带入异色实拍。":"默认选单色构图。点「选整套」可加入多色对比。";
    $("clear").disabled=!picked.size || busy;
    $("start").disabled=needsRestart || busy || !picked.size || !amount.validity.valid;
    if (!amount.validity.valid && picked.size) {
      $("repeat").hidden=false;
      $("repeat").textContent="制作张数请填 "+picked.size+" 到 50 之间的整数。";
    }
    $("start").textContent=busy ? "正在提交…" : picked.size ? "反推并制作 "+count+" 张母图" : "请选择参考图";
    $("selected").textContent="仅看已选 · "+picked.size;
    $("selected").title="每批最多 50 张";
    $("upload-label").hidden=!uploads.some(t=>picked.has(t.key));
    const hint=guidance[$("fidelity").value];
    if ($("variation").textContent!==hint) $("variation").textContent=hint;
    if (!$("workspace").hidden) sessionStorage.setItem(draftKey,JSON.stringify({
      keys:[...picked],uploads,variants,category:$("category").value,sku:$("sku").value,colorUrl,
      count,unify:$("unify").value, fidelity:$("fidelity").value, uploadGroup:$("upload-group").value
    }));
  }
  $("amount").oninput=sync;
  for (const id of ["unify","fidelity","upload-group"]) $(id).onchange=sync;
  function toggle(t,b) {
    if (picked.has(t.key)) picked.delete(t.key);
    else if (picked.size>=50) return $("make-error").textContent="单批最多 50 张，可分批制作。";
    else picked.add(t.key);
    $("make-error").textContent="";
    if (selected) {
      const i=view.indexOf(t);
      render();
      const remaining=$("refs").querySelectorAll(".shot-pick");
      (remaining[i] || remaining[remaining.length-1] || $("selected")).focus({preventScroll:true});
      return;
    }
    b.setAttribute("aria-pressed",picked.has(t.key));
    sync();
  }
  function card(t) {
    const root=document.createElement("article");
    root.className="shot";
    const b=button("",()=>toggle(t,b));
    b.className="shot-pick";
    b.setAttribute("aria-pressed",picked.has(t.key));
    const label=document.createElement("strong"),meta=document.createElement("small");
    label.textContent=t.pose;
    meta.textContent=[t.angle,t.outfit||t.scene].filter(Boolean).join(" · ");
    if(t.variants?.length>1) meta.textContent=t.angle+" · "+t.variants.length+" 个版本";
    b.append(picture(t.url,t.pose),label,meta);
    if (managing) {
      b.onclick=()=>zoom(t.url,t.pose);
      const edit=button(t.hidden?"恢复到图库":"隐藏此图",async()=>{
        edit.disabled=true;
        try {
          await api("/api/references/"+t.key+"?hidden="+!t.hidden,{method:"PUT"});
          t.hidden=!t.hidden;
          picked.delete(t.key);
          render();
        } catch(e) { $("make-error").textContent=e.message;edit.disabled=false; }
      });
      root.append(b,edit);
    } else {
      const large=button("⤢",()=>t.variants?.length>1 ?
        SceneSets.versions(t.variants,t.pose,url=>{t.url=variants[t.key]=url;render();},t.url) : zoom(t.url,t.pose));
      large.className="shot-zoom";
      large.innerHTML='<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6M10 7v6m-3-3h6"/></svg>';
      large.setAttribute("aria-label","放大 "+t.pose);
      root.append(b,large);
    }
    return root;
  }
  function render(reset=false) {
    if (reset) page=0;
    const all=photos.concat(uploads);
    const byKey=new Map(all.map(t=>[t.key,t]));
    const list=selected ? [...picked].map(k=>byKey.get(k)).filter(Boolean) :
      all.filter(t=>(group==="全部"||t.group===group) && !!t.hidden===hidden);
    page=Math.min(page,Math.max(0,Math.ceil(list.length/size())-1));
    view=list.slice(page*size(),(page+1)*size());
    for (const b of $("groups").children) {
      b.setAttribute("aria-pressed",!selected && b.textContent===group);
      if (b.textContent==="我的上传") b.hidden=!uploads.length || managing;
    }
    $("manage").setAttribute("aria-pressed",managing);
    $("hidden").hidden=!managing;
    $("hidden").setAttribute("aria-pressed",hidden);
    $("selected").setAttribute("aria-pressed",selected);
    $("selected").hidden=managing;
    $("upload").hidden=!uploadMode;
    $("manage").hidden=uploadMode;
    $("all-in-set").hidden=managing||uploadMode;
    $("pick-page").hidden=managing||selected;
    $("pick-page").disabled=!view.length;
    $("refs").classList.toggle("managing",managing);
    $("filter-info").textContent=(selected?"本次参考":group)+" · "+list.length+" 张"+(managing?"　隐藏后不参与套图配齐":"");
    $("refs").replaceChildren(...view.map(card));
    if (!view.length) $("refs").textContent=selected?"尚未选图，点击上方用途查看参考。":hidden?"本组没有隐藏图片。":"本组暂无可用参考。";
    $("ref-pages").hidden=list.length<=size();
    $("back").disabled=!page;
    $("forward").disabled=(page+1)*size()>=list.length;
    $("page").textContent=(page+1)+" / "+Math.ceil(list.length/size());
    sync();
  }
  $("manage").onclick=()=>{
    managing=!managing;selected=hidden=false;
    if (group==="我的上传") group="全身穿搭";
    render(true);
  };
  $("hidden").onclick=()=>{hidden=!hidden;render(true);};
  $("selected").onclick=()=>{selected=!selected;render(true);};
  $("clear").onclick=()=>{picked.clear();selected=false;colorUrl="";render(true);};
  $("all-in-set").onclick=()=>{
    for (const t of visible()) if (picked.size<50) picked.add(t.key);
    selected=true;render(true);
  };
  $("pick-page").onclick=()=>{
    for (const t of view) if (picked.size<50) picked.add(t.key);
    render();
  };
  for (const id of ["back","forward"]) $(id).onclick=()=>{
    page+=id==="back"?-1:1;
    render();
    $("reference-panel").scrollIntoView();
  };
  $("upload").onclick=()=>$("files").click();
  async function upload(file,url="/api/uploads") {
    const body=new FormData();
    body.append("file",file);
    return (await api(url,{method:"POST",body})).url;
  }
  async function addFiles(files) {
    if (!uploadMode) return $("make-error").textContent="上传图请单独新建套系，避免混用。";
    if (!files.length || busy) return;
    if (files.length+picked.size>50) return $("make-error").textContent="每批最多 50 张，请减少本次上传数量。";
    busy=true;
    $("upload").disabled=true;
    $("make-error").textContent="";
    try {
      for (const [i,file] of files.entries()) {
        $("upload").textContent="上传中 "+(i+1)+" / "+files.length;
        $("start").disabled=true;
        const url=await upload(file,"/api/reference-upload");
        if (!uploads.some(t=>t.key===url)) uploads.push({url,key:url,group:"我的上传",pose:file.name,scene:"上传参考"});
        picked.add(url);
      }
    } catch(e) { $("make-error").textContent=e.message; }
    finally {
      $("files").value="";
      busy=$("upload").disabled=false;
      $("upload").textContent="＋ 上传参考图";
      if (group!=="我的上传") $("upload-group").value=group;
      group="我的上传";selected=managing=hidden=false;
      render(true);
    }
  }
  $("files").onchange=e=>addFiles([...e.target.files]);
  $("reference-panel").ondragover=e=>e.preventDefault();
  $("reference-panel").ondrop=e=>{e.preventDefault();addFiles([...e.dataTransfer.files]);};
  const outside=id=>$(id).selectedOptions[0]?.dataset.external==="true";
  $("make").onsubmit=async e=>{
    e.preventDefault();
    if (needsRestart || busy || !picked.size || !$("amount").checkValidity()) return;
    const keys=[...picked];
    const refs=Array.from({length:Number($("amount").value)},(_,i)=>keys[i%keys.length]);
    if ((outside("channel-choice")||outside("agent-choice")) &&
      !confirm("本批 "+refs.length+" 张图将按所选通道分别反推与制作。外部服务会收到参考图，可能产生费用。确认提交？")) return;
    busy=true;
    $("workspace").inert=$("history").disabled=true;
    $("make-error").textContent="";
    sync();
    try {
      const data=await post("/api/reference-batches",{category:$("category").value,sku_id:Number($("sku").value)||null,
        provider:$("channel-choice").value,agent:$("agent-choice").value,
        fidelity:parseInt($("fidelity").value),references:refs,set_id:sceneId,variants,unify:$("unify").value==="same",color_url:colorUrl,upload_group:$("upload-group").value});
      sessionStorage.removeItem(draftKey);
      if (params.has("plan")) sessionStorage.removeItem("reference-plan-"+params.get("plan"));
      location.replace("/mother-studio?batch="+data.id);
    } catch(e) { busy=false;$("workspace").inert=$("history").disabled=false;$("make-error").textContent=e.message;sync(); }
  };
  function draw(item,i) {
    const key=JSON.stringify(item);
    const root=marks.get(item.id)||document.createElement("article");
    if (root.dataset.key===key) return;
    root.dataset.key=key;
    if (!marks.has(item.id)) {marks.set(item.id,root);$("cards").append(root);}
    root.className="review-card "+(item.decision==="kept"?"is-selected":item.decision);
    root.classList.toggle("visual-card",!!item.ref_url);
    root.innerHTML='<div class="review-media-wrap"><button class="review-img-btn"></button></div><div class="review-meta-row"></div><div class="mother-actions"></div>';
    const view=root.querySelector("button"),done=item.status==="done";
    const title="母图 "+(i+1);
    if (done) {
      view.append(picture(item.image_url,title));
      view.onclick=()=>zoom(item.image_url,title);
    } else if (item.status==="failed" && item.ref_url) {
      const label="参考图 "+(i+1);
      view.append(picture(item.ref_url,label));
      view.onclick=()=>zoom(item.ref_url,label);
      const badge=document.createElement("span");
      badge.className="failed-ref";
      badge.textContent=label+" · "+(item.paused?"未执行":item.prompt_used?"出图失败":"反推失败");
      view.append(badge);
      const reason=document.createElement("p");
      reason.className="candidate-error";
      reason.textContent=item.error_msg?.includes("QwenImagePromptOptimizer")?
        "上次反推时，ComfyUI 未能加载视觉模型。":item.error_msg;
      root.lastChild.before(reason);
    } else {
      view.disabled=true;
      view.textContent=item.status==="failed" ? item.error_msg||"制作失败" : item.status==="pending"?(item.prompt_used?"已反推，等待出图":"等待制作"):
        item.prompt_used?"已反推，正在制作母图…":"正在读取参考图…";
    }
    root.querySelector(".review-meta-row").textContent=[String(i+1).padStart(2,"0"),item.shot,item.angle,
      item.template_id?"已送入换鞋":item.style_name].filter(Boolean).join(" · ");
    if (item.ref_url && item.prompt_used) {
      root.lastChild.append(button("查看反推",()=>{
        const dialog=$("analysis-view");
        dialog.querySelector("img").src=item.ref_url;
        dialog.querySelector("p").textContent=item.prompt_used||"暂未获得反推结果。";
        dialog.showModal();
      }));
    }
    for (const [action,label] of [["kept","保留"],["rejected","淘汰"],["redo","重做"]]) {
      if (!done && action!=="redo") continue;
      const b=button(label,async()=>{
        if (action==="redo" && !confirm("将单独重新制作这张图，外部服务可能收费。继续吗？")) return;
        b.disabled=true;
        try {
          await post("/api/mother/candidates/"+item.id,{action:item.decision===action?"pending":action});
          refresh();
        } catch(e) { $("notice").textContent=e.message;b.disabled=false; }
      });
      b.disabled=!!item.template_id || (!done && !(item.status==="failed" && action==="redo")) ||
        (action==="redo" && current.ref_strategy==="visual" && current.is_paused===undefined);
      b.setAttribute("aria-pressed",item.decision===action);
      root.lastChild.append(b);
    }
  }
  const included=()=>current.items.filter(i=>i.status==="done" && i.decision!=="rejected" && ($("scope").value==="all"||i.decision==="kept"));
  function updateScope() {
    const list=included();
    $("send").textContent="换鞋并选片 · "+list.length+" 张";
    $("send").disabled=!list.length || swapping;
    $("alt-color").hidden=!list.some(i=>i.shot==="多色对比"&&!i.color);
  }
  $("scope").onchange=updateScope;
  async function previewTarget() {
    const id=$("target").value;
    $("white-view").replaceChildren();
    $("add-sku").hidden=!!id;
    if (!id) return;
    const {sku}=await api("/api/skus/"+id);
    if (id!==$("target").value) return;
    for (const [k,url] of Object.entries(sku)) if (k.startsWith("image_") && url) {
      const b=button("",()=>zoom(url,sku.sku_code));
      b.append(picture(url,sku.sku_code));
      $("white-view").append(b);
    }
  }
  $("target").onchange=()=>previewTarget().catch(e=>$("swap-error").textContent=e.message);
  async function retry(scope) {
    const batch=current;
    if (!batch || busy || swapping) return;
    const external=batch.provider!=="comfyui" || !["comfyui","vision_local"].includes(batch.settings.agent);
    const count=scope==="one"?1:batch.items.filter(i=>i.status==="failed").length;
    if ((external || count>1) && !confirm("重新制作 "+count+" 张，已完成的图片会保留。"+
      (external?"外部服务会收到参考图，可能产生费用。":"")+"确认继续？")) return;
    busy=true;
    $("retry-panel").inert=$("apply").inert=$("history").disabled=true;
    $("retry-hint").textContent="正在提交 "+count+" 张…";
    try {
      await post(base+"/"+batch.id+"/retry",{scope});
      await refresh();
    } catch(e) { $("retry-hint").textContent=e.message; }
    finally { busy=false;$("retry-panel").inert=$("apply").inert=$("history").disabled=false; }
  }
  $("retry-one").onclick=()=>retry("one");
  $("retry-all").onclick=()=>retry("all");
  const pauseButton=$("pause-batch");
  pauseButton.onclick=async()=>{
    if (!current || pauseButton.disabled) return;
    const paused=!current.is_paused;
    clearTimeout(timer);
    ++revision;
    pauseButton.disabled=$("history").disabled=true;
    pauseButton.textContent=paused?"正在暂停…":"正在继续…";
    $("notice").textContent="";
    try {
      await post(base+"/"+current.id+"/pause",{paused});
    } catch(e) { $("notice").textContent=e.message; }
    finally {
      await refresh();
      pauseButton.disabled=$("history").disabled=false;
    }
  };
  async function refresh() {
    clearTimeout(timer);
    const version=++revision;
    const id=$("history").value;
    if (!id) return;
    try {
      const b=await api(base+"/"+id);
      if (version!==revision) return;
      if (b.id!==current?.id) {
        marks.clear();$("cards").replaceChildren();
        $("scope").value="all";
        $("code").value=$("white").value=$("alternate").value=$("swap-error").textContent="";
        skuOptions($("target"),b.category,b.sku_id,"上传新款白底图");
        $("target").disabled=!!b.sku_id;
        window.setStudioSku(b.sku_id);
        $("target").onchange();
        history.replaceState(null,"","/mother-studio?batch="+b.id);
      }
      current=b;
      const done=b.items.filter(i=>i.status==="done").length;
      const failed=b.items.filter(i=>i.status==="failed").length;
      const analyzed=b.items.filter(i=>i.prompt_used).length;
      $("result-title").textContent="#"+b.id+"　"+(b.settings.set_name||b.category);
      const paused=b.items.filter(i=>i.paused).length;
      const finished=done+failed===b.items.length;
      const active=b.items.find(i=>i.status==="processing");
      const holding=!!b.is_paused && !finished;
      $("cards").classList.toggle("is-paused",holding&&!active);
      pauseButton.hidden=finished || b.ref_strategy!=="visual" || b.is_paused===undefined;
      pauseButton.textContent=holding?"继续制作":"暂停本套";
      pauseButton.classList.toggle("btn-primary",holding);
      $("pause-state").hidden=!holding;
      $("pause-state").textContent=!holding?"":active?
        (active.prompt_used?"暂停中，当前出图完成后停止，不再提交下一张。":"暂停中，本次反推完成后会保存结果，暂不出图。"):
        "本套已暂停。已完成的母图和反推记录已保存，继续时从未完成处接着做。";
      $("progress").textContent="已反推 "+analyzed+" · 已完成 "+done+" / "+b.items.length+
        (failed>paused?" · 失败 "+(failed-paused):"")+(paused?" · 未执行 "+paused:"");
      $("meter").max=b.items.length;
      $("meter").value=done;
      const agentName=b.settings.agent==="comfyui"?"本机视觉 · Qwen":
        Array.from($("agent-choice").options).find(o=>o.value===b.settings.agent)?.text || b.settings.agent;
      const policies=b.settings.socks==="keep" ? ["原位保留鞋子","均匀平光"] : ["旧版批次，效果以各图记录为准"];
      $("source-info").textContent=b.settings.agent ? [agentName,"参考 "+b.settings.fidelity+"%",...policies].join("　·　") : "历史母图批次";
      $("retry-panel").hidden=!(finished && failed && b.ref_strategy==="visual");
      if (!$("retry-panel").hidden) {
        const errors=[...new Set(b.items.filter(i=>i.status==="failed"&&!i.paused).map(i=>i.error_msg))];
        $("retry-reason").textContent=errors.length===1?errors[0]:"还有 "+failed+" 张未完成";
        $("retry-hint").textContent=done?"重试只处理未完成项，已出图和选片结果会保留。":"原参考图和设置已保留。建议先试一张，确认效果后再继续整套。";
        $("retry-one").textContent=failed===1?"重试这张":"先试一张";
        $("retry-one").hidden=false;
        $("retry-all").hidden=failed===1;
        $("retry-all").textContent="重试未完成的 "+failed+" 张";
        if (b.is_paused===undefined) {
          $("retry-reason").textContent="重启工作台后可重试";
          $("retry-hint").textContent="请关闭旧工作台窗口，重新运行「启动交付台」，再刷新本页。原批次已保留。";
          $("retry-one").hidden=$("retry-all").hidden=true;
        }
      }
      $("apply").hidden=!done || done+failed!==b.items.length;
      updateScope();
      b.items.forEach(draw);
      if (done+failed<b.items.length) timer=setTimeout(refresh,1500);
    } catch(e) {
      if (version===revision) { $("notice").textContent=e.message;timer=setTimeout(refresh,3500); }
    }
  }
  $("send").onclick=async()=>{
    if (swapping || !included().length) return;
    if (!$("swap-choice").value) return $("swap-error").textContent="请先选择换鞋通道";
    if (!$("target").value && (!$("code").value.trim()||!$("white").files.length))
      return $("swap-error").textContent="请填写款号并上传白底图，或选择已有款号。";
    if (!$("alt-color").hidden && !$("alternate").files.length) return $("swap-error").textContent="多色对比需要另传同款异色实拍。";
    if (outside("swap-choice") && !confirm("将向外部服务发送本批母图和商品实拍，可能收费。确认换鞋？")) return;
    swapping=true;$("apply").inert=true;$("history").disabled=true;
    $("swap-error").textContent="正在提交…";
    try {
      let id=Number($("target").value);
      if (!id) {
        const url=await upload($("white").files[0]);
        const {sku}=await post("/api/skus",{sku_code:$("code").value.trim(),category:current.category,[$("slot").value]:url});
        id=sku.id;
        skus.push(sku);
        skuOptions($("target"),current.category,id,"上传新款白底图");
        $("target").onchange();
      }
      const color=$("alt-color").hidden ? included().find(i=>i.color)?.color||"" : await upload($("alternate").files[0]);
      const batch=await post(base+"/"+current.id+"/swap",{sku_id:id,include_all:$("scope").value==="all",provider:$("swap-choice").value,color_url:color});
      location.href="/batch/"+batch.id;
    } catch(e) { $("swap-error").textContent=e.message;swapping=false;$("apply").inert=false;$("history").disabled=false; }
  };
  $("new-set").onclick=()=>location.href="/mother-studio"+(current?.sku_id?"?sku="+current.sku_id:"");
  $("history").onchange=()=>{
    if (!$("history").value) return $("new-set").click();
    $("new-set").hidden=false;
    $("scene-chooser").hidden=$("scene-bar").hidden=$("manual-upload").hidden=true;
    $("workspace").hidden=true;
    $("cards").replaceChildren();
    marks.clear();
    current=null;
    $("progress").textContent="正在读取…";
    pauseButton.hidden=$("pause-state").hidden=true;
    $("retry-panel").hidden=true;
    $("result").hidden=false;
    $("apply").hidden=true;
    $("notice").textContent="";
    refresh();
  };
  async function init() {
    const [meta,data]=await Promise.all([api("/api/meta"),api(base)]);
    needsRestart=!meta.mother_pause || !meta.keep_shoes || meta.scene_policy!=="preserve_colors_and_categories";
    if(needsRestart) $("make-error").textContent="后端仍是旧版，请重启「启动交付台」并刷新，再按新规则制作母图。";
    skus=data.skus;
    for (const c of meta.categories) $("category").add(new Option(c,c));
    for (const s of meta.slots) $("slot").add(new Option(s.label,s.field));
    for (const b of data.items) $("history").add(new Option("#"+b.id+" · "+(b.sku_code||b.category)+" · "+b.created_at,b.id));
    $("history").disabled=!data.items.length;
    if (!data.items.length) $("history").firstChild.textContent="暂无历史批次";
    if (params.get("batch")) {
      $("history").value=params.get("batch");
      if ($("history").value) return $("history").onchange();
    }
    const sku=params.get("sku");
    window.setStudioSku(sku);
    const url="/mother-studio"+(sku?"?sku="+encodeURIComponent(sku):"");
    $("manual-upload").href=url+(sku?"&":"?")+"upload=1";
    if (!sceneId && !uploadMode) return SceneSets.browse();
    $("manual-upload").textContent="切换套系";
    $("manual-upload").href=url;
    $("manual-upload").hidden=!uploadMode;
    const library=uploadMode ? {items:[],groups:{}} : await api("/api/references?set_id="+encodeURIComponent(sceneId));
    photos=library.items;
    if (!uploadMode && !sku) {
      const guess=/靴/.test(library.kind) ? 2 : /高跟/.test(library.kind) ? 3 : /搭扣/.test(library.kind) ? 1 : 0;
      $("category").selectedIndex=guess;
    }
    group=uploadMode?"我的上传":"全部";
    for (const name of (uploadMode?["我的上传"]:["全部",...new Set(photos.map(t=>t.group))])) {
      $("groups").append(button(name,()=>{group=name;selected=false;render(true);}));
    }
    for (const name of ["全身穿搭","上脚角度","人物姿态","人鞋互动","单款陈列","多色对比","细节特写"]) {
      $("upload-group").add(new Option(name,name));
    }
    $("refs").removeAttribute("aria-busy");
    $("workspace").hidden=false;
    const plan=JSON.parse(sessionStorage.getItem("reference-plan-"+params.get("plan"))||"null");
    const saved=JSON.parse(sessionStorage.getItem(draftKey)||"null");
    if (saved) {
      uploads=saved.uploads;
      $("category").value=saved.category;
      if (["70%","75%","80%"].includes(saved.fidelity)) $("fidelity").value=saved.fidelity;
      $("upload-group").value=saved.uploadGroup;
    }
    setCategory(saved?.sku??params.get("sku"));
    const source=plan?.skuId===Number(params.get("sku")) && plan.setId===sceneId ? plan:null;
    if (!uploadMode) {
      SceneSets.detail(library);
      uploads=[];
      if (!library.groups["全身穿搭"]) $("unify").parentElement.hidden=true;
    }
    variants=saved?.variants||source?.variants||{};
    for (const t of photos) if (t.variants.some(v=>v.url===variants[t.key])) t.url=variants[t.key];
    colorUrl=saved?.colorUrl??source?.colorUrl??"";
    const defaults=visible().filter(t=>t.group!=="多色对比").sort((a,b)=>Number(b.group==="全身穿搭")-Number(a.group==="全身穿搭"));
    const keys=saved?.keys||source?.shot_keys||(params.has("plan")?[]:(defaults.length?defaults:visible()).slice(0,50).map(t=>t.key));
    for (const key of keys) if (visible().concat(uploads).some(i=>i.key===key)) picked.add(key);
    $("unify").value=saved?.unify || (library.groups["全身穿搭"]?"same":"each");
    $("amount").value=Math.max(1,picked.size,saved?.count||0);
    if (picked.size<keys.length && $("amount").value===String(keys.length)) $("amount").value=Math.max(1,picked.size);
    if (params.has("plan") && (!keys.length||picked.size!==keys.length)) $("notice").textContent="部分参考图不可用，请核对后再提交。";
    if (uploadMode) $("filter-info").textContent="自建套系";
    selected=!!source;
    render(true);
  }
  init().catch(e=>{$("scene-chooser").hidden=true;$("manual-upload").hidden=false;$("manual-upload").textContent="返回套系";$("manual-upload").href="/mother-studio";$("notice").textContent=e.message;$("refs").removeAttribute("aria-busy");$("stats").textContent="读取失败";});
})();
