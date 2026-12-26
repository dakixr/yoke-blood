// A short, quiet major third. Frequencies, timing and gain can be adjusted here.
const NOTES = [523.25, 659.25];
const NOTE_DURATION = 0.16;
const NOTE_SPACING = 0.12;
const VOLUME = 0.035;
const DEBOUNCE_MS = 500;
const SEEN_LIMIT = 2048;

function remember(set, key) {
  if (set.has(key)) return false;
  set.add(key);
  if (set.size > SEEN_LIMIT) set.delete(set.values().next().value);
  return true;
}

function validID(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export class CompletionSound {
  constructor({ api, getState }) {
    this.api = api;
    this.getState = getState;
    this.started = false;
    this.cutoff = 0;
    this.candidates = new Map();
    this.seenEvents = new Set();
    this.seenInputs = new Set();
    this.context = null;
    this.unlock = () => this.unlockAudio();
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.cutoff = Date.now();
    globalThis.document?.addEventListener("pointerdown", this.unlock);
    globalThis.document?.addEventListener("keydown", this.unlock);
  }

  stop() {
    if (!this.started) return;
    this.started = false;
    globalThis.document?.removeEventListener("pointerdown", this.unlock);
    globalThis.document?.removeEventListener("keydown", this.unlock);
    for (const id of this.candidates.keys()) this.cancel(id);
    const context = this.context;
    this.context = null;
    try { context?.close()?.catch(() => {}); } catch { /* Audio is optional. */ }
  }

  unlockAudio() {
    if (!this.started) return;
    try {
      const AudioContext = globalThis.window?.AudioContext || globalThis.window?.webkitAudioContext;
      if (!AudioContext) return;
      if (!this.context || this.context.state === "closed") this.context = new AudioContext();
      if (this.context.state !== "running") this.context.resume()?.catch(() => {});
    } catch { /* Autoplay restrictions or missing audio support must not affect the app. */ }
  }

  cancel(id) {
    const candidate = this.candidates.get(id);
    if (!candidate) return;
    if (candidate.timer != null) clearTimeout(candidate.timer);
    this.candidates.delete(id);
  }

  onEvent(event) {
    if (!this.started || !event || !validID(event.sessionID)) return;
    const id = event.sessionID;
    if (id.startsWith("sess_task_")) return;
    const time = typeof event.time === "string" ? Date.parse(event.time) : NaN;
    if (!Number.isFinite(time) || time < this.cutoff) return;
    if (validID(event.id) && !remember(this.seenEvents, event.id)) return;

    if (event.type === "session.message.updated") {
      if (!event.durable || !validID(event.id) || !validID(event.data?.inputID)) return;
      if (event.data.status !== "completed") {
        this.cancel(id);
        return;
      }
      const inputKey = JSON.stringify([id, event.data.inputID]);
      if (!remember(this.seenInputs, inputKey)) return;
      this.cancel(id);
      this.candidates.set(id, { inputID: event.data.inputID, time, timer: null });
      return;
    }

    const candidate = this.candidates.get(id);
    if (!candidate) return;
    if (event.type === "session.active.changed") {
      if (event.data?.state !== "idle" || event.data?.error || event.data?.lastError) {
        this.cancel(id);
      } else if (time >= candidate.time && candidate.timer == null) {
        candidate.timer = setTimeout(() => { void this.check(id, candidate); }, DEBOUNCE_MS);
      }
    } else if (["session.prompt.admitted", "session.internal.admitted", "session.prompt.promoted",
      "session.internal.promoted", "session.interrupted", "session.runtime.failed"].includes(event.type) ||
      (event.type === "session.prompt.settled" && event.data?.outcome !== "completed") ||
      (event.type === "session.internal.settled" && event.data?.outcome !== "completed") ||
      (event.type === "session.task.updated" && ["queued", "running", "waiting"].includes(event.data?.task?.status))) {
      this.cancel(id);
    }
  }

  async check(id, candidate) {
    const owns = () => {
      const active = this.getState()?.active?.[id];
      return this.started && this.candidates.get(id) === candidate && (!active || active.state === "idle");
    };
    try {
      if (!owns()) return;
      const [queue, tasks] = await Promise.all([
        this.api.queue(id), this.api.tasks(id, 50, { view: "compact" }),
      ]);
      if (!owns()) return;
      const q = queue?.data;
      const t = tasks?.data;
      if (!Array.isArray(q?.items) || !("recovery" in q) || q.items.length || q.recovery || q.activeInput ||
        !Array.isArray(t?.tasks) || !Array.isArray(t?.activeTasks) || t.activeTasks.length || t.parent !== null ||
        t.tasks.some((task) => ["queued", "running", "waiting"].includes(task?.status))) return;
      this.play();
    } catch { /* A failed read must not produce a false completion. */ }
    finally {
      if (this.candidates.get(id) === candidate) this.candidates.delete(id);
    }
  }

  play() {
    const context = this.context;
    if (!this.started || !context || context.state !== "running") return;
    try {
      for (const [index, frequency] of NOTES.entries()) {
        const start = context.currentTime + index * NOTE_SPACING;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(frequency, start);
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(VOLUME, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + NOTE_DURATION);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(start);
        oscillator.stop(start + NOTE_DURATION);
      }
    } catch { /* Audio devices can disappear while the app is running. */ }
  }
}
