# Per-user daemon

Use the dependency and service bindings in `tools/daemonprobe`. Call
`daemon.command(args)` before parsing workspace options for `serve`,
`daemon-worker`, `daemon`, `db`, `session-handoff` and `resume`. The hidden
worker command is required even in a terminal-only build. The standalone
resume command lists sessions, prints a transcript or runs a headless prompt.
Use the attach package for the interactive picker and terminal.

An attach.Discovery implementation can call `daemon.connect()` and return
`attach.Endpoint { socket: client.socket_path() }`. Keep the Unix transport
local. The blocking client accepts paths such as `/session` relative to
`/api/v1`. Its stream callback receives the SSE event name and JSON text.
Returning false closes the stream. Discovery checks the protocol and build.
The client signals incompatible versions to the caller.

## Lifetime and ownership

The listener takes an exclusive file lock before unlinking the old socket.
It publishes a private record at `~/.yoke-blood/daemon.json`. TCP binds
127.0.0.1 on 8771 by default, falling back to an ephemeral port. Set
`YOKE_BLOOD_DAEMON_PORT` or pass `--port` to require a specific port.
Zero requests an ephemeral port. A foreground serve stays up. Autostart
uses `serve --daemon` and exits after five idle seconds without work or
leases. A delayed restart exits when drained. The next connecting client
starts the replacement.

The daemon owns the database and serializes state transitions. Up to 50
isolated workers run concurrently. A turn gets a copy of the owner's
environment and approval mode captured at admission. These bindings stay
in memory. After a crash, reconnect the owner before resuming held work.
Worker control uses a private socket pair. HTTP headers are limited to
16 KiB, JSON to 2 MiB, prompts to 1 MiB and attachments to 20 MiB in total.
Each peer can queue 32 MiB for output. Readers that exceed this limit
disconnect and can reload the snapshot and history.

The journal is written separately from session and input transactions.
Recovery settles unfinished ownership and holds runnable queues. A crash
between writes can leave gaps between a snapshot and its event history.
Tool inspection uses saved messages. Processes, provider connections and
web cache live for one worker. Process controls, live output replay,
MCP, subagent runs, plan mode and automatic edit acceptance are unavailable.
A denied tool cancels the turn. Some catalog, context, pagination, event
metadata and validation details still differ from the reference.

## Regeneration and checks

Generate the web table from the reference web directory and the schema
from the public OpenAPI JSON of an isolated reference daemon. Preserve the
vendor licences in `licenses` along with the embedded copies.

```sh
python3 pkg/daemon/gen_assets.py "$PYTHON_ROOT/src/yoke/web"
python3 pkg/daemon/gen_schema.py "$OPENAPI_EXPORT"
blood check pkg/daemon tools/daemonprobe
blood lint pkg/daemon tools/daemonprobe
blood test pkg/store
scripts/build_linux.sh daemonprobe.main build/daemonprobe
python3 -B tests/daemon/parity.py build/daemonprobe "$PYTHON_YOKE"
python3 -B tests/daemon/stress.py build/daemonprobe "$PYTHON_YOKE"
python3 -B tests/daemon/lifecycle.py build/daemonprobe
python3 -B tests/daemon/conversation.py build/daemonprobe
python3 -B tests/daemon/interactive.py build/daemonprobe
python3 -B tests/daemon/clients.py build/daemonprobe
python3 -B tests/daemon/uploads.py build/daemonprobe
python3 -B tests/daemon/web.py build/daemonprobe "$PYTHON_ROOT"
python3 -B tests/daemon/attach.py build/daemonprobe build/attachprobe
```

All harnesses launch disposable services with synthetic homes and explicit
environments. Stress measurements use Linux procfs. The web tests use Node.
