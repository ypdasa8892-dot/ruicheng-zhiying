(() => {
  const header = document.querySelector(".studio-header");
  const page = document.body.dataset.page;
  const icon = name => '<svg class="icon" aria-hidden="true"><use href="/static/icons.svg#' + name + '"/></svg>';
  const brand = '<img width="44" height="40" src="/static/logo.svg" alt=""><span>睿成智盈</span>';
  if (page === "delivery") {
    header.querySelector(".brand-mark").innerHTML = brand;
    return;
  }
  const links = [
    ["nav-step1","sku_new","box","商品建档","/sku/new"],
    ["workshop","mother","image","母图工坊","/mother-studio"],
    ["nav-step2","generate","stack","套图编排","#"],
    ["nav-step3","batch","select","选片交付","#"]
  ];
  header.innerHTML = `<div class="header-inner">
    <a class="brand-mark" href="/sku/new" aria-label="睿成智盈 · 新款建档">${brand}</a>
    <nav aria-label="工作台">${links.map(([id,key,mark,label,url]) =>
      `<a id="${id}" href="${url}" ${key===page?'aria-current="page"':''}>${icon(mark)}${label}</a>`).join("")}</nav>
    <div class="utilities"><span class="local">本地工作区</span>
    <a href="/channels" ${page==="channels"?'aria-current="page"':''}>${icon("settings")}通道设置</a></div>
  </div>`;
  const byId = id => document.getElementById(id);
  let activeId;
  function setSku(id) {
    activeId = Number(id) || null;
    byId("nav-step1").href = activeId ? "/sku/new?id=" + activeId : "/sku/new";
    byId("nav-step2").href = activeId ? "/generate/" + activeId : "#";
    if (page !== "generate") byId("workshop").href = activeId ? "/mother-studio?sku=" + activeId : "/mother-studio";
    if (activeId) sessionStorage.setItem("soleframe-sku",activeId);
    else sessionStorage.removeItem("soleframe-sku");
  }
  window.setStudioSku = setSku;
  if (page === "channels") setSku(sessionStorage.getItem("soleframe-sku"));
  if (page === "generate") setSku(location.pathname.split("/").pop());


  const dialog = document.createElement("dialog");
  dialog.className = "switcher";
  dialog.setAttribute("aria-labelledby","switch-title");
  dialog.setAttribute("closedby","any");
  dialog.innerHTML = `<div class="row"><h2 id="switch-title"></h2>
    <button type="button" aria-label="关闭" class="icon-btn">${icon("close")}</button></div>
    <input type="search" aria-label="搜索档案" placeholder="搜索款号或鞋型" autofocus>
    <div class="options" aria-live="polite"></div>`;
  document.body.append(dialog);
  const results = dialog.querySelector(".options");
  const search = dialog.querySelector("input");
  const title = byId("switch-title");
  dialog.querySelector("button").onclick = () => dialog.close();
  let version = 0;
  async function getItems(url) {
    const res = await fetch(url);
    if (!res.ok) throw Error();
    return (await res.json()).items;
  }
  function entry(label,detail,href,photo) {
    const item = document.createElement(href ? "a" : "button");
    if (href) item.href = href;
    if (photo) {
      const img = new Image();
      img.src = photo;
      img.alt = "";
      img.loading = "lazy";
      item.append(img);
    }
    const body = document.createElement("span");
    const sub = document.createElement("small");
    sub.textContent = detail;
    body.append(label,sub);
    item.append(body);
    item.insertAdjacentHTML("beforeend",icon("arrow"));
    results.append(item);
    return item;
  }
  async function choose(mode,id) {
    const request = ++version;
    search.hidden = !!id;
    search.value = "";
    search.oninput = null;
    results.textContent = "正在读取…";
    title.textContent = id ? "选择出图批次" : {edit:"历史档案",generate:"选择出图款号",batch:"选择交付款号"}[mode];
    if (!dialog.open) dialog.showModal();
    try {
      const items = await getItems(id ? "/api/skus/"+id+"/batches" : "/api/skus?limit=100");
      if (request !== version) return;
      if (id) {
        results.replaceChildren();
        const back = entry("切换款号","查看其他商品的批次");
        back.onclick = () => choose("batch");
        if (!items.length) entry("暂无出图批次","前往套图编排，选择底图并开始制作","/generate/"+id);
        for (const b of items) {
          entry("批次 #"+b.id+" · "+b.created_at, "完成 "+b.done_count+" / "+b.total_count+" 张 · 入选 "+b.selected_count+" 张"+(b.status==="failed"?" · 有异常":""), "/batch/"+b.id);
        }
        back.focus();
        return;
      }
      function render() {
        results.replaceChildren();
        const filter = search.value.trim().toLowerCase();
        for (const s of items.filter(s => (s.sku_code+" "+s.category).toLowerCase().includes(filter))) {
          const path = mode==="edit" ? "/sku/new?id="+s.id : mode==="generate" ? "/generate/"+s.id : "";
          const row = entry(s.sku_code,s.category+" · "+s.created_at.slice(0,10),path,s.image_angle45||s.image_side||s.image_front);
          if (!path) row.onclick = () => choose("batch",s.id);
        }
        if (!results.childElementCount) {
          if (filter) results.textContent = "没有匹配的档案，请尝试其他款号。";
          else entry("还没有商品档案","新建第一款商品","/sku/new");
        }
      }
      search.oninput = render;
      render();
      search.focus();
    } catch {
      results.textContent = "读取失败，请检查本地服务。";
      entry("重新读取","").onclick = () => choose(mode,id);
    }
  }
  byId("open-archive")?.addEventListener("click", () => choose("edit"));
  header.querySelector("nav").onclick = e => {
    const link = e.target.closest("a");
    if (!link || e.ctrlKey || e.metaKey) return;
    if (link.getAttribute("aria-current")) {
      e.preventDefault();
      if (page === "batch") choose("batch",activeId);
      else if (page === "generate") choose("generate");
      else if (page === "sku_new") choose("edit");
      else window.scrollTo({top:0});
    } else if (link.id === "nav-step3") {
      e.preventDefault();
      choose("batch",activeId);
    } else if (link.getAttribute("href")==="#") {
      e.preventDefault();
      choose("generate");
    }
  };
})();
