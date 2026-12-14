/* 页面 3 (/batch/[batch_id])：选片交付、局部单张重做刷新、本地精修覆盖与打包交付 */
(() => {
  "use strict";

  const batchId = Number(window.location.pathname.split("/").filter(Boolean).pop());

  const hd = document.getElementById("hd");
  const enlarging = it => ["pending","processing"].includes(it.hd_status);
  hd.onclick = async () => {
    hd.disabled = true;
    try {
      const r = await fetch("/api/batches/" + batchId + "/hd", {method:"POST"});
      if (!r.ok) throw Error("放大提交失败，请稍后重试");
      await pollUpdates();
    } catch (e) { setBoardStatus(e.message); hd.disabled = false; }
  };
  const navStep1 = document.getElementById("nav-step1");
  const navStep2 = document.getElementById("nav-step2");
  const batchHeading = document.getElementById("batch-heading");
  const boardStatus = document.getElementById("board-status");
  const reviewGrid = document.getElementById("review-grid");
  const selectedCountEl = document.getElementById("selected-count");
  const batchTotalHint = document.getElementById("batch-total-hint");
  const btnFilterSelected = document.getElementById("btn-filter-selected");
  const btnSelectAllDone = document.getElementById("btn-select-all-done");
  const btnDownloadZip = document.getElementById("btn-download-zip");
  const btnDeliveryLink = document.getElementById("btn-delivery-link");

  const lightboxDialog = document.getElementById("lightbox-dialog");
  const lightboxTitle = document.getElementById("lightbox-title");
  const lightboxImg = document.getElementById("lightbox-img");
  const lbMeta = document.getElementById("lb-meta");
  const lbPrev = document.getElementById("lb-prev");
  const lbNext = document.getElementById("lb-next");
  const lbToggleSelect = document.getElementById("lb-toggle-select");
  const lbRedoBtn = document.getElementById("lb-redo-btn");

  const deliveryDialog = document.getElementById("delivery-dialog");
  const deliveryUrlInput = document.getElementById("delivery-url-input");
  const deliveryOpenLink = document.getElementById("delivery-open-link");
  const btnCopyDelivery = document.getElementById("btn-copy-delivery");

  const state = {
    batch: null,
    items: new Map(),      // gen_id -> item data
    order: [],             // ordered gen_ids
    cards: new Map(),      // gen_id -> DOM element（保证局部单卡刷新，不重绘其余卡片）
    filterSelectedOnly: false,
    pollTimer: null,
    lightboxGenId: null,
  };

  function setBoardStatus(msg) {
    boardStatus.textContent = msg;
  }

  function updateSelectedFooter() {
    let selected = 0;
    let done = 0;
    let active = 0;
    state.items.forEach((it) => {
      if (it.is_selected) selected += 1;
      if (it.status === "done") done += 1;
      if (it.status === "pending" || it.status === "processing") active += 1;
    });
    const images = Array.from(state.items.values());
    hd.disabled = !images.some(it => it.is_selected && it.status === "done" && ["failed","none"].includes(it.hd_status));
    active += images.filter(enlarging).length;
    reviewGrid.dataset.empty = state.filterSelectedOnly && !selected ? "还没有入选图片，切换到全部成图即可开始选片。" : !state.items.size ? "此批次暂无成图。" : "";
    document.getElementById("btn-download-zip").disabled = !selected;
    document.getElementById("btn-delivery-link").disabled = !selected;
    selectedCountEl.textContent = String(selected);
    batchTotalHint.textContent = `（本批次已完成 ${done} / ${state.order.length} 张）`;

    if (active > 0) {
      setBoardStatus(`后台队列处理中：尚有 ${active} 张正在刷新…`);
    } else {
      setBoardStatus(`批次 #${batchId} 已就绪 · 共 ${done} 张可审阅`);
    }

    // 应用“仅看已入选”筛选而不重建卡片 DOM
    state.cards.forEach((card, genId) => {
      const it = state.items.get(genId);
      card.hidden = state.filterSelectedOnly && !(it && it.is_selected);
    });
  }

  function createCardElement(item, indexNum) {
    const card = document.createElement("article");
    card.className = "review-card";
    card.dataset.genId = String(item.id);

    const mediaWrap = document.createElement("div");
    mediaWrap.className = "review-media-wrap";

    const idxTag = document.createElement("span");
    idxTag.className = "card-index-tag";
    idxTag.textContent = `#${String(indexNum).padStart(2, "0")}`;

    // 右上角大复选框：【入选交付】
    const selectPill = document.createElement("label");
    selectPill.className = "select-deliver-pill";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "js-select-cb";
    cb.addEventListener("change", () => toggleSelect(item.id, cb.checked));
    const pillTxt = document.createElement("span");
    pillTxt.textContent = "入选交付";
    selectPill.append(cb, pillTxt);

    // 图像点击放大按钮
    const imgBtn = document.createElement("button");
    imgBtn.type = "button";
    imgBtn.className = "review-img-btn js-zoom-trigger";
    imgBtn.setAttribute("aria-label", `放大查看第 ${indexNum} 张成图细节`);
    const img = document.createElement("img");
    img.className = "js-card-img";
    img.alt = `第 ${indexNum} 张成图`;
    img.loading = "lazy";
    imgBtn.appendChild(img);
    imgBtn.addEventListener("click", () => openLightbox(item.id));

    // 局部加载骨架屏（单张重做或队列等待时覆盖显示）
    const skel = document.createElement("div");
    skel.className = "skeleton-frame js-card-skel";
    skel.style.position = "absolute";
    skel.style.inset = "0";
    skel.style.zIndex = "1";
    skel.hidden = true;
    const skelTxt = document.createElement("span");
    skelTxt.className = "js-skel-text";
    skelTxt.textContent = "正在重算该张成图…";
    skel.appendChild(skelTxt);

    // 右下角操作按钮：【重做这张】
    const redoBtn = document.createElement("button");
    redoBtn.type = "button";
    redoBtn.className = "redo-corner-btn js-redo-btn";
    redoBtn.textContent = "重做这张";
    redoBtn.addEventListener("click", () => triggerRedo(item.id));

    mediaWrap.append(idxTag, selectPill, imgBtn, skel, redoBtn);

    // 卡片底部信息与【替换为本地微调图】
    const foot = document.createElement("div");
    foot.className = "review-card-foot";

    const metaRow = document.createElement("div");
    metaRow.className = "review-meta-row";
    const angleSpan = document.createElement("span");
    angleSpan.textContent = [item.shot_group, item.angle_required || "标准"].filter(Boolean).join(" · ");
    const stateSpan = document.createElement("span");
    stateSpan.className = "js-state-text";
    metaRow.append(angleSpan, stateSpan);

    const replaceInputId = `replace-file-${item.id}`;
    const replaceLabel = document.createElement("label");
    replaceLabel.className = "replace-local-label";
    replaceLabel.htmlFor = replaceInputId;
    const replaceInput = document.createElement("input");
    replaceInput.type = "file";
    replaceInput.id = replaceInputId;
    replaceInput.className = "visually-hidden";
    replaceInput.accept = "image/jpeg,image/png,image/webp,image/bmp";
    replaceInput.addEventListener("change", () => {
      if (replaceInput.files && replaceInput.files[0]) {
        uploadReplacement(item.id, replaceInput.files[0]);
        replaceInput.value = "";
      }
    });
    const replaceText = document.createElement("span");
    replaceText.className = "js-replace-text";
    replaceText.textContent = "替换为本地微调图";
    replaceLabel.append(replaceInput, replaceText);

    // 支持直接将 PS 精修图拖放到该卡片上覆盖
    ["dragenter", "dragover"].forEach((ev) => {
      card.addEventListener(ev, (e) => {
        e.preventDefault();
        card.style.outline = "2px dashed var(--ink-primary)";
      });
    });
    ["dragleave", "drop"].forEach((ev) => {
      card.addEventListener(ev, (e) => {
        e.preventDefault();
        card.style.outline = "";
      });
    });
    card.addEventListener("drop", (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) uploadReplacement(item.id, f);
    });

    foot.append(metaRow, replaceLabel);
    card.append(mediaWrap, foot);
    return card;
  }

  function syncCardDom(item) {
    const card = state.cards.get(item.id);
    if (!card) return;

    const cb = card.querySelector(".js-select-cb");
    const img = card.querySelector(".js-card-img");
    const imgBtn = card.querySelector(".js-zoom-trigger");
    const skel = card.querySelector(".js-card-skel");
    const skelTxt = card.querySelector(".js-skel-text");
    const redoBtn = card.querySelector(".js-redo-btn");
    const stateSpan = card.querySelector(".js-state-text");

    card.classList.toggle("is-selected", Boolean(item.is_selected));
    cb.disabled = item.status !== "done" || pendingSelections.has(item.id);
    cb.checked = Boolean(item.is_selected);

    const isWorking = item.status === "pending" || item.status === "processing";
    if (isWorking) {
      skel.hidden = false;
      skelTxt.textContent = item.status === "processing" ? "正在重新制作…" : "队列等待中…";
      redoBtn.disabled = true;
      imgBtn.disabled = true;
      stateSpan.textContent = "局部刷新中";
    } else if (item.status === "done" && item.image_url) {
      skel.hidden = true;
      if (img.dataset.currentUrl !== item.image_url) {
        img.src = item.image_url;
        img.dataset.currentUrl = item.image_url;
      }
      redoBtn.disabled = false;
      imgBtn.disabled = false;
      stateSpan.textContent = item.image_url.includes("/replaced/") ? "已替换为精修图" : "已完成";
    } else {
      skel.hidden = false;
      skel.style.animation = "none";
      skelTxt.textContent = "本张生成异常，请点右下角重做";
      redoBtn.disabled = false;
      imgBtn.disabled = true;
      stateSpan.textContent = "需重做";
    }

    const badge = {pending:"等待放大",processing:"高清放大中",done:"已高清 · 2×",failed:"放大失败，可重试"}[item.hd_status];
    stateSpan.classList.toggle("hd-badge", Boolean(badge));
    if (badge) stateSpan.textContent = badge;

    // 若当前放大弹窗正好打开这张图，同步刷新弹窗内容
    if (lightboxDialog.open && state.lightboxGenId === item.id) {
      renderLightboxContent(item.id);
    }
  }

  const pendingSelections = new Set();
  async function toggleSelect(genId, isSelected) {
    const item = state.items.get(genId);
    if (!item) return;
    if (pendingSelections.has(genId)) return;
    pendingSelections.add(genId);
    const previous = item.is_selected;
    item.is_selected = isSelected;
    syncCardDom(item);
    updateSelectedFooter();

    try {
      const resp = await fetch(`/api/generated-images/${genId}/select`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_selected: isSelected }),
      });
      if (!resp.ok) throw Error();
      if (item.is_selected === isSelected) {
        const data = await resp.json();
        state.items.set(genId, data.item);
        syncCardDom(data.item);
        updateSelectedFooter();
      }
    } catch (_) {
      item.is_selected = previous;
      syncCardDom(item);
      updateSelectedFooter();
      setBoardStatus("选择未保存，请重试");
    } finally {
      pendingSelections.delete(genId);
      syncCardDom(state.items.get(genId));
    }
  }

  async function triggerRedo(genId) {
    const item = state.items.get(genId);
    if (!item) return;
    item.status = "pending";
    syncCardDom(item);
    updateSelectedFooter();

    try {
      const resp = await fetch(`/api/generated-images/${genId}/redo`, { method: "POST" });
      if (!resp.ok) throw new Error("触发重做失败");
      const data = await resp.json();
      state.items.set(genId, data.item);
      syncCardDom(data.item);
      updateSelectedFooter();
      ensurePolling();
    } catch (err) {
      setBoardStatus(err.message || "单张重做提交失败");
    }
  }

  async function uploadReplacement(genId, file) {
    const card = state.cards.get(genId);
    const labelTxt = card ? card.querySelector(".js-replace-text") : null;
    if (labelTxt) labelTxt.textContent = "正在上传覆盖…";

    try {
      const fd = new FormData();
      fd.append("file", file);
      const resp = await fetch(`/api/generated-images/${genId}/replace`, {
        method: "POST",
        body: fd,
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.detail || "覆盖上传失败");
      state.items.set(genId, data.item);
      syncCardDom(data.item);
      updateSelectedFooter();
      setBoardStatus(`已用本地精修图覆盖第 ${state.order.indexOf(genId) + 1} 张成图`);
    } catch (err) {
      setBoardStatus(err.message || "覆盖上传失败");
    } finally {
      if (labelTxt) labelTxt.textContent = "替换为本地微调图";
    }
  }

  function renderLightboxContent(genId) {
    const item = state.items.get(genId);
    if (!item) return;
    const idx = state.order.indexOf(genId);
    state.lightboxGenId = genId;
    lightboxTitle.textContent = `成图 #${String(idx + 1).padStart(2, "0")} · ${item.angle_required || "标准视角"}`;
    if (lightboxImg.getAttribute("src") !== item.image_url) lightboxImg.src = item.image_url || "";
    lbMeta.textContent = `第 ${idx + 1} / ${state.order.length} 张 · ${item.is_selected ? "已入选交付" : "未入选"}`;
    lbToggleSelect.disabled = item.status !== "done" || pendingSelections.has(genId);
    lbToggleSelect.textContent = item.is_selected ? "取消入选" : "入选交付";
    lbRedoBtn.disabled = item.status === "pending" || item.status === "processing";
  }

  function openLightbox(genId) {
    const item = state.items.get(genId);
    if (!item || !item.image_url) return;
    renderLightboxContent(genId);
    lightboxDialog.showModal();
  }

  function stepLightbox(delta) {
    if (!state.lightboxGenId || !state.order.length) return;
    const cur = state.order.indexOf(state.lightboxGenId);
    for (let step = 1; step <= state.order.length; step++) {
      const nextIdx = (cur + delta * step + state.order.length) % state.order.length;
      const cand = state.items.get(state.order[nextIdx]);
      if (cand?.image_url && cand.status === "done" && (!state.filterSelectedOnly || cand.is_selected)) {
        renderLightboxContent(cand.id);
        return;
      }
    }
  }

  lbPrev.addEventListener("click", () => stepLightbox(-1));
  lbNext.addEventListener("click", () => stepLightbox(1));
  lbToggleSelect.addEventListener("click", () => {
    const cur = state.items.get(state.lightboxGenId);
    if (cur) toggleSelect(cur.id, !cur.is_selected);
  });
  lbRedoBtn.addEventListener("click", () => {
    if (state.lightboxGenId) triggerRedo(state.lightboxGenId);
  });
  lightboxDialog.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") stepLightbox(-1);
    if (e.key === "ArrowRight") stepLightbox(1);
  });

  btnFilterSelected.addEventListener("click", () => {
    state.filterSelectedOnly = !state.filterSelectedOnly;
    btnFilterSelected.setAttribute("aria-pressed", String(state.filterSelectedOnly));
    btnFilterSelected.textContent = state.filterSelectedOnly ? "显示全部成图" : "仅看已入选";
    updateSelectedFooter();
  });

  btnSelectAllDone.addEventListener("click", async () => {
    const doneUnselected = state.order
      .map((id) => state.items.get(id))
      .filter((it) => it && it.status === "done" && !it.is_selected);
    await Promise.all(doneUnselected.map((it) => toggleSelect(it.id, true)));
  });

  btnDownloadZip.addEventListener("click", () => {
    const selected = Array.from(state.items.values()).filter((it) => it.is_selected && it.status === "done");
    if (!selected.length) {
      setBoardStatus("请先在卡片右上角勾选至少 1 张「入选交付」后再打包下载");
      return;
    }
    window.location.href = `/api/batches/${batchId}/download.zip?selected_only=true`;
  });

  btnDeliveryLink.addEventListener("click", () => {
    const url = `${window.location.origin}/delivery/${batchId}`;
    deliveryUrlInput.value = url;
    deliveryOpenLink.href = url;
    deliveryDialog.showModal();
    deliveryUrlInput.select();
  });

  btnCopyDelivery.addEventListener("click", async () => {
    const url = deliveryUrlInput.value;
    try {
      await navigator.clipboard.writeText(url);
      btnCopyDelivery.textContent = "已复制到剪贴板";
      window.setTimeout(() => { btnCopyDelivery.textContent = "复制链接"; }, 1800);
    } catch (_) {
      deliveryUrlInput.select();
      document.execCommand("copy");
    }
  });

  function ensurePolling() {
    window.clearTimeout(state.pollTimer);
    state.pollTimer = window.setTimeout(pollUpdates, 1200);
  }

  async function pollUpdates() {
    try {
      const resp = await fetch(`/api/batches/${batchId}`);
      if (!resp.ok) return ensurePolling();
      const { batch } = await resp.json();
      let hasActive = false;
      (batch.images || []).forEach((it) => {
        const old = state.items.get(it.id);
        if (!old || ["status","hd_status","image_url","is_selected"].some(k => old[k] !== it[k])) {
          state.items.set(it.id, it);
          syncCardDom(it);
        }
        if (enlarging(it) || it.status === "pending" || it.status === "processing") {
          hasActive = true;
        }
      });
      updateSelectedFooter();
      if (hasActive) {
        ensurePolling();
      }
    } catch (_) {
      ensurePolling();
    }
  }

  async function init() {
    const resp = await fetch(`/api/batches/${batchId}`);
    if (!resp.ok) throw Error();
    const { batch } = await resp.json();
    state.batch = batch;
    const sku = batch.sku || {};

    batchHeading.textContent = `${sku.sku_code || "商品"} · 批次 #${batch.id} 选片交付`;
    if (sku.id) {
      document.getElementById("workshop").href = "/mother-studio?sku=" + sku.id;
      window.setStudioSku(sku.id);
      navStep1.href = `/sku/new?id=${sku.id}`;
      navStep2.href = `/generate/${sku.id}`;
    }

    reviewGrid.replaceChildren();
    let hasActive = false;
    (batch.images || []).forEach((item, idx) => {
      state.items.set(item.id, item);
      state.order.push(item.id);
      const card = createCardElement(item, idx + 1);
      state.cards.set(item.id, card);
      reviewGrid.appendChild(card);
      syncCardDom(item);
      if (enlarging(item) || item.status === "pending" || item.status === "processing") {
        hasActive = true;
      }
    });

    updateSelectedFooter();
    if (hasActive) {
      ensurePolling();
    }
  }

  init().catch(() => { batchHeading.textContent = "批次读取失败，请刷新重试"; setBoardStatus("连接失败"); });
})();
