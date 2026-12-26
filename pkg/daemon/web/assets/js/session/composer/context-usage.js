import { html } from "../../../vendor/htm-preact.js";
import { useStore } from "../../state/hooks.js";
import { findSelectedModel } from "../model-picker-logic.js";

export function ContextWindowUsage({ sessionID, directory, selection, usage }) {
  const modelsMap = useStore((state) => state.models || {});
  const selectedModel = findSelectedModel(modelsMap, directory, selection?.provider, selection?.model);
  const inputTokens = firstInteger(usage?.input_tokens, usage?.inputTokens);
  const contextWindow = firstInteger(
    usage?.max_total_tokens,
    usage?.maxTotalTokens,
    selectedModel?.contextWindowTokens,
  );
  // An explicit null means there's no soft threshold. Only older snapshots need the catalog.
  const compactionLimit = Object.hasOwn(usage ?? {}, "compaction_input_tokens")
    ? usage.compaction_input_tokens
    : contextWindow === selectedModel?.contextWindowTokens ? selectedModel?.compactionInputTokens : null;
  const usesCompactionBudget = inputTokens != null && Number.isInteger(compactionLimit) && compactionLimit > 0;
  const maxTokens = usesCompactionBudget ? compactionLimit : contextWindow;
  let usagePercent = usesCompactionBudget ? Math.floor((inputTokens / compactionLimit) * 100)
    : firstInteger(usage?.usage_percent, usage?.usagePercent);
  if (usagePercent == null && inputTokens != null && maxTokens > 0) usagePercent = Math.round((inputTokens / maxTokens) * 100);
  if (usagePercent != null) usagePercent = Math.min(100, Math.max(0, usagePercent));
  const remainingPercent = usagePercent == null ? null : Math.max(0, 100 - usagePercent);
  const remainingTokens = inputTokens != null && maxTokens != null ? Math.max(0, maxTokens - inputTokens) : null;
  const className = usagePercent == null
    ? "context-usage is-unknown"
    : usagePercent >= 90
      ? "context-usage is-critical"
      : usagePercent >= 75
        ? "context-usage is-warning"
        : "context-usage";
  const tooltipID = `context-usage-${sessionID}`;
  const angle = `${(usagePercent || 0) * 3.6}deg`;
  const measured = inputTokens != null && maxTokens != null;
  const budgetName = usesCompactionBudget ? "Compaction input budget" : "Context window";
  return html`<span
    class=${className}
    role="img"
    tabindex="0"
    aria-describedby=${tooltipID}
    aria-label=${usagePercent == null ? "Context window usage unavailable" : `${budgetName} ${usagePercent}% used`}
  >
    <span class="context-usage__ring" style=${{ "--context-usage-angle": angle }} aria-hidden="true"></span>
    <span class="context-usage__label">${usagePercent == null ? "—" : `${usagePercent}%`}</span>
    <span id=${tooltipID} class="context-usage__tooltip" role="tooltip">
      ${measured
        ? html`<strong>${formatTokenCount(inputTokens)} / ${formatTokenCount(maxTokens)} tokens · ${usagePercent}% used</strong><br />${usesCompactionBudget
          ? `${remainingPercent}% remains before automatic compaction (${formatTokenCount(remainingTokens)} tokens). The full model window is ${formatTokenCount(contextWindow)} tokens.`
          : `${remainingPercent}% of the model context window remains (${formatTokenCount(remainingTokens)} tokens). Automatic compaction can happen sooner.`} This is the latest provider request's model-visible input, including instructions, compacted memory, conversation history, and tool context.`
        : html`<strong>Context usage not measured yet.</strong><br />byoke updates this ring after it measures or receives usage for a provider request.${maxTokens ? ` The selected model has a ${formatTokenCount(maxTokens)} token context window.` : ""}`}
    </span>
  </span>`;
}

function firstInteger(...values) {
  return values.find((value) => Number.isInteger(value)) ?? null;
}

function formatTokenCount(value) {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(value);
}
