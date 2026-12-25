// The same opaque-origin document runs in Chromium and the conversation.
export function documentSource(markup, theme) {
  const dark = theme !== "light";
  const policy =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer"><style>
:root{color-scheme:${dark ? "dark" : "light"};--background:${dark ? "#111" : "#fff"};--foreground:${dark ? "#eee" : "#171717"};--muted:${dark ? "#aaa" : "#555"};--card:${dark ? "#1c1c1c" : "#f5f6f7"};--border:${dark ? "#353535" : "#ddd"};--accent:#427bf3;--accent-foreground:white;--chart-1:#528aff;--chart-2:#36af77;--chart-3:#ed9826;--chart-4:#dd5865;--chart-5:#8299ed;--chart-6:#bd79dc;--radius:10px;--font-sans:system-ui,sans-serif;--font-mono:ui-monospace,monospace}
body{margin:0;display:flow-root;color:var(--foreground);font:14px/1.5 var(--font-sans);overflow-wrap:anywhere}img,svg,video{max-width:100%}*{box-sizing:border-box}
</style><script>
addEventListener("click",e=>{if(e.target.closest?.("a[href]")) e.preventDefault()},true);
addEventListener("DOMContentLoaded",()=>{
 const report=()=>parent.postMessage({type:"yoke-height",height:Math.ceil(document.body.getBoundingClientRect().bottom+parseFloat(getComputedStyle(document.body).marginBottom))},"*");
 new ResizeObserver(report).observe(document.body);report()
});
</script>${markup}`;
}
