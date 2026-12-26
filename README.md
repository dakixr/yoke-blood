# byoke

byoke is a coding agent for the terminal and browser.
It is a rewrite of [Yoke](https://github.com/dakixr/yoke) in
[Blood](https://github.com/anomalyco/blood).

It includes the terminal UI, per-user daemon, embedded web UI, SQLite session
store, MCP client, compaction, steering, process inspector, and OpenCode Go,
Z.ai Coding Plan, ChatGPT Codex, and configured Chat Completions endpoints.
All built-in capabilities (including shell commands and MCP) are enabled by
default.

```sh
byoke providers doctor
byoke login codex
byoke models list
byoke models set codex:gpt-6.1-sol:high
byoke                          # open the terminal UI
byoke serve --open             # open the web UI
byoke resume                   # open the sessions sidebar
byoke "fix the failing test"   # send the prompt and stay interactive
byoke --headless "review this" # print the answer and exit
```

A positional prompt works like `--prompt "prompt"`. Use `--headless` or `-p`
for a single turn. Omit the prompt in headless mode to read from a pipe.

## Install

After building the CLI below, run

```sh
mkdir -p "$HOME/.local/bin"
install -m 755 build/byoke "$HOME/.local/bin/byoke"
```

byoke stores personal data in `~/.byoke`. When upgrading from the previous
name, stop the old daemon after its work finishes and move its private data
directory to `~/.byoke` before first launch. Keep the existing `.yoke` project
configuration and `YOKE_CODEX_*` environment settings, including proxy routes.

## Working across sessions

In the web UI, **Delegates** in the session header lists this session's tasks with
their progress and results. Delegates never appear as sessions in the sidebar.
In the terminal, `/delegates` lists them with the end of the selected conversation beside
them. `Enter` opens one, `m` sends it a prompt without opening it, `n` starts one, and `x`
twice stops one. A prompt sent with `m` waits for the running turn to end. `Left` goes up,
from a delegate to the ones beside it and then to all sessions. There, `d` lists the
delegates of any session.

A delegate gets the task text, workspace and model selection.
It starts with its own conversation. Concurrent writers share files, so give
each writer distinct paths or specify a different checkout with `directory`.

The `session.cooperate` capability enables `orchestrator_capabilities`,
`session_create`, `delegate_task`, `task_status`, `task_cancel`,
`thread_list`, `thread_send` and `thread_read`. Use `BYOKE_SESSION_ID` in commands.
Agents receive compact result references and fetch the exact answer when needed.
An agent-started delegate can wake its parent. A manually started task waits
for the next turn. Mail can wake an idle recipient and use provider tokens.
Independent sessions have no callback. Cancelling a task stops its descendants.
Permission decisions stay with the user.

In the web UI, settling the session you are looking at opens the next one in the sidebar.

## Switching sessions in the terminal

Press `Left` at the start of the prompt for the sessions sidebar, or start with it:
`byoke resume`. It lists the sessions of every folder with their state, and shows the
end of the selected conversation beside them when the terminal has at least 90 columns.

| Key | Does |
| --- | --- |
| `Up` `Down` `j` `k` `g` `G` | Move. The wheel and clicks work too. |
| `Right` or `Enter` | Open the session, or fold and unfold **Settled** |
| `d` `Left` | Into the session's delegates, and back up |
| `m` | Prompt the session without opening it |
| `x` twice | Stop its turn |
| `s` | Settle a session, or bring it back |
| `p` | Pin |
| `r` `R` | Rename, or have a new title written |
| `n` | New session in the same folder, or a new delegate |
| `Ctrl+U` `Ctrl+D` | Scroll the conversation. The wheel over it does too. |
| `/` | Search titles, folders and conversations. An arrow goes back to the list. |
| `Tab` | Only this folder, or all of them |
| `Esc` | Clear the search, then go back |

A turn goes on while another session is open. What you typed and did not send stays with
its session until you leave byoke.

## Writing prompts

These work in the terminal and the web UI.

- `@` finds a file of the workspace by any part of its path. Files that Git ignores
  are left out. In a folder of projects, each repository follows its own ignore rules.
  The model gets the path and reads the file itself.
- `!command` runs a shell command at once, outside a turn. The model sees the command
  and its output with your next prompt. `Esc` stops it.
- `/` lists the commands you used last first, then matches loosely: `/rgt` finds
  `/regenerate-title`.
- A paste of more than 10 lines or 2,000 characters shows as one label, such as
  `[Pasted #1 · 240 lines]`. The model gets all of it. Backspace removes it whole.
- In the web UI, select a passage of a reply and press **Cite** to quote it, with a comment
  if you like. Quotes wait above the prompt and are sent as Markdown quotes. In the
  conversation, click one to see where it was said.
- `Ctrl+G` in the terminal opens the prompt in `$VISUAL` or `$EDITOR`.

One `Esc` stops the running turn. Press it twice while idle, or use `/rewind`, to go
back to an earlier message. The conversation itself becomes the picker: a mark moves
between your prompts and the final answers, and everything after it fades. Use the
arrow keys, `j` and `k`, `g` and `G`, the wheel or a click, then `Enter`. A prompt goes
back to the editor, and an answer stays as the last message. Rewinding changes only the
conversation, never files, and `/tree` keeps the branch you left.

In the terminal, running delegates each have a row with their current step above the
prompt. Press `Down` below the prompt and `Enter` to open one. In the web UI the robot
button at the top counts them, and turns amber when one needs an answer.

When the terminal changes width, byoke prints the conversation again so it wraps
correctly. This clears the terminal's scrollback, including what was there before byoke
started, because a terminal does not let a program change only its own lines. Rewinding
and switching sessions in the sidebar do the same.

## After an interruption

Use `/queue` to see the review ID, even when the queue is empty. Check the
child session, files and external effects first. A command may have run before
its result was saved. Use `/queue recover HOLD_ID` or **Acknowledge and resume
queue** in the browser to release the saved queue. The API accepts
`POST /api/v1/session/{session}/recovery` with `{"id":"HOLD_ID"}` from the
session's `recovery` object.

byoke restores an answer committed before a crash. Otherwise an interrupted
delegate shows `recovered`, which means its outcome is unknown. Acknowledging
the hold runs pending work only. Send a new instruction to continue an
interrupted prompt. Restored callbacks and prompts from disconnected clients
run in read-only plan mode.

## Cold compaction

After 30 minutes from the last completed model request, the provider's cache has
probably expired. The next prompt first asks a model to summarize the previous
context. There is no timer request while idle. The extra request can incur
provider charges. The original transcript stays available. A failed or unusable
summary leaves the old context in place. Title generation does not reset the clock.

GPT-6.1 Terra writes the summary for Codex sessions, with the session's own model
behind it if that fails. Other sessions use their own model. The web composer and
the terminal toolbar name the model once the cache has expired. Choose another
model and effort beside the web checkbox, or with `/cold` in the terminal. The
choice covers one prompt, the session keeps its model, and a chosen model has no
substitute. Another provider receives the conversation, so the terminal asks first.

Use `/cold off` to opt out for this session and `/cold on` to restore the default.
Normal context-limit compaction still applies. The web ring measures the
threshold for automatic compaction and shows the full window in its tooltip.

## Inline HTML

Ask for an interactive chart or diagram in web chat. The `inline-html` skill
explains `html_preview` and `html_render`. Saved cards use sandboxed frames
with JavaScript, CSS and SVG. They can use the network freely: CDN libraries,
fonts, APIs, embeds and services on your machine. Opening a card can contact those
sites. A card cannot read byoke's page, its token or your cookies. Use quoted absolute workspace
image paths in `img src` to snapshot local images up to 384,000 bytes each.
The document including snapshots is limited to 512,000 characters.
The terminal indicates when an interactive card is available in the browser.

Only the preview tool needs Google Chrome, Node.js and Playwright Core.
It sends a screenshot to a vision-capable model and reports console messages.

```sh
npm install --prefix "$HOME/.local/share/byoke" --ignore-scripts playwright-core@1.58.2
```

## Audio and video with GPT-6.3 Astra

Select `codex:gpt-6.3-astra` in `/model` or pass it for one session.
Astra uses the same 400,000-token context window and 272,000-token input
budget as the other Codex models. Astra defaults to low reasoning effort
and accepts `low`, `medium`, `high`, `xhigh` and `max`.

```sh
byoke --model codex:gpt-6.3-astra "Listen to interview.wav and summarize the decisions"
byoke --model codex:gpt-6.3-astra "Inspect demo.mp4 and check the narration against the screen"
```

Install FFmpeg with `ffprobe` and the MP3 encoder `libmp3lame` for local files.
The agent chooses when to call these read-only tools. Relative paths start
at the workspace root.

- `listen_audio` sends audio from a local recording or a video's sound track.
- `view_video` sends six evenly spaced JPEG frames by default, labeled with
  their sample times, plus matching audio if present. Set `frames` to 1–12
  or `include_audio` to false. Sampling can miss brief events.
- Both tools accept `start_ms` and `duration_ms`. The default window is
  60 seconds and the maximum is 120 seconds per call. Longer files can be
  inspected in successive windows. Use `byoke tools deactivate video.view`
  or `byoke tools deactivate audio.listen` to disable each tool separately.
  Disable both to prevent either local tool from sending audio.

The [Codex model catalog](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/models-manager/models.json)
lists text, images and audio for Astra. byoke sends frames as `input_image`
and audio as `input_audio` in a Responses function result. Compatible inline
images and audio from MCP tools also reach Astra. The selected media is
sent to the provider and stored with the session for replay. Switching to
another model leaves only the text result in its requests. Compact the
session when active tool media reaches 12 MiB of encoded data.

## Models and configuration

Use `--image FILE` to attach an image to a prompt. Repeat it for multiple images.
Use `--model provider:model:effort` for one run. The effort and model can
both be omitted. `models list` shows each model's supported efforts.
`models set` saves the default in `~/.byoke/config.json`. Add `--repo`
to save in the workspace's `.yoke/config.json`, which takes precedence.
`providers list` and `providers doctor` check local configuration without
contacting the providers. Set `OPENCODE_API_KEY`, `ZAI_API_KEY` or
`YOKE_CODEX_API_KEY` for API key authentication. Codex also accepts the
subscription credentials saved by `login codex` (use `--paste` for a manual
redirect). Codex provides the hosted `image_generation` tool.

### Codex and CLIProxy

Codex uses a single subscription sign-in in
`~/.byoke/providers/codex-auth/auth.json`. A nonempty
`YOKE_CODEX_API_KEY` takes precedence. Retries keep the same sign-in.
The provider ignores old account directories, quota selections and
`YOKE_CODEX_WEBSOCKETS_*` aliases. It no longer writes per-request logs.

For a CLIProxy endpoint that serves Responses over WebSockets, set
`YOKE_CODEX_DOMAIN` to the proxy URL including its route (for example
`https://proxy.example/v1`) and `YOKE_CODEX_API_KEY` to its key. The
example connects to `wss://proxy.example/v1/responses`. A bare domain URL
defaults to the ChatGPT `/backend-api` path. `YOKE_CODEX_DOMAIN` overrides
`YOKE_CODEX_BASE_URL`. To switch back to direct subscription access, unset
both endpoint variables and the API key before starting the daemon.

Conversation streaming uses WebSockets. Hosted image generation and editing
still use HTTP streaming. Only models in `byoke models list` are supported.

### Other endpoints

Define additional OpenAI-compatible streaming Chat Completions endpoints in
the **global** config. Only the global file may bind an environment variable
to a URL, so opening a project cannot redirect your API key. Each provider
name selects one model. For example, use `--model local` with this config.

```json
{
  "providers": {
    "local": {
      "base_url": "http://127.0.0.1:8080/v1",
      "model": "my-model",
      "api_key_env": "LOCAL_MODEL_KEY",
      "context_window": 32000,
      "images": false,
      "efforts": ["medium", "high"]
    }
  }
}
```

Only `base_url` and `model` are required. Omit `api_key_env` for anonymous
requests and `efforts` to omit reasoning effort. The first effort is the
default. The context window defaults to 400,000 tokens and image support
defaults to false. Use HTTPS for remote endpoints.

```sh
byoke tools list
byoke tools activate shell
byoke tools deactivate command_exec --tool --global
byoke skills list
byoke skills show create-skill
byoke skills init repo-style
```

Tool policy and skill scaffolding default to the workspace. Use `--global`
for personal settings and `--root DIR` to select a workspace. Exact tool
rules override capability rules. Workspace skills take precedence over
personal skills and the built-in `create-skill` and `inline-html` skills.

## Differences from Yoke

- No Python plugins for tools or providers, and no Python SDK.
- No `yoke-mcp` server and no Agent Client Protocol (`yoke acp`).
- Linux x86-64 and macOS on Apple silicon only.
- Vision models use `view_img`. Existing `attach_image` rules still apply.
- Agents have no `extract_file_context`, `update_plan` or `request_user_input`
  tools. Permission prompts and read-only plan mode still work.
- All built-in capabilities (`shell` and `mcp` included) are enabled by default.
- Data lives in `~/.byoke`. It never writes to `~/.yoke`.

## Built-in search

The `fd` and `rg` tools run Blood's `bfd` and `bgrep` inside the byoke executable.
Neither tool needs an installed search utility. Each invocation gets an isolated
working directory and a 20-second timeout. The `rg` tool ignores machine-specific
ripgrep configuration. Malformed regular expressions return a tool error with
the byte range from Blood's regex engine. Use `byoke tools deactivate file.search`
to disable both tools. Shell commands still use the programs on your PATH.

## Third-party code

[Blood search sources](https://github.com/anomalyco/blood/tree/182c781cf99f6dff2822cdf5dd47ad72533c06f0/apps)
are vendored under the MIT license in [pkg/bfd](pkg/bfd/LICENSE) and
[pkg/bgrep](pkg/bgrep/LICENSE). The CLI entry points are adapted to
`run_search` functions. byoke omits the upstream tests, Git index traversal,
command execution, account lookup and archive decompressors. It disables
the optional search cache and configuration file expansion. The manifests
use the workspace's pinned Blood packages.

`pkg/cli/diagram` is ported from
[grok-mermaid](https://github.com/xl0/grok-mermaid) under the Apache License 2.0.
Its [licence](pkg/cli/diagram/LICENSE) and [notice](pkg/cli/diagram/NOTICE) are
in that directory.

## Build

You need Blood 0.0.23, Clang and OpenSSL 3 with its headers.

```sh
. scripts/env.sh          # macOS only: finds Homebrew's OpenSSL 3
blood check
blood build app.main -o build/byoke
uv run --with websockets tests/parity/providers/auth.py build/byoke
uv run --with websockets tests/parity/providers/media.py build/byoke
blood build fetch.main -o build/fetch
scripts/test_tls.sh build/fetch
```

Blood's compiler needs AVX2 on x86-64. If your machine lacks it, build on
another one with `YOKE_BUILD_HOST=host scripts/remote.sh blood check`.

TLS uses the system OpenSSL through `pkg/ossl`, because Blood's own TLS is
unaudited.
