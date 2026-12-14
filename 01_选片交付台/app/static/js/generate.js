/* 页面 2 (/generate/[sku_id])：批量编排、异步入队与实时轮询骨架屏进度 */
(() => {
  "use strict";

  const skuId = Number(window.location.pathname.split("/").filter(Boolean).pop());
  const motherId = Number(new URLSearchParams(location.search).get("mother"));
  document.getElementById("workshop").href = "/mother-studio?sku=" + skuId + (motherId ? "&batch=" + motherId : "");
  const editUrl = `/sku/new?id=${skuId}`;

  const navStep1 = document.getElementById("nav-step1");
  const navStep3 = document.getElementById("nav-step3");
  const btnBackSku = document.getElementById("btn-back-sku");
  const btnStartBatch = document.getElementById("btn-start-batch");
  const skuHeading = document.getElementById("sku-heading");
  const truthPreview = document.getElementById("truth-preview");
  const miniSlots = document.getElementById("mini-slots");

  const tplGrid = document.getElementById("tpl-grid");
  const liveBatchGrid = document.getElementById("live-batch-grid");
  const poolHeading = document.getElementById("pool-heading");
  const tplCountHint = document.getElementById("tpl-count-hint");
  const btnTogglePool = document.getElementById("btn-toggle-pool");

  const progressPanel = document.getElementById("progress-panel");
  const progressTitle = document.getElementById("progress-title");
  const progressSub = document.getElementById("progress-sub");
  const progressPercent = document.getElementById("progress-percent");
  const progressBar = document.getElementById("batch-progress-bar");
  const btnOpenBoard = document.getElementById("btn-open-board");
  const historyBatches = document.getElementById("history-batches");

  const lightboxDialog = document.getElementById("lightbox-dialog");
  const lightboxTitle = document.getElementById("lightbox-title");
  const lightboxImg = document.getElementById("lightbox-img");

  navStep1.href = editUrl;
  btnBackSku.href = editUrl;

  const $ = id => document.getElementById(id);
  const state = { activeBatchId:null, pollTimer:null };
  const bar = $("generation-bar");
  const mobile = matchMedia("(max-width: 780px)");
  const sceneId=SceneSets.id;
  const cacheKey = "soleframe-set-plan-" + skuId + "-" + motherId + "-" + sceneId;
  let variants={};
  const hints = {
    全身穿搭:"先定全套的场景和穿搭。优先选自然坐姿、错步或抬手动作。",
    上脚角度:"突出鞋子上脚效果，搭配正面、斜侧、纯侧、后跟和俯拍等机位。",
    人物姿态:"参考不同姿势与机位，在同一空间切换人物位置。",
    人鞋互动:"选择手持、托举或一脚试穿的构图，保留自然接触。",
    单款陈列:"一双鞋为主体，参考台阶、鞋盒、书本与小摆件的布局。",
    多色对比:"同款不同色，可选并排陈列、上脚与异色同框。",
    套内参考:"本套新增的原图，按原图保留人物或静物构图。",
    细节特写:"选择鞋头、扣带、鞋口或鞋跟的局部构图，仅生成单张特写。"
  };
  const colors = "多色对比";
  let groups = [], index = 0, selectedOnly = false, busy = false, colorUrl = "";
  let messageTimer, page = 0;
  function turnPage(delta) {

    page += delta;
    renderCards();
    $("stage").scrollIntoView({block:"start"});
    poolHeading.focus({preventScroll:true});
  }
  $("back-page").onclick = () => turnPage(-1);
  $("forward-page").onclick = () => turnPage(1);
  $("filter-button").onclick = () => {
    const expanded = $("filters").classList.toggle("expanded");
    $("filter-button").setAttribute("aria-expanded",expanded);
    $("filter-button").textContent = expanded ? "收起筛选" : "筛选候选";
  };
  const current = () => groups[index];
  const chosen = () => groups.flatMap(g => g.picks);
  const total = () => groups.reduce((n,g) => n + g.goal,0);
  const missing = g => g.goal - g.picks.length;
  const colorGroup = () => groups.find(g => g.name === colors) || {goal:0,picks:[]};

  function notify(text) {
    clearTimeout(messageTimer);
    $("feedback").textContent = text;
    $("feedback").hidden = !text;
    if (text) messageTimer = setTimeout(() => $("feedback").hidden = true,4000);
  }
  function save() {
    const data = new URLSearchParams({index, colorUrl,versions:JSON.stringify(variants)});
    for (const g of groups) data.set(g.name,[g.goal,...g.picks.map(t => t.key)].join(","));
    sessionStorage.setItem(cacheKey,data.toString());
  }

  function openLightbox(title, src) {
    lightboxTitle.textContent = title;
    lightboxImg.src = src;
    lightboxDialog.showModal();
  }
  $("show-history").onclick = () => $("history-panel").showModal();
  $("show-product").onclick = () => $("product").showModal();
  $("expand-plan").onclick = () => {
    const open = $("outline").classList.toggle("expanded");
    $("expand-plan").setAttribute("aria-expanded",open);
    $("expand-plan").textContent = open ? "收起分组" : "查看分组";
  };
  function createSteps() {
    for (const [i,g] of groups.entries()) {
      const row = document.createElement("button");
      row.innerHTML = "<span></span><b></b><small></small>";
      row.querySelector("b").textContent = g.name;
      row.onclick = () => move(i);
      $("steps").append(row);
      g.row = row;
    }
  }
  function update() {
    const g = current();
    const count = chosen().length;
    for (const [i,step] of groups.entries()) {
      const done = step.goal > 0 && missing(step) === 0;
      step.row.classList.toggle("complete",done);
      step.row.firstChild.textContent = done ? "✓" : String(i+1).padStart(2,"0");
      step.row.lastChild.textContent = step.goal ? step.picks.length + " / " + step.goal : "已跳过";
      if (g === step) step.row.setAttribute("aria-current","step");
      else step.row.removeAttribute("aria-current");
    }
    $("plan-count").textContent = "已选 " + count + " 张";
    $("plan-progress").max = total() || 1;
    $("plan-progress").value = count;
    $("step-count").textContent = g ? "本组已选 " + g.picks.length + " / " + g.goal : "共 " + count + " 张";
    $("prev-step").disabled = !index;
    $("review-plan").hidden = !g;
    $("next-actions").hidden = !g;
    $("submit-actions").hidden = !!g;
    const needsColor = colorGroup().picks.length && !colorUrl;
    btnStartBatch.disabled = busy || $("color-file").disabled || !count || needsColor || count>50;
    $("swap-provider").hidden = !motherId;
    btnStartBatch.textContent = busy ? "正在提交…" : (motherId ? "确认换鞋" : "送入母图工坊") + "（" + count + " 张）";
    $("fill-set").disabled = busy;
    if (g) {
      $("target-size").textContent = g.goal;
      $("less").disabled = g.goal<=0;
      $("more").disabled = g.goal>=Math.min(50,g.items.length);
      $("clear-group").disabled = !g.picks.length;
      $("only-picked").setAttribute("aria-pressed",selectedOnly);
      $("only-picked").textContent = "仅看已选";
      $("fill-group").disabled = !missing(g) || !g.items.length;
      $("next-step").textContent = index === groups.length-1 ? "预览套图" : "下一步";
      $("next-step").disabled = g.name===colors && needsColor;
    }
    save();
  }

  function optionsFor(field, title) {
    const select = $(field);
    const values = new Set(current().items.map(t => t[field]).filter(Boolean));
    select.replaceChildren(new Option(title,""));
    for (const value of values) select.add(new Option(value,value));
    select.disabled = !values.size;
    select.onchange = () => { page=0; renderCards();};
  }
  function matches(g) {
    return g.items.filter(t => ["scene","angle"].every(k => !$(k).value || t[k] === $(k).value));
  }
  function cardFor(t,g,review) {
    const card = document.createElement("article");
    card.className = "shot";
    const toggle = document.createElement("button");
    toggle.className = "shot-pick";
    toggle.setAttribute("aria-pressed",g.picks.includes(t));
    const img = new Image();
    img.loading = "lazy";
    img.decoding = "async";
    img.src = t.url;
    img.alt = t.pose;
    const title = document.createElement("strong");
    title.textContent = t.template_id ? "专属母图 · "+t.angle : t.pose;
    const meta = document.createElement("small");
    meta.textContent = t.angle + " · " + (t.outfit || t.scene);
    toggle.title = [t.pose,t.angle,t.scene,t.outfit].filter(Boolean).join(" · ");
    if(t.variants?.length>1) meta.textContent=t.angle+" · "+t.variants.length+" 个版本";
    toggle.append(img,title,meta);
    const zoom = document.createElement("button");
    zoom.className = "shot-zoom";
    zoom.setAttribute("aria-label","放大查看"+t.pose);
    zoom.innerHTML = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6M10 7v6m-3-3h6"/></svg>';
    zoom.onclick = () => {if (t.variants?.length>1) return SceneSets.versions(t.variants,t.pose,url=>{
        t.url=variants[t.key]=img.src=url;
        save();
      },t.url);
      openLightbox(toggle.title,t.url);};
    toggle.onclick = () => {

      const pos = g.picks.indexOf(t);
      if (pos >= 0) g.picks.splice(pos,1);
      else {
        if (chosen().length>=50) return notify("每批最多制作 50 张，请另开一批或取消部分选择。");
        if (!missing(g)) g.goal++;
        g.picks.push(t);
      }
      if (review) return renderStage();
      toggle.setAttribute("aria-pressed",pos<0);
      if (selectedOnly) {
        const i=Array.from(tplGrid.querySelectorAll(".shot-pick")).indexOf(toggle);
        renderCards();
        const remaining=tplGrid.querySelectorAll(".shot-pick");
        (remaining[i] || remaining[remaining.length-1] || $("only-picked")).focus({preventScroll:true});
      }
      update();

    };
    card.append(toggle,zoom);
    if (review && g.items.length > g.picks.length) {
      const change = document.createElement("button");
      change.className = "replace-shot";
      change.textContent = "换一张";
      change.setAttribute("aria-label","换一张"+g.name+"参考图");
      change.onclick = () => {
        const slot = g.picks.indexOf(t);
        const previous = g.picks.slice();
        g.replaced.add(t);
        let options = g.items.filter(it => !previous.includes(it) && !g.replaced.has(it));
        if (!options.length) {
          g.replaced.clear();
          options = g.items.filter(it => !previous.includes(it));
        }
        g.picks.splice(slot,1);
        fill(g,options,previous.length);
        const replacement = g.picks.pop();
        g.picks.splice(slot,0,replacement);
        const focus = document.activeElement === change;
        renderStage();
        const line = tplGrid.children[groups.indexOf(g)];
        if (focus) line.querySelectorAll(".shot")[slot].querySelector(".replace-shot")?.focus({preventScroll:true});
      };
      card.append(change);
    }
    return card;
  }
  function renderCards() {
    const g = current();
    tplGrid.replaceChildren();
    const items = matches(g).filter(t => !selectedOnly || g.picks.includes(t));
    const anchor = groups.slice(0,index).flatMap(step => step.picks)[0];
    if (anchor) {
      const affinity = t => (t.template_id ? 5 : 0) + (t.scene===anchor.scene ? 2 : 0) + (t.outfit && t.outfit===anchor.outfit ? 1 : 0);
      items.sort((a,b) => affinity(b)-affinity(a));
    }
    if (!items.length) tplGrid.textContent = selectedOnly ? "本组还没有符合条件的已选图。" : "暂无匹配候选，请更换筛选条件或跳过本组。";
    const size = mobile.matches ? 6 : 12;
    const pages = Math.ceil(items.length / size);
    page = Math.max(0, Math.min(page, pages-1));
    $("scene-pages").hidden = pages <= 1;
    $("page-position").textContent = (page+1) + " / " + pages;
    $("back-page").disabled = !page;
    $("forward-page").disabled = page >= pages-1;
    items.slice(page*size, (page+1)*size).forEach(t => tplGrid.append(cardFor(t,g,false)));
  }
  function renderReview() {
    const items = chosen();
    poolHeading.textContent = "套图预览";
    const main = items.find(t => t.group==="全身穿搭") || items.find(t => t.group==="人物姿态") ||
      items.find(t => t.group==="上脚角度") || items.find(t => t.group==="单款陈列") || items[0];
    const text = main ? "场景参考为" + main.scene + (main.outfit ? "，穿搭参考为"+main.outfit : "") + "。点击图片可取消入选。" : "还没有选择底图，返回分组或一键配齐。";
    tplCountHint.textContent = colorGroup().picks.length && !colorUrl ? "请返回多色对比补充异色实拍，或跳过该组。" : text;
    tplGrid.replaceChildren();
    groups.forEach((g,i) => {
      const row = document.createElement("div");
      row.className = "review-line";
      const label = document.createElement("button");
      label.textContent = g.name + " · " + g.picks.length + " 张";
      label.onclick = () => move(i);
      row.append(label);
      if (g.picks.length) {
        const thumbs = document.createElement("div");
        thumbs.className = "shot-strip";
        g.picks.forEach(t => thumbs.append(cardFor(t,g,true)));
        row.append(thumbs);
      } else row.append("本组未选");
      tplGrid.append(row);
    });
  }
  function renderStage() {

    const g = current();
    $("quantity").hidden = $("filters").hidden = $("filter-button").hidden = !g;
    $("scene-pages").hidden = true;
    page = 0;
    $("colors").hidden = g?.name !== colors && !(!g && colorGroup().picks.length);
    $("color-img").hidden = !colorUrl;
    if (colorUrl) $("color-img").src = colorUrl;
    $("color-label").textContent = colorUrl ? "更换异色实拍" : "上传异色实拍";
    tplGrid.classList.toggle("review-mode",!g);
    if (g) {
      poolHeading.textContent = g.name;
      tplCountHint.textContent = g.items.length+" 张候选 · "+hints[g.name];
      optionsFor("scene","全部场景");
      optionsFor("angle","全部角度");
      renderCards();
    } else renderReview();
    update();
  }
  function move(i) {
    index = Math.min(groups.length,Math.max(0,i));
    if (current() && !current().goal && current().items.length) {
      current().goal = current().original;
    }
    selectedOnly = false;
    if ($("outline").classList.contains("expanded")) $("expand-plan").click();
    renderStage();
    window.scrollTo(0,0);
    poolHeading.focus({preventScroll:true});
  }

  // Keep manual picks first. Prefer the same set and outfit, then diversify views and gestures.
  function fill(g, available, limit=g.goal) {
    const anchor = chosen()[0];
    const score = t => {
      const same = key => g.picks.filter(r => r[key]===t[key]).length;
      const priority = t.template_id ? 100 : 0;
      const match = (t.scene===anchor?.scene ? 12 : 0) + (t.outfit && t.outfit===anchor?.outfit ? 6 : 0);
      const duplicate = g.picks.some(r => t.angle === r.angle && t.pose === r.pose);
      const angleWeight = g.name === "上脚角度" ? 24 : 6;
      return priority + match - same("angle")*angleWeight - same("pose")*12 - (duplicate ? 40 : 0);
    };
    const rest = available.filter(t => t.group===g.name && !t.hidden && !g.picks.includes(t));
    while (chosen().length < 50 && g.picks.length < limit && rest.length) {
      rest.sort((a,b) => score(b)-score(a));
      g.picks.push(rest.shift());
    }
  }
  $("fill-set").onclick = () => {
    for (const g of groups) {
      if (g.name===colors && !colorUrl) continue;
      fill(g,g.items);
    }
    move(groups.length);
    if (!colorUrl && colorGroup().goal) notify("未补充异色实拍，暂不自动选择多色对比。");
  };
  $("fill-group").onclick = () => {
    const g = current();
    fill(g,matches(g));
    selectedOnly = false;
    renderCards();
    update();
    if (missing(g)) notify(chosen().length>=50 ? "本批已选 50 张。" : "符合条件的底图不足，请放宽筛选条件。");
    else move(index+1);
  };
  $("only-picked").onclick = () => {

    page = 0;
    selectedOnly = !selectedOnly;
    renderCards();
    update();
  };
  $("clear-group").onclick = () => {

    current().picks = [];
    selectedOnly = false;
    renderCards();
    update();
  };
  $("less").onclick = () => {

    const g = current();
    if (g.picks.length===g.goal) {
      if (!confirm("减少目标会取消本组最后一张已选图，继续吗？")) return;
      g.picks.pop();
      renderCards();
    }
    g.goal--;
    update();
  };
  $("more").onclick = () => {

    current().goal++;
    update();
  };
  $("skip").onclick = () => {

    const g = current();
    if (g.picks.length && !confirm("跳过会清空本组选择，继续吗？")) return;
    g.goal = 0;
    g.picks = [];
    move(index+1);
  };
  $("prev-step").onclick = () => move(index-1);
  $("next-step").onclick = () => move(index+1);
  $("review-plan").onclick = () => move(groups.length);
  $("color-file").onchange = async e => {
    const input = e.target;
    if (!input.files.length) return;
    const data = new FormData();
    data.append("file",input.files[0]);
    input.disabled = true;
    update();
    $("color-label").textContent = "正在上传…";
    try {
      const res = await fetch("/api/uploads",{method:"POST",body:data});
      const result = await res.json();
      if (!res.ok) throw Error(result.detail);
      colorUrl = result.url;
      renderStage();

    } catch (err) {
      notify(err.message || "上传失败，请重新选择");
    } finally {
      input.value = "";
      input.disabled = false;
      update();
      $("color-label").textContent = colorUrl ? "更换异色实拍" : "上传异色实拍";
    }
  };

  function setViewMode(mode) {
    const live = mode==="live";
    $("outline").hidden = $("fill-set").hidden = tplGrid.hidden = bar.hidden = live;
    $("stage").parentElement.classList.toggle("live", live);
    btnTogglePool.hidden = liveBatchGrid.hidden = progressPanel.hidden = !live;
    if (live) {
      $("scene-pages").hidden = $("filter-button").hidden = $("filters").hidden = $("quantity").hidden = $("colors").hidden = true;
      poolHeading.textContent = "本批次出图进度";
    } else move(groups.length);
  }

  function renderLiveBatch(batch) {
    const p = batch.progress || { done: 0, failed: 0, finished: 0, total: batch.total_count || 1, percent: 0 };
    progressPanel.hidden = false;
    progressPercent.textContent = `${p.percent}%`;
    progressBar.value = p.percent;
    btnOpenBoard.href = `/batch/${batch.id}`;
    navStep3.href = `/batch/${batch.id}`;
    navStep3.hidden = false;

    if (batch.status === "done") {
      progressTitle.textContent = `批次 #${batch.id} 全部制作完成（${p.done} / ${p.total} 张）`;
      progressSub.textContent = "点击右侧「进入选片交付」开始放大检视、单张重做与打包下载。";
    } else if (batch.status === "failed") {
      progressTitle.textContent = `批次 #${batch.id} 执行结束（成功 ${p.done} 张，异常 ${p.failed} 张）`;
      progressSub.textContent = "可进入选片大看板针对单张点击「重做这张」。";
    } else {
      progressTitle.textContent = `正在后台按序制作场景套图（已完成 ${p.finished} / ${p.total} 张）`;
      progressSub.textContent = "后台队列异步执行中，每完成一张立即显示预览，可随时进入大看板边出边选。";
    }

    tplCountHint.textContent = `批次 #${batch.id} · 已完成 ${p.done} 张 / 共 ${p.total} 张`;
    const oldCards = Array.from(liveBatchGrid.children);

    (batch.images || []).forEach((item, idx) => {
      const key = [item.id,item.status,item.image_url].join("|");
      if (oldCards[idx]?.dataset.key === key) return;
      const card = document.createElement("article");
      card.dataset.key = key;
      card.className = "tpl-card";

      if (item.status === "done" && item.image_url) {
        const img = document.createElement("img");
        img.src = item.image_url;
        img.alt = `成图 ${idx + 1}`;
        img.style.cursor = "zoom-in";
        const zoom = document.createElement("button");
        zoom.addEventListener("click", () => openLightbox(`场景 #${String(idx + 1).padStart(2, "0")} · 成图预览`, item.image_url));
        zoom.append(img);
        card.append(zoom);
      } else if (item.status === "failed") {
        const errBox = document.createElement("div");
        errBox.className = "skeleton-frame";
        errBox.style.animation = "none";
        errBox.textContent = "本张生成异常";
        card.appendChild(errBox);
      } else {
        const skel = document.createElement("div");
        skel.className = "skeleton-frame";
        const label = document.createElement("span");
        label.textContent = item.status === "processing" ? "制作渲染中…" : "队列等待中…";
        skel.appendChild(label);
        card.appendChild(skel);
      }

      const meta = document.createElement("div");
      meta.className = "tpl-meta";
      const statusText = {
        pending: "队列等待中",
        processing: "制作中…",
        done: "已完成",
        failed: "需重做",
      }[item.status] || item.status;
      meta.textContent = `#${String(idx + 1).padStart(2, "0")} · ${item.shot_group || ""} · ${item.angle_required || "标准视角"} · ${statusText}`;
      card.appendChild(meta);
      if (oldCards[idx]) oldCards[idx].replaceWith(card);
      else liveBatchGrid.appendChild(card);
    });
    oldCards.slice(batch.images?.length || 0).forEach(card => card.remove());
  }

  async function pollBatch(batchId) {
    window.clearTimeout(state.pollTimer);
    try {
      const resp = await fetch(`/api/batches/${batchId}`);
      if (!resp.ok) throw Error();
      if (!tplGrid.hidden || state.activeBatchId !== batchId) return;
      const { batch } = await resp.json();
      renderLiveBatch(batch);

      if (batch.status === "pending" || batch.status === "processing") {
        state.pollTimer = window.setTimeout(() => pollBatch(batchId), 1200);
      } else {
        loadHistoryBatches();
      }
    } catch (_) {
      if (!tplGrid.hidden || state.activeBatchId !== batchId) return;
      progressSub.textContent = "暂时无法获取进度，正在重试…";
      state.pollTimer = window.setTimeout(() => pollBatch(batchId), 2000);
    }
  }

  async function loadHistoryBatches() {
    const resp = await fetch(`/api/skus/${skuId}/batches`);
    if (!resp.ok) { historyBatches.textContent="批次读取失败，请刷新重试"; return; }
    const { items } = await resp.json();
    if (!items || !items.length) {
      historyBatches.textContent = "这款鞋还没有出图批次。";
      return;
    }
    historyBatches.replaceChildren();

    items.forEach((b) => {
      const link = document.createElement("a");
      link.className = "recent-chip";
      link.href = `/batch/${b.id}`;
      const strong = document.createElement("strong");
      strong.textContent = `批次 #${b.id}`;
      const span = document.createElement("span");
      span.className = "recent-chip-cat";
      span.textContent = `${b.status==="failed" ? "有异常" : "已完成"} ${b.done_count}/${b.total_count} · 已选 ${b.selected_count} 张`;
      span.classList.toggle("warning", b.status === "failed");
      link.append(strong, span);
      historyBatches.appendChild(link);
    });

    navStep3.href = `/batch/${items[0].id}`;
    navStep3.hidden = false;
  }

  btnTogglePool.onclick = () => {
    clearTimeout(state.pollTimer);
    setViewMode("pool");
  };
  btnStartBatch.onclick = async () => {
    const shot_keys = chosen().map(t => t.key);
    if (!shot_keys.length || busy || current()) return;
    if (!motherId) {
      const key = crypto.randomUUID();
      sessionStorage.setItem("reference-plan-"+key, JSON.stringify({skuId,shot_keys,colorUrl,setId:sceneId,variants}));
      location.href = "/mother-studio?sku="+skuId+"&set="+sceneId+"&plan="+key;
      return;
    }
    const provider = $("channel-choice").value;
    if (!provider) return notify("请先选择可用的出图通道");
    if ($("channel-choice").selectedOptions[0]?.dataset.external === "true" && !confirm("将向外部通道发送所选参考图与商品信息，可能产生费用。确认生成 " + shot_keys.length + " 张吗？")) return;
    busy = true;
    update();
    $("stage").parentElement.inert = bar.inert = true;
    try {
      const res = await fetch("/api/shot-batches", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({sku_id:skuId,provider,shot_keys,mother_id:motherId||null,color_url:colorUrl})
      });
      const data = await res.json();
      if (!res.ok) throw Error(typeof data.detail==="string" ? data.detail : "请检查套图选择");
      state.activeBatchId = data.batch.id;
      setViewMode("live");
      window.scrollTo(0,0);
      renderLiveBatch(data.batch);
      pollBatch(data.batch.id);
      loadHistoryBatches();
    } catch (err) {
      notify(err.message || "提交失败，请检查批次记录");
    } finally {
      busy = false;
      $("stage").parentElement.inert = bar.inert = false;
      update();
    }
  };

  async function init() {
    const skuResp = await fetch(`/api/skus/${skuId}`);
    if (!skuResp.ok) throw Error();
    const { sku } = await skuResp.json();

    skuHeading.textContent = "套图编排";
    document.getElementById("sku-sub").textContent = sku.sku_code + "  /  " + sku.category;
    truthPreview.textContent = sku.truth_card || "（暂未填写商品事实描述，可点击右上角返回补充）";

    const slotDefs = [
      ["image_front", "正面"],
      ["image_angle45", "侧面45度"],
      ["image_side", "纯侧面"],
      ["image_back", "背面"],
      ["image_top", "俯视"],
      ["image_detail", "细节"],
    ];
    miniSlots.replaceChildren();
    slotDefs.forEach(([field, label]) => {
      const cell = document.createElement(sku[field] ? "button" : "div");
      cell.className = "mini-slot";
      if (sku[field]) {
        const img = document.createElement("img");
        img.src = sku[field];
        img.alt = label;
        img.style.cursor = "zoom-in";
        cell.addEventListener("click", () => openLightbox(`${label} · 白底原图`, sku[field]));
        cell.appendChild(img);
      } else {
        cell.textContent = `${label}`;
      }
      miniSlots.appendChild(cell);
    });

    if (!motherId && !sceneId) {
      await loadHistoryBatches();
      return SceneSets.browse();
    }
    const query = new URLSearchParams({sku_id:skuId});
    if (sceneId) query.set("set_id",sceneId);
    if (motherId) query.set("mother_id",motherId);
    const response = await fetch("/api/shot-library?" + query);
    if (!response.ok) throw Error();
    const data = await response.json();
    document.querySelector(".planner").hidden=false;
    $("fill-set").hidden=false;
    if (!motherId) SceneSets.detail(data);
    $("scene").hidden=true;
    tplGrid.removeAttribute("aria-busy");
    if (!data.items.length) {
      poolHeading.textContent = "尚无底图";
      tplCountHint.textContent = "请切换套系，或前往母图工坊恢复已隐藏图片。";
      return;
    }
    const saved = new URLSearchParams(sessionStorage.getItem(cacheKey) || "");
    variants=JSON.parse(saved.get("versions")||"{}");
    colorUrl = saved.get("colorUrl") || data.items.find(t=>t.meta?.color)?.meta.color || "";

    groups = Object.entries(data.groups).map(([name,goal]) => {
      const items = data.items.filter(t => t.group===name);
      for (const t of items) if (t.variants?.some(v=>v.url===variants[t.key])) t.url=variants[t.key];
      const keep = items.filter(t => t.template_id);
      const [limit,...keys] = (saved.get(name)||"").split(",");
      const picks = limit ? keys.map(k => items.find(t => t.key===k)).filter(Boolean) : keep;
      const target = Math.min(items.length,limit ? Number(limit) : Math.max(goal,keep.length));

      return {name, items, replaced:new Set(), original: Math.min(goal,items.length), goal:target, picks};
    });
    createSteps();
    bar.hidden = false;
    const first = groups.findIndex(g => missing(g));
    if (!motherId && !saved.has("index")) {
      for (const g of groups) if (g.name!==colors) fill(g,g.items);
      move(chosen().length ? groups.length : 0);
    } else move(saved.has("index") ? Number(saved.get("index")) : first<0 ? groups.length : first);
    if (motherId && !data.items.some(t => t.template_id)) notify("本批没有可用的专属母图。");
    await loadHistoryBatches();
  }

  init().catch(() => {
    document.querySelector(".planner").hidden=false;
    $("scene-chooser").hidden=true;
    $("scene-bar").hidden=false;
    $("scene-bar").innerHTML='<a class="btn" href="/generate/'+skuId+'">重新选择套系</a>';
    tplGrid.removeAttribute("aria-busy");
    poolHeading.textContent = "加载失败，请刷新重试";
  });
})();
