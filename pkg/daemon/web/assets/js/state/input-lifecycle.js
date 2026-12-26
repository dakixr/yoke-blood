// @ts-check

// Each observation changes only the fact it establishes. In particular, a
// reservation is not evidence that the reserved input has started running.
export function transitionInput(item, patch = {}) {
  const legacy = item.status || "sending";
  const facts = { ...(item.lifecycle || {
    delivery: legacy === "checking" ? "checking" : "sending",
    admission: ["reserved", "active"].includes(legacy) ? "reserved"
      : ["accepted", "settled", "outcome-unknown"].includes(legacy) ? "accepted" : "none",
    execution: legacy === "active" || legacy === "settled",
    outcome: legacy === "settled" ? "settled" : legacy === "outcome-unknown" ? "unknown" : null,
    failed: legacy === "failed",
    saved: false,
  }) };
  const { status, saved, ...changes } = patch;
  if (saved) {
    facts.saved = true;
    if (facts.admission === "none") facts.admission = "accepted";
    facts.failed = false;
  }
  if (status === "sending") { facts.delivery = "sending"; facts.failed = false; }
  if (status === "checking") facts.delivery = "checking";
  if (status === "accepted") { facts.admission = facts.admission === "reserved" ? "reserved" : "accepted"; facts.failed = false; }
  if (status === "reserved") { facts.admission = "reserved"; facts.failed = false; }
  if (status === "active") { facts.admission = "reserved"; facts.execution = true; facts.failed = false; }
  if (status === "failed") {
    if (facts.execution || facts.saved || facts.admission === "reserved") {
      if (facts.outcome !== "settled") facts.outcome = "unknown";
    } else facts.failed = true;
  }
  if (status === "outcome-unknown" && facts.outcome !== "settled") facts.outcome = "unknown";
  if (status === "settled") facts.outcome = "settled";
  const derived = facts.outcome === "settled" ? "settled"
    : facts.outcome === "unknown" ? "outcome-unknown"
      : facts.failed ? "failed"
        : facts.execution ? "active"
          : facts.admission === "reserved" ? "reserved"
            : facts.admission === "accepted" ? "accepted" : facts.delivery;
  return { ...item, ...changes, lifecycle: facts, status: derived };
}
