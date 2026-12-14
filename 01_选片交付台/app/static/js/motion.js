(() => {
  "use strict";
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  const ease="cubic-bezier(.18,.78,.22,1)";
  const animate=(node,frames,duration)=>!reduced.matches && node.animate(frames,{duration,easing:ease});
  function launch() {
    const mark=document.querySelector(".brand-mark img");
    if (!mark || reduced.matches || document.hidden) return;
    try {
      if(sessionStorage.getItem("rczy-boot")) return;
      sessionStorage.setItem("rczy-boot","1");
    } catch { return; }
    const cover=document.createElement("div");
    cover.className="brand-intro";
    cover.setAttribute("aria-hidden","true");
    cover.innerHTML='<img src="/static/logo.svg" alt=""><strong>睿成智盈</strong>';
    document.body.append(cover);
    const logo=cover.firstChild;
    const a=logo.getBoundingClientRect(),b=mark.getBoundingClientRect();
    const dx=b.x+b.width/2-a.x-a.width/2,dy=b.y+b.height/2-a.y-a.height/2;
    const flight=logo.animate([
      {opacity:0,transform:"scale(.68) translateY(18px)",clipPath:"inset(100% 0 0)"},
      {opacity:1,transform:"scale(1.04)",clipPath:"inset(0)",offset:.35},
      {transform:"scale(1)",offset:.58},
      {transform:"translate("+dx+"px,"+dy+"px) scale("+b.width/a.width+")",clipPath:"inset(0)"}],
      {duration:1050,easing:"cubic-bezier(.36,.06,.25,1)"});
    cover.lastChild.animate([{opacity:0,transform:"translateY(10px)"},{opacity:1,transform:"none",offset:.38},{opacity:1,offset:.7},{opacity:0}],{duration:640,delay:110,fill:"both",easing:ease});
    cover.animate([{opacity:1},{opacity:0}],{delay:700,duration:340,fill:"forwards"});
    const finish=()=>cover.remove();
    flight.onfinish=finish;
    document.addEventListener("pointerdown",finish,{once:true,capture:true});
    addEventListener("keydown",finish,{once:true});
    addEventListener("pagehide",finish,{once:true});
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
