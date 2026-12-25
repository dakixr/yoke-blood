# yoke-blood

A rewrite of [Yoke](https://github.com/dakixr/yoke), a coding agent for the
terminal and browser, in [Blood](https://github.com/anomalyco/blood).

**Status: early work.** So far this repository has the build setup and the TLS
layer. There is no usable agent yet.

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
blood build app.main -o build/fetch
scripts/test_tls.sh build/fetch
```

Blood's compiler needs AVX2 on x86-64. If your machine lacks it, build on
another one with `YOKE_BUILD_HOST=host scripts/remote.sh blood check`.

TLS uses the system OpenSSL through `pkg/ossl`, because Blood's own TLS is
unaudited.
