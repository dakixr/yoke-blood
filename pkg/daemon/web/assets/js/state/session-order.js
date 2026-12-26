// @ts-check

import { childTaskIndex, isDelegatedSession, sidebarSelectedSessionID } from "../session/delegation-logic.js";

export function visualSessionOrder(sessionOrder, sessions, childTasks = {}) {
  const pinned = [];
  const inbox = [];
  for (const id of sessionOrder || []) {
    const session = sessions?.[id];
    if (!session || isDelegatedSession(id, childTasks)) continue;
    if (session.pinned) pinned.push(id);
    else inbox.push(id);
  }
  return [...pinned, ...inbox];
}

export function adjacentVisualSessionID(sessionOrder, sessions, selectedSessionID, delta, childTasks = {}) {
  const ids = visualSessionOrder(sessionOrder, sessions, childTasks);
  if (!ids.length) return null;
  const current = ids.indexOf(sidebarSelectedSessionID(selectedSessionID, childTasks));
  if (current < 0) return delta < 0 ? ids.at(-1) : ids[0];
  return ids[(current + delta + ids.length) % ids.length];
}

export function sidebarSessionGroups(state, children = childTaskIndex(state.delegation, state.sessions)) {
  const { sessions, ui } = state;
  const selectedID = sidebarSelectedSessionID(ui.selectedSessionID, children);
  const scope = ui.sidebarProjectScope || "";
  const visible = (id) => sessions[id] && !isDelegatedSession(id, children);
  const matchesScope = (id) => !scope || sessions[id]?.location?.directory === scope;
  const current = visualSessionOrder(state.sessionOrder, sessions, children)
    .filter((id) => matchesScope(id) || id === selectedID);
  return {
    selectedID,
    pinned: current.filter((id) => sessions[id].pinned),
    inbox: current.filter((id) => !sessions[id].pinned),
    archived: (state.archivedOrder || []).filter((id) => visible(id) && matchesScope(id)),
    search: ui.search?.trim()
      ? (ui.searchResults || []).filter((id) => visible(id) && matchesScope(id))
      : null,
  };
}

export function adjacentSidebarSessionID(state, delta) {
  const groups = sidebarSessionGroups(state);
  const ids = [...new Set(groups.search ?? [
    ...groups.pinned, ...groups.inbox,
    ...(state.ui.sidebarSettledOpen ? groups.archived : []),
  ])];
  if (!ids.length) return null;
  const current = ids.indexOf(groups.selectedID);
  if (current < 0) return delta < 0 ? ids.at(-1) : ids[0];
  return ids[(current + delta + ids.length) % ids.length];
}

/** The session to open when the one on screen is settled: the one below, or else above. Null when it is not on screen or is alone. */
export function sessionAfterSettling(state, sessionID) {
  const groups = sidebarSessionGroups(state);
  if (groups.selectedID !== sessionID) return null;
  const ids = [...new Set(groups.search ?? [...groups.pinned, ...groups.inbox])]
    .filter((id) => id === sessionID || !state.sessions[id].archivedAt);
  const index = ids.indexOf(sessionID);
  return index < 0 ? null : ids[index + 1] ?? ids[index - 1] ?? null;
}
