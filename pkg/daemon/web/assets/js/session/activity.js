import { waitingDelegateLabel, waitingDelegates } from "./delegation-logic.js";

export function chatActivityForRuntime(runtime, delegation = {}) {
  if (runtime?.state === "running") return runtime.activity || "Working";
  if (runtime?.state === "stopping") return "Stopping. Waiting for current work to finish";
  return waitingDelegateLabel(waitingDelegates({ ...delegation, runtime }), delegation.sessions);
}
