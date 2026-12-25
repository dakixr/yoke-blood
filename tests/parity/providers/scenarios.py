"""Scenarios for run.py. See fake_provider.py for what a "server" step can hold."""

TOOLS = [
    {"type": "function", "function": {"name": "read", "description": "Read a file.", "parameters": {
        "type": "object", "properties": {"path": {"type": "string"}, "n": {"type": "integer", "default": 1}}, "required": ["path"]}}},
    {"type": "web_search", "external_web_access": True, "search_context_size": "high"},
]
SYSTEM = [{"role": "system", "content": "You are Yoke."}, {"role": "system", "content": "Use short sentences."}]


def user(text: str) -> dict:
    return {"role": "user", "content": text}


def result(call_id: str, text: str) -> dict:
    return {"role": "tool", "call_id": call_id, "content": text}


HELLO = {"add": [*SYSTEM, user("Héllo \"there\"\n\u2028 \U0001f600")]}
AGAIN = {"add": [user("And again")]}
CALL = {"calls": [["read", '{"path":"a.txt"}'], ["read", '{"path":"b.txt"}']]}
LOOP = [HELLO, {"add": [result("call_1_0", "alpha"), result("call_1_1", "beta")]}, AGAIN]
TEXT = {"text": "Hello, wörld. Fine."}
ONE = {"turns": [HELLO], "tools": TOOLS}
TWO = {"turns": [HELLO, AGAIN], "tools": TOOLS}
MIXED_HISTORY = [
    *SYSTEM, user("a"),
    {"role": "assistant", "content": "calling", "calls": [{"id": "c1", "name": "read", "arguments": "{}"}], "reasoning": "old"},
    result("c1", "one"), {"role": "system", "content": "Skill text."}, user("b"),
    {"role": "assistant", "content": "", "calls": [{"id": "c2", "name": "read", "arguments": "{}"}]}, user("interrupted"),
    result("stray", "orphan"), {"role": "assistant", "content": "ok"}, user("c"),
]


def failed(code: str, message: str = "no", **extra: object) -> dict:
    return {"events": [{"type": "error", "error": {"type": "x", "code": code, "message": message}, **extra}]}


def sse(name_to_scenario: dict) -> dict:
    return {f"sse {k}": {**v, "sse": True} for k, v in name_to_scenario.items()}


OVERLOADED = {"events": [{"type": "response.failed", "response": {"status": "failed", "error": {"code": "server_is_overloaded"}}}]}
SNAPSHOT = {"events": [
    {"type": "response.output_item.done", "item": {"type": "message", "phase": "final-answer", "content": [
        {"type": "output_text", "text": "part one "}, {"type": "text", "text": "part two"}, {"type": "refusal", "refusal": "x"}]}},
    {"type": "noise"}, {"type": "response.done", "response": {"id": "r9", "output": [
        {"type": "message", "content": [{"type": "output_text", "text": "part three"}]}, {"type": "function_call", "name": "read", "call_id": "k"}],
        "usage": {"input_tokens": 5, "cache_read_input_tokens": 7, "output_tokens": 1}}}]}

