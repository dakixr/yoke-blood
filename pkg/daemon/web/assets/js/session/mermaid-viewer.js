const icons = {
  minus: "M5 12h14",
  plus: "M5 12h14m-7-7v14",
  fit: "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M9 9h6v6H9z",
  expand: "M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4",
  close: "m6 6 12 12M18 6 6 18",
};

const minZoom = 0.25;
const maxZoom = 12;
const zoomStep = 1.25;

function icon(name) {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
}

function button(name, label) {
  return `<button type="button" data-action="${name}" aria-label="${label}" title="${label}">${icon(name)}</button>`;
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function createDiagramViewer(initialImage) {
  const card = document.createElement("div");
  card.className = "mermaid-viewer";
  card.innerHTML = `<div class="mermaid-viewer__stage">
    <div class="mermaid-viewer__canvas" role="group" tabindex="0" aria-label="Diagram canvas. Use arrow keys to pan."></div>
    <div class="mermaid-viewer__controls" role="group" aria-label="Diagram controls">
      ${button("minus", "Zoom out")}<span class="mermaid-viewer__zoom">100%</span>${button("plus", "Zoom in")}
      ${button("fit", "Fit diagram")}${button("expand", "Open full screen")}
    </div>
  </div><dialog class="mermaid-viewer__dialog"></dialog>`;

  const stage = card.firstElementChild;
  const dialog = card.lastElementChild;
  const canvas = card.querySelector(".mermaid-viewer__canvas");
  const controls = card.querySelector(".mermaid-viewer__controls");
  const readout = controls.querySelector(".mermaid-viewer__zoom");
  const minus = card.querySelector('[data-action="minus"]');
  const plus = card.querySelector('[data-action="plus"]');
  const fit = card.querySelector('[data-action="fit"]');
  const expand = card.querySelector('[data-action="expand"]');
  const pointers = new Map();
  let image;
  let zoom = 1;
  // Store the center in diagram coordinates so changing canvas size keeps the same area in view.
  let center = { x: 0.5, y: 0.5 };

  function geometry() {
    const w = canvas.clientWidth;
    const h = Math.max(0, canvas.clientHeight - controls.offsetHeight - (dialog.open ? 14 : 7));
    const scale = Math.min(Math.max(1, w - 24) / image.naturalWidth,
      Math.max(1, h - 24) / image.naturalHeight, dialog.open ? Infinity : 1);
    return { x: w / 2, y: h / 2, width: image.naturalWidth * scale, height: image.naturalHeight * scale };
  }

  function draw() {
    const { x, y, width, height } = geometry();
    image.style.width = `${width * zoom}px`;
    image.style.height = `${height * zoom}px`;
    image.style.transform = `translate(${x - center.x * width * zoom}px, ${y - center.y * height * zoom}px)`;
    readout.textContent = `${Math.round(zoom * 100)}%`;
    minus.disabled = zoom === minZoom;
    plus.disabled = zoom === maxZoom;
  }

  // Keep the content beneath the pointer fixed as it zooms, or move it with a drag.
  function move(nextZoom, from, to = from) {
    const { x, y, width, height } = geometry();
    const next = Math.max(minZoom, Math.min(maxZoom, nextZoom));
    center.x += (from.x - x) / (zoom * width) - (to.x - x) / (next * width);
    center.y += (from.y - y) / (zoom * height) - (to.y - y) / (next * height);
    zoom = next;
    draw();
  }

  function replaceImage(next) {
    next.className = "mermaid-diagram";
    canvas.replaceChildren(next);
    image = next;
    dialog.setAttribute("aria-label", next.alt);
    card.style.setProperty("--diagram-height", `${next.naturalHeight}px`);
    draw();
  }

  function position(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  plus.addEventListener("click", () => move(zoom * zoomStep, geometry()));
  minus.addEventListener("click", () => move(zoom / zoomStep, geometry()));
  fit.addEventListener("click", () => {
    zoom = 1;
    center = { x: 0.5, y: 0.5 };
    draw();
  });

  function syncFullscreen(open) {
    const label = open ? "Close full screen" : "Open full screen";
    expand.setAttribute("aria-label", label);
    expand.title = label;
    expand.innerHTML = icon(open ? "close" : "expand");
    expand.focus({ preventScroll: true });
    draw();
  }

  expand.addEventListener("click", () => {
    if (dialog.open) {
      dialog.close();
    } else {
      dialog.append(stage);
      dialog.showModal();
      syncFullscreen(true);
    }
  });
  dialog.addEventListener("close", () => {
    if (!card.isConnected) return;
    card.prepend(stage);
    syncFullscreen(false);
  });

  canvas.addEventListener("wheel", (event) => {
    if (!dialog.open && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
    move(zoom * Math.exp(-event.deltaY * unit * 0.002), position(event));
  }, { passive: false });

  canvas.addEventListener("pointerdown", (event) => {
    // Let a finger scroll chat inline. Fullscreen can take over touch gestures.
    if (event.button !== 0 || (event.pointerType === "touch" && !dialog.open) || pointers.size >= 2) return;
    pointers.set(event.pointerId, position(event));
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (event) => {
    const last = pointers.get(event.pointerId);
    if (!last) return;
    const next = position(event);
    pointers.set(event.pointerId, next);
    if (pointers.size === 1) {
      move(zoom, last, next);
    } else {
      const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)[1];
      const before = Math.hypot(last.x - other.x, last.y - other.y);
      const after = Math.hypot(next.x - other.x, next.y - other.y);
      move(zoom * (before ? after / before : 1), midpoint(last, other), midpoint(next, other));
    }
  });
  canvas.addEventListener("lostpointercapture", (event) => {
    pointers.delete(event.pointerId);
    if (!pointers.size) canvas.classList.remove("is-dragging");
  });

  canvas.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: [32, 0], ArrowRight: [-32, 0], ArrowUp: [0, 32], ArrowDown: [0, -32] }[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    move(zoom, { x: 0, y: 0 }, { x: step[0], y: step[1] });
  });

  const observer = new ResizeObserver(draw);
  replaceImage(initialImage);
  observer.observe(canvas);
  return { card, replaceImage, dispose() {
    observer.disconnect();
    if (dialog.open) dialog.close();
  } };
}
