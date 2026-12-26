import { store } from "../../state/store.js";

/** HEAD and transcript destinations can precede the newest tree page. */
export async function revealTreeEntry(owner, sessionID, entryID = null) {
  const selection = owner.selectedRequest(sessionID, "tree");
  if (selection === null) return null;
  const request = owner.nextRequest(sessionID, "tree:reveal");
  const owns = () => owner.ownsRequest(request) && owner.ownsSelection(sessionID, "tree", selection);
  let tree = store.getState().sessionData[sessionID]?.tree;
  if (!tree) {
    await owner.refreshTree(sessionID);
    if (!owns()) return null;
    tree = store.getState().sessionData[sessionID]?.tree;
  }
  const seenCursors = new Set();
  const target = () => entryID ?? tree?.leafID;
  while (target() && !tree?.entries?.some((entry) => entry.id === target())) {
    if (!tree) return null;
    const cursor = tree.cursor?.next;
    if (!cursor || seenCursors.has(cursor)) {
      owner.notice(entryID ? "This message is outside the available tree history." : "The current position is outside the available history. Refresh Tree to try again.");
      return null;
    }
    seenCursors.add(cursor);
    await owner.loadMoreTree(sessionID);
    if (!owns()) return null;
    tree = store.getState().sessionData[sessionID]?.tree;
  }
  return owns() ? tree : null;
}
