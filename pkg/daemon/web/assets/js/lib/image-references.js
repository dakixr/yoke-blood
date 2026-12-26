export function imageReference(number) {
  return `[img #${number}]`;
}

export function insertImageReferences(text, numbers, start = text.length, end = start) {
  start = Math.max(0, Math.min(start, text.length));
  end = Math.max(start, Math.min(end, text.length));
  const before = text.slice(0, start);
  const after = text.slice(end);
  const insertion = `${before && !/\s$/.test(before) ? " " : ""}${numbers.map(imageReference).join(" ")}${/^\s/.test(after) ? "" : " "}`;
  return { text: `${before}${insertion}${after}`, cursor: start + insertion.length };
}

export function removeImageReference(text, number) {
  // Numbers describe attachment order, not upload completion order.
  return text.replace(/\[img #(\d+)\]/g, (reference, digits) => {
    const value = Number(digits);
    return value === number ? "" : value > number ? imageReference(value - 1) : reference;
  });
}

export function remapImageReferences(text, numbers) {
  return text.replace(/\[img #(\d+)\]/g, (reference, digits) => {
    const number = numbers[Number(digits) - 1];
    return number == null ? reference : imageReference(number);
  });
}

export function restoreImageDrafts(drafts) {
  return Object.fromEntries(Object.entries(drafts).map(([id, draft]) => [id, {
    ...draft,
    // Files in flight cannot survive reload. Do not let their old references
    // silently point to a different image selected after the page reloads.
    text: (draft.text || "").replace(/\[img #(\d+)\]/g, (reference, digits) =>
      Number(digits) > (draft.attachments || []).length ? "" : reference),
  }]));
}
