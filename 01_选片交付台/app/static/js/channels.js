(async () => {
  const grid = document.getElementById("channels");
  const picker = document.getElementById("channel-choice");
  const agent = document.getElementById("agent-choice");
  const supportsGrid = !!grid;
  async function load(url) {
    const r = await fetch(url);
    if (!r.ok) throw Error("无法读取通道");
    return (await r.json()).items;
  }
  async function refresh() {
    const previous = picker?.value;
    const swap = document.getElementById("swap-choice");
    const previousSwap = swap?.value;
    const items = await load("/api/channels");

    if (agent || grid) {
      const agents = await load("/api/agents");
      if (supportsGrid) window.configureChannels(agents,items);
      if (agent) {
        agent.replaceChildren(new Option("本机视觉 · Qwen","comfyui"));
        for (const a of agents) {
          const opt = new Option(a.label+(a.available ? "" : " · 待配置"),a.provider);
          opt.disabled = !a.available;
          opt.dataset.external = String(a.provider !== "vision_local");
          agent.add(opt);
        }
        const last = localStorage.getItem("soleframe-agent");
        if (agents.some(a => a.available && a.provider===last)) agent.value = last;
        agent.onchange = () => localStorage.setItem("soleframe-agent",agent.value);
      }
    }
    if (picker) {
      picker.replaceChildren();
      for (const c of items) {
        const option = new Option(c.is_local ? "本地出图" : c.label + (c.available ? " · 外部" : " · 待配置"), c.provider, false, c.is_default);
        option.disabled = !c.available;
        option.dataset.external = String(!c.is_local);
        picker.add(option);
      }
      const enabled = id => items.some(c=>c.provider===id && c.available);
      if (enabled(previous) && !items.some(c=>c.is_default && c.provider===localStorage.getItem("soleframe-default"))) picker.value=previous;
      if (swap) {
        swap.replaceChildren(...Array.from(picker.options,o=>o.cloneNode(true)));
        swap.value=enabled(previousSwap) && previousSwap!==previous ? previousSwap : picker.value;
      }
    }
  }
  if (picker) window.addEventListener("storage",event=>{
    if (event.key==="soleframe-channels-updated") refresh().catch(()=>{
      picker.replaceChildren(new Option("读取失败，请刷新",""));
    });
  });
  try { await refresh(); }
  catch (err) {
    if (picker) picker.replaceChildren(new Option("读取失败，请刷新", ""));
    if (grid) document.getElementById("channel-error").textContent = "无法读取出图通道";
  } finally { grid?.removeAttribute("aria-busy"); }
})();
