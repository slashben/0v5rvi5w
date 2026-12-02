# Payloads captured for the background-tasks plan (2026-12-02)

Captured from `~/.local/state/0v5rvi5w/events.jsonl` and the session transcript, Claude Code 2.1.333.

## Stopping a background command

`PostToolUse`, no `agent_id`:

```json
{"tool_name":"TaskStop","tool_input":{"task_id":"bcy0270h4"},
 "tool_response":{"message":"Successfully stopped task: bcy0270h4 (sleep 300)","task_id":"bcy0270h4","task_type":"local_bash","command":"sleep 300"}}
```

- The stopped task sends **no notification**: no `queue-operation` line and no `UserPromptSubmit` for its id.
- So the `TaskStop` call is the only end signal for a stopped command. A command killed any other way (from the
  terminal's task list, or by the system) leaves its badge until the session ends, as the spec accepts.

## A monitor that times out

Launch response: `{"taskId":"brzw7if7s","timeoutMs":5000,"persistent":false}`.

At expiry one notification arrives, as a `UserPromptSubmit` prompt and as a transcript `queue-operation`, with
**no `<status>`**:

```
<task-notification>
<task-id>brzw7if7s</task-id>
<summary>Monitor event: "payload capture: silent monitor that times out"</summary>
<event>[Monitor expired after 5s with no events delivered. Re-arm it if you still need the watch — …]</event>
</task-notification>
```

- It looks like any other monitor event, so it is not used as an end. The `expiresAt` guard (launch time plus
  `timeoutMs`, plus a minute) removes the monitor.

## Workflows

Not captured (needs the user to opt into a workflow). Workflows are not tracked.
