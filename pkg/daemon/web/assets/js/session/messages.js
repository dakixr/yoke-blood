import { formatClock } from "../lib/duration.js";
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "../../vendor/htm-preact.js";
import { Icon } from "../components/icons.js";
import { workingDuration } from "../lib/duration.js";
import { projectedMessageText } from "../lib/messages.js";
import { callOutcome } from "../lib/tool-outcome.js";
import { useStore } from "../state/hooks.js";
import { PromptText } from "./cite/quotes.js";
import { DelegateLink } from "./delegate-link.js";
import { FileReferencePopup } from "./file-reference.js";
import { MessageImages } from "./image-preview.js";
import { HtmlToolArtifact } from "./inline-html.js";
import { markdownHTML, renderMarkdownMath } from "./markdown.js";
import { renderMarkdownDiagrams } from "./mermaid.js";
import { MessageActions } from "./message-copy.js";
import { parseShellRun } from "./shell-run.js";
import { ToolLine } from "./tool-line.js";

// What each kind of message looks like.
export function ActivityIndicator({ startedAt, activity, waiting = false }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (waiting) return;
    const id = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(id);
  }, [startedAt, waiting]);
  const duration = workingDuration(startedAt).replace("Working ", "");
  return html`
    <div class=${`chat-working ${waiting ? "chat-working--waiting" : ""}`} role="status" aria-label=${`Assistant status: ${activity}`}>
      <span class="chat-working__mark" aria-hidden="true"></span>
      <span class="chat-working__label">${activity}</span>
      ${!waiting ? html`<span class="chat-working__duration" aria-hidden="true">${duration}</span>` : null}
    </div>
  `;
}

export function TimelineMessage({ sessionID, message, persisted, liveToolsByID, toolNames, toolResults, showAssistantMetadata = false, onMathRendered }) {
  let body = null;
  const entryID = persisted ? message.id : null;
  if (message.type === "user") body = html`<${UserMessage} sessionID=${sessionID} message=${message} entryID=${entryID} />`;
  else if (message.type === "assistant") body = html`<${AssistantMessage} sessionID=${sessionID} message=${message} entryID=${entryID} liveToolsByID=${liveToolsByID} toolResults=${toolResults} showMetadata=${showAssistantMetadata} onMathRendered=${onMathRendered} />`;
  else if (message.type === "tool" && !toolNames.has(message.callID)) body = html`<${ToolMessage} sessionID=${sessionID} message=${message} toolName=${toolNames.get(message.callID) || null} />`;
  else if (message.type !== "tool") body = message.control === "interrupted"
    ? html`<div class="turn-interruption" role="status">${message.text || "Previous turn interrupted"}</div>`
    : html`<div class="control-line"><span>${message.control || "Control"}</span>${message.text ? html`<span>${message.text}</span>` : null}</div>`;
  return body;
}

function UserMessage({ sessionID, message, entryID }) {
  if (message.notification === "delegate_completion") {
    return html`<div class="control-line" role="status"><${Icon} name="robot" /><span>Delegate results available</span></div>`;
  }
  const run = parseShellRun(projectedMessageText(message));
  if (run) return html`<article class="turn turn--user turn--shell" aria-label="Command you ran" title=${formatClock(message.timeCreated)}>
    <div class="shell-run">
      <code class="shell-run__command">! ${run.command}</code>
      ${run.output ? html`<pre class="shell-run__output">${run.output}</pre>` : null}
      ${run.status ? html`<span class="shell-run__status">${run.status}</span>` : null}
    </div>
  </article>`;
  return html`<article class="turn turn--user" aria-label="You">
    <div class="turn__copy-area">
      <div class="turn__body user-content">
        ${message.content?.filter((part) => part.type === "text").map((part, index) => html`
          <${PromptText} key=${index} text=${part.text} />`)}
        <${MessageImages} images=${(message.content || []).filter((part) => part.type === "image")} sessionID=${sessionID} entryID=${entryID} />
      </div>
      <${MessageActions} text=${projectedMessageText(message)} sessionID=${sessionID} entryID=${entryID} time=${message.timeCreated} prompt />
    </div>
  </article>`;
}

