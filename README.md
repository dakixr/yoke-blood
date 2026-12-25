# yoke-blood

A rewrite of [Yoke](https://github.com/dakixr/yoke), a coding agent for the
terminal and browser, in [Blood](https://github.com/anomalyco/blood).

It includes the terminal UI, per-user daemon, embedded web UI, SQLite session
store, MCP client, compaction, steering, process inspector, and OpenCode Go,
Z.ai Coding Plan, ChatGPT Codex, and configured Chat Completions endpoints.
All built-in capabilities (including shell commands and MCP) are enabled by
default.

```sh
yoke-blood providers doctor
yoke-blood login codex
yoke-blood models list
yoke-blood models set codex:gpt-6.1-sol:high
yoke-blood                          # open the terminal UI
yoke-blood serve --open             # open the web UI
yoke-blood resume                   # pick a saved session
yoke-blood "fix the failing test"   # send the prompt and stay interactive
yoke-blood --headless "review this" # print the answer and exit
```

A positional prompt works like `--prompt "prompt"`. Use `--headless` or `-p`
for a single turn. Omit the prompt in headless mode to read from a pipe.

## Audio and video with GPT-6.3 Astra

Select `codex:gpt-6.3-astra` in `/model` or pass it for one session.
Astra uses the same 400,000-token context window and 272,000-token input
budget as the other Codex models. Astra defaults to low reasoning effort
and accepts `low`, `medium`, `high`, `xhigh` and `max`.

```sh
yoke-blood --model codex:gpt-6.3-astra "Listen to interview.wav and summarize the decisions"
yoke-blood --model codex:gpt-6.3-astra "Inspect demo.mp4 and check the narration against the screen"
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
  inspected in successive windows. Use `yoke-blood tools deactivate video.view`
  or `yoke-blood tools deactivate audio.listen` to disable each tool separately.
  Disable both to prevent either local tool from sending audio.

The [Codex model catalog](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/models-manager/models.json)
lists text, images and audio for Astra. Yoke sends frames as `input_image`
and audio as `input_audio` in a Responses function result. Compatible inline
images and audio from MCP tools also reach Astra. The selected media is
sent to the provider and stored with the session for replay. Switching to
another model leaves only the text result in its requests. Compact the
session when active tool media reaches 12 MiB of encoded data.

## Models and configuration

Use `--image FILE` to attach an image to a prompt. Repeat it for multiple images.
Use `--model provider:model:effort` for one run. The effort and model can
both be omitted. `models list` shows each model's supported efforts.
`models set` saves the default in `~/.yoke-blood/config.json`. Add `--repo`
to save in the workspace's `.yoke/config.json`, which takes precedence.
`providers list` and `providers doctor` check local configuration without
contacting the providers. Set `OPENCODE_API_KEY`, `ZAI_API_KEY` or
`YOKE_CODEX_API_KEY` for API key authentication. Codex also accepts the
subscription credentials saved by `login codex` (use `--paste` for a manual
redirect). Codex provides the hosted `image_generation` tool.

### Codex and CLIProxy

Codex uses a single subscription sign-in in
`~/.yoke-blood/providers/codex-auth/auth.json`. A nonempty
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
still use HTTP streaming. Only models in `yoke-blood models list` are supported.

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
yoke-blood tools list
yoke-blood tools activate shell
yoke-blood tools deactivate command_exec --tool --global
yoke-blood skills list
yoke-blood skills show create-skill
yoke-blood skills init repo-style
```

Tool policy and skill scaffolding default to the workspace. Use `--global`
for personal settings and `--root DIR` to select a workspace. Exact tool
rules override capability rules. Workspace skills take precedence over
personal skills and the built-in `create-skill` and `yoke-sessions` skills.

## Differences from Yoke

- No Python plugins for tools or providers, and no Python SDK.
- No `yoke-mcp` server and no Agent Client Protocol (`yoke acp`).
- Linux x86-64 and macOS on Apple silicon only.
- Vision models use `view_img`. Existing `attach_image` rules still apply.
- Agents have no `extract_file_context`, `update_plan` or `request_user_input`
  tools. Permission prompts and read-only plan mode still work.
- All built-in capabilities (`shell` and `mcp` included) are enabled by default.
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
uv run --with websockets tests/parity/providers/auth.py build/yoke-blood
uv run --with websockets tests/parity/providers/media.py build/yoke-blood
blood build fetch.main -o build/fetch
scripts/test_tls.sh build/fetch
```

Blood's compiler needs AVX2 on x86-64. If your machine lacks it, build on
another one with `YOKE_BUILD_HOST=host scripts/remote.sh blood check`.

TLS uses the system OpenSSL through `pkg/ossl`, because Blood's own TLS is
unaudited.
