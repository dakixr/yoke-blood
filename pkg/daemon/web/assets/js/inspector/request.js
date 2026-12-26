import { html, useEffect, useState } from "../../vendor/htm-preact.js";
import { api } from "../api/client.js";

const count = (n) => n.toLocaleString();
function Totals({ title, row }) {
  const cost = row.estimatedCostUSD;
  return html`<details class="support-message">
    <summary>${title} · ${count(row.totalTokens)} tokens · ${cost == null ? "Unpriced" : "$" + cost.toFixed(5)}
      ${row.unknownCostRequests ? " · " + row.unknownCostRequests + " unpriced" : ""}</summary>
    <p>${count(row.requests)} requests · ${count(row.inputTokens)} input · ${count(row.cachedInputTokens)} cached ·
    ${count(row.cacheWriteTokens)} cache writes · ${count(row.outputTokens)} output · ${count(row.reasoningTokens)} reasoning</p>
  </details>`;
}

export function RequestHistory({ session }) {
  const [result, setResult] = useState(null);
  const [query, search] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    const base = "/api/v1/session/" + encodeURIComponent(session.id);
    Promise.all(["/usage", "/request"].map((suffix) => api.request(base + suffix)))
      .then(([usage, request]) => {
        if (current) setResult({ usage: usage.data, request: request.data });
      })
      .catch((e) => { if (current) setResult({ error: e.message }); });
    return () => { current = false; };
  }, [session.id, session.timeUpdated, revision]);
  const { usage, request, error } = result || {};
  return html`<section class="support-group request-history">
    <h2>Usage <button class="header-action" onClick=${() => refresh(revision + 1)}>Refresh</button></h2>
    ${error || (!result && "Loading…")}
    ${usage && html`<p class="support-secondary">Estimated API prices in USD. Totals exclude unpriced requests from cost.</p>
      <${Totals} title="This session" row=${usage.session} />
      <${Totals} title="Including delegates" row=${usage.subtree} />
      ${usage.sessions.slice(1).map((s) => html`<${Totals} title=${s.title || s.sessionID} row=${s} />`)}
      ${usage.models.map((m) => html`<${Totals} title=${m.provider + " / " + m.model} row=${m} />`)}`}
    <h2>Last completed model request</h2>
    ${request === null && "No recorded request yet."}
    ${request && html`<p>${request.model} · ${new Date(request.completedAt).toLocaleString()}</p>
      <p class="support-secondary">${request.continuity.replaceAll("_", " ")} · ${request.commonMessages} matching messages ·
      ${count(request.cachedTokens)} cached input tokens</p>
      <details class="support-message"><summary>${request.tools.length} tools</summary>${request.tools.join(", ")}</details>
      <p class="support-secondary">Showing ${request.messages.length} of ${request.totalMessages} messages before provider formatting. Media and private reasoning omitted.</p>
      <input type="search" placeholder="Filter by role, call ID or text" value=${query} onInput=${(e) => search(e.target.value)} />
      ${request.messages.map((m, i) => [m.role, m.text, m.toolCallID].join(" ").toLowerCase().includes(query.toLowerCase()) &&
        html`<details key=${request.completedAt+i} class="support-message">
          <summary>${request.totalMessages-request.messages.length+i+1} · ${m.role} ${m.phase} ${m.toolCallID}
          ${m.projected && " · projected"}${m.truncated && " · truncated"}</summary><pre>${m.text}</pre>
        </details>`)}`}
  </section>`;
}
