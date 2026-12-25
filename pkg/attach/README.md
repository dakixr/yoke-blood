# Terminal attachment

The two entry points return process exit codes.

- `attach.interactive(options: attach.Options, setup: cli.Setup) -> u8` provides
  `cli.Backend` around `cli.run_ui`. The UI thread owns the terminal. A single
  worker serializes requests, consumes SSE, and wakes the terminal after it
  places an event batch on the return channel. The request pipe interrupts
  the worker's socket wait even when no events arrive.
- `attach.headless(options: attach.Options, text: str, images: Vec<str> = []) -> u8`
  runs one prompt. It temporarily owns SIGINT and cancels that input by ID.
  It writes the answer to stdout and errors to stderr. Success returns 0,
  failure returns 1 and interruption returns 130.

Use `tools/attachprobe` for the package grants and root providers. Pass an
absolute directory and an `attach.Endpoint` with an absolute Unix socket
path, or a trusted loopback `address` of the form `127.0.0.1:PORT` and a bearer
`token`. Unix sockets take precedence and require a same-user peer. The
attachment sends the process environment captured before the worker starts,
so only connect to a trusted daemon.

Provide `attach.Fixed` for an externally managed endpoint. For autostart,
implement the shareable service `attach.Discovery` with
`fn resolve(previous: attach.Endpoint) -> attach.Endpoint`. The worker calls
it during startup and after loss of the stream. Return an empty endpoint on
failure. The implementation must be safe to run on a worker. Capture any
needed environment at the program root. Daemon build selection and restart
policy belong to discovery. The adapter checks protocol 3 and required
features.

`Options.resume` opens an existing session, `session_id` opens or creates a
named session, and `fork_from` copies a saved session. `relocate` explicitly
moves a saved workspace. Pass provider and model as separate unqualified
strings. Other optional fields are `effort` and `skills`. For the session
picker set `cli.Setup.choose`. Supply initial interactive text and image
paths in the setup. The adapter generates a fresh owner and input tag.

The event stream holds the session lease. Reconnect restores the owner,
opens a new stream, reads journal pages after the last processed sequence,
then replaces input, runtime, queue and human-request snapshots. Only prompt
admission may be repeated after an uncertain response. Other mutations
report failure so an old edit cannot overwrite a newer revision.
