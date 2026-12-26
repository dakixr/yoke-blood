import { useRef, useState } from "../../../vendor/htm-preact.js";
import { controller } from "../../state/controller.js";
import { isImageFile } from "./image-uploads.js";

/** Images pasted into the prompt or dropped on it. */
export function useImageAttachmentInput({ enabled, addFiles }) {
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);

  const onPaste = (event) => {
    const files = [...(event.clipboardData?.files || [])];
    const images = files.filter(isImageFile);
    if (!images.length) return;
    event.preventDefault();
    if (!enabled) {
      controller.notice("Image attachments are unavailable for this daemon.");
      return;
    }
    void addFiles(images);
  };
  const onDragEnter = (event) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  };
  const onDragOver = (event) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave = (event) => {
    if (dragDepth.current === 0) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };
  const onDrop = (event) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.some(isImageFile)) {
      if (files.length) controller.notice("Only image files can be attached to a prompt.");
      return;
    }
    if (!enabled) {
      controller.notice("Image attachments are unavailable for this daemon.");
      return;
    }
    void addFiles(files);
  };
  return { dragActive, onPaste, onDragEnter, onDragOver, onDragLeave, onDrop };
}

function hasFileTransfer(dataTransfer) {
  return [...(dataTransfer?.types || [])].includes("Files") || Boolean(dataTransfer?.files?.length);
}
