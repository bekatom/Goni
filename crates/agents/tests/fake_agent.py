#!/usr/bin/env python3
"""A tiny ACP agent for tests. Prompt text picks the behaviour:
hello -> streams two chunks and a tool call; permission -> asks, then says what was chosen;
slow -> streams, then waits for session/cancel; silent -> sends nothing until session/cancel (like an
overloaded Gemini model); crash -> exits with an error on stderr;
model -> says the session's model; effort? -> says its effort; cwd? -> says its folder; closed? / deleted? -> its session and those closed / deleted; heard? -> the prompt it got; mcp? -> names the session's MCP servers;
whoami? -> how it was authenticated and what the prompt held (like Gemini CLI: `authenticate` with an API key
in _meta; with FAKE_REQUIRES_AUTH set, sessions need it first, and a key starting "AIzaBad" is refused).
Sessions offer the models "default" and "fast", and an effort option (like Codex's reasoning_effort):
"default" offers low and high, "fast" only low."""
import json, os, sys

def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n"); sys.stdout.flush()

def update(session, upd):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": upd}})

def chunk(session, text):
    update(session, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}})

sessions = 0
waiting = {}  # our request id -> (prompt request id, session)
cancellable = {}  # session -> prompt request id
costs = {}  # session -> running cost in USD, like claude-agent-acp reports it
next_id = 1000
MODELS = ["default", "fast"]
models = {}  # session -> model
EFFORTS = {"default": ["low", "high"], "fast": ["low"]}
efforts = {}  # session -> effort
servers = {}  # session -> names of its MCP servers
cwds = {}  # session -> its folder
api_key = None  # the key `authenticate` gave
auth_calls = 0
closed = []  # sessions closed, in order
deleted = []  # sessions deleted, in order

def model_options(session):
    return [{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": models[session],
             "options": [{"value": m, "name": m.title()} for m in MODELS]},
            {"id": "reasoning_effort", "name": "Effort", "category": "thought_level", "type": "select",
             "currentValue": efforts[session],
             "options": [{"value": "default", "name": "Default"}] + [{"value": e, "name": e.title()} for e in EFFORTS[models[session]]]}]

