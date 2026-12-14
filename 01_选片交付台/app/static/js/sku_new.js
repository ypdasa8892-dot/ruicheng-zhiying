/* 本地商品建档、视角匹配与自动保存。 */
(() => {
  "use strict";

  const SLOT_ORDER = [
    "image_front",
    "image_angle45",
    "image_side",
    "image_back",
    "image_top",
    "image_detail",
  ];

  // 文件名智能配对关键词（便于拍照机批量导出文件一次性拖入）
  const SLOT_KEYWORDS = [
    { slot: "image_front", patterns: [/正面/, /正视/, /front/i, /_1整体/] },
    { slot: "image_angle45", patterns: [/45/, /斜侧/, /angle/i, /_2前段/] },
    { slot: "image_side", patterns: [/纯侧/, /侧面/, /侧视/, /side/i, /_3中段/] },
    { slot: "image_back", patterns: [/背面/, /后跟/, /后视/, /back/i, /_4后段/] },
    { slot: "image_top", patterns: [/俯视/, /顶视/, /俯拍/, /top/i] },
    { slot: "image_detail", patterns: [/细节/, /微距/, /扣/, /材质/, /detail/i] },
  ];

  const state = {
    skuId: null,
    slots: {
      image_front: "",
      image_angle45: "",
      image_side: "",
      image_back: "",
      image_top: "",
      image_detail: "",
    },
    uploadingCount: 0,
    dirtyTimer: null,
  };

  const form = document.getElementById("sku-form");
  const codeInput = document.getElementById("sku-code");
  const codeError = document.getElementById("sku-code-error");
  const categorySelect = document.getElementById("sku-category");
  const truthTextarea = document.getElementById("truth-card");
  const btnGenTruth = document.getElementById("btn-generate-truth");
  const btnSaveNext = document.getElementById("btn-save-next");
  const saveMother = document.getElementById("save-mother");
  new MutationObserver(() => { saveMother.disabled = btnSaveNext.disabled; })
    .observe(btnSaveNext, {attributes:true,attributeFilter:["disabled"]});
  const slotCounter = document.getElementById("slot-counter");
  const liveStatus = document.getElementById("archive-live-status");

  const lightboxDialog = document.getElementById("lightbox-dialog");
  const lightboxTitle = document.getElementById("lightbox-title");
  const lightboxImg = document.getElementById("lightbox-img");
  const bulk = document.getElementById("bulk");
  const cardMap = new Map();
  document.querySelectorAll(".slot-card").forEach((card) => {
    cardMap.set(card.dataset.slot, card);
  });

  function setStatus(text) {
    liveStatus.textContent = text;
    const warning = /失败|请先|至少|错误|超过|仅支持/.test(text);
    liveStatus.parentElement.classList.toggle("warning", warning);
    const error = document.getElementById("upload-error");
    error.textContent = warning ? text : "";
    if (warning && matchMedia("(max-width:640px)").matches) {
      error.scrollIntoView({block:"center"});
    }
  }

  function updateCounter() {
    const filled = SLOT_ORDER.filter((k) => Boolean(state.slots[k])).length;
    slotCounter.textContent = `${filled} / 6`;
  }

  function renderSlot(slot) {
    const card = cardMap.get(slot);
    if (!card) return;
    const url = state.slots[slot] || "";
    const img = card.querySelector(".slot-preview-img");
    const tag = card.querySelector(".slot-state-tag");
    const zoomBtn = card.querySelector(".js-zoom-btn");
    const clearBtn = card.querySelector(".js-clear-btn");

    if (url) {
      card.classList.add("has-image");
      card.querySelector("input").tabIndex = -1;
      img.src = url;
      tag.textContent = "已上传";
      zoomBtn.disabled = false;
      clearBtn.disabled = false;
    } else {
      card.classList.remove("has-image");
      card.querySelector("input").tabIndex = 0;
      img.removeAttribute("src");
      tag.textContent = "";
      zoomBtn.disabled = true;
      clearBtn.disabled = true;
    }
    updateCounter();
  }

  // 确保一旦开始传图或编辑即在 SQLite 创建/绑定 SkuRecord，实现实时落库
  async function ensureDraftRecord() {
    if (state.skuId) return state.skuId;
    const draftCode = codeInput.value.trim() || "待命名SKU";
    const resp = await fetch("/api/skus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sku_code: draftCode,
        category: categorySelect.value,
        truth_card: truthTextarea.value.trim(),
        ...state.slots,
      }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.detail || "初始化商品档案失败");
    }
    state.skuId = data.sku.id;
    window.setStudioSku(state.skuId);
    document.getElementById("new-sku").hidden = false;
    sessionStorage.removeItem("soleframe-new");
    scheduleAutoSync();
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("id", String(state.skuId));
    window.history.replaceState({}, "", nextUrl);
    return state.skuId;
  }

  async function patchRecord(fields) {
    if (!state.skuId) return;
    const resp = await fetch(`/api/skus/${state.skuId}`, {
      method: "PATCH",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    if (resp.ok) {
      if (!state.uploadingCount) setStatus("已保存至本地");
    } else {
      throw Error("保存失败，请重试");
    }
  }

  let saving = Promise.resolve();
  function currentFields() {
    const fields = {category: categorySelect.value, truth_card: truthTextarea.value};
    if (codeInput.value.trim()) fields.sku_code = codeInput.value.trim();
    return fields;
  }
  function flushChanges() {
    if (!state.dirtyTimer) return saving;
    clearTimeout(state.dirtyTimer);
    state.dirtyTimer = null;
    const fields = currentFields();
    saving = saving.then(() => patchRecord(fields)).catch(() => {
      setStatus("自动保存失败，请重试");
    });
    return saving;
  }
  function scheduleAutoSync() {
    if (!state.skuId) {
      sessionStorage.setItem("soleframe-new", new URLSearchParams(currentFields()).toString());
      setStatus("已暂存于当前标签页，上传后保存至本地");
      return;
    }
    setStatus("正在保存…");
    clearTimeout(state.dirtyTimer);
    state.dirtyTimer = setTimeout(flushChanges, 500);
  }
  window.addEventListener("pagehide", flushChanges);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushChanges();
  });
  document.addEventListener("click", e => {
    const link = e.target.closest("a");
    if (!link || link.getAttribute("href")?.startsWith("#")) return;
    flushChanges();
  }, true);

  function matchFilesToSlots(files, targetSlot) {
    if (files.length === 1 && targetSlot) {
      return [{ slot: targetSlot, file: files[0] }];
    }
    const assigned = [];
    const usedSlots = new Set();
    const unmatchedFiles = [];

    for (const file of files) {
      let hitSlot = null;
      for (const rule of SLOT_KEYWORDS) {
        if (!usedSlots.has(rule.slot) && rule.patterns.some((re) => re.test(file.name))) {
          hitSlot = rule.slot;
          break;
        }
      }
      if (hitSlot) {
        usedSlots.add(hitSlot);
        assigned.push({ slot: hitSlot, file });
      } else {
        unmatchedFiles.push(file);
      }
    }

    // 剩余未匹配关键词的文件，从当前拖入槽位开始优先填入空槽位，再按顺序覆盖
    const startIdx = Math.max(0, SLOT_ORDER.indexOf(targetSlot));
    const orderedCandidates = [
      ...SLOT_ORDER.slice(startIdx),
      ...SLOT_ORDER.slice(0, startIdx),
    ];

    for (const file of unmatchedFiles) {
      let dest = orderedCandidates.find((s) => !usedSlots.has(s) && !state.slots[s]);
      if (!dest) {
        dest = orderedCandidates.find((s) => !usedSlots.has(s));
      }
      if (!dest) break;
      usedSlots.add(dest);
      assigned.push({ slot: dest, file });
    }
    return assigned;
  }

  async function uploadSingleSlot(slot, file) {
    const card = cardMap.get(slot);
    const tag = card ? card.querySelector(".slot-state-tag") : null;
    tag.classList.remove("warning");
    tag.textContent = "上传中…";
    card.setAttribute("aria-busy","true");

    state.uploadingCount += 1;
    try {
      const skuId = await ensureDraftRecord();
      const fd = new FormData();
      fd.append("file", file);
      fd.append("slot", slot);
      fd.append("sku_id", String(skuId));

      const resp = await fetch("/api/uploads", {
        method: "POST",
        body: fd,
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.detail || "图片上传失败");
      }
      state.slots[slot] = data.url;
      renderSlot(slot);
      return true;
    } catch (err) {
      tag.textContent = "上传失败";
      tag.classList.add("warning");
      return false;
    } finally {
      card.removeAttribute("aria-busy");
      state.uploadingCount = Math.max(0, state.uploadingCount - 1);
    }
  }

  async function handleFilesSelected(targetSlot, fileList) {
    if (state.uploadingCount || btnGenTruth.disabled) return setStatus("请等待当前操作完成");
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (files.some(f => !/\.(jpe?g|png|webp|bmp)$/i.test(f.name))) return setStatus("仅支持 JPG、PNG、WebP 或 BMP 图片");
    if (files.length > 6) return setStatus("单次上传不能超过 6 张");
    const pairs = matchFilesToSlots(files, targetSlot);
    const replaced = pairs.filter(p => state.slots[p.slot]);
    if (replaced.length && (!targetSlot || pairs.length > 1) &&
        !confirm("此次上传将覆盖 " + replaced.map(p => cardMap.get(p.slot).dataset.label).join("、") + "，继续吗？")) return;
    setStatus("正在上传 " + pairs.length + " 张图片…");
    state.uploadingCount++;
    bulk.disabled = btnGenTruth.disabled = btnSaveNext.disabled = true;
    try {
      await ensureDraftRecord();
      const done = await Promise.all(pairs.map(p => uploadSingleSlot(p.slot, p.file)));
      setStatus(done.every(Boolean) ? "已保存至本地" : "部分图片上传失败，请检查文件后重试");
    } catch (err) {
      setStatus(err.message || "建档失败，请重试");
    } finally {
      state.uploadingCount--;
      bulk.disabled = btnGenTruth.disabled = btnSaveNext.disabled = false;
    }
  }

  bulk.onchange = () => {
    handleFilesSelected(null,bulk.files);
    bulk.value = "";
  };
  const grid = document.getElementById("slots-grid");
  grid.ondragover = e => e.preventDefault();
  grid.ondrop = e => {
    e.preventDefault();
    handleFilesSelected(null,e.dataTransfer.files);
  };

  // 绑定 6 宫格拖拽、点击、放大与移除事件
  cardMap.forEach((card, slot) => {
    const input = card.querySelector(".slot-file-input");
    const zoomBtn = card.querySelector(".js-zoom-btn");
    const replaceBtn = card.querySelector(".js-replace-btn");
    const clearBtn = card.querySelector(".js-clear-btn");

    input.addEventListener("change", () => {
      if (input.files && input.files.length) {
        handleFilesSelected(slot, input.files);
        input.value = "";
      }
    });

    input.addEventListener("click", e => {
      if (state.slots[slot] && e.isTrusted) {
        e.preventDefault();
        zoomBtn.click();
      }
    });
    replaceBtn.addEventListener("click", () => input.click());

    zoomBtn.addEventListener("click", () => {
      const url = state.slots[slot];
      if (!url) return;
      lightboxTitle.textContent = `${card.dataset.label} — 白底原图细节检视`;
      lightboxImg.src = url;
      lightboxDialog.showModal();
    });

    clearBtn.addEventListener("click", async () => {
      if (state.uploadingCount || btnGenTruth.disabled) return;
      clearBtn.disabled = true;
      try {
        await patchRecord({ [slot]: "" });
        state.slots[slot] = "";
        renderSlot(slot);
        input.focus();
      } catch {
        clearBtn.disabled = false;
        setStatus("移除失败，请重试");
      }
    });

    ["dragenter", "dragover"].forEach((evtName) => {
      card.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        card.classList.add("is-dragover");
      });
    });

    ["dragleave", "drop"].forEach((evtName) => {
      card.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        card.classList.remove("is-dragover");
      });
    });

    card.addEventListener("drop", (e) => {
      const dt = e.dataTransfer;
      if (dt && dt.files && dt.files.length) {
        handleFilesSelected(slot, dt.files);
      }
    });
  });

  // 表单校验（blur 时校验已编辑项，input 时立即清除错误，submit 时统一拦截并聚焦）
  function validateSkuCode(showMessage) {
    const val = codeInput.value.trim();
    if (!val) {
      if (showMessage) {
        codeInput.setAttribute("aria-invalid", "true");
        codeError.textContent = "请填写 SKU 编号（例如：SKU-B）。";
      }
      return false;
    }
    codeInput.removeAttribute("aria-invalid");
    codeError.textContent = "";
    return true;
  }

  let codeTouched = false;
  codeInput.addEventListener("input", () => {
    if (codeInput.value.trim()) {
      validateSkuCode(false);
    }
    scheduleAutoSync();
  });
  codeInput.addEventListener("blur", () => {
    if (codeTouched || codeInput.value.length > 0) {
      validateSkuCode(true);
    }
    codeTouched = true;
  });

  categorySelect.addEventListener("change", scheduleAutoSync);
  truthTextarea.addEventListener("input", scheduleAutoSync);

  // 商品事实卡自动生成
  btnGenTruth.addEventListener("click", async () => {
    const hasAnyImage = SLOT_ORDER.some((k) => Boolean(state.slots[k]));
    if (!hasAnyImage) {
      setStatus("请先上传至少 1 张实拍图");

      document.getElementById("file-image_front").focus();
      return;
    }

    if (truthTextarea.value.trim() && !confirm("自动提取会替换当前商品描述，继续吗？")) return;
    const origLabel = btnGenTruth.querySelector("span").textContent;
    btnSaveNext.disabled = truthTextarea.readOnly = btnGenTruth.disabled = true;
    btnGenTruth.querySelector("span").textContent = "提取中…";
    setStatus("正在分析多视角白底图特征…");

    try {
      await flushChanges();
      const resp = await fetch("/api/skus/truth-card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku_id: state.skuId,
          sku_code: codeInput.value.trim(),
          category: categorySelect.value,
          images: state.slots,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.detail || "提取商品事实描述失败");
      }
      truthTextarea.value = data.truth_card;
      truthTextarea.focus();
      setStatus("商品事实描述已生成，请核对扣件与细节后微调");

    } catch (err) {
      setStatus(err.message || "生成事实描述失败");
    } finally {
      btnSaveNext.disabled = truthTextarea.readOnly = btnGenTruth.disabled = false;
      btnGenTruth.querySelector("span").textContent = origLabel;
    }
  });

  // 提交后将当前款号带入母图工坊
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!validateSkuCode(true)) {
      codeInput.focus();
      return;
    }
    if (btnSaveNext.disabled || state.uploadingCount > 0 || btnGenTruth.disabled) {
      setStatus("图片正在上传归档中，请稍候片刻再提交");
      return;
    }
    const filled = SLOT_ORDER.filter((k) => Boolean(state.slots[k])).length;
    if (filled === 0) {
      setStatus("请先上传至少 1 张实拍图");

      document.getElementById("file-image_front").focus();
      return;
    }

    clearTimeout(state.dirtyTimer);
    state.dirtyTimer = null;
    btnSaveNext.disabled = true;
    btnSaveNext.querySelector("span").textContent = "正在保存档案…";

    try {
      await saving;
      const payload = {
        sku_code: codeInput.value.trim(),
        category: categorySelect.value,
        truth_card: truthTextarea.value.trim(),
        ...state.slots,
      };

      let targetId = state.skuId;
      if (targetId) {
        const resp = await fetch(`/api/skus/${targetId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) throw new Error(data.detail || "保存失败");
      } else {
        const resp = await fetch("/api/skus", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) throw new Error(data.detail || "建档失败");
        targetId = data.sku.id;
      }

      window.location.href = e.submitter?.id === "save-mother" ? `/mother-studio?sku=${targetId}` : `/generate/${targetId}`;
    } catch (err) {
      setStatus(err.message || "保存档案失败");
      btnSaveNext.disabled = false;
      btnSaveNext.querySelector("span").textContent = "保存并编排套图";
    }
  });

  // 加载已有档案（当 URL 带 ?id=xxx 时）
  async function loadExistingIfRequested() {
    const idParam = new URLSearchParams(window.location.search).get("id");
    if (!idParam) {
      window.setStudioSku(null);
      const saved = sessionStorage.getItem("soleframe-new");
      if (saved) {
        const draft = Object.fromEntries(new URLSearchParams(saved));
        codeInput.value = draft.sku_code || "";
        categorySelect.value = draft.category;
        truthTextarea.value = draft.truth_card;
        setStatus("已恢复当前标签页暂存的内容");
      }
      return;
    }
    form.inert = true;
    setStatus("正在读取档案…");
    try {
      const resp = await fetch(`/api/skus/${encodeURIComponent(idParam)}`);
      if (!resp.ok) throw Error();
      const data = await resp.json();
      if (!data.ok || !data.sku) throw Error();
      const s = data.sku;
      state.skuId = s.id;
      window.setStudioSku(s.id);
      document.getElementById("entry-title").textContent = "编辑商品档案";
      document.getElementById("new-sku").hidden = false;

      codeInput.value = s.sku_code === "待命名SKU" ? "" : s.sku_code;
      categorySelect.value = s.category;
      truthTextarea.value = s.truth_card || "";
      SLOT_ORDER.forEach((slot) => {
        state.slots[slot] = s[slot] || "";
        renderSlot(slot);
      });
      setStatus("已载入本地档案 #" + s.id);
      form.inert = false;
    } catch {
      setStatus("档案读取失败，请从历史档案中重新选择");
      document.getElementById("new-sku").hidden = false;
    }
  }

  loadExistingIfRequested();
})();
