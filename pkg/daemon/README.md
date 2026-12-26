# Per-user daemon

Use the dependency and service bindings in `tools/daemonprobe`. Call
`daemon.command(args)` before parsing workspace options for `serve`,
`daemon-worker`, `daemon`, `db`, `session-handoff` and related admin commands. The hidden
worker command is required even in a terminal-only build. The probe’s standalone
resume command lists sessions, prints a transcript or runs a headless prompt.
Use the attach package for the interactive picker and terminal.

An attach.Discovery implementation can call `daemon.connect()` and return
`attach.Endpoint { socket: client.socket_path() }`. Keep the Unix transport
local. The blocking client accepts paths such as `/session` relative to
`/api/v1`. Its stream callback receives the SSE event name and JSON text.
Returning false closes the stream. Discovery checks the protocol and build.
A normal connection restarts an idle daemon on a build mismatch. It warns
and attaches if the daemon is busy. A protocol mismatch fails discovery.
Admin commands use discovery without autostart to inspect the running build.

## Lifetime and ownership

The listener takes an exclusive file lock before unlinking the old socket.
It publishes a private record at `~/.byoke/daemon.json`. TCP binds
127.0.0.1 on 8771 by default, falling back to an ephemeral port. Set
`BYOKE_DAEMON_PORT` or pass `--port` to require a specific port.
Zero requests an ephemeral port. Foreground `serve` prints a loopback URL
with the token in the fragment. Treat that URL as private. Pass `--open` to
launch the browser. If a daemon exists, both forms reuse it and exit.
`daemon status`, `daemon stop` and `daemon restart` accept `--json`.
A foreground serve stays up. Autostart
uses `serve --daemon` and exits after five idle seconds without work or
leases. A delayed restart exits when drained. The next connecting client
starts the replacement.

The daemon owns the database and serializes state transitions. Each
turn runs in an isolated worker, as many at once as the computer has room for.
Without room, a turn waits until another ends. Up to 50 idle workers stay for
five minutes for the next prompt of their session. A turn gets a copy of the owner's
environment and approval mode captured at admission. These bindings stay
in memory. After a crash, reconnect the owner before resuming held work.
Worker control uses a private socket pair. HTTP headers are limited to
16 KiB, JSON to 2 MiB, prompts to 1 MiB and attachments to 20 MiB in total.
Each peer can queue 32 MiB for output. Readers that exceed this limit
disconnect and can reload the snapshot and history.

After a turn the worker waits up to five minutes for another job. At
capacity the oldest idle worker retires first. A changed workspace or
captured environment also replaces the worker, so a new owner cannot
inherit another environment’s connections. Parked workers do not hold
daemon leases. A worker rebuilds the conversation from committed history
for each turn and retains commands, web cache, MCP connections and the
provider. Changing model or effort rebinds the provider. A new
session's title is requested beside its first turn by a separate worker. It sends
the turn's own request, with the same instructions, tools, messages and cache
key, plus the title instruction. The turn never waits for it. Codex titles use
their own connection, so the conversation keeps its response anchor.

The first turn saves the system instructions, AGENTS.md text and available
skill catalog on the selected branch before dispatch. Ordinary turns,
restarts and model switches keep that snapshot. To apply edited instructions,
compact the session. The summary uses the original instructions and only a
successful handoff adopts the new ones. Moving to a different workspace also
reloads its instructions. Activating a skill appends its instructions to the
current branch. Tool permissions, plan mode and MCP settings remain live. Codex reuses a response link only when the account, request settings
and complete visible history match and the request adds new input. A daemon
restart keeps the instruction snapshot and replays visible history.

Commands run in their own process groups. A pipe guard kills the group
on worker death. Workers watch for daemon death on Linux and macOS.
Interrupting a turn first cancels its task. After two seconds without
a response the listener retires the worker. Retirement drops its process
inventory. While the worker lives, the process inspector supports stdin,
interrupt, termination and output after an exclusive sequence number.
Replay retains up to 1 MiB or 4096 chunks per process. Live tool calls
and command output also appear in the tool inspector.

