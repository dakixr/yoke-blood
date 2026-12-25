# MCP client

The application owns one linear `mcpclient.Manager` per session. Give the
`mcpclient` dependency the same capabilities as `yoke` and `allow_ffi: true`.
At the program root provide `std.sys.Host`, `std.tasks.PoolTasks`, `std.os.Libc`,
`http.DnsLookup` and `mcpclient.Live`. The latter implements the shareable
`mcpclient.Runtime` service. HTTPS uses `ossl.Live` per request.

- `load(workspace, policy = [])` returns the sorted effective servers and
  loaded paths. Paths in the workspace should be absolute. An entry in
  `~/.yoke-blood/mcp.json` replaces its namesake in `~/.yoke/mcp.json`.
  The workspace's `.yoke/mcp.json` has the final say.
- When the MCP capability is allowed, register the two tools in
  `DEFINITIONS` if `config.catalog()` returns a message. Include that message
  only when the agent has access to `mcp_inspect`. Neither operation connects.
- `open(workspace, policy = [])` honors the workspace environment, falling
  back to the process environment. `open_with_env(workspace, pairs, policy = [])`
  accepts explicit name/value pairs. Only runtime essentials and names in
  `env_vars` pass to a child. Explicit `env` values win. In arguments, env
  values and HTTP headers, `${NAME}` expands once for names in `env_vars`.
- `manager.run(call, token)` returns a `yoke.ToolResult`. Pass the current
  cancellation token. Calls reload the config and reuse unchanged servers.
  Different servers can run concurrently. For a fork, borrow
  `handle = manager.handle()` beforehand and use `attach(handle)` inside it.
  Close every owner with `defer mcpclient.Manager.close(move manager)`.
- `Runtime.list(manager, server, force, token)` returns all advertised tools
  and server instructions for the CLI. Use `server.supports(tool)` for the
  effective policy. `Runtime.stderr(manager, server)` reads up to 8 KiB for
  local diagnostics. It may contain secrets. Keep it out of prompts and logs.
- `manager.set_policy(policies)` replaces the session overrides.
  `edit(workspace, scope, policy)` writes a persistent override to `.Repo`
  or `.Global`. Use `Policy { server, enabled: .Some(false) }` to disable a
  server or `server.toggle(tool)` to compute a tool policy. Setting
  `clear_enabled_tools` removes the allowlist. An empty allowlist denies all.

The probe under `tools/mcpprobe` shows wiring, cancellation and parallel calls.
Run `python tests/parity/mcp/compare.py build/mcpprobe` on Linux with the
reference Yoke environment. It creates a temporary home and uses loopback
servers and a disposable certificate. It never uses the normal MCP config.

If a server crashes but a helper process it started keeps its output open, a
call waits for the full timeout. Python Yoke does the same.
