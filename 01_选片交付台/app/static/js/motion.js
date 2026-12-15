(() => {
  "use strict";
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  const ease="cubic-bezier(.18,.78,.22,1)";
  const animate=(node,frames,duration)=>!reduced.matches && node.animate(frames,{duration,easing:ease});
  async function launch() {
    const mark=document.querySelector(".brand-mark img");
    if (!mark || !mark.animate || reduced.matches || document.hidden) return;
    try {
      if (sessionStorage.getItem("rczy-boot")) return;
      sessionStorage.setItem("rczy-boot","1");
    } catch { return; }

    const cover=document.createElement("div");
    cover.className="brand-intro";
    cover.setAttribute("aria-hidden","true");
    cover.innerHTML='<div class="intro-light"><i></i></div><div class="intro-symbol"></div><strong>睿成智盈</strong>';
    const [light,symbol,word]=cover.children;
    const logo=mark.cloneNode();
    symbol.append(logo);
    document.body.append(cover);

    const listeners=new AbortController();
    const options={signal:listeners.signal,capture:true};
    function finish() {
      listeners.abort();
      cover.remove();
      mark.classList.remove("intro-destination");
    }
    function skip(event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      finish();
    }
    mark.classList.add("intro-destination");
    cover.addEventListener("click",skip,options);
    window.addEventListener("keydown",skip,options);
    for (const event of ["pagehide","resize","scroll"]) window.addEventListener(event,finish,{signal:listeners.signal});
    reduced.addEventListener("change",finish,options);
    document.addEventListener("visibilitychange",finish,options);

    // 先绘制底色，等 SVG 解码和首帧布局完成再开始计时。等待期间也能跳过。
    try {
      await logo.decode();
      // 冷启动时合成器可能在前几次 rAF 之后才真正送出首帧。
      const until=performance.now()+1000;
      if (window.PerformanceObserver?.supportedEntryTypes?.includes("paint")) {
        while (!performance.getEntriesByType("paint").length && performance.now()<until) {
          if (listeners.signal.aborted) return;
          await new Promise(requestAnimationFrame);
        }
      }
      await new Promise(requestAnimationFrame);
    } catch { finish(); return; }
    if (listeners.signal.aborted) return;
    const a=logo.getBoundingClientRect(), b=mark.getBoundingClientRect();
    if (!b.width || !a.width) { finish(); return; }
    const dx=b.x+b.width/2-a.x-a.width/2, dy=b.y+b.height/2-a.y-a.height/2;
    const end=`translate(${dx}px,${dy}px) scale(${b.width/a.width},${b.height/a.height})`;
    cover.classList.add("playing");
    // 共享线性时间轴，640 ms 入场、520 ms 定格。背景单独淡出，标志保持实色。
    const track=(node,frames)=>node.animate(frames,{duration:2000,fill:"both"});
    track(light.firstChild,[
      {opacity:.12,easing:ease},
      {opacity:1,offset:.5},
      {opacity:.55}
    ]);
    track(light,[
      {opacity:1,offset:.73,easing:"cubic-bezier(.55,0,.28,1)"},
      {opacity:0}
    ]);
    track(word,[
      {opacity:0,transform:"translateY(12px)"},
      {opacity:0,transform:"translateY(12px)",offset:.09,easing:ease},
      {opacity:1,transform:"none",offset:.32},
      {opacity:1,transform:"none",offset:.58,easing:"ease-in"},
      {opacity:0,transform:"translateY(-8px)",offset:.71},
      {opacity:0,transform:"translateY(-8px)"}
    ]);
    const flight=track(symbol,[
      {opacity:0,transform:"translateY(16px) scale(.86)",easing:ease},
      {opacity:1,transform:"translateY(0) scale(1)",offset:.32},
      {opacity:1,transform:"translateY(0) scale(1)",offset:.61,easing:"cubic-bezier(.56,0,.16,1)"},
      {opacity:1,transform:end}
    ]);
    flight.onfinish=flight.oncancel=finish;
  }
  launch();
  const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
  function enableZoom(dialog) {
    const img=dialog.querySelector(".lightbox-body img, :scope > img");
    if (!img || dialog.querySelector(".zoom-stage")) return;
    let stage=img.closest(".lightbox-body");
    if (!stage) {
      stage=document.createElement("div");
      img.replaceWith(stage);stage.append(img);
    }
    stage.classList.add("zoom-stage");
    const tools=document.createElement("div");
    tools.className="zoom-tools";
    tools.innerHTML='<button type="button" aria-label="缩小">−</button><button type="button" data-reset aria-label="还原适应窗口" title="还原适应窗口 (0)">100%</button><button type="button" aria-label="放大">+</button>';
    const [out,reset,plus]=tools.children;
    stage.after(tools);
    img.draggable=false;
    let x=0,y=0,z=1,frame=0,animated=false;
    function paint() {
      frame=0;
      const maxX=Math.max(0,(img.offsetWidth*z-stage.clientWidth)/2);
      const maxY=Math.max(0,(img.offsetHeight*z-stage.clientHeight)/2);
      x=clamp(x,-maxX,maxX);y=clamp(y,-maxY,maxY);
      img.style.transition=animated&&!reduced.matches?"transform .24s "+ease:"none";
      img.style.transform="translate3d("+x+"px,"+y+"px,0) scale("+z+")";
      stage.classList.toggle("magnified",z>1);
      out.disabled=z<=1;plus.disabled=z>=6;
      reset.textContent=Math.round(z*100)+"%";
    }
    function schedule(smooth=false) {
      animated=smooth;
      if (!frame) frame=requestAnimationFrame(paint);
    }
    function zoom(scale,point,smooth=true) {
      const rect=stage.getBoundingClientRect();
      const px=point?point.clientX-rect.left-rect.width/2:0;
      const py=point?point.clientY-rect.top-rect.height/2:0;
      const next=clamp(scale,1,6);
      x=px-(px-x)*next/z;y=py-(py-y)*next/z;z=next;
      schedule(smooth);
    }
    const fingers=new Map();
    function fit() {x=y=0;z=1;fingers.clear();stage.classList.remove("dragging");schedule();}
    out.onclick=()=>zoom(z/1.4);
    reset.onclick=()=>zoom(1);
    plus.onclick=()=>zoom(z*1.4);
    dialog.addEventListener("keydown",e=>{
      if(e.altKey||e.metaKey||e.ctrlKey) return;
      const key={"+":plus,"=":plus,"-":out,"0":reset}[e.key];
      if(key) {e.preventDefault();key.click();}
    });
    stage.addEventListener("wheel",e=>{
      e.preventDefault();
      zoom(z*Math.exp(-clamp(e.deltaY*(e.deltaMode?16:1),-110,110)*(e.ctrlKey?.012:.003)),e,false);
    },{passive:false});
    stage.addEventListener("dblclick",e=>zoom(z>1?1:2.4,e));
    function geometry(){
      const [a,b]=fingers.values();
      return b?{clientX:(a.clientX+b.clientX)/2,clientY:(a.clientY+b.clientY)/2,
        d:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))}:a;
    }
    stage.addEventListener("pointerdown",e=>{
      if(e.button!==0 || fingers.size>=2) return;
      stage.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId,e);
      stage.classList.add("dragging");
    });
    stage.addEventListener("pointermove",e=>{
      if(!fingers.has(e.pointerId))return;
      const prev=geometry();
      fingers.set(e.pointerId,e);
      const now=geometry();
      if(fingers.size===2) zoom(z*now.d/prev.d,prev,false);
      x+=now.clientX-prev.clientX;y+=now.clientY-prev.clientY;
      schedule();
    });
    stage.addEventListener("lostpointercapture",e=>{
      fingers.delete(e.pointerId);
      if (!fingers.size) stage.classList.remove("dragging");
    });
    const resize=new ResizeObserver(()=>schedule());
    function onOpen(){
      fit();
      if (dialog.open) resize.observe(stage);
      else resize.disconnect();
    }
    new MutationObserver(onOpen).observe(dialog,{attributes:true,attributeFilter:["open"]});
    img.addEventListener("load",()=>{
      fit();
      animate(img,[{opacity:.3},{opacity:1}],170);
    });
    onOpen();
  }
  document.querySelectorAll(".lightbox-dialog").forEach(enableZoom);
  window.enableStudioZoom=enableZoom;
})();
