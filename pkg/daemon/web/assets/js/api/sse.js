// @ts-check

export class SseClient {
  constructor({ headers, onEvent, onState, onScopeChange, sessions = null }) {
    this.headers = headers;
    this.onEvent = onEvent;
    this.onState = onState;
    this.onScopeChange = onScopeChange;
    this.abortController = null;
    this.stopped = false;
    this.retryMs = 700;
    this.sessions = sessions;
    this.lastEventID = null;
    this.generation = 0;
  }

  start() {
    this.stopped = false;
    void this.loop(++this.generation);
  }

  stop() {
    this.stopped = true;
    this.generation += 1;
    this.abortController?.abort();
    this.abortController = null;
  }

  setSessions(sessions) {
    const next = [...new Set(sessions)].sort();
    if (JSON.stringify(next) === JSON.stringify(this.sessions)) return;
    this.sessions = next;
    // A cursor only covers events delivered under its original scope.
    this.lastEventID = null;
    this.onScopeChange?.();
    this.stop();
    this.start();
  }

  async loop(generation) {
    const owns = () => !this.stopped && generation === this.generation;
    while (owns()) {
      this.abortController = new AbortController();
      const abort = this.abortController;
      let watchdog;
      const activity = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => abort.abort(new Error("Event stream heartbeat timed out")), 45000);
      };
      try {
        this.onState?.("connecting", null);
        const query = new URLSearchParams({ client: "web" });
        if (this.sessions !== null) {
          query.set("view", "browser");
          for (const id of this.sessions) query.append("session", id);
        }
        activity();
        const response = await fetch(`/api/v1/event${query.size ? `?${query}` : ""}`, {
          headers: { ...this.headers(), ...(this.lastEventID ? { "Last-Event-ID": this.lastEventID } : {}) },
          signal: abort.signal,
        });
        if (!owns()) return;
        if (!response.ok || !response.body) {
          const error = new Error(`Event stream returned ${response.status}`);
          error.status = response.status;
          throw error;
        }
        this.retryMs = 700;
        this.onState?.("connected", null);
        await parseEventStream(response.body, (event) => {
          if (!owns()) return;
          this.onEvent(event);
          if (event.id && !event.type.startsWith("server.")) this.lastEventID = event.id;
        }, activity);
        if (owns()) this.onState?.("disconnected", "Event stream closed");
      } catch (error) {
        abort.abort();
        if (!owns()) return;
        this.onState?.("disconnected", error?.message || String(error));
      } finally {
        clearTimeout(watchdog);
        abort.abort();
      }
      if (!owns()) return;
      await delay(this.retryMs);
      this.retryMs = Math.min(5000, Math.round(this.retryMs * 1.7));
    }
  }
}

async function parseEventStream(stream, onEvent, onActivity = () => {}) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      onActivity();
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsed = parseBlock(block);
        if (parsed) onEvent(parsed);
      }
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function parseBlock(block) {
  let eventType = "message";
  let eventID = null;
  const data = [];
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(":")) continue;
    const split = line.indexOf(":");
    const field = split < 0 ? line : line.slice(0, split);
    const value = split < 0 ? "" : line.slice(split + 1).replace(/^ /, "");
    if (field === "event") eventType = value;
    if (field === "id") eventID = value;
    if (field === "data") data.push(value);
  }
  if (!data.length) return null;
  try {
    const payload = JSON.parse(data.join("\n"));
    if (!payload.type) payload.type = eventType;
    if (!payload.id && eventID) payload.id = eventID;
    return payload;
  } catch {
    throw new Error("Invalid event stream payload; reconnect required");
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
