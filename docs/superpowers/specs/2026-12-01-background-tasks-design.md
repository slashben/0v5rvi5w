# Show when a session is waiting on background work (issue #13)

## Why

A session can launch background work (a background agent, a workflow, a background command, a monitor) and end its
turn. The box then moves to Waiting (finished) or Idle, although the session will wake up by itself when the work
ends. On the board it looks like a session that is done and needs you, which is wrong.

## Goals

- A session whose turn ended while background **agents or workflows** it launched are still running stays in the
  Working column, styled differently from a running turn, with "Waiting on N background agents" as its line.
- Every box with running background tasks of any kind shows a badge with their count (`⧗ 2`) and a tooltip that
  lists them.
- The side panel lists the running tasks, with each agent's latest activity.
- The badge and the hold clear when the tasks end, and never stick for good after a missed end.

## Non-goals

- Background **commands and monitors** do not hold the session in Working: a dev server never finishes, and the
  session would never show as finished. They only count in the badge. (Decided with the user.)
- Tasks launched before a service restart are not shown: the list is in memory and starts empty.
- Sessions without hooks ("limited") get no badge.
- Tasks launched by a subagent (a hook event that carries `agent_id`) are not tracked: their notifications go to
  that subagent, not the main transcript, and the parent task already covers them.
- An agent resumed with a message after it finished is not tracked again.
- No controls (stop a task) and no task output in the panel.

## Anti-goals

