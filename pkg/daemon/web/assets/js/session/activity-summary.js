function object(raw) {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function line(value) {
  const text =
    typeof value === "string" || typeof value === "number" ? String(value).replace(/\s+/g, " ").trim() : "";
  return text.length > 150 ? text.slice(0, 149) + "…" : text;
}

export function activityInput(name, raw) {
  const a = object(raw);
  if (name === "read") {
    const start = Number.isSafeInteger(a.offset) ? a.offset : 1;
    const take = Number.isSafeInteger(a.limit) ? a.limit : 150;
    return line(a.path) + " · lines " + start + "–" + (start + take - 1);
  }
  if (name === "apply_patch") {
    const paths = [
      ...String(typeof a.input === "string" ? a.input : "").matchAll(
        /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm,
      ),
    ];
    return line(
      paths
        .slice(0, 3)
        .map((match) => match[1])
        .join(", ") + (paths.length > 3 ? " +" + (paths.length - 3) : ""),
    );
  }
  if (name === "rg" || name === "fd") {
    const search = Array.isArray(a.patterns)
      ? a.patterns.map(line).join(" | ")
      : line(a.pattern ?? a.patterns);
    const paths = Array.isArray(a.paths) ? a.paths.map(line).join(", ") : line(a.paths ?? a.root_dir);
    const limit = line(a.take ?? a.limit);
    return line([search, paths, limit && "limit " + limit].filter(Boolean).join(" · "));
  }
  if (Array.isArray(a.argv)) return line(a.argv.map(line).join(" "));
  if (Array.isArray(a.sessions)) return line(a.sessions.map((s) => line(s?.session_id ?? s)).join(", "));
  if (name === "html_preview") return line(a.appearance || "dark") + " · " + line(a.width || 760) + "px";
  return line(
    a.path ??
      a.cmd ??
      a.title ??
      a.task_id ??
      a.session_id ??
      a.task ??
      a.url ??
      a.query ??
      a.question ??
      a.load ??
      a.search ??
      a.prompt ??
      a.code,
  );
}

export function activityFailure(status, raw) {
  if (status !== "failed") return "";
  const result = object(raw);
  return line(result.error?.message ?? result.error ?? result.message ?? result.reason);
}
