import { html, useEffect, useRef, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";

export function uploadImagePath(uri, sessionID) {
  const match = /^yoke-upload:\/\/(upl_[0-9a-f]{24})$/.exec(uri || "");
  if (!match) return null;
  const query = sessionID ? `?sessionID=${encodeURIComponent(sessionID)}` : "";
  return `/api/v1/upload/${match[1]}/image${query}`;
}

function messageImagePath(image, sessionID, entryID) {
  if (sessionID && entryID && Number.isInteger(image.previewIndex)) {
    return `/api/v1/session/${encodeURIComponent(sessionID)}/message/${encodeURIComponent(entryID)}/image/${image.previewIndex}`;
  }
  return uploadImagePath(image.uri, sessionID);
}

function useImageSource(file, path) {
  const [preview, setPreview] = useState(null);
  const source = file || path;
  useEffect(() => {
    if (!source) return;
    const abort = new AbortController();
    let url;
    const show = (blob) => {
      if (abort.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview({ source, url });
    };
    if (file) show(file);
    else api.request(path, { responseType: "blob", priority: "low", signal: abort.signal })
      .then(show).catch(() => {});
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [source]);
  return preview?.source === source ? preview.url : null;
}

export function ImagePreview({ name, path = null, file = null }) {
  const src = useImageSource(file, path);
  const [failedSrc, setFailedSrc] = useState(null);
  const dialog = useRef(null);
  if (!src || src === failedSrc) return html`<span class="attachment-preview__fallback">${name}</span>`;
  return html`
    <button class="attachment-preview__open" type="button" title=${name} aria-label=${`View ${name}`} onClick=${() => dialog.current.showModal()}>
      <img src=${src} alt=${name} decoding="async" onError=${() => setFailedSrc(src)} />
    </button>
    <dialog ref=${dialog} class="attachment-preview__dialog" aria-label=${name} onClick=${(event) => {
      if (event.target === dialog.current) dialog.current.close();
    }}>
      <div class="attachment-preview__full">
        <header><span>${name}</span><button type="button" autofocus onClick=${() => dialog.current.close()}>Close</button></header>
        <img src=${src} alt=${name} />
      </div>
    </dialog>`;
}

export function MessageImages({ images, sessionID, entryID }) {
  if (!images.length) return null;
  return html`<div class="attachment-row">${images.map((image, index) => html`
    <${ImagePreview} key=${index} name=${image.name} path=${messageImagePath(image, sessionID, entryID)} />
  `)}</div>`;
}
