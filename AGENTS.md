# Working on byoke

This is a port of Python Yoke (https://github.com/dakixr/yoke) to Blood 0.0.23.
Python Yoke is the specification: read its source and `src/yoke/docs` before
porting a feature. Preserve shared behavior and provider-visible text except for
byoke’s shorter instructions and schemas, session identity, native search
diagnostics and additional capabilities.

## Rules

- Never write to `~/.yoke`. Data goes in `~/.byoke`.
- All HTTP that leaves the machine goes through `http.HttpStream` with
  `ossl.Live`. `http.Client`, `ClientFetch` and `Client.Reactor` use Blood's
  unaudited TLS, so do not use them.
- A runtime trap kills the whole process. Check indexes, conversions, UTF-8
  boundaries and arithmetic on anything that comes from outside, and return an
  error instead.
- Not ported, by decision: ACP, Python tool and provider plugins, the SDK, the
  `yoke-subagents` skill, `yoke-mcp`, and Windows.
- Leave out Pydantic's boilerplate in validation errors. Keep the message.
- Packages own their state and have a small public interface. Aim for files of
  at most 400 lines.

## Packages

| Path | Namespace | Owns |
| --- | --- | --- |
| `pkg/ossl` | `ossl` | TLS over the system OpenSSL |
| `pkg/agent` | `yoke` | Messages, tools, providers, agent loop |
| `pkg/proc` | `proc` | Child processes behind the command tools, with their output |
| `pkg/upstream` | `upstream` | Retry delays, error text and usage parsing shared by providers |
| `pkg/codex` | `codex` | ChatGPT Codex: WebSocket transport, single OAuth sign-in, API key, hosted images |
| `pkg/zai` | `zai` | Z.ai Coding Plan |
| `pkg/mcpclient` | `mcpclient` | Configured MCP servers and the `mcp_inspect` and `mcp_call` tools |
| `pkg/store` | `store` | Session database, session tree, input queue, handoffs, import from Yoke |
| `app` | `app` | Command line |
| `pkg/cli` | `cli` | Terminal UI. Talks to the agent only through `cli.Backend` |
| `pkg/desktop` | `desktop` | Native macOS window and byoke.app actions |
| `pkg/nativeclient` | `nativeclient` | Native client transport, models and daemon operations |
| `pkg/bfd`, `pkg/bgrep` | `bfd`, `bgrep` | Vendored Blood search engines |
| `pkg/daemon` | `daemon` | Per-user daemon, HTTP API, embedded web UI, one worker process per turn |
| `pkg/attach` | `attach` | `cli.Backend` and headless turns over the daemon's HTTP API |
| `tools/fetch` | `fetch` | TLS test program |
| `tools/daemonprobe` | `daemonprobe` | Daemon test program |
| `tools/attachprobe` | `attachprobe` | Terminal UI on any daemon, for tests |
| `tools/uidemo` | `uidemo` | The terminal UI on a pretend daemon |
| `tools/probe` | `probe` | Provider test program |
| `tools/mcpprobe` | `mcpprobe` | MCP client test program |
| `tools/storetest` | `storetest` | Storage test program |

## Build and test

Read `skills/blood/SKILL.md` in the Blood repository first. If your CPU cannot
run the compiler, set `YOKE_BUILD_HOST` to a Mac that can:

```sh
scripts/remote.sh blood check                       # type-check there
scripts/build_linux.sh app.main build/byoke    # cross-build and copy back
```

`YOKE_BUILD_DIR` picks the directory on the build host. Use your own when
someone else is building.

`tests/parity/run.sh YOKE BYOKE` runs both programs against a scripted
model and compares every request they send. Run it after any change to
messages, tools or providers. Pass `--port` as the third argument to check byoke's own
assets and compare the shared contract with Python, including parameter
constraints, messages and tool results. The default comparison remains strict.
Add a scenario when you port a tool. Scenarios
cannot reach the internet: `pages.py` holds the web pages they see, and host
names lead to the local test server. This needs Linux and a C compiler. Use a
Yoke with markitdown 0.1.9 or newer; older versions convert some HTML differently.

`python tests/parity/providers/run.py build/probe` does the same for the Codex
and Z.ai providers. It needs a Python environment with Yoke installed.

`python3 tools/storetest/run.py build/storetest FIXTURES` checks the store
against Python's SQLite. Build FIXTURES with `tools/storetest/fixture.py`, and
only ever from synthetic data.

Known limits of the store: a damaged `created_at` value is not detected, and
`check` does not look inside the search index (`rebuild_search` repairs it).

`python tests/parity/mcp/compare.py build/mcpprobe` compares MCP traffic and
results, also with Yoke's Python environment.

`scripts/test_tls.sh build/fetch` checks certificate handling.

`tests/cli` compares the terminal UI with Python Yoke's. Build `uidemo.main` to
`build/uidemo` first, and use a Python that has `pyte`:

```sh
python3 tests/cli/compare_ui.py slow 80x24 120x40    # same keys, screens side by side
python3 tests/cli/compare_markdown.py PYTHON_OF_YOKE build/uidemo
```

`python3 tests/bench/bench.py YOKE BYOKE` compares speed and memory on
scripted work. Close other heavy programs first.

`tests/attach` checks `pkg/attach` against Python Yoke's daemon. See its README.

`tests/daemon` checks the daemon, some of it against Python Yoke's. The commands are
in `pkg/daemon/README.md`.
