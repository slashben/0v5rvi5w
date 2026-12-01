import { describeTool } from './describe.js';

export interface PanelItem {
  /**
   * `output` is what a slash or `!` command printed; it is not part of the conversation with the model.
   * `marker` is a divider for an event in the session, such as a compaction.
   * `event` is something the harness told the model, such as a background task finishing; the user did not write it.
   */
  kind: 'user' | 'assistant' | 'tool' | 'output' | 'marker' | 'event'; id: string; at: number; text?: string;
  /** For an `event`: its status (completed, failed, killed…) and the details behind the one-line text. */
  event?: { status?: string; detail: string };
  tool?: { name: string; summary: string; input: unknown; result?: string };
  /** Model ID that wrote an assistant item. */
  model?: string;
}
export interface Parsed { items: PanelItem[]; results: { toolUseId: string; text: string }[] }

const RESULT_MAX = 2000;
const INPUT_STRING_MAX = 2000;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const tag = (text: string, name: string): string | undefined =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1];
/** True when `text` is nothing but the given tags, so tag-like text inside an ordinary message is left alone. */
const onlyTags = (text: string, names: string[]): boolean =>
  text.replace(new RegExp(`<(${names.join('|')})>[\\s\\S]*?</\\1>`, 'g'), '').trim() === '';

/**
 * Claude Code records slash commands, `!` shell lines and what they printed as user messages wrapped in tags.
 * Returns how such a message should be shown, or undefined for an ordinary message.
 */
export function commandEntry(text: string): { kind: 'user' | 'output'; text: string } | undefined {
  if (!text.startsWith('<')) return undefined;
  if (onlyTags(text, ['command-name', 'command-message', 'command-args'])) {
    const name = tag(text, 'command-name')?.trim();
    if (!name) return undefined;
    const args = tag(text, 'command-args')?.trim();
    return { kind: 'user', text: args ? `${name} ${args}` : name };
  }
  if (onlyTags(text, ['bash-input'])) return { kind: 'user', text: `! ${(tag(text, 'bash-input') ?? '').trim()}` };
  if (onlyTags(text, ['local-command-stdout', 'local-command-stderr', 'bash-stdout', 'bash-stderr'])) {
    const parts = ['local-command-stdout', 'local-command-stderr', 'bash-stdout', 'bash-stderr']
      .map(n => (tag(text, n) ?? '').replace(ANSI, '').trim()).filter(Boolean);
    return { kind: 'output', text: parts.join('\n').slice(0, RESULT_MAX) };
  }
  return undefined;
}

const NOTIFICATION = /<task-notification>([\s\S]*?)<\/task-notification>/g;

/** The background-task notifications in a user entry, as event items. */
function notifications(text: string, id: string, at: number): PanelItem[] {
  return [...text.matchAll(NOTIFICATION)].map((m, i) => {
    const body = m[1];
    const status = tag(body, 'status')?.trim() || undefined;
    const summary = tag(body, 'summary')?.trim();
    const detail = ([['task-id', 'Task'], ['tool-use-id', 'Tool use'], ['output-file', 'Output'], ['note', 'Note'], ['result', 'Result']] as const)
      .map(([t, label]) => { const v = tag(body, t)?.trim(); return v ? `${label}: ${v}` : ''; })
      .filter(Boolean).join('\n').slice(0, RESULT_MAX);
    return { kind: 'event' as const, id: i ? `${id}:${i}` : id, at,
      text: summary || `Background task ${status ?? 'finished'}`, event: { ...(status ? { status } : {}), detail } };
  });
}

/** Claude Code wraps pasted text in this tag; the text inside is what the user pasted. */
const PASTE_WRAPPER = /<\/?pasted_content(?: id="[^"]*")?>/g;
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

type Block = { type?: string; text?: string; id?: string; name?: string; input?: unknown;
  tool_use_id?: string; content?: unknown };

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (c && typeof c === 'object' && typeof (c as Block).text === 'string' ? (c as Block).text : '')).join('');
  }
  return '';
}

const clip = (v: unknown): unknown =>
  typeof v === 'string' && v.length > INPUT_STRING_MAX ? v.slice(0, INPUT_STRING_MAX) + '…' : v;

/** Clips long strings in a tool input (top level and one level down) so a big Write does not ship megabytes. */
function clipInput(input: unknown): unknown {
  const shallow = (o: unknown): unknown => {
    if (Array.isArray(o)) return o.map(clip);
    if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, clip(v)]));
    return clip(o);
  };
  if (Array.isArray(input)) return input.map(shallow);
  if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, shallow(v)]));
  return input;
}

