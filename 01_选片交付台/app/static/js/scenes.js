(() => {
  "use strict";
  const byId = id => document.getElementById(id);
  const setId = new URLSearchParams(location.search).get("set");
  const text = (tag,value) => {
    const node=document.createElement(tag);
    node.textContent=value;
    return node;
  };
  function link(id) {
    const url=new URL(location.href);
    for (const param of ["set","plan","batch","mother","upload"]) url.searchParams.delete(param);
    if (id) url.searchParams.set("set",id);
    return url;
  }
  async function browse() {
    const target=byId("scene-chooser");
    target.hidden=false;
    target.setAttribute("aria-busy",true);
    target.textContent="正在读取场景模板…";
    const res=await fetch("/api/scene-sets");
    if (!res.ok) throw Error("无法读取场景目录，请刷新。");
    const {items}=await res.json();
    target.removeAttribute("aria-busy");
    const bar=document.createElement("div");
    bar.className="row scene-tools";
    const name=text("h2","选择场景模板");
    const count=text("span","");
    const filter=document.createElement("input");
    filter.type="search";
    filter.placeholder="搜索款号、鞋型、场景";
    filter.setAttribute("aria-label",filter.placeholder);
    const full=text("button","含全身图");
    full.className="filter-switch";
    full.setAttribute("aria-pressed","false");
    const tools=document.createElement("div");
    tools.className="toolbar-inline";
    tools.append(filter,full);
    name.append(count);
    bar.append(name,tools);
    const grid=document.createElement("div");
    grid.className="scene-grid";
    target.replaceChildren(bar,grid);
    const tiles=items.map(s=>{
      const tile=document.createElement("a");
      tile.className="scene-tile";
      tile.href=link(s.id);
      const cover=document.createElement("div");
      cover.className="scene-cover"+(s.groups["全身穿搭"]?" portrait":"");
      for (const url of s.covers) {
        const img=new Image();
        img.loading="lazy";img.alt="";img.src=url;
        cover.append(img);
      }
      if (!s.covers.length) cover.textContent="全部已隐藏，进入管理";
      const title=text("strong",s.title);
      title.append(text("span",s.count+" 张"));
      tile.append(cover,title,text("small",[s.kind,s.scene,s.groups["全身穿搭"]?"含全身图":"无全身图"].join(" · ")));
      grid.append(tile);
      return [tile,s];
    });
    const empty=text("p",items.length?"没有匹配的套系，请调整筛选条件。":"请将每套图片分别放进「场景模板」下的独立文件夹。");
    grid.append(empty);
    function draw() {
      const term=filter.value.trim().toLowerCase();
      let n=0;
      for (const [tile,s] of tiles) {
        tile.hidden=!(s.title+s.kind+s.scene).toLowerCase().includes(term) ||
          (full.matches("[aria-pressed=true]") && !s.groups["全身穿搭"]);
        if (!tile.hidden) n++;
      }
      count.textContent=n+" 套";
      empty.hidden=n>0;
    }
    filter.oninput=draw;
    full.onclick=()=>{full.setAttribute("aria-pressed",!full.matches("[aria-pressed=true]"));draw();};
    draw();
  }
  function detail(scene) {
    const bar=byId("scene-bar");
    bar.hidden=false;
    const back=text("a","‹  切换套系");
    back.className="btn";
    back.href=link();
    bar.append(back,text("strong",scene.title),text("span",scene.scene+" · "+scene.count+" 张可用"+(scene.groups["全身穿搭"]?"":" · 无全身图")));
    const panels=scene.boards||[];
    if (panels.length) {
      const btn=text("button","详情版式 · "+panels.length);
      btn.onclick=()=>versions(panels,"本套详情版式 · 仅供预览");
      bar.append(btn);
    }
    const cross=byId(document.body.dataset.page==="mother"?"nav-step2":"workshop");
    if (cross && cross.getAttribute("href")!=="#") {
      const url=new URL(cross.href);
      url.searchParams.set("set",scene.id);
      cross.href=url;
    }
  }
  function versions(list,title,onPick,source) {
    const d=document.createElement("dialog");
    d.className="scene-versions";
    const head=document.createElement("div");
    head.className="row";
    const close=text("button","关闭");
    close.onclick=()=>d.close();
    head.append(text("h2",title),close);
    const img=new Image();
    img.alt=title;
    const controls=document.createElement("div");
    controls.className="toolbar-inline";
    let index=Math.max(0,list.findIndex(t=>t.url===source));
    function show(i) {
      index=i;img.src=list[i].url;
      Array.from(controls.children).forEach((b,j)=>b.setAttribute("aria-pressed",i===j));
    }
    list.forEach((v,i)=>{
      const b=text("button",(i+1)+" · "+v.role+" "+v.size);
      b.onclick=()=>show(i);
      controls.append(b);
    });
    d.append(head,img,controls);
    if (onPick) {
      const choose=text("button","使用此版本");
      choose.className="btn-primary";
      choose.onclick=()=>{onPick(list[index].url);d.close();};
      d.append(choose);
    }
    d.onclose=()=>d.remove();
    show(index);
    document.body.append(d);
    window.enableStudioZoom(d);
    d.showModal();
  }
  window.SceneSets={browse,detail,versions,id:setId};
})();
