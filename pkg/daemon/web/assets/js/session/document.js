// The same document runs in the preview browser and the conversation. It may use the network
// freely. Its frame must never get `allow-same-origin`: byoke's token would come with it.
export const FRAME_SANDBOX =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock";

export function documentSource(markup, theme) {
  const dark = theme !== "light";
  return `<!doctype html><meta charset="utf-8">
<meta name="referrer" content="no-referrer"><style>
:root{color-scheme:${dark ? "dark" : "light"};--background:${dark ? "#111" : "#fff"};--foreground:${dark ? "#eee" : "#171717"};--muted:${dark ? "#aaa" : "#555"};--card:${dark ? "#1c1c1c" : "#f5f6f7"};--border:${dark ? "#353535" : "#ddd"};--accent:#427bf3;--accent-foreground:white;--chart-1:#528aff;--chart-2:#36af77;--chart-3:#ed9826;--chart-4:#dd5865;--chart-5:#8299ed;--chart-6:#bd79dc;--radius:10px;--font-sans:system-ui,sans-serif;--font-mono:ui-monospace,monospace}
body{margin:0;display:flow-root;color:var(--foreground);font:14px/1.5 var(--font-sans);overflow-wrap:anywhere}img,svg,video{max-width:100%}*{box-sizing:border-box}
</style><script>
addEventListener("click",e=>{const a=e.target.closest?.("a[href]");if(!a) return;
 const href=a.getAttribute("href");if(href[0]!=="#"){a.target||="_blank";return}
 e.preventDefault();document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({behavior:"smooth"})},true);
addEventListener("DOMContentLoaded",()=>{
 const report=()=>parent.postMessage({type:"yoke-height",height:Math.ceil(document.body.getBoundingClientRect().bottom+parseFloat(getComputedStyle(document.body).marginBottom))},"*");
 new ResizeObserver(report).observe(document.body);report()
});
</script>${markup}`;
}
