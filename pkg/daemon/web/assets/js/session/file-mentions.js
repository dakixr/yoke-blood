import { api } from "../api/client.js";

const FRESH_MS = 10_000;
const SHOWN = 30;
const lists = new Map();

/** The workspace's files, asked for again after a while. */
export function workspaceFiles(directory) {
  const known = lists.get(directory);
  if (known && Date.now() - known.at < FRESH_MS) return known.files;
  const files = api.files(directory).then((response) => response.data?.files || []);
  lists.set(directory, { at: Date.now(), files });
  files.catch(() => { if (lists.get(directory)?.files === files) lists.delete(directory); });
  return files;
}

/** The `@path` being typed before the cursor. An address such as `a@b` is not one. */
export function fileMentionContext(text, cursor) {
  const match = String(text || "").slice(0, cursor).match(/(^|\s)@([^\s@]*)$/);
  if (!match) return null;
  return { kind: "file", token: match[2], replaceStart: cursor - match[2].length - 1, replaceEnd: cursor };
}

/** Lower is better. Null when the letters of `query` are not in `path` in order. */
export function fileScore(path, query) {
  if (!query) return path.split("/").length * 1000 + path.length;
  const value = path.toLowerCase();
  const wanted = query.toLowerCase();
  const name = value.slice(value.lastIndexOf("/") + 1);
  if (name === wanted) return path.length;
  if (name.startsWith(wanted)) return 1000 + path.length;
  if (name.includes(wanted)) return 2000 + path.length;
  if (value.includes(wanted)) return 3000 + path.length;
  let at = -1;
  let gaps = 0;
  for (const letter of wanted) {
    const next = value.indexOf(letter, at + 1);
    if (next < 0) return null;
    if (at >= 0 && next !== at + 1) gaps += 1;
    at = next;
  }
  return 4000 + gaps * 100 + path.length;
}

export function fileCompletionItems(files, context) {
  if (context?.kind !== "file") return [];
  return files
    .map((path) => ({ path, score: fileScore(path, context.token) }))
    .filter((entry) => entry.score !== null)
    .sort((left, right) => left.score - right.score || left.path.localeCompare(right.path))
    .slice(0, SHOWN)
    .map(({ path }) => ({
      id: `file:${path}`,
      kind: "file",
      path,
      label: path.slice(path.lastIndexOf("/") + 1),
      description: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
      value: /\s/.test(path) ? `@"${path}"` : `@${path}`,
      submitOnEnter: false,
      disabled: false,
      replaceStart: context.replaceStart,
      replaceEnd: context.replaceEnd,
    }));
}
