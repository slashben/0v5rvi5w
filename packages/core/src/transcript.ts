import { describeTool } from './describe.js';

export interface PanelItem {
  kind: 'user' | 'assistant' | 'tool'; id: string; at: number; text?: string;
  tool?: { name: string; summary: string; input: unknown; result?: string };
}
export interface Parsed { items: PanelItem[]; results: { toolUseId: string; text: string }[] }

const RESULT_MAX = 2000;
const INPUT_STRING_MAX = 2000;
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
  if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain === true || o.isMeta === true) return null;
  const at = Date.parse(o.timestamp);
  const uuid = String(o.uuid ?? '');
  const content = o.message?.content;
  const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }]
    : Array.isArray(content) ? content : [];
  const out: Parsed = { items: [], results: [] };
  blocks.forEach((b, i) => {
    if (!b || typeof b !== 'object') return;
    const id = `${uuid}:${i}`;
    if (b.type === 'text' && typeof b.text === 'string') {
      if (o.type === 'user') {
        const text = b.text.replace(REMINDER, '').trim();
        if (text) out.items.push({ kind: 'user', id, at, text });
      } else {
        out.items.push({ kind: 'assistant', id, at, text: b.text });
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
