import { html, useEffect, useState } from "../../../vendor/htm-preact.js";
import { api } from "../../api/client.js";
import { controller } from "../../state/controller.js";
import { store } from "../../state/store.js";
import { ModelSelectionControl } from "../model-picker.js";

/**
 * After some idle time the provider's cache is gone, and the next prompt first has older context
 * summarized. `choice` goes with that prompt, `blocked` says a model must be chosen first, and
 * `reset` forgets the choice.
 */
export function useColdCompaction({ session, idle, disabled }) {
  const [wanted, setWanted] = useState(null);
  const [custom, setCustom] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const cold = session.coldCompaction;
  const eligible = cold?.eligibleAfter ? Date.parse(cold.eligibleAfter) : null;
  const available = Boolean(cold) && Number.isFinite(eligible) && now >= eligible && idle;
  const enabled = available && (wanted ?? Boolean(cold?.enabled));
  const selection = custom ?? cold?.defaultSelection;
  const blocked = enabled && (!selection?.provider || !selection?.model);
  const reset = () => {
    setWanted(null);
    setCustom(null);
  };
  useEffect(() => {
    const current = Date.now();
    setNow(current);
    if (!Number.isFinite(eligible) || eligible <= current) return undefined;
    const timer = setTimeout(() => {
      setNow(Date.now());
      if (store.getState().connection.current) void controller.refreshSessionSummary(session.id).catch(() => {});
    }, Math.min(eligible - current + 1, 2147483647));
    return () => clearTimeout(timer);
  }, [eligible, session.id]);
  useEffect(reset, [available, session.id]);
  const toggle = async (value) => {
    setWanted(value);
    try { await api.setCold(session.id, value); }
    catch (error) {
      setWanted(null);
      controller.report(error);
    }
  };
  const other = selection?.provider !== session.selection?.provider;
  return {
    blocked, reset,
    choice: enabled ? { ...selection, reasoningEffort: selection.reasoningEffort || null } : null,
    view: available ? html`<div class="cold-compaction">
      <label class="cold-compaction__toggle">
        <input type="checkbox" checked=${enabled} disabled=${disabled} onChange=${(event) => void toggle(event.currentTarget.checked)} />
        <span>Prompt cache likely expired. Compact before sending.</span>
      </label>
      ${enabled ? html`<div class="cold-compaction__options">
        <${ModelSelectionControl} key=${`cold:${session.id}`} directory=${session.location.directory}
          selection=${selection} onDraftChange=${setCustom} autoSelectDefault=${false} disabled=${disabled} />
        <div class="cold-compaction__notice" role="status">
          ${blocked ? "Choose a model for compaction." : other
            ? `Conversation context will be sent to ${selection.provider} for compaction, a different provider from this session. The session model does not change.`
            : "Only this message uses this compaction model. The session model does not change."}
        </div>
      </div>` : html`<div class="cold-compaction__notice">Off for this session until you turn it back on.</div>`}
    </div>` : null,
  };
}
