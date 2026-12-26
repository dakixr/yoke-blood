// @ts-check

import { ApiError, api } from "../api/client.js";
import { errorMessage } from "../lib/errors.js";
import { randomUUID } from "../lib/id.js";
import { expandPastes } from "../lib/pastes.js";
import { mergeRecoveredDraft } from "../session/composer/draft-recovery.js";
import { imageUploadEntries } from "./image-uploads.js";
import { transitionInput } from "./input-lifecycle.js";
import { inputStatusObservation, promptAttachments } from "./message-snapshot.js";
import { installSessionSummary, restoreSessionSummary } from "./optimistic-projections.js";
import { anchorLiveItems, liveItemBoundary, removePendingSubmission, turnBoundaryKey, updatePendingSubmission } from "./pending-submissions.js";
import { updateSessionComposerDraft } from "./session-composer-drafts.js";
import { store } from "./store.js";

const SUMMARY_REFRESH_MS = 250;

/** Prompts on their way to the daemon. Each is shown, saved and retried until the daemon has it. */
export class Submissions {
  constructor(app) {
    this.app = app;
    this.generation = new Map();
  }

  /** The connection starts over, so answers still on their way no longer count. */
  retire() {
    this.generation.clear();
  }

  async submit(sessionID, { text, attachments = [], delivery = "steer", coldCompaction = null }) {
    if (!text.trim() && !attachments.length) return;
    text = expandPastes(text);
    this.app.workspace.require(sessionID);
    const lifecycleEpoch = this.app.lifecycleEpoch;
    const before = store.getState();
    const previousSession = before.sessions[sessionID] || null;
    const previousActiveIndex = before.sessionOrder.indexOf(sessionID);
    const previousArchivedIndex = before.archivedOrder.indexOf(sessionID);
    const inputID = `inp_${randomUUID()}`;
    this.generation.set(sessionID, (this.generation.get(sessionID) || 0) + 1);
    const prompt = { text, attachments: promptAttachments(attachments) };
    const previousRuntime = before.active?.[sessionID];
    const steering = delivery === "steer" && ["running", "stopping", "waiting_input"].includes(previousRuntime?.state);
    if (coldCompaction && (delivery !== "steer" || steering)) {
      throw new Error("Cold compaction is only available when starting an idle session.");
    }
    const optimistic = {
      id: inputID,
      prompt,
      delivery,
      steering,
      ...(coldCompaction ? { coldCompaction } : {}),
      previousTurnID: steering ? previousRuntime?.turnID ?? null : null,
      previousInputID: steering ? previousRuntime?.inputID ?? null : null,
      timeCreated: new Date().toISOString(),
      optimistic: true,
    };
    if (previousSession?.archivedAt) {
      store.setState((state) => {
        const session = state.sessions[sessionID];
        if (!session) return state;
        return installSessionSummary(
          state,
          { ...session, archivedAt: null },
          { moveToFront: true },
        );
      });
    }
    if (delivery === "steer") {
      store.setState((state) => {
        let next = state;
        const session = state.sessions[sessionID];
        if (session) {
          next = installSessionSummary(
            state,
            {
              ...session,
              coldCompaction: null,
              time: { ...session.time, lastUserMessage: optimistic.timeCreated },
            },
            { moveToFront: true },
          );
        }
        const current = next.sessionData[sessionID] || {};
        return {
          ...next,
          sessionData: {
            ...next.sessionData,
            [sessionID]: {
              ...current,
              liveAssistants: anchorLiveItems(current.liveAssistants, inputID),
              liveTools: anchorLiveItems(current.liveTools, inputID),
              turnBoundaries: steering && optimistic.previousTurnID != null
                ? { ...(current.turnBoundaries || {}),
                  [turnBoundaryKey(optimistic.previousTurnID, optimistic.previousInputID)]:
                    liveItemBoundary(current, optimistic.previousTurnID, optimistic.previousInputID) || inputID }
                : current.turnBoundaries,
              submissionOrder: [...(current.submissionOrder || []), inputID],
              pendingSubmissions: {
                ...(current.pendingSubmissions || {}),
                [inputID]: transitionInput(optimistic, { status: "sending" }),
              },
              lastError: null,
            },
          },
        };
      });
      try {
        return await this.send(sessionID, inputID, { rejectToComposer: true });
      } catch (error) {
        if (previousSession) store.setState((state) => {
          const current = state.sessions[sessionID];
          if (!current || current.time?.lastUserMessage !== optimistic.timeCreated) return state;
          return restoreSessionSummary(state, {
            ...current,
            archivedAt: previousSession.archivedAt,
            coldCompaction: previousSession.coldCompaction,
            time: { ...current.time, lastUserMessage: previousSession.time?.lastUserMessage },
          }, previousActiveIndex, previousArchivedIndex);
        });
        this.app.workspace.handleError(error);
        throw error;
      }
    } else {
      const queue = store.getState().sessionData[sessionID]?.queue;
      if (queue) {
        this.app.queue.install(
          sessionID,
          {
            ...queue,
            items: [
              ...queue.items,
              {
                id: inputID,
                prompt,
                delivery,
                paused: false,
                createdAt: optimistic.timeCreated,
                state: "admitted",
              },
            ],
          },
          { authoritative: false },
        );
      }
    }
    try {
      await api.admitPrompt(sessionID, {
        id: inputID,
        prompt,
        delivery,
        resume: true,
      });
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      store.setState((state) => {
        const current = state.sessionData[sessionID];
        if (current?.livePrompt?.id !== inputID || !current.livePrompt.optimistic) return state;
        return { ...state, sessionData: { ...state.sessionData, [sessionID]: {
          ...current, livePrompt: { ...current.livePrompt, optimistic: false },
        } } };
      });
      this.app.schedule(`queue:${sessionID}`, SUMMARY_REFRESH_MS, () => this.app.queue.refresh(sessionID));
    } catch (error) {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      const queued = store.getState().sessionData[sessionID]?.queue;
      if (queued?.items?.some((item) => item.id === inputID)) {
        this.app.queue.install(
          sessionID,
          { ...queued, items: queued.items.filter((item) => item.id !== inputID) },
          { authoritative: false },
        );
      }
      store.setState((state) => {
        const current = state.sessionData[sessionID] || {};
        let next = {
          ...state,
          sessionData: {
            ...state.sessionData,
            [sessionID]: {
              ...current,
              livePrompt: current.livePrompt?.id === inputID ? null : current.livePrompt,
            },
          },
        };
        if (previousSession && (delivery === "steer" || previousSession.archivedAt)) {
          next = restoreSessionSummary(
            next,
            previousSession,
            previousActiveIndex,
            previousArchivedIndex,
          );
        }
        return next;
      });
      this.app.workspace.handleError(error);
      await this.app.queue.refresh(sessionID).catch(() => {});
      throw error;
    }
  }

