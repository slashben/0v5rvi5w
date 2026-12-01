export type State = 'working' | 'blocked' | 'done-unseen' | 'idle';
export type Column = 'waiting' | 'working' | 'idle';
export interface HookPayload {
  session_id: string; transcript_path?: string; cwd?: string; hook_event_name: string;
  agent_id?: string; tool_name?: string; tool_input?: Record<string, unknown>;
  notification_type?: string; message?: string; last_assistant_message?: string;
  is_interrupt?: boolean; prompt?: string; reason?: string;
  permission_suggestions?: unknown[];
  /** Model ID; sent on some SessionStart events only. */
  model?: string;
}
export interface Blocked {
  kind: 'permission' | 'question'; text: string; tool?: string;
  /** Stable serialization of the blocked call's tool_input (see inputKey). */
  inputKey?: string; agentId?: string;
}
export interface Tracked {
  state: State; stateSince: number; hooked: boolean;
  blocked?: Blocked; activity?: string;
  turnStartedAt?: number; lastTurnEndedAt?: number; lastMessage?: string; seenAt?: number;
  registry?: { status: string; since: number; waitingFor?: string };
  /** Raw model ID of the main session, from the latest source that had one. */
  model?: string;
  /** When `model` was observed: the hook's time, or the time of the transcript entry it came from. */
  modelAt?: number;
}
export type Ev =
  | { t: 'hook'; at: number; p: HookPayload }
  | { t: 'registry'; at: number; status: string; since: number; waitingFor?: string }
  | { t: 'seen'; at: number }
  /** `at` is when the model was observed (the transcript entry's time), not when it was read. */
  | { t: 'model'; at: number; model: string }
  | { t: 'tick'; at: number };
export const columnOf = (s: State): Column =>
  s === 'blocked' || s === 'done-unseen' ? 'waiting' : s === 'working' ? 'working' : 'idle';
