# yoke-blood

A rewrite of [Yoke](https://github.com/dakixr/yoke), a coding agent for the
terminal and browser, in [Blood](https://github.com/anomalyco/blood).

**Status: early work, not a replacement yet.** Headless turns work with
OpenCode Go models and all of Yoke's built-in tools. Shell commands are off
until your config allows them, as in Yoke. Codex, Z.ai and saved sessions are
written but not connected to the program yet. There is no interactive UI,
daemon, web UI or MCP support yet.

```sh
export OPENCODE_API_KEY=...
yoke-blood --headless "fix the failing test"
```

## Differences from Yoke

- No Python plugins for tools or providers, and no Python SDK.
- No `yoke-mcp` server.
- Linux x86-64 and macOS on Apple silicon only.
- Most PDFs need `pdftotext` installed to be read.
- Data lives in `~/.yoke-blood`. It never writes to `~/.yoke`.

## Third-party code

`pkg/cli/diagram` is ported from
[grok-mermaid](https://github.com/xl0/grok-mermaid) under the Apache License 2.0.
Its [licence](pkg/cli/diagram/LICENSE) and [notice](pkg/cli/diagram/NOTICE) are
in that directory.

## Build

You need Blood 0.0.23, Clang and OpenSSL 3 with its headers.

```sh
. scripts/env.sh          # macOS only: finds Homebrew's OpenSSL 3
blood check
blood build app.main -o build/yoke-blood
blood build fetch.main -o build/fetch
scripts/test_tls.sh build/fetch
```

Blood's compiler needs AVX2 on x86-64. If your machine lacks it, build on
another one with `YOKE_BUILD_HOST=host scripts/remote.sh blood check`.

TLS uses the system OpenSSL through `pkg/ossl`, because Blood's own TLS is
unaudited.