SCENARIOS: dict[str, dict] = {
    # Continuity on one connection.
    "text": {**TWO, "server": [{**TEXT, "phase": "final_answer"}]},
    "tool calls": {"turns": LOOP, "tools": TOOLS, "server": [CALL, {"text": "Both read."}, TEXT]},
    "text with calls": {"turns": LOOP, "tools": TOOLS, "server": [{**CALL, "text": "Reading.", "phase": "commentary"}, TEXT]},
    "snapshot only": {**TWO, "server": [SNAPSHOT, TEXT]},
    "history": {"turns": [{"add": MIXED_HISTORY}, {"add": [{"role": "system", "content": "Later."}, user("d")]}], "server": [TEXT]},
    "history replaced": {"turns": [HELLO, {"reset": True, "add": [user("compacted")]}], "server": [TEXT]},
    "model changed": {"turns": [HELLO, {**AGAIN, "model": "gpt-6-luna", "effort": "none"}], "server": [TEXT]},
    "session changed": {"turns": [HELLO, {**AGAIN, "session": "session-2"}], "server": [TEXT]},
    "turn state": {"turns": [HELLO, AGAIN, {**AGAIN, "start_turn": True}], "server": [{**TEXT, "turn_state": " ts-1 "}, TEXT]},
    "lite model": {**TWO, "model": "gpt-5.6-luna", "effort": "max", "server": [TEXT]},
    "unsupported effort": {**ONE, "effort": "minimal", "server": [TEXT]},
    "api key": {**TWO, "api_key": "sk-test", "path": "/v1", "server": [TEXT]},
    "large": {"turns": [{"add": [user("x\u00e9" * 1_500_000)]}, AGAIN], "server": [{"text": "y" * 200_000}, TEXT]},
    "tls": {**TWO, "tls": True, "auth": {"single": -10}, "server": [{"text": "y" * 50_000}, {**TEXT, "cut": 4}, TEXT]},
    "tls cancelled": {**TWO, "tls": True, "server": [{**TEXT, "hang": 5}, TEXT], "turns": [{**HELLO, "cancel_ms": 400}, AGAIN]},
    "tls hang": {**ONE, "tls": True, "timeout_ms": 300, "server": [{**TEXT, "hang": 0}, TEXT]},
    "tls not trusted": {**ONE, "tls": "untrusted", "server": [TEXT], "loose_error": True},
    "ping while idle": {"turns": [HELLO, {**AGAIN, "idle_ms": 1500, "keep_alive": True}], "server": [{**TEXT, "ping": True}, TEXT]},
    # Reconnecting.
    "closed while idle": {"turns": [HELLO, {**AGAIN, "idle_ms": 200}], "tools": TOOLS, "server": [{**TEXT, "close": True}, TEXT]},
    "cut before events": {**TWO, "server": [TEXT, {**TEXT, "cut": 0}, TEXT]},
    "cut mid answer": {**TWO, "server": [TEXT, {**TEXT, "cut": 5}, TEXT]},
    "cut every time": {**ONE, "max_retries": 2, "server": [{**TEXT, "cut": 3}]},
    "hang before events": {**ONE, "timeout_ms": 300, "server": [{**TEXT, "hang": 0}, TEXT]},
    "hang mid answer": {**TWO, "timeout_ms": 300, "server": [{**TEXT, "hang": 4}, TEXT]},
    "cancelled": {**TWO, "server": [TEXT, {**TEXT, "hang": 5}, TEXT], "turns": [HELLO, {**AGAIN, "cancel_ms": 400}, AGAIN]},
    # Errors.
    "previous response lost": {**TWO, "server": [TEXT, failed("previous_response_not_found", status=400), TEXT]},
    "connection limit": {**TWO, "server": [TEXT, failed("websocket_connection_limit_reached", status=400), TEXT]},
    "overloaded": {**TWO, "server": [TEXT, OVERLOADED, TEXT]},
    "rate limited": {**TWO, "server": [TEXT, failed("rate_limit_exceeded"), TEXT]},
    "fatal error": {**TWO, "server": [failed("invalid_prompt", status=400), TEXT]},
    "handshake 503": {**ONE, "server": [{"status": 503}, TEXT]},
    "handshake 429": {**ONE, "server": [{"status": 429, "headers": {"Retry-After": "0.05"}}, TEXT]},
    "handshake 429 forever": {**ONE, "max_retries": 1, "server": [{"status": 429, "headers": {"Retry-After": "0"}}]},
    "handshake 403": {**TWO, "server": [{"status": 403}, TEXT]},
    # Sign-in.
    "expired token": {**TWO, "auth": {"single": -10}, "server": [TEXT]},
    "refresh refused": {**ONE, "auth": {"single": -10}, "server": [TEXT], "token_error": {"error": {"message": "refresh token reused"}}},
    "accounts": {**TWO, "auth": {"accounts": {"a": 36000, "b": 36000, "c": -10}},
                 "quota": {"acct-a": [90, 50], "acct-b": [20, 10], "acct-c": [20, 99]}, "server": [TEXT]},
    "accounts rate limited": {**TWO, "auth": {"accounts": {"a": 36000, "b": 36000}}, "quota": {"acct-a": [1, 1]},
                              "server": [TEXT, failed("rate_limit_exceeded"), TEXT]},
    "account rejected": {**ONE, "auth": {"accounts": {"a": 36000, "b": 36000}}, "quota": {"acct-a": [1, 1]},
                         "server": [{"status": 401}, TEXT]},
    "account rejected twice": {**ONE, "auth": {"accounts": {"a": 36000, "b": 36000}}, "quota": {"acct-a": [1, 1]},
                               "server": [{"status": 401}, {"status": 401}, TEXT]},
    "token revoked mid session": {**TWO, "auth": {"accounts": {"a": 36000, "b": 36000}}, "quota": {"acct-a": [1, 1]},
                                  "server": [TEXT, failed("x", "Encountered invalidated oauth token", status=401), TEXT]},
    "api key rejected": {**ONE, "api_key": "sk-test", "server": [{"status": 401}, TEXT]},
    # Images go over HTTP.
    "image": {"turns": [{"image": True}, {"image": True, "references": ["data:image/png;base64,AA"]}], "server": [
        {"events": [{"type": "response.image_generation_call.partial_image", "partial_image_b64": "cGFydA=="}]},
        {"events": [{"type": "response.output_item.done", "item": {"type": "image_generation_call", "result": "ZG9uZQ=="}}]}]},
    **sse({
        "tls": {**ONE, "tls": True, "server": [{"text": "y" * 50_000}]},
        "text": {**TWO, "server": [{**TEXT, "phase": "final_answer", "turn_state": "ts"}]},
        "tool calls": {"turns": LOOP, "tools": TOOLS, "server": [CALL, TEXT]},
        "lite model": {**ONE, "model": "gpt-5.6-luna", "server": [TEXT]},
        "cut mid answer": {**ONE, "server": [{**TEXT, "cut": 4}, TEXT], "loose_error": True},
        "hang before events": {**ONE, "timeout_ms": 300, "server": [{**TEXT, "hang": 0}, TEXT]},
        "hang mid answer": {**ONE, "timeout_ms": 300, "server": [{**TEXT, "hang": 4}, TEXT]},
        "cancelled": {"turns": [{**HELLO, "cancel_ms": 400}, AGAIN], "server": [{**TEXT, "hang": 5}, TEXT]},
        "overloaded": {**ONE, "server": [failed("overloaded"), TEXT]},
        "429": {**ONE, "server": [{"status": 429, "body": "slow down", "headers": {"Retry-After": "0.05"}}, TEXT]},
        "500 forever": {**ONE, "max_retries": 1, "server": [{"status": 500, "body": '{"error":{"message":"boom"}}'}]},
        "token revoked": {**ONE, "auth": {"accounts": {"a": 36000, "b": 36000}}, "quota": {"acct-a": [1, 1]},
                          "server": [{"status": 401, "body": '{"error":{"message":"Invalid OAuth token"}}'}, TEXT]},
        "400": {**ONE, "server": [{"status": 400, "body": '{"detail":"bad input"}'}]},
    }),
}