The client modes are `full-access`, `approval-required`, `auto-accept-edits`
and `plan`. Denial returns a tool error to the model and the turn continues.
The daemon supports configured MCP servers, session overrides and global and repo
policy edits. Global changes go to `~/.byoke/mcp.json`. The legacy
home config is read-only. Menu discovery runs in a separate worker and
can initialize a second server. Turn workers apply changes on the next job.

The journal is written separately from session and input transactions.
Recovery settles unfinished ownership and holds runnable queues. A crash
between writes can leave gaps between a snapshot and its event history.
Remaining differences include provider metadata, startup warnings,
tool reports, event timing and cursor fingerprints for non-ASCII filters.
Native delegates run as daemon sessions. ACP is excluded.

Use the authenticated `/api/v1/session/{id}` routes below.

- `GET request` returns the last completed model iteration's bounded preview.
  Its continuity field compares projected history with the previous request
  and response. Values are `initial`, `append_only`, `history_changed` and
  `configuration_changed`. An exact match does not guarantee a cache hit.
- `GET usage` reports this session, the delegate subtree and breakdowns by
  session and model. Forks and independent sessions are excluded. The CLI
  command is `/usage`. Counts include completed title and compaction requests.
  Estimates use the 2026-12-25 models.dev API rates for built-in models,
  including separate cache charges and per-request long-context rates.
  Subscription and proxy charges can differ. `estimatedCostUSD` sums known
  prices and is null when none are known. `unknownCostRequests` counts
  requests missing a price or usage data.
- `PATCH cold` stores a boolean `enabled`. A prompt may set `coldCompaction: false`
  for one submission, or an object with `provider`, `model` and optional
  `reasoningEffort` to choose who writes the summary. A choice applies even if the
  session opted out. Sessions report `coldCompaction.defaultSelection`.
- `POST shell` with `command` runs a command for the user outside a turn, and
  `POST shell/cancel` stops it. A `session.shell.ended` event carries `command`,
  `output` and `status`. The daemon stores a user message that starts with
  `I ran a shell command:`, by which clients recognize it. `POST interrupt` also stops one.
- `POST task` accepts `task`, plus optional `directory`, `role`, `title` and
  `target` with `provider`, `model` and `reasoning_effort`. Use `GET task` to list,
  `GET task/{task_id}` for details and `POST task/{task_id}/cancel` to stop.
- `GET task?view=panel` returns a page for the web Delegates panel, newest first,
  with `active`, `finished` and `total` counts, the session's own `parent` task,
  `hasMore` and `nextCursor`. `status` is `active` (default), `finished` or `all`.
  Other views return the latest 50 `tasks` and all `activeTasks`. Rows carry the
  role, model, times, live `progress`, the running tool as `step` and a 180-byte `summary`. Without `view`,
  the result is the smaller list that the model's `task_status` tool reads.
- `GET /api/v1/task/running` returns the running tasks of every session.
- `POST create` starts an independent session with an optional `prompt`.
- `POST mailbox` accepts `session_id` and `text`. `GET mailbox` supports
  `peer` and `before`. Reading from the UI leaves model delivery pending.
- Include a stable `requestID` on create, delegate and send requests to replay
  a saved receipt. Reuse with changed arguments returns 409. An interrupted
  reservation requires manual review. Worker requests use input and call IDs.

Provider credentials for the built-in providers and their endpoint settings
are captured at daemon startup. Restart after changing them. Per-input
client environments take precedence and are never stored in the ledger.

## Regeneration and checks

`pkg/daemon/web` is the whole web client. Run `python3 pkg/daemon/gen_assets.py`
after editing it: that bundles it with a pinned esbuild, which needs Node.js, and embeds
the result. Bundled files have a hash in their names and browsers keep them for good.
Everything else is sent anew each time. `--out DIR` writes the served files somewhere
instead, and `UI_ROOT=DIR` makes `tests/daemon/speed.py` use them without a new build.

`js/state/controller.js` starts the client and applies events. Each part of the state has
its own module that alone keeps the requests on their way: `conversation`, `submissions`,
`queue`, `requests` (permissions and questions), `drafts`, `selection`, `tools`,
`delegation` and `workspace`. Pure steps on messages are in `message-snapshot.js`, and
commands are a table in `slash-commands.js`. Both composers are built on
`session/composer/prompt-input.js`. Components should read the smallest value they show
from the store, because every change of it draws them again. After moving code, run

