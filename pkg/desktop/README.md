# Byoke for macOS

Launch **Byoke** from Spotlight, or run `open ~/Applications/Byoke.app`.
To open a particular session in a new window, use
`open -n ~/Applications/Byoke.app --args --session SESSION_ID`.

The app uses Blood's `ui`, `ui.app` and `ui.desktop` packages. AppKit hosts the
window and folder picker, Metal renders the interface, and CoreText draws
text. The app talks to the same per-user daemon as the terminal and browser
through the local Unix socket. If needed, Finder launches the installed CLI
through an interactive zsh so provider settings from the user's shell apply.

## Use

- Pick a conversation in the sidebar, or start a new one with **⌘N**.
  Choose a project with **Browse** or type its absolute path. **Start session**
  lets you choose a model and reasoning effort before sending the first prompt.
  Sending directly from New session uses the configured default.
- Press **Return** to send. During a turn, additional messages queue until
  the worker finishes. **Stop** interrupts the current turn. Expand a tool row
  to inspect its arguments and output. **⌘R** refreshes the session.
- Use **Session** to rename, pin, fork, archive, compact, or change the 30-minute
  idle compaction setting. Click the workspace path to reveal it in Finder.
- Enter a task in the composer and click **Delegate**. **Delegates** lists
  children, cancellation controls, results and the parent link. Open **Inbox**
  to read and send messages to peers. **Esc** returns to the conversation.
- Unsent prompts stay in memory per session until the window closes. Light and
  dark appearance persist across launches.

## Scope

The native composer uses Blood's single-line field. Use **Session → Open in
browser** for multiline prompts, attachments, and advanced web inspectors.
The native transcript shows recent messages with earlier history on demand,
basic Markdown headings, bullets and fenced code. Responses refresh at turn
boundaries with activity updates during execution. **Open HTML** opens the
session in the local web UI for sandboxed interactive documents.
The native text preview caps long replies at 500 lines or 64 KiB. **Copy**
uses the entire message. Session search returns up to 200 matches.

## Build and test

On an Apple silicon Mac with Blood 0.0.23, recent Xcode command line tools and
the Byoke CLI installed in `~/.local/bin`, run from the project root:

```sh
blood check pkg/desktop
blood test pkg/desktop pkg/nativeclient
blood lint pkg/desktop
scripts/desktop.sh --install
python3 tests/native/run.py "$HOME/.local/bin/byoke"
```

Omit `--install` to build an ad hoc signed bundle at `build/Byoke.app`.
The native integration test builds a temporary instrumented client and runs
against an isolated daemon and scripted model with a disposable home.