ZAI: dict[str, dict] = {
    "text": {**TWO, "server": [TEXT]},
    "tool calls": {"turns": [HELLO, {"add": [result("call_0", "alpha"), result("call_1", "beta")]}, AGAIN], "tools": TOOLS[:1], "server": [CALL, TEXT]},
    "history": {"turns": [{"add": MIXED_HISTORY}], "server": [TEXT]},
    "effort": {**ONE, "model": "glm-5.4", "effort": "low", "server": [TEXT]},
    "stray lines": {**ONE, "server": [{"events": ["not json", {"choices": []}, {"error": "x"}, {"choices": [{"delta": {"content": "ok", "tool_calls": [
        {"function": {"name": "read", "arguments": "{}"}, "id": "k"}, {"index": 2, "function": {"name": "nameless"}}]}}]}]}]},
    "empty": {**ONE, "server": [{"events": ["[DONE]"]}]},
    "cut mid answer": {**ONE, "server": [{**TEXT, "cut": 3}], "loose_error": True},
    "hang before events": {**ONE, "timeout_ms": 300, "server": [{**TEXT, "hang": 0}, TEXT]},
    "hang mid answer": {**ONE, "timeout_ms": 300, "server": [{**TEXT, "hang": 2}]},
    "hang forever": {**ONE, "timeout_ms": 200, "max_retries": 1, "server": [{**TEXT, "hang": 0}]},
    "cancelled": {"turns": [{**HELLO, "cancel_ms": 400}], "server": [{**TEXT, "hang": 2}]},
    "429": {**ONE, "server": [{"status": 429, "body": "slow", "headers": {"Retry-After": "0.05"}}, TEXT]},
    "500 forever": {**ONE, "max_retries": 1, "server": [{"status": 500, "body": '{"error":{"message":"boom"}}'}]},
    "401": {**ONE, "server": [{"status": 401, "body": '{"error":{"message":"bad key"}}'}]},
    "html error": {**ONE, "server": [{"status": 404, "body": "<html><body>x</body></html>"}], "loose_error": True},
    "illegal messages": {"turns": [{"add": [*MIXED_HISTORY, {"role": "assistant", "content": "x", "calls": [{"id": "c9", "name": "read", "arguments": '{"a":1}'}]},
                         result("c9", "word  " * 400)]}], "tools": TOOLS[:1],
                         "server": [{"status": 400, "body": '{"error":{"message":"The messages parameter is illegal."}}'}, TEXT]},
    "illegal twice": {**ONE, "server": [{"status": 400, "body": '{"error":{"message":"The messages parameter is illegal."}}'}]},
}
SCENARIOS |= {f"zai {name}": {**scenario, "provider": "zai"} for name, scenario in ZAI.items()}
