import { html } from "../../vendor/htm-preact.js";

// One stroke style for every icon. Each button that shows only an icon needs a title and a label.
const PATHS = {
  robot: "M12 4.5V8M9.5 4.5h5M6.5 8h11A2.5 2.5 0 0 1 20 10.5v6a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5v-6A2.5 2.5 0 0 1 6.5 8ZM1.8 12.2v3M22.2 12.2v3M9 12v1.6M15 12v1.6M9.8 16.2h4.4",
  pencil: "m4 20 1-4.5L16.2 4.300a1.8 1.800 0 0 1 2.500 0l1 1a1.8 1.800 0 0 1 0 2.500L8.500 19 4 20ZM14 6.500l3.500 3.500",
  pin: "M9 3.500h6M10 3.500v6l-3 3.500v1.500h10V13l-3-3.500v-6M12 14.500V21",
  inspect: "M4 5h16v14H4ZM14.500 5v14M7 9h4.500M7 12.500h3",
  compact: "M12 3v5.500M8.800 6 12 9l3.200-3M12 21v-5.500M8.800 18l3.200-3 3.200 3M4 12h16",
  settle: "M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17ZM8.300 12.200l2.600 2.600 4.900-5.300",
  unsettle: "M4.500 9.500h10a5 5 0 0 1 0 10H9M8.500 5.500l-4 4 4 4",
  more: "M5.500 12h.01M12 12h.01M18.500 12h.01",
  copy: "M9 9h10.500v11.500H9ZM15 9V3.500H4.500V15H9",
  fork: "M6 8.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM18 8.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM12 20.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM6 8.500v1a2.500 2.500 0 0 0 2.500 2.500h7A2.500 2.500 0 0 0 18 9.500v-1M12 12v3.500",
  rewind: "M4 5v5h5M4.600 10a8 8 0 1 1-.6 4M12 8v4.300l3 1.700",
  image: "M4 5h16v14H4ZM4 16l4.500-4.500 4 4 2.500-2.500 5 5M15.200 9.200h.01",
  queue: "M4 6.500h16M4 11.500h10M4 16.500h7M17.500 13v7M14 16.500h7",
  expand: "M14 4.500h5.500V10M19.500 4.500 13.500 10.500M10 19.500H4.500V14M4.500 19.500l6-6",
  shrink: "M19.500 10H14V4.500M14 10l5.500-5.500M4.500 14H10v5.500M10 14l-5.500 5.500",
  down: "M12 5v14M6 13l6 6 6-6",
  close: "M6 6l12 12M18 6 6 18",
};

export function Icon({ name, size = 16 }) {
  return html`<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" width=${size} height=${size} fill="none" stroke="currentColor" stroke-width=${name === "more" ? 2.6 : 1.7} stroke-linecap="round" stroke-linejoin="round"><path d=${PATHS[name]}></path></svg>`;
}
