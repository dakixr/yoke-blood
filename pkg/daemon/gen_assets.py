"""Generate the binary's exact-path asset table from a Python Yoke web directory."""

import argparse
import io
import mimetypes
from pathlib import Path


def literal(data):
    # Fixed-width octal escapes work for binary fonts and UTF-8 alike.
    return (
        '"'
        + "".join(
            chr(b) if 32 <= b < 127 and b not in b'"\\?' else f"\\{b:03o}" for b in data
        )
        + '"'
    )


def integrate(name, data):
    """Keep local components separate and fail if an upstream integration point moves."""
    if name == "/assets/favicon.svg":
        return (Path(__file__).resolve().parents[2] / "scripts/byoke.svg").read_bytes()
    if name == "/index.html":
        return data.replace(b"<title>Yoke</title>", b"<title>byoke</title>").replace(
            b"</head>",
            b'<link rel="stylesheet" href="/assets/css/cooperation.css" />\n    <link rel="stylesheet" href="/assets/css/themes.css" />\n    <link rel="stylesheet" href="/assets/css/mermaid.css" />\n  </head>',
        )
    if not name.endswith(".js"):
        return data
    source = data.decode()

    def insert(needle, replacement):
        nonlocal source
        if source.count(needle) != 1:
            raise ValueError(
                f"{name} needs an updated integration point for {needle!r}"
            )
        source = source.replace(needle, replacement)

    if name.endswith("/inspector/config/documents.js"):
        source = 'import { RequestHistory } from "../request.js";\n' + source
        insert(
            '<section class="support-group"><h2>Recent model-visible context',
            '<${RequestHistory} key=${session.id} session=${session} /><section class="support-group"><h2>Recent model-visible context',
        )
    if name.endswith("/components/sidebar.js"):
        source = 'import { ThemeToggle } from "../components-theme.js";\n' + source
        source = (
            'import { SessionDetails, useSessionDetails } from "./session-details.js";\n'
            + source
        )
        # Two-line rows. Folder, model and branch move to the hover popup.
        insert(
            "title=${directory}>${projectName}</span>",
            '>${session.origin==="delegate"?"↳ Delegate · ":""}${projectName}</span>',
        )
        insert(
            '  const model = session.selection?.model || session.selection?.provider || "";\n',
            "  const details = useSessionDetails(session.id);\n"
            "  const popup = html`<${SessionDetails} details=${details} session=${session} location=${location} outsideScope=${outsideScope} />`;\n",
        )
        insert("  const branch = location?.git?.branch || compactPath(directory);\n", "")
        start = source.index(
            '        <span class="session-card__bottom">\n          ${isSettled'
        )
        end = source.index("      </button>", start)
        source = source[:start] + source[end:]
        insert(
            '<span class="session-card__status-slot" title=${ageTitle}>',
            '${session.activeDelegates ? html`<span class="session-delegate-count" title="Active delegates">${session.activeDelegates} ${session.activeDelegates === 1 ? "delegate" : "delegates"}</span>` : null}${isSettled ? html`<span class="session-settled-label" title=${ageTitle}>Settled</span>` : null}<span class="session-card__status-slot" title=${ageTitle}>',
        )
        for row in (
            "<button class=${`session-row session-row--slim is-settled",
            "<button\n        class=${`session-row session-card ${selected",
        ):
            insert(row, row.replace("<button", "<button ...${details.trigger}"))
        action = (
            "      ${quickSettle ? html`<${SettleAction} session=${session} "
            "connected=${connected} />` : null}\n"
        )
        if source.count(action) != 2:
            raise ValueError("sidebar.js needs an updated session row integration")
        source = source.replace(action, action + "      ${popup}\n")
        source = source.replace(
            '<span class="session-project-glyph" aria-hidden="true">▱</span>', ""
        )
        insert(
            '<span class="brand-subtitle">Sessions</span>',
            '<span class="brand-subtitle">Sessions</span><${ThemeToggle} />',
        )
    if name.endswith("/state/connection.js"):
        insert(
            '["session.created", "session.updated"].includes(event.type)',
            '["session.created", "session.updated", "session.task.updated"].includes(event.type)',
        )
        insert(
            'this.actions.notice(broad ? "Reconnected. State synchronized." : "Connection restored. State synchronized.");',
            'if (broad) this.actions.notice("Reconnected.");',
        )
    if name.endswith("/session/session-view.js"):
        insert(
            '<div class="session-header__title-row"><h1',
            '<div class="session-header__title-row">${session.parentSessionID && html`<button class="parent-link" onClick=${()=>controller.selectSession(session.parentSessionID)}>${session.parentTitle || "Parent"} ›</button>`}<h1',
        )
        source = 'import { ActivityMenu } from "./cooperation.js";\n' + source
        insert(
            '<div class="session-header__actions">',
            '<div class="session-header__actions"><${ActivityMenu} key=${session.id} id=${session.id} count=${session.activeDelegates} />',
        )
    if name.endswith("/session/composer.js"):
        source = 'import { ColdChoice } from "./cooperation.js";\n' + source
        # Unset is 0, which made Enter a newline for 650 ms after the page loaded.
        chord = "performance.now() - escapePrefixAt.current <= 650"
        if source.count(chord) != 2:
            raise ValueError("composer.js needs an updated Escape-Enter chord")
        source = source.replace(chord, f"escapePrefixAt.current && {chord}")
        insert(
            '    ${attentionCount ? html`<div class="composer-attention-note">',
            '    <${ColdChoice} key=${sessionID} session=${session} busy=${running} />\n    ${attentionCount ? html`<div class="composer-attention-note">',
        )
        insert(
            "  const maxTokens = firstInteger(\n    usage?.max_total_tokens,",
            "  const full = usage?.max_total_tokens ?? usage?.maxTotalTokens ?? selectedModel?.contextWindowTokens;\n  const maxTokens = firstInteger(usage?.compaction_input_tokens, selectedModel?.compactionInputTokens,\n    usage?.max_total_tokens,",
        )
        insert(
            "if (usagePercent == null && inputTokens != null && maxTokens)",
            "if (inputTokens != null && maxTokens)",
        )
        insert("of the model context window remains", "until automatic compaction")
        insert(
            "Yoke reserves output headroom and can compact before the raw model limit is reached.",
            "Full window: ${formatTokenCount(full)} tokens.",
        )
    if name.endswith("/session/timeline.js"):
        source = (
            'import { activityInput, activityFailure } from "./activity-summary.js";\n'
            + source
        )
        insert(
            "compactArguments(item.value.arguments)",
            "activityInput(item.value.name, item.value.arguments)",
        )
        insert(
            "compactArguments(call.arguments)",
            "activityInput(call.name, call.arguments)",
        )
        insert("const summary = compactResult(message.result);", "")
        insert(
            '  return html`<div class="tool-result-row">',
            '  const summary = activityFailure(status, message.result);\n  return html`<div class="tool-result-row">',
        )
        start = source.index("function compactArguments(raw)")
        end = source.index("function humanToolName(name)", start)
        source = source[:start] + source[end:]
        source = 'import { toolCard } from "./artifact.js";\n' + source
        source = 'import { renderMarkdownDiagrams } from "./mermaid.js";\n' + source
        insert(
            "    renderMarkdownMath(root.current);\n",
            "    renderMarkdownMath(root.current);\n"
            "    const diagrams = new AbortController();\n"
            "    renderMarkdownDiagrams(root.current, { signal: diagrams.signal });\n"
            "    return () => diagrams.abort();\n",
        )
        insert(
            '          const resultSummary = result ? compactResult(result.result) : "";',
            "          const card = toolCard(call, result?.result, sessionID);\n          if (card) return card;\n          const resultSummary = activityFailure(status, result?.result);",
        )
    if name.startswith("/assets/js/"):
        source = (
            source.replace("Yoke ", "byoke ")
            .replace("Yoke…", "byoke…")
            .replace("Yoke</", "byoke</")
            .replace("yoke serve", "byoke serve")
            .replace('mark">Y</div>', 'mark">b</div>')
        )
    return source.encode()


def generate(web, output):
    output.write(
        "// Generated by gen_assets.py. Includes the original vendor licences.\n"
    )
    rows = []
    extra = Path(__file__).with_name("web")
    for root, path in [
        (root, path) for root in (web, extra) for path in sorted(root.rglob("*"))
    ]:
        if not path.is_file() or path.is_symlink():
            continue
        name = "/" + path.relative_to(root).as_posix()
        data = integrate(name, path.read_bytes())
        if name.endswith(("/session/session-view.js", "/inspector/inspector.js")):
            data = b"".join(
                line
                for line in data.splitlines(True)
                if b'inspect("agents")' not in line and b'{ mode: "agents",' not in line
            )
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        ident = f"asset_{len(rows)}"
        output.write(f"static const char {ident}[] =\n")
        for i in range(0, len(data), 512):
            output.write(literal(data[i : i + 512]) + "\n")
        output.write(";\n")
        rows.append(f'  {{"{name}", "{mime}", {ident}, sizeof({ident})-1}},\n')
    output.write("static const struct asset assets[] = {\n")
    output.writelines(rows)
    output.write("};\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    out = io.StringIO()
    generate(parser.parse_args().web, out)
    Path(__file__).with_name("assets.h").write_text(out.getvalue())
