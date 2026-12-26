import { waitingDelegates } from "../session/delegation-logic.js";
import { hasPendingQueue } from "./sidebar-status.js";

export function sessionBusy(runtime, delegation) {
  return Boolean((runtime?.state && runtime.state !== "idle" && runtime.state !== "error") ||
    waitingDelegates({ entry: delegation }).length);
}

export function canSettleSession(session, runtime, delegation) {
  return !sessionBusy(runtime, delegation) && (Boolean(session.archivedAt) || !hasPendingQueue(session.queue));
}
