# byoke for macOS

Launch **byoke** from Spotlight, or run `open ~/Applications/byoke.app`.
To open a particular session in a new window, use
`open -n ~/Applications/byoke.app --args --session SESSION_ID`.

The app uses Blood's `ui`, `ui.app` and `ui.desktop` packages. AppKit hosts the
window and folder picker, Metal renders the interface, and CoreText draws
text. The app talks to the same per-user daemon as the terminal and browser
through the local Unix socket. If needed, Finder launches the installed CLI
through an interactive zsh so provider settings from the user's shell apply.

## Use

- Pick a session in the sidebar, or start one with **⌘N**. Hover over a row for
  its folder, model and branch, or to settle it. Rows show **Working**,
  **Waiting for you** or **Error** in place of the age. **All projects**
  filters the list.
- Press **Return** to send and **⇧Return** for a new line. The editor grows with
  the draft. During a turn, more messages queue until the worker finishes.
  **Stop** interrupts the current turn.
- Choose the model and reasoning effort above the editor. The checkbox below
  them turns the 30-minute idle compaction on or off for the session.
- The sun or moon beside the title opens **Appearance**: byoke, GitHub, Nord,
  Dracula, Tokyo Night and Catppuccin, each dark or light. The choice persists.
- The header has **Delegates**, **Rename**, **Pin**, **Inspect**, **Compact** and
  **Settle**. The Delegates dialog filters tasks by active or finished, shows
  progress and elapsed time, and opens, cancels or reads each one. Enter a task at
  the bottom to delegate it. **Inbox** holds peer messages.
- Mermaid blocks appear as diagrams. Click one to zoom and pan.
- **⌘K** opens the command palette, **⌘R** refreshes and **Esc** returns to the
  conversation. Unsent drafts stay in memory per session until the window closes.

## Scope

The transcript renders headings, lists, bold text, inline and fenced code, links,
quotes and simple tables. It follows new messages while you are at the end. Text
in the transcript cannot be selected; hover over an author to **Copy** the whole
message. Responses appear when each message completes, as in the web UI.
**Open HTML** opens the session in the browser for sandboxed interactive
documents. The preview caps long replies at 500 lines or 64 KiB.

The editor is an AppKit text view placed over the Metal view, so selection, undo and
input methods work as in other Mac apps. `editor.m` owns it. `settle` in `main.blood`
keeps its frame, the hover popup and the scroll position in step with the layout.
Mermaid runs in a hidden WebKit view (`diagram.m`) that has no network, storage or
navigation. It loads its few files from the daemon over the Unix socket. The
transcript shows a snapshot, and the viewer reuses the web client's.
Palettes in `themes.blood` match `pkg/daemon/web/assets/css/themes.css`.

## Build and test

On an Apple silicon Mac with Blood 0.0.23, recent Xcode command line tools and
the byoke CLI installed in `~/.local/bin`, run from the project root:

```sh
blood check pkg/desktop
blood test pkg/desktop pkg/nativeclient
blood lint pkg/desktop
scripts/desktop.sh --install
python3 tests/native/run.py "$HOME/.local/bin/byoke"
python3 tests/native/run.py "$HOME/.local/bin/byoke" --window
python3 tests/native/screens.py build/screens
```

Omit `--install` to build an ad hoc signed bundle at `build/byoke.app`.
The native integration test builds a temporary instrumented client and runs
against an isolated daemon and scripted model with a disposable home.
