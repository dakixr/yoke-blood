import { html, useEffect } from "../../vendor/htm-preact.js";
import { Icon } from "../components/icons.js";
import { controller } from "../state/controller.js";
import { useStore } from "../state/hooks.js";
import { activeDelegates, delegateTitle, taskElapsed } from "./delegation-logic.js";
import { toolPresentation } from "./tool-presentation.js";

const SHOWN = 5;
const REFRESH_MS = 2000;

/** What a delegate does now, in a few words. */
export function delegateStep(task) {
  if (task.hasPendingQuestion || task.hasPendingPermission) return "needs an answer";
  if (task.step?.name) {
    const { name, target } = toolPresentation(task.step.name, task.step.arguments, null, "running");
    return [name, target].filter(Boolean).join(" ");
  }
  return task.progress || "";
}

/** One row for each running delegate, above the prompt. */
export function DelegateRows({ sessionID }) {
  const entry = useStore((state) => state.delegation[sessionID]);
  const connected = useStore((state) => state.connection.current);
  const tasks = activeDelegates(entry).filter((task) => task.childSessionID !== sessionID);
  const sessions = useStore((state) => tasks.length ? state.sessions : null);
  const live = connected && tasks.length > 0;
  useEffect(() => {
    if (!live) return undefined;
    // The daemon announces when a delegate starts or ends, not each step it takes.
    const timer = setInterval(() => {
      if (!document.hidden) void controller.delegation.refresh(sessionID, { compact: true });
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [live, sessionID]);
  if (!tasks.length) return null;
  return html`<div class="delegate-live" role="group" aria-label="Running delegates">
    ${tasks.slice(0, SHOWN).map((task) => {
      const step = delegateStep(task);
      const waiting = task.hasPendingQuestion || task.hasPendingPermission;
      return html`<button key=${task.taskID} type="button" class=${`delegate-live__row ${waiting ? "is-waiting" : ""}`} title=${step} onClick=${() => void controller.selectSession(task.childSessionID)}>
        <${Icon} name="robot" size=${15} />
        <span class="delegate-live__title">${delegateTitle(task, sessions?.[task.childSessionID]?.title)}</span>
        <span class="delegate-live__step">${step}</span>
        <time>${taskElapsed(task)}</time>
      </button>`;
    })}
    ${tasks.length > SHOWN ? html`<div class="delegate-live__more">${tasks.length - SHOWN} more running</div>` : null}
  </div>`;
}