export function parseLine(line: string): Parsed | null {
  let o: any;
  try { o = JSON.parse(line); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  if (o.type === 'system' && o.subtype === 'compact_boundary' && o.isSidechain !== true) {
    const text = o.compactMetadata?.trigger === 'auto' ? 'Conversation compacted automatically' : 'Conversation compacted';
    return { items: [{ kind: 'marker', id: String(o.uuid ?? ''), at: Date.parse(o.timestamp), text }], results: [] };
  }
  if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain === true || o.isMeta === true) return null;
  // The compaction summary is context Claude Code wrote for itself; it only shows in the full (ctrl+o) transcript.
  if (o.isCompactSummary === true || o.isVisibleInTranscriptOnly === true) return null;
  const at = Date.parse(o.timestamp);
  const uuid = String(o.uuid ?? '');
  const content = o.message?.content;
  const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }]
    : Array.isArray(content) ? content : [];
  const out: Parsed = { items: [], results: [] };
  // Entries written for API errors carry '<synthetic>', which is not a model.
  const m = o.type === 'assistant' ? o.message?.model : undefined;
  const model = typeof m === 'string' && m && m !== '<synthetic>' ? { model: m } : {};
  blocks.forEach((b, i) => {
    if (!b || typeof b !== 'object') return;
    const id = `${uuid}:${i}`;
    if (b.type === 'text' && typeof b.text === 'string') {
      if (o.type === 'user') {
        const text = b.text.replace(REMINDER, '').replace(PASTE_WRAPPER, '').trim();
        const origin = o.origin?.kind;
        const cmd = commandEntry(text);
        if (origin === 'task-notification' || text.startsWith('<task-notification>')) {
          const evs = notifications(text, id, at);
          out.items.push(...(evs.length ? evs : [{ kind: 'event' as const, id, at, text: 'Background task finished', event: { detail: text.slice(0, RESULT_MAX) } }]));
        } else if (o.promptSource === 'system' && origin !== 'human' && text) {
          // Some other message the harness wrote: one line, the rest behind it.
          out.items.push({ kind: 'event', id, at, text: text.split('\n')[0].slice(0, 200), event: { detail: text.slice(0, RESULT_MAX) } });
        } else if (cmd) { if (cmd.text) out.items.push({ kind: cmd.kind, id, at, text: cmd.text }); }
        else if (text) out.items.push({ kind: 'user', id, at, text });
      } else {
        out.items.push({ kind: 'assistant', id, at, text: b.text, ...model });
      }
    } else if (b.type === 'tool_use' && o.type === 'assistant') {
      const input = b.input;
      const rec = input && typeof input === 'object' ? (input as Record<string, unknown>) : undefined;
      const name = String(b.name ?? '');
      out.items.push({ kind: 'tool', id: String(b.id ?? id), at,
        tool: { name, summary: describeTool(name, rec), input: clipInput(input) } });
    } else if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
      out.results.push({ toolUseId: b.tool_use_id, text: resultText(b.content).slice(0, RESULT_MAX) });
    }
  });
  return out;
}

export function assemble(lines: string[]): PanelItem[] {
  const items: PanelItem[] = [];
  const byTool = new Map<string, PanelItem>();
  const pending = new Map<string, string>();
  for (const line of lines) {
    const p = parseLine(line);
    if (!p) continue;
    for (const it of p.items) {
      items.push(it);
      if (it.kind === 'tool') {
        byTool.set(it.id, it);
        const r = pending.get(it.id);
        if (r !== undefined) it.tool!.result = r;
      }
    }
    for (const r of p.results) {
      const t = byTool.get(r.toolUseId);
      if (t) t.tool!.result = r.text; else pending.set(r.toolUseId, r.text);
    }
  }
  return items;
}

/** Model of the newest assistant item that has one, and that item's time. */
export function lastModel(items: PanelItem[]): { model: string; at: number } | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const { model, at } = items[i];
    if (model) return { model, at };
  }
  return undefined;
}

export function lastToolSummary(items: PanelItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'tool') return items[i].tool!.summary;
  return undefined;
}

export function lastAssistantText(items: PanelItem[]): { text: string; at: number } | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== 'assistant') continue;
    const text = it.text?.split('\n').map((l) => l.trim()).find((l) => l.length > 0);
    if (text) return { text, at: it.at };
  }
  return undefined;
}
