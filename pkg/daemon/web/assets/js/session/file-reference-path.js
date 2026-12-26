const bareFile = /\.(?:bat|c|cmd|cpp|cs|css|csv|docx?|exe|gif|go|html?|ini|ipynb|java|jpe?g|jsx?|jsonl?|lnk|log|md|mjs|od[st]|pdf|png|pptx?|ps1|pyw?|rb|rs|sh|sql|svg|toml|tsx?|tsv|txt|webp|xlsx?|xml|ya?ml)$/i;
const knownFilename = /(?:^|[\\/])(?:dockerfile|makefile|readme|license|\.gitignore|\.gitattributes)$/i;
const sourceLocation = /(?:#L\d+(?:C\d+)?|:\d+(?::\d+)?)$/i;

export function fileReferencePath(value, fromLink = false) {
  let path = value.trim().replace(sourceLocation, "");
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      path = decodeURIComponent(url.pathname);
      if (url.hostname) path = `\\\\${url.hostname}${path.replaceAll("/", "\\")}`;
      else if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    } catch { return null; }
  } else {
    if (path.startsWith("//") || (!/^[a-z]:[\\/]/i.test(path) && /^[a-z][a-z\d+.-]*:/i.test(path))) return null;
    if (fromLink) {
      try { path = decodeURIComponent(path); } catch { return null; }
      if (/^\/(?:api|assets|session|settings)(?:\/|$)/i.test(path)) return null;
    }
  }
  path = path.replace(sourceLocation, "");
  if (!path || /[\x00-\x1f<>|?*`]/.test(path) || /:$/.test(path)) return null;
  // A bare filename in inline code doesn't say where the file lives.
  if (!fromLink && (!/[\\/]/.test(path) || /^[^\\/]*\s[^\\/]*[\\/]/.test(path))) return null;
  if (bareFile.test(path) || knownFilename.test(path)) return path;
  // An explicit directory and a file-like final segment can name any extension.
  return /[\\/][^\\/]+\.[\w-]+$/.test(path) ? path : null;
}
