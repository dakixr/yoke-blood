"""Runs a scenario through Python Yoke's own providers and prints one JSON line per result.

    python drive_yoke.py SCENARIO.json BASE_URL DATA_DIR

The Blood twin is tools/probe. Both use the same made-up sign-ins from DATA_DIR.
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from yoke.agent.models import Message, ToolCall, ToolFunction
from yoke.ai.providers.base import ProviderCancelledError, ProviderError
from yoke.ai.providers.codex.subscription import oauth, quota
from yoke.ai.providers.codex.subscription.config import CodexSubscriptionConfig
from yoke.ai.providers.codex.subscription.provider import CodexSubscriptionProvider
from yoke.ai.providers.codex.websocket.config import CodexConfig
from yoke.ai.providers.codex.websocket.provider import CodexProvider
from yoke.ai.providers.zai.models import ZAIConfig
from yoke.ai.providers.zai.provider import ZAIProvider

scenario = json.load(open(sys.argv[1]))
base, data = sys.argv[2], Path(sys.argv[3])
oauth.TOKEN_URL = f"{base}/oauth/token"
quota.DEFAULT_USAGE_URL = f"{base}/usage"


def message(row: dict) -> Message:
    calls = [
        ToolCall(id=c["id"], function=ToolFunction(name=c["name"], arguments=c["arguments"])) for c in row.get("calls", [])
    ]
    return Message(role=row["role"], content=row.get("content"), tool_calls=calls, tool_call_id=row.get("call_id"),
                   reasoning_content=row.get("reasoning"))


def provider():
    common = {"max_retries": scenario.get("max_retries", 3), "retry_backoff_seconds": 0.01}
    timeout = scenario.get("timeout_ms", 5000) / 1000
    if scenario.get("provider") == "zai":
        return ZAIProvider(ZAIConfig(api_key="test-key", base_url=f"{base}/v4", read_idle_timeout_seconds=timeout,
                                     **{k: scenario[k] for k in ("model",) if k in scenario},
                                     reasoning_effort=scenario.get("effort"), **common))
    auth = data / "providers" / "codex-auth"
    fields = {
        "auth_path": auth / "auth.json", "accounts_dir": auth / "accounts", "auths_path": auth / "auths.json",
        "selection_path": auth / "selection.json", "logs_dir": data / "providers" / "logs", "prompt_cache_key": "session-1",
        "base_url": base + scenario.get("path", "/backend-api"), "timeout_seconds": timeout,
        "reasoning_effort": scenario.get("effort", "medium"), **common,
        **{k: scenario[k] for k in ("model",) if k in scenario},
    }
    if scenario.get("sse"):
        return CodexSubscriptionProvider(CodexSubscriptionConfig(**fields))
    return CodexProvider(CodexConfig(**fields, api_key=scenario.get("api_key")))


def show(m: Message) -> dict:
    out = {
        "text": m.content or "",
        "calls": [{"id": c.id, "name": c.function.name, "arguments": c.function.arguments} for c in m.tool_calls],
        "input": (m.usage and m.usage.input_tokens) or 0, "output": (m.usage and m.usage.output_tokens) or 0,
        "cached": (m.usage and m.usage.cached_input_tokens) or 0,
    }
    if m.reasoning_content:
        out["reasoning"] = m.reasoning_content
    if m.phase:
        out["phase"] = m.phase
    return out


client = provider()
history: list[Message] = []
for turn in scenario["turns"]:
    if turn.get("reset"):
        history = []
    if turn.get("start_turn"):
        client.start_turn()
    if "model" in turn:
        client.set_model(turn["model"], reasoning_effort=turn.get("effort"))
    if "session" in turn:
        client.set_session_id(turn["session"])
    history += [message(row) for row in turn.get("add", [])]
    time.sleep(turn.get("idle_ms", 0) / 1000)
    stop = time.monotonic() + turn.get("cancel_ms", 60_000) / 1000
    try:
        if turn.get("image"):
            urls = turn.get("references", [])
            made = client.edit_image(prompt="a cat", image_urls=urls) if urls else client.generate_image(prompt="a cat")
            print(json.dumps(show(Message.assistant(made))), flush=True)
            continue
        reply = client.complete_with_cancel(history, scenario.get("tools", []), cancel_requested=lambda: time.monotonic() > stop)
    except ProviderCancelledError:
        print(json.dumps({"cancelled": True}), flush=True)
    except ProviderError as exc:
        print(json.dumps({"error": str(exc)}), flush=True)
    else:
        print(json.dumps(show(reply)), flush=True)
        history.append(reply)
client.close()