- A session stuck in Working forever because an end was missed.
- A session shown as finished and needing you while its agents are still working (today's bug).
- A badge on a session that has no background work.

## Approaches

- **A. Hooks for starts, hooks and transcript for ends (chosen).** The reducer keeps a task list per session. A
  task is added from the launch call's `PostToolUse` response, which is instant and already registered. It is
  removed by a task notification, read from the `UserPromptSubmit` hook or from the transcript, whichever comes
  first. Two end sources to keep consistent, and the list is lost on a service restart.
- **B. Hooks only.** Same without the transcript, plus `SubagentStop`. Simplest, but if a task that finishes
  mid-turn does not fire the prompt hook the badge sticks until a timeout. Unverified, so rejected.
- **C. Transcript only.** Starts and ends both from the transcript. Survives restarts and covers limited sessions,
  but the service reads only the transcript's tail, a long task's launch can fall outside it, and it reacts later
  than hooks. Rejected.

## What the logs show (verified on real payloads)

Hook events are logged in `~/.local/state/0v5rvi5w/events.jsonl` as `{at, event}`.

Starts, all `PostToolUse` with no `agent_id`:

| Tool | Marker in `tool_response` | Id | Label |
|------|---------------------------|----|-------|
| `Bash` | `backgroundTaskId` | `backgroundTaskId` | `tool_input.description`, else `tool_input.command` |
| `Agent` | `isAsync: true` (`status: "async_launched"`) | `agentId` | `tool_input.description`; type from `tool_input.subagent_type`; the response also has `outputFile` |
| `Monitor` | `taskId` | `taskId` | `tool_input.description`; `timeoutMs` and `persistent` are in the response |

`tool_input.run_in_background` is not reliable: background agents show `isAsync: true` with the input field absent.
Use the response.

Ends:

- A task notification is this text, with the task's id and a status (`completed` or `failed` seen):
  `<task-notification>\n<task-id>ID</task-id>\n…<status>completed</status>\n<summary>…</summary>…`
- It arrives as a `UserPromptSubmit` hook whose `prompt` is that text for background commands. For agents the
  log shows only the hand-back as a hook; the notification with the status appears in the transcript alone, about
  30 ms later. So for agents the transcript is in practice the only end source.
- The transcript records each one as a line `{"type":"queue-operation","operation":"enqueue","content":"<that
  text>"}` (and a later `"remove"` line with the same content).
- A **monitor event** uses the same wrapper with `<task-id>` and an `<event>` but **no `<status>`**. It is not an
  end.
- A subagent hand-back (`UserPromptSubmit` with `<agent-message from="ID">`) is not an end either; the
  notification follows it.

Not yet seen in the logs, the builder must capture a real payload before relying on it: the `Workflow` launch
response, the `TaskStop` call's input, and whether a monitor that times out sends a notification with a status.

## Design

### Core (`packages/core`)

`Tracked` gains `background?: BgTask[]`:

```ts
interface BgTask {
  id: string; kind: 'agent' | 'workflow' | 'command' | 'monitor';
  label: string; agentType?: string; startedAt: number;
  /** Agents: latest tool activity and when the last sign of life arrived (a hook event or an output-file write). */
  activity?: string; lastEventAt?: number;
  /** Agents: the launch response's `outputFile`, the agent's own transcript; it grows while the agent works. */
  outputFile?: string;
  /** Monitors with a timeout: when it runs out. */
  expiresAt?: number;
}
```

The `State` type does not change. "Held in Working" is derived, not a state:

```ts
/** Turn over (done-unseen or idle) while an agent or workflow it launched still runs. */
export const heldByBackground = (s: Tracked): boolean
```

Reducer rules:

- **Add** on `PostToolUse` per the table above, only when the event has no `agent_id`. An id already in the list is
  not added twice.
- **Agent activity:** `PreToolUse`/`PostToolUse` with an `agent_id` equal to a tracked task's id updates that
  task's `lastEventAt`, and `PreToolUse` sets its `activity`. The existing rule stays: such events never move a
  waiting or idle session to working.
- **Remove by hook:** `UserPromptSubmit` whose prompt holds a task notification with a status removes that id. The
  event still starts a turn as today.
- **Remove by transcript:** a new event `{ t: 'bg-ended'; at: number; ids: string[] }` removes those ids. Unknown
  ids are ignored, so both end sources can report the same task.
- **Remove on `TaskStop`** for the task id in its input.
- **Stale guard, on `tick`:** drop an agent with no sign of life for `BG_AGENT_STALE_MS` = 30 minutes (measured
  from `lastEventAt`, else `startedAt`); drop a monitor past `expiresAt` plus a minute. Commands and persistent
  monitors have no timeout.
  - Signs of life: a hook event with the agent's id, and a change of its `outputFile`'s modification time. The
    store checks the file and feeds the reducer (the reducer stays pure); this covers an agent inside one long
    tool call or waiting on its own sub-agent.
  - The guard does not run for an agent while the session is blocked on that agent's request (`blocked.agentId`):
    it is silent because it waits for you.
  - When the guard misfires, the session shows as finished too early. That is the accepted side: a session stuck
    in Working forever is worse, because nothing would ever correct it.
- **Workflows:** no launch payload has been seen, so nothing is known about a liveness signal. A workflow holds the
  session only if the builder captures a real launch and finds a sign of life for it (an output file, or events
  that carry its id). Otherwise workflows count in the badge only, and the README says so.
- Session end needs nothing: the store deletes the record.

A pure helper parses the notification text into `{ id, status? }`; both end sources use it.

### Service (`packages/service`)

- **Transcript ends.** While a session has tracked tasks, the store reads the lines appended to its transcript
  since the last read (a byte offset per session, starting at the file size when the first task is added), picks
  `queue-operation` `enqueue` lines whose content is a task notification with a status, and feeds `bg-ended`. This
  is separate from the panel's tail read, which only keeps the last conversation items. It runs on the store's
  existing poll; how it hooks in is the builder's call.
- **View.** `SessionView` gains:
  - `background: { id, kind, label, agentType?, startedAt, activity? }[]` (empty when none),
  - `held: boolean` (from `heldByBackground`).

  When `held`: `column` is `working`; `line` is "Waiting on 1 background agent" / "Waiting on N background agents"
  counting agents and workflows only (say "tasks" in place of "agents" when a workflow is among them); `since` is
  when the turn ended. `state` stays what the reducer says (`done-unseen` or `idle`).
- `columnOf` is used in other places; every place that sorts a session into a column must agree with the view.

### Web (`packages/web`)

```
┌───────────────────────────────┐   ┌───────────────────────────────┐
│ simple-developer    ⧗ 2    ↗  │   │ api-server          ⧗ 1    ↗  │
│ 0v5rvi5w                      │   │ backend                       │
│ Waiting on 2 background agents│   │ Done: tests pass              │
└───────────────────────────────┘   └───────────────────────────────┘
  Working column (agents running)     Waiting column (dev server running)
```

- **Box:** a badge `⧗ N` in the top row when `background` is not empty, N counting all kinds. Its tooltip has one
  line per task: "general-purpose: Review working spinner branch", or the command or monitor label. A held box
  gets a class for a quieter look than a running turn (exact styling is the builder's call, within the theme).
- **Panel:** a short list above the prompt box while `background` is not empty: one row per task with its label,
  running time, and for agents the latest activity. It must not push the prompt box off screen: cap its height and
  scroll inside.
- **Spinner (#12):** shows while `held`, with the view's line as label and `since` as start. The interrupt button
  and the prompt box behave as they do for the underlying state: there is no turn to interrupt, and a prompt can
  be sent.

### Behavior in edge cases (decided)

- **Mixed:** one agent and one command: badge 2, line counts 1 agent, session held. When the agent ends and only
  the command is left, the hold ends.
- **Agents end, session wakes:** the notification's `UserPromptSubmit` starts a turn; normal Working.
- **Agents end, no wake** (or the stale guard fires): the hold ends and the session shows by its real state:
  Waiting as finished if you have not opened it since the turn ended, else Idle.
- **Opening a held session** marks it seen exactly as opening a finished session does today.
- **Blocked wins:** a background agent's permission request blocks the session as today, held or not.
- **A turn is running:** the badge shows; the box is otherwise a normal working box.
- **A stopped command or persistent monitor whose end is missed** keeps its badge until the session ends. Accepted
  by the user: it is only a badge and never affects the column. The builder first checks whether a stop sends a
  notification with a status or a usable `TaskStop` call, and uses whichever exists.

## Tests and docs

- Reducer rules in `packages/core/src/state.test.ts`, using payloads shaped like the real ones above.
- Store: the appended-lines read, the view fields and the column.
- Web: badge, tooltip, held style class, panel list, spinner while held.
- A README paragraph next to the working-spinner one.

## Left to the builder

- Naming, file layout, and how the store's incremental read is scheduled.
- Styling of the held box and the panel list.
- Capturing the three unverified payloads; if `TaskStop` cannot be captured, leave that rule out and say so.
