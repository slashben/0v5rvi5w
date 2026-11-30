const MAX = 80;

const clip = (raw: string) => {
  const s = raw.replace(/\s+/g, ' ').trim();
  return s.length > MAX ? s.slice(0, MAX - 1) + '…' : s;
};
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

function host(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

export function describeTool(name: string, rawInput: Record<string, unknown> = {}): string {
  const input: Record<string, unknown> =
    rawInput && typeof rawInput === 'object' ? rawInput : {};
  switch (name) {
    case 'Bash':
      return clip(str(input.description) || str(input.command) || name);
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return clip(`Editing ${base(str(input.file_path) || str(input.notebook_path))}`);
    case 'Read':
      return clip(`Reading ${base(str(input.file_path))}`);
    case 'Grep':
    case 'Glob':
      return clip(`Searching ${str(input.pattern)}`);
    case 'Agent':
    case 'Task':
      return clip(`Agent: ${str(input.description)}`);
    case 'WebFetch':
      return clip(`Fetching ${host(str(input.url))}`);
    case 'WebSearch':
      return clip(`Searching web: ${str(input.query)}`);
  }
  const m = /^mcp__([^_].*?)__(.+)$/.exec(name);
  return clip(m ? `${m[1]}: ${m[2]}` : name);
}
