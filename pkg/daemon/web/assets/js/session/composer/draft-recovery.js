import { remapImageReferences } from "../../lib/image-references.js";

/** What to put back in the prompt box after a failure, with what was written there since. */
export function mergeRecoveredDraft(current, submittedText, submittedAttachments, pendingImages = [], submittedCitations = []) {
  const draft = mergeTextAndImages(current, submittedText, submittedAttachments, pendingImages);
  return submittedCitations.length ? { ...draft, citations: [...submittedCitations, ...(current.citations || [])] } : draft;
}

function mergeTextAndImages(current, submittedText, submittedAttachments, pendingImages) {
  const currentText = current.text || "";
  const currentAttachments = current.attachments || [];
  if (!currentText.length && !currentAttachments.length && !pendingImages.length) {
    return { text: submittedText, attachments: submittedAttachments };
  }
  const seen = new Map();
  const attachments = [];
  const include = (attachment) => {
    const key = attachment.uri || attachment.id || `${attachment.name || ""}:${attachment.size || ""}`;
    if (!seen.has(key)) {
      attachments.push(attachment);
      seen.set(key, attachments.length);
    }
    return seen.get(key);
  };
  const restoredText = remapImageReferences(submittedText, submittedAttachments.map(include));
  const currentNumbers = currentAttachments.map(include);
  // Pending images belong after restored attachments too. Their upload
  // entries and visible references must change together before draft update.
  for (const [index, item] of pendingImages.entries()) {
    item.number = attachments.length + index + 1;
    currentNumbers.push(item.number);
  }
  const newText = remapImageReferences(currentText, currentNumbers);
  const text = restoredText && newText ? `${restoredText}\n\n${newText}` : restoredText || newText;
  return { text, attachments };
}