```sh
npx --yes eslint@9.17.0 -c tests/web/eslint.config.mjs pkg/daemon/web/assets/js
```

`python3 -B tests/daemon/speed.py build/daemonprobe firefox` measures loading, switching,
typing, scrolling and a long turn.

Also run
`python3 scripts/gen_assets.py` after editing `document.js`, which the HTML
preview tool shares. Preserve the vendor licences in `licenses` along with the
embedded copies, and keep the inventory in `web/assets/vendor/README.md` current.
Mermaid runs in a sandboxed frame, and the page shows only the resulting SVG as
an image. The color palettes come from GitHub Primer, Nord, Dracula, Tokyo Night
and Catppuccin.

`GET fs/files?directory=` lists the files of a workspace that Git does not ignore, at most
20,000. A worker walks the tree. Web-only routes: `GET` and `PUT settings/global` edit `~/.byoke/config.json`. A
`PUT` needs the `revision` it read, keeps `providers`, and never returns them.
`GET fs/reference` resolves a file named in chat, and `POST fs/open` opens
documents, but no other file types, in their default app. `GET
upload/{id}/image` and `GET session/{id}/message/{entry}/image/{n}` serve
previews. `GET session?delegates=false` leaves out delegated sessions. `POST
interrupt` with an `executionID` stops only that turn.

```sh
python3 pkg/daemon/gen_assets.py
python3 pkg/daemon/gen_schema.py "$OPENAPI_EXPORT"
blood check pkg/daemon tools/daemonprobe
blood lint pkg/daemon tools/daemonprobe
blood test pkg/agent pkg/proc pkg/mcpclient pkg/store
scripts/build_linux.sh daemonprobe.main build/daemonprobe
python3 -B tests/daemon/parity.py build/daemonprobe "$PYTHON_YOKE"
python3 -B tests/daemon/stress.py build/daemonprobe "$PYTHON_YOKE"
python3 -B tests/daemon/lifecycle.py build/daemonprobe
python3 -B tests/daemon/conversation.py build/daemonprobe
for test in interactive mcp inspector projections webcache; do
    python3 -B "tests/daemon/$test.py" build/daemonprobe "$PYTHON_YOKE"
done
python3 -B tests/daemon/background.py build/daemonprobe
python3 -B tests/daemon/continuity.py build/daemonprobe "$YOKE_PYTHON"
python3 -B tests/daemon/epochs.py build/daemonprobe
python3 -B tests/daemon/cooperation.py build/daemonprobe
python3 -B tests/daemon/usage.py build/daemonprobe
python3 -B tests/daemon/search.py build/daemonprobe
python3 -B tests/daemon/control.py build/daemonprobe
python3 -B tests/daemon/resident.py build/daemonprobe
python3 -B tests/daemon/clients.py build/daemonprobe
python3 -B tests/daemon/uploads.py build/daemonprobe
# Chrome, Node.js and the html_preview dependency are needed for these browser tests.
python3 -B tests/daemon/artifacts.py build/daemonprobe
python3 -B tests/daemon/prompting.py build/daemonprobe chrome
python3 -B tests/daemon/prompting.py build/daemonprobe firefox
python3 -B tests/daemon/citing.py build/daemonprobe chrome
python3 -B tests/daemon/citing.py build/daemonprobe firefox
python3 -B tests/daemon/switching.py build/daemonprobe
python3 -B tests/daemon/web.py build/daemonprobe
python3 -B tests/daemon/idle.py build/daemonprobe
python3 -B tests/daemon/crowd.py build/daemonprobe     # 120 delegates at once
python3 -B tests/daemon/title.py build/daemonprobe
python3 -B tests/daemon/settings.py build/daemonprobe
node --import ./tests/web/setup.mjs --test tests/web/*.test.mjs
python3 -B tests/daemon/attach.py build/daemonprobe build/attachprobe
```

All harnesses launch disposable services with synthetic homes and explicit
environments. Use a Python interpreter with the reference provider dependencies for
`YOKE_PYTHON`. Stress and resident measurements use Linux procfs.
The Linux control test modifies a private copy of the binary to simulate
a build upgrade. The background crash case intentionally aborts a worker. The web tests use Node 22.15 or newer.
