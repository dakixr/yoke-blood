/** Copy text, falling back to a hidden textarea on origins without Clipboard API. */
export async function copyText(value, { container = document.body } = {}) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Plain HTTP Tailnet origins may not expose Clipboard.writeText.
    }
  }
  const input = document.createElement("textarea");
  input.value = value;
  input.setAttribute("readonly", "");
  input.style.position = "fixed";
  input.style.opacity = "0";
  container.append(input);
  input.select();
  const copied = document.execCommand("copy");
  input.remove();
  if (!copied) throw new Error("Could not copy to clipboard.");
}

/** Copy sanitized HTML and a plain-text fallback as one clipboard item. */
export async function copyRichText(html, text) {
  if (navigator.clipboard?.write && typeof ClipboardItem === "function") {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      })]);
      return;
    } catch {
      // Some browsers allow a copy event even when they block Clipboard.write.
    }
  }

  // Plain HTTP origins can use the copy event to write both formats.
  let written = false;
  const writeFormats = (event) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/html", html);
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    written = true;
  };
  document.addEventListener("copy", writeFormats);
  try {
    if (document.execCommand("copy") && written) return;
  } finally {
    document.removeEventListener("copy", writeFormats);
  }
  throw new Error("Could not copy rich text. Try Markdown or HTML instead.");
}
