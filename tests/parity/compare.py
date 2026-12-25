"""Compares recorded requests: compare.py REFERENCE.jsonl CANDIDATE.jsonl. Exits 1 on a difference."""

import base64
import difflib
import json
import re
import sys


def load(path: str) -> list[dict]:
    rows = [json.loads(line) for line in open(path)]
    return [row for row in rows if not row["title"]]


def pydantic(match: re.Match) -> str:
    """Rewrites Pydantic's report as `location: message`."""
    first = re.split(r"\\+n    For further information", match[2])[0]
    first = re.sub(r" \[type=.*", "", first)
    first = re.sub(r"^  Value error, ", "", first)
    return re.sub(r"^([\w.]+)\\+n  (Value error, )?", r"\1: ", first)


def image(match: re.Match) -> str:
    """Describes an image by type and size, because no two encoders write the same bytes."""
    data = base64.b64decode(match[2])
    if match[1] == "png":
        size = int.from_bytes(data[16:20]), int.from_bytes(data[20:24])
    else:
        frame = next(m for m in re.finditer(rb"\xff[\xc0\xc2]\x00\x11\x08(..)(..)", data, re.S))
        size = int.from_bytes(frame[2]), int.from_bytes(frame[1])
    return f"{match[1]} image, {size[0]} by {size[1]}"


def normal(row: dict) -> str:
    """Removes what differs between any two runs, and the known differences in wording."""
    body = {k: v for k, v in row["body"].items() if k != "tools"}
    text = json.dumps(body, indent=1, ensure_ascii=False)
    text = re.sub(r"(/private)?/tmp/yoke-parity/[\w-]+", "/tmp/WORK", text)
    text = re.sub(r'(session_id\\*": ?)\d+', r"\1N", text)
    # Python Yoke labels every attached image as the first one.
    text = re.sub(r"\[Image #\d+\]", "[Image #N]", text)
    text = re.sub(r"127\.0\.0\.1:\d+", "WEB", text)
    text = re.sub(r"data:image/(\w+);base64,([\w+/=]+)", image, text)
    text = re.sub(r'(modified_at\\*":\\*")[^"\\]+', r"\1TIME", text)
    text = re.sub(r"\d{4}-\d\d-\d\dT[\d:.]+\+00:00", "TIME", text)
    text = re.sub(r"(command session ID )\d+", r"\1N", text)
    text = re.sub(r"pc1_[\w-]{32}", "CURSOR", text)
    text = re.sub(r'(elapsed_seconds\\*": ?)[\d.e-]+', r"\1SECONDS", text)
    # Python Yoke's built-in skills, and Pydantic's wrapping around a message.
    text = re.sub(r"\\n- (create-skill|yoke-sessions|yoke-subagents): .*?(?=\\n- |\")", "", text)
    text = re.sub(r"(Invalid tool payload: )?\d+ validation errors? for \w+\\+n(.*?)(?=\\\"}|\\\",)", pydantic, text)
    text = re.sub(r"located at `[^`]+`, and yoke docs are at `[^`]+`", "located at SOURCE", text)
    return text


def tools(row: dict) -> dict[str, dict]:
    return {tool["function"]["name"]: tool for tool in row["body"].get("tools", [])}


reference, candidate = load(sys.argv[1]), load(sys.argv[2])
# Translate only the deliberate tool differences on the Python side.
for row in reference:
    body = row["body"]
    body["tools"] = [t for t in body.get("tools", []) if t["function"]["name"] != "extract_file_context"]
    for tool in body["tools"]:
        fn = tool["function"]
        if fn["name"] == "attach_image":
            fn["name"] = "view_img"
            fn["parameters"]["title"] = "ViewImgTool"
    for message in body.get("messages", []):
        for call in message.get("tool_calls", []):
            if call["function"]["name"] == "attach_image":
                call["function"]["name"] = "view_img"
failed = len(reference) != len(candidate)
print(f"{len(reference)} reference requests, {len(candidate)} candidate requests")
want, have = tools(reference[0]), tools(candidate[0])
missing = [name for name in want if name not in have]
changed = [name for name in have if want.get(name) != have[name]]
print(f"tools: {len(have)}/{len(want)}, missing {missing}, changed {changed}")
failed = failed or bool(missing or changed)
for i, (a, b) in enumerate(zip(reference, candidate)):
    lines = list(difflib.unified_diff(normal(a).splitlines(), normal(b).splitlines(), "reference", "candidate", "", "", 0))
    print(f"request {i}: {'same' if not lines else 'DIFFERENT'}")
    if lines and "-q" not in sys.argv:
        print("\n".join(line[:400] for line in lines[:60]))
    failed = failed or bool(lines)
sys.exit(failed)