export function AssistantMessage({ sessionID = null, message, entryID, liveToolsByID = {}, toolResults = new Map(), showMetadata = false, onMathRendered, live = false }) {
  const text = useMemo(() => projectedMessageText(message), [message]);
  const renderedText = useMemo(() => text ? markdownHTML(text, { fileActions: true }) : "", [text]);
  const images = useMemo(
    () => (message.content || []).filter((part) => part.type === "image"),
    [message],
  );
  const commentary = message.phase === "commentary" || Boolean(!message.phase && message.toolCalls?.length && text);
  const toolOnly = Boolean(message.toolCalls?.length && !text.trim() && !images.length);
  const content = html`
    ${text ? html`<${MarkdownContent} sessionID=${sessionID} renderedText=${renderedText} onMathRendered=${onMathRendered} streaming=${live} />` : null}
    <${MessageImages} images=${images} sessionID=${sessionID} entryID=${entryID} />
  `;
  return html`<article class=${`turn turn--assistant ${commentary ? "is-commentary" : ""} ${toolOnly ? "is-tool-only" : ""}`} aria-label=${toolOnly ? undefined : commentary ? "Commentary" : "Assistant"}>
    <div class="turn__body assistant-content">
      ${!live && !commentary && (text.trim() || images.length) ? html`<div class="turn__copy-area">
        ${content}
        <${MessageActions} text=${text} sessionID=${sessionID} entryID=${entryID} time=${message.timeCreated} />
      </div>` : content}
      ${message.toolCalls?.length ? html`<div class="tool-call-list">
        ${message.toolCalls.map((call) => {
          const live = liveToolsByID[call.id] || null;
          const result = toolResults.get(call.id) || null;
          const status = result
            ? callOutcome({ toolName: call.name, status: "completed", result: result.result }).state
            : live?.status || "pending";
          return html`<div key=${call.id} class="tool-call-item">
            <${ToolLine} callID=${call.id} name=${call.name} arguments=${call.arguments} result=${result ? result.result : live?.resultPreview ?? live?.result} status=${status} sessionID=${sessionID} />
            <${DelegateLink} sessionID=${sessionID} toolName=${call.name} status=${status} result=${result ? result.result : live?.result} />
            <${HtmlToolArtifact} sessionID=${sessionID} callID=${call.id} toolName=${call.name} status=${status} result=${result ? result.result : live?.result} />
          </div>`;
        })}
      </div>` : null}
    </div>
  </article>`;
}

function MarkdownContent({ sessionID, renderedText, onMathRendered, streaming }) {
  const root = useRef(null);
  const directory = useStore((state) => state.sessions[sessionID]?.location?.directory);
  const [file, setFile] = useState(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, onRendered: onMathRendered };
    void renderMarkdownMath(root.current, options);
    if (!streaming) void renderMarkdownDiagrams(root.current, options);
    return () => controller.abort();
  }, [sessionID, renderedText, onMathRendered, streaming]);
  return html`<div ref=${root} class="markdown" onClick=${(event) => {
    const trigger = event.target.closest("button.chat-file-reference[data-file-reference]");
    if (trigger) setFile(file?.trigger === trigger ? null : { path: trigger.dataset.fileReference, trigger, sessionID });
  }} dangerouslySetInnerHTML=${{ __html: renderedText }}></div>
  ${file && file.sessionID === sessionID ? html`<${FileReferencePopup} key=${file.path} path=${file.path} directory=${directory} trigger=${file.trigger}
    onClose=${() => setFile((current) => current === file ? null : current)} />` : null}`;
}

function ToolMessage({ sessionID, message, toolName = null }) {
  const status = callOutcome({ toolName, status: "completed", result: message.result }).state;
  return html`<div class="tool-result-row">
    <${ToolLine} callID=${message.callID} name=${toolName} result=${message.result} status=${status} sessionID=${sessionID} />
  </div>`;
}