  async retry(sessionID, inputID) {
    this.app.workspace.require(sessionID);
    return this.send(sessionID, inputID);
  }

  async recover(sessionID, { inputID = null } = {}) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    const pending = store.getState().sessionData[sessionID]?.pendingSubmissions || {};
    await Promise.all(Object.values(pending).filter((item) =>
      (!inputID || item.id === inputID) && item.status !== "sending" && item.status !== "failed").map(async (item) => {
      // Input outcomes are monotonic. Activity for another input does not invalidate this read.
      const owns = () => this.app.ownsLifecycle(lifecycleEpoch) &&
        Boolean(store.getState().sessionData[sessionID]?.pendingSubmissions?.[item.id]);
      try {
        const response = await api.inputStatus(sessionID, item.id);
        if (!owns()) return;
        store.setState((state) => {
          const data = state.sessionData[sessionID] || {};
          const next = response.data?.state === "removed"
            ? removePendingSubmission(data, item.id, { releaseAnchors: true })
            : updatePendingSubmission(data, item.id, { status: inputStatusObservation(response.data) });
          return next === data ? state : { ...state, sessionData: { ...state.sessionData, [sessionID]: next } };
        });
        if (response.data?.settled) await this.app.conversation.refresh(sessionID, { tail: true });
      } catch (error) {
        if (!owns() || !(error instanceof ApiError) || error.status !== 404) return;
        store.setState((state) => {
          const data = state.sessionData[sessionID] || {};
          const submission = data.pendingSubmissions?.[item.id];
          if (!submission) return state;
          const next = updatePendingSubmission(data, item.id, { status: "checking" });
          return { ...state, sessionData: { ...state.sessionData, [sessionID]: next } };
        });
      }
    }));
  }

  edit(sessionID, inputID) {
    const submission = store.getState().sessionData[sessionID]?.pendingSubmissions?.[inputID];
    if (!["failed", "outcome-unknown"].includes(submission?.status)) return;
    updateSessionComposerDraft(sessionID, (current) => mergeRecoveredDraft(
      current, submission.prompt.text, submission.prompt.attachments || [], imageUploadEntries(`session:${sessionID}`),
    ));
    store.setState((state) => ({ ...state, sessionData: {
      ...state.sessionData,
      [sessionID]: removePendingSubmission(state.sessionData[sessionID] || {}, inputID, {
        releaseAnchors: !submission.lifecycle?.saved && !(state.sessionData[sessionID]?.messages || []).some((message) =>
          message.type === "user" && message.inputID === inputID),
      }),
    } }));
  }

  async send(sessionID, inputID, { rejectToComposer = false } = {}) {
    const lifecycleEpoch = this.app.lifecycleEpoch;
    const submission = store.getState().sessionData[sessionID]?.pendingSubmissions?.[inputID];
    if (!submission) return;
    const update = (patch) => store.setState((state) => {
      const data = state.sessionData[sessionID] || {};
      const next = updatePendingSubmission(data, inputID, patch);
      return next === data ? state : { ...state, sessionData: { ...state.sessionData, [sessionID]: next } };
    });
    update({ status: "sending", error: null });
    try {
      const response = await api.admitPrompt(sessionID, {
        id: inputID, prompt: submission.prompt, delivery: submission.delivery, resume: true,
        ...(submission.coldCompaction ? { coldCompaction: submission.coldCompaction } : {}),
      });
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
      if (response.data?.state === "removed") update({ status: "failed", error: "This input was removed from the queue." });
      else {
        update({ status: inputStatusObservation(response.data) });
        // An idempotent receipt only reports promotion. Its original turn may
        // already be complete, with no remaining live event to update this tab.
        if (!rejectToComposer) await this.recover(sessionID, { inputID });
      }
      this.app.schedule(`queue:${sessionID}`, SUMMARY_REFRESH_MS, () => this.app.queue.refresh(sessionID));
    } catch (error) {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
      if (error instanceof ApiError && error.status === 401) {
        if (rejectToComposer) {
          store.setState((state) => ({ ...state, sessionData: {
            ...state.sessionData,
            [sessionID]: removePendingSubmission(state.sessionData[sessionID] || {}, inputID, { releaseAnchors: true }),
          }, auth: { required: true, token: null } }));
          api.setToken(null);
          throw error;
        }
        update({ status: "checking", error: errorMessage(error) });
        store.setState((state) => ({ ...state, auth: { required: true, token: null } }));
        api.setToken(null);
        return;
      }
      const current = store.getState().sessionData[sessionID];
      const observed = current?.pendingSubmissions?.[inputID];
      if (!observed) return;
      let missing = false;
      try {
        const response = await api.inputStatus(sessionID, inputID);
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return;
        if (response.data?.state === "removed") update({ status: "failed", error: "This input was removed from the queue." });
        else {
          update({ status: inputStatusObservation(response.data) });
          if (response.data?.settled) await this.app.conversation.refresh(sessionID, { tail: true });
        }
        this.app.conversation.scheduleRefresh(sessionID, 0);
        this.app.schedule(`queue:${sessionID}`, SUMMARY_REFRESH_MS, () => this.app.queue.refresh(sessionID));
        return;
      } catch (statusError) {
        missing = statusError instanceof ApiError && statusError.status === 404;
      }
      const latest = store.getState().sessionData[sessionID];
      const latestSubmission = latest?.pendingSubmissions?.[inputID];
      if (!latestSubmission || !["sending", "checking"].includes(latestSubmission.status)) return;
      if (missing && error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408) {
        if (rejectToComposer) {
          store.setState((state) => ({ ...state, sessionData: {
            ...state.sessionData,
            [sessionID]: removePendingSubmission(state.sessionData[sessionID] || {}, inputID, { releaseAnchors: true }),
          } }));
          this.app.workspace.handleError(error);
          throw error;
        }
        this.app.workspace.handleError(error);
        update({ status: "failed", error: errorMessage(error) });
      } else {
        // Admission events can arrive before the admission is committed.
        store.setState((state) => {
          const data = state.sessionData[sessionID] || {};
          const pending = data.pendingSubmissions?.[inputID];
          if (!pending || !["sending", "checking"].includes(pending.status)) return state;
          const next = updatePendingSubmission(data, inputID, { status: "checking", error: errorMessage(error) });
          return { ...state, sessionData: { ...state.sessionData, [sessionID]: next } };
        });
      }
    }
  }
}
