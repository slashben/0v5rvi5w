import type { SlashCommand } from '@0v5rvi5w/service/commands';

export const MAX_SUGGESTIONS = 8;

/** The command name being typed: text that is a single `/word` with nothing after it yet. */
export function typingCommand(text: string): string | undefined {
  return /^\/([\w:.-]*)$/.exec(text)?.[1];
}

/** The command a message would run: a leading `/word` followed by a space or the end. A path like /a/b is not one. */
export function commandOf(text: string): string | undefined {
  return /^\/([\w:.-]+)(?:\s|$)/.exec(text)?.[1];
}

/** Exact match first, then names starting with the typed text, then names containing it; list order within each. */
export function suggest(list: SlashCommand[], typed: string, max = MAX_SUGGESTIONS): SlashCommand[] {
  const t = typed.toLowerCase();
  const rank = (c: SlashCommand): number => {
    const n = c.name.toLowerCase();
    return n === t ? 0 : n.startsWith(t) ? 1 : n.includes(t) ? 2 : 3;
  };
  return list.map((c, i) => ({ c, i, r: rank(c) })).filter(x => x.r < 3)
    .sort((a, b) => a.r - b.r || a.i - b.i).slice(0, max).map(x => x.c);
}