for line in sys.stdin:
    msg = json.loads(line)
    method, mid, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "authenticate":
        key = (params.get("_meta") or {}).get("api-key")
        if params.get("methodId") != "gemini-api-key" or not key or key.startswith("AIzaBad"):
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32000, "message": "API key not valid. Please pass a valid API key."}})
        else:
            api_key = key; auth_calls += 1
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
        continue
    if method == "session/new" and os.environ.get("FAKE_REQUIRES_AUTH") and not api_key:
        send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32000, "message": "Authentication required"}})
        continue
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": 1, "agentCapabilities": {"sessionCapabilities": {"close": {}, "delete": {}}}, "authMethods": []}})
    elif method == "session/new":
        sessions += 1
        prompt = (params.get("_meta") or {}).get("systemPrompt", {}).get("append", "")
        session = f"s{sessions}:{prompt}"
        models[session] = "default"
        efforts[session] = "default"
        cwds[session] = params.get("cwd", "")
        servers[session] = ",".join(s["name"] for s in params.get("mcpServers") or [])
        if os.environ.get("FAKE_MODEL_LIST"):
            # Like Gemini CLI: the older model list instead of a model config option.
            send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": session, "models": {
                "currentModelId": "default",
                "availableModels": [{"modelId": m, "name": m.title()} for m in MODELS]}}})
        else:
            send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": session, "configOptions": model_options(session)}})
    elif method == "session/delete":
        deleted.append(params["sessionId"].split(":")[0])
        send({"jsonrpc": "2.0", "id": mid, "result": {}})
    elif method == "session/close":
        closed.append(params["sessionId"].split(":")[0])
        send({"jsonrpc": "2.0", "id": mid, "result": {}})
    elif method == "session/set_model":
        session, value = params["sessionId"], params["modelId"]
        if value not in MODELS:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"Unknown model {value}"}})
        else:
            models[session] = value
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
    elif method == "session/set_config_option":
        session, value = params["sessionId"], params["value"]
        if params["configId"] == "reasoning_effort" and value in ["default"] + EFFORTS[models[session]]:
            efforts[session] = value
            send({"jsonrpc": "2.0", "id": mid, "result": {"configOptions": model_options(session)}})
        elif params["configId"] != "model" or value not in MODELS:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"Unknown model {value}"}})
        else:
            models[session] = value
            if efforts[session] not in EFFORTS[value]:
                efforts[session] = "default"
            send({"jsonrpc": "2.0", "id": mid, "result": {"configOptions": model_options(session)}})
    elif method == "session/prompt":
        session = params["sessionId"]
        parts = params["prompt"]
        text = " ".join(p.get("text", "") for p in parts)
        if "crash" in text:
            sys.stderr.write("fatal: pretend crash\n"); sys.stderr.flush(); sys.exit(3)
        if "auth" in text:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32000, "message": "Authentication required"}})
        elif "permission" in text:
            next_id += 1; waiting[next_id] = (mid, session)
            send({"jsonrpc": "2.0", "id": next_id, "method": "session/request_permission", "params": {
                "sessionId": session, "toolCall": {"toolCallId": "t9", "title": "Run `rm -rf build`", "kind": "execute"},
                "options": [{"optionId": "ok", "name": "Allow", "kind": "allow_once"},
                            {"optionId": "no", "name": "Reject", "kind": "reject_once"}]}})
        elif "bill?" in text:
            # Like Gemini CLI: input includes the cache reads; the total leaves out the thinking.
            chunk(session, "billed")
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn",
                "usage": {"inputTokens": 1000000, "outputTokens": 100000, "cachedReadTokens": 400000,
                          "thoughtTokens": 50000, "totalTokens": 1100000},
                "_meta": {"quota": {"model_usage": [{"model": "gemini-3.5-flash-lite",
                    "token_count": {"input_tokens": 1000000, "output_tokens": 100000}}]}}}})
        elif "whoami?" in text:
            leaked = bool(api_key) and (any(api_key in v for v in os.environ.values()) or any(api_key in a for a in sys.argv))
            first = parts[0].get("text", "")[:20]
            chunk(session, f"auth={auth_calls} key={api_key[-4:] if api_key else 'none'} parts={len(parts)} first={first} leaked={leaked} model={models[session]}")
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
        elif "deleted?" in text:
            chunk(session, f"{session.split(':')[0]} deleted={','.join(deleted)}")
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
        elif "closed?" in text:
            chunk(session, f"{session.split(':')[0]} closed={','.join(closed)}")
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
        elif "heard?" in text:
            chunk(session, " | ".join(p.get("text", "") for p in parts))
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
        elif "mcp?" in text:
            chunk(session, servers[session] or "none")
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
        elif "cwd?" in text:
            chunk(session, f"{session.split(':')[0]} {cwds[session]}")
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
        elif "effort?" in text:
            chunk(session, efforts[session])
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
        elif "model" in text:
            chunk(session, models[session])
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
        elif "usage" in text:
            # Like claude-agent-acp: the session's running cost and the rate limit come in a
            # usage_update, the turn's tokens in the response.
            costs[session] = costs.get(session, 0) + 0.25
            chunk(session, "counted")
            update(session, {"sessionUpdate": "usage_update", "used": 2100, "size": 1000000,
                             "cost": {"amount": costs[session], "currency": "USD"},
                             "_meta": {"_claude/rateLimit": {"status": "allowed", "rateLimitType": "five_hour",
                                                             "utilization": 0.4, "resetsAt": 1765465200}}})
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn", "usage": {
                "inputTokens": 100, "outputTokens": 50, "cachedReadTokens": 2000, "cachedWriteTokens": 0,
                "totalTokens": 2150}}})
        elif "silent" in text:
            cancellable[session] = mid
        elif "slow" in text:
            chunk(session, "working")
            cancellable[session] = mid
        else:
            chunk(session, "Hel"); chunk(session, "lo")
            update(session, {"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Read a.txt", "kind": "read", "status": "in_progress"})
            update(session, {"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed"})
            update(session, {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "secret"}})
            send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
    elif method == "session/cancel":
        session = params["sessionId"]
        if session in cancellable:
            send({"jsonrpc": "2.0", "id": cancellable.pop(session), "result": {"stopReason": "cancelled"}})
    elif mid in waiting and method is None:
        prompt_id, session = waiting.pop(mid)
        outcome = msg["result"]["outcome"]
        chunk(session, "chose " + (outcome.get("optionId") or outcome["outcome"]))
        send({"jsonrpc": "2.0", "id": prompt_id, "result": {"stopReason": "end_turn"}})
