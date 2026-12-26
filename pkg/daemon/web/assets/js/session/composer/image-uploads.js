import { errorMessage } from "../../lib/errors.js";
import { html, useEffect, useLayoutEffect, useRef, useState } from "../../../vendor/htm-preact.js";
import { randomUUID } from "../../lib/id.js";
import { controller } from "../../state/controller.js";
import { imageUploadEntries as entries, installImageUploads as install, subscribeImageUploads } from "../../state/image-uploads.js";
import { imageReference, insertImageReferences, removeImageReference } from "../../lib/image-references.js";
import { ImagePreview, uploadImagePath } from "../image-preview.js";

const MAX_PROMPT_ATTACHMENTS = 20;

function flushCompleted(key) {
  const next = [...entries(key)];
  // Completion order must not change the order of images in the prompt.
  while (next[0]?.attachment) {
    const item = next.shift();
    item.append(item.attachment);
  }
  install(key, next);
}

export function hasImageUploads(key) {
  return entries(key).length > 0;
}

export function isImageFile(file) {
  return file?.type?.startsWith("image/") || /\.(?:gif|heic|heif|jpe?g|png|webp)$/i.test(file?.name || "");
}

// Files stay in memory, separate from persisted attachment references. A task
// belongs to its original draft even if the user opens another conversation.
async function run(key, item) {
  try {
    const attachment = await item.upload(item.file);
    if (!entries(key).includes(item)) return;
    item.attachment = attachment;
    flushCompleted(key);
  } catch (error) {
    if (!entries(key).includes(item)) return;
    item.error = errorMessage(error);
    install(key, [...entries(key)]);
  }
}

export function useImageUploads({ key, readDraft, updateDraft, upload, inputRef, onCursor }) {
  const [, rerender] = useState(0);
  const pendingSelection = useRef(null);
  useEffect(() => subscribeImageUploads(() => rerender((value) => value + 1)), []);
  useLayoutEffect(() => {
    const selection = pendingSelection.current;
    pendingSelection.current = null;
    const textarea = inputRef.current;
    if (selection?.key !== key || !textarea || textarea.value !== selection.text) return;
    textarea.focus();
    textarea.setSelectionRange(selection.cursor, selection.cursor);
  });
  const add = (files) => {
    const draft = readDraft();
    if (!draft) return;
    const input = [...files];
    const images = input.filter(isImageFile);
    if (images.length < input.length) controller.notice("Only image files can be attached to a prompt.");
    const count = (draft.attachments || []).length + entries(key).length;
    const available = Math.max(0, MAX_PROMPT_ATTACHMENTS - count);
    const accepted = images.slice(0, available);
    if (accepted.length < images.length) controller.notice(`A prompt can contain up to ${MAX_PROMPT_ATTACHMENTS} images.`);
    const append = (attachment) => {
      const current = readDraft();
      if (current) updateDraft({ attachments: [...(current.attachments || []), attachment] });
    };
    const next = accepted.map((file, index) => ({ id: randomUUID(), number: count + index + 1, file, upload, append, error: null }));
    if (!next.length) return;
    const text = draft.text || "";
    const textarea = inputRef.current;
    const selectionMatches = textarea?.value === text;
    const insertion = insertImageReferences(text, next.map((item) => item.number),
      selectionMatches ? textarea.selectionStart : text.length,
      selectionMatches ? textarea.selectionEnd : text.length);
    pendingSelection.current = { ...insertion, key };
    updateDraft({ text: insertion.text });
    onCursor(insertion.cursor);
    install(key, [...entries(key), ...next]);
    for (const item of next) void run(key, item);
  };
  const removeNumber = (number) => {
    const current = readDraft();
    if (!current) return;
    const remaining = entries(key).filter((item) => item.number !== number);
    for (const item of remaining) if (item.number > number) item.number -= 1;
    updateDraft({
      text: removeImageReference(current.text || "", number),
      attachments: (current.attachments || []).filter((_, index) => index + 1 !== number),
    });
    install(key, remaining);
    flushCompleted(key);
  };
  const remove = (id) => {
    const item = entries(key).find((entry) => entry.id === id);
    if (item) removeNumber(item.number);
  };
  const retry = (id) => {
    const item = entries(key).find((entry) => entry.id === id);
    if (!item?.error) return;
    item.error = null;
    install(key, [...entries(key)]);
    void run(key, item);
  };
  return { items: entries(key), add, remove, removeAttachment: (index) => removeNumber(index + 1), retry, blocked: hasImageUploads(key), isBlocked: () => hasImageUploads(key) };
}

export function ComposerImages({ attachments = [], uploads, sessionID }) {
  if (!attachments.length && !uploads.blocked) return null;
  return html`<div class="composer-attachments">
  ${attachments.map((attachment, index) => html`<div class="attachment-chip attachment-upload" key=${`${attachment.uri}:${index}`}>
    <${ImagePreview} name=${attachment.name} path=${uploadImagePath(attachment.uri, sessionID)} />
    <span class="attachment-upload__name" title=${attachment.name}>${imageReference(index + 1)} ${attachment.name}</span>
    <button type="button" aria-label=${`Remove ${attachment.name}`} onClick=${() => uploads.removeAttachment(index)}>×</button>
  </div>`)}
  ${uploads.items.map((item) => html`<div class=${`attachment-chip attachment-upload ${item.error ? "is-failed" : ""}`} key=${item.id}>
    <${ImagePreview} name=${item.file.name} file=${item.file} />
    ${!item.error && !item.attachment ? html`<span class="pending-spinner" aria-hidden="true"></span>` : null}
    <span class="attachment-upload__name" title=${item.file.name}>${imageReference(item.number)} ${item.file.name}</span>
    <span class="attachment-upload__status" role=${item.error ? "alert" : "status"}>${item.error ? `Upload failed: ${item.error}` : item.attachment ? "Waiting for earlier image" : "Uploading…"}</span>
    ${item.error ? html`<button type="button" aria-label=${`Retry upload ${item.file.name}`} onClick=${() => uploads.retry(item.id)}>Retry</button>` : null}
    <button type="button" aria-label=${`Remove upload ${item.file.name}`} onClick=${() => uploads.remove(item.id)}>×</button>
  </div>`)}</div>`;
}
