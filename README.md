# yoke-blood

A rewrite of [Yoke](https://github.com/dakixr/yoke), a coding agent for the
terminal and browser, in [Blood](https://github.com/anomalyco/blood).

**Status: early work, not a replacement yet.** Headless turns work with
OpenCode Go models and seven tools: `read`, `edit`, `write`, `rg`, `fd`,
`command_exec` and `skill`. There is no interactive UI, daemon, web UI, saved
session or tool policy yet, so `command_exec` is always on.

```sh
export OPENCODE_API_KEY=...
yoke-blood --headless "fix the failing test"
```

## Differences from Yoke

- No Python plugins for tools or providers, and no Python SDK.
- No `yoke-mcp` server.
- Linux x86-64 and macOS on Apple silicon only.
- Data lives in `~/.yoke-blood`. It never writes to `~/.yoke`.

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
