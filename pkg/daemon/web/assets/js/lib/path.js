/** A folder in a few characters. */
export function compactPath(path) {
  if (!path) return "Unknown project";
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || path;
}
