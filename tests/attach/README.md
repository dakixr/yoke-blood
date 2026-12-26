# Attachment integration tests

Build `attachprobe.main` and use a Python environment with pyte. Set
`PYTHON_YOKE` to the reference Yoke executable and `ATTACH_PROBE` to the
Linux binary. The harness launches each Python daemon and scripted model
in a disposable home with a fresh environment. Run from the repository root.

```sh
python tests/attach/integration.py
python tests/attach/compare.py slow 100x30
python tests/attach/compare.py menus 110x35
python tests/attach/compare.py long 110x35
python tests/attach/compare.py resume 110x35
```

The comparison runs the existing CLI screen comparator with two separate
Python daemons. It reports every different row and returns nonzero on any
difference, including the executable name and global config paths. The
long scenario includes 12 prompts, four reads, compaction and a fork.

The integration script also accepts individual case names. It uses a Unix
proxy for the replay test and SIGKILL on its own daemon for restart. Its
human-input case uses a second attachment to request approval and ask a
question because full-access CLI attachments do not generate those prompts.
The idle sample reads the Blood terminal's Linux process counters over
three seconds.

`cold.py` drives the byoke terminal itself through the cold compaction picker. It
starts its own daemon and scripted model, and needs only `pyte`:

```sh
python tests/attach/cold.py build/byoke
```

`terminal.py` does the same for mentions, shell commands, tool lines, resizing,
`Ctrl+G`, stopping, rewinding and delegate rows:

```sh
python tests/attach/terminal.py build/byoke
```
