import { execFile } from 'node:child_process';

export interface Win { id: number; wmClass: string; title: string }
export interface WindowRaiser { list(): Promise<Win[]>; activate(id: number): Promise<void> }
export type Exec = (cmd: string, args: string[]) => Promise<string>;

const EXEC_TIMEOUT_MS = 2000;
const CALL = ['--user', 'call', 'org.gnome.Shell', '/org/gnome/Shell/Extensions/Windows', 'org.gnome.Shell.Extensions.Windows'];

const realExec: Exec = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: EXEC_TIMEOUT_MS }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
});

/** Raises windows through the GNOME Shell extension "Window Calls" over D-Bus. */
export class WindowCallsRaiser implements WindowRaiser {
  constructor(private readonly exec: Exec = realExec) {}

  async list(): Promise<Win[]> {
    const out = await this.exec('busctl', ['--user', '--json=short', ...CALL.slice(1), 'List']);
    const arr = JSON.parse(JSON.parse(out).data[0]);
    if (!Array.isArray(arr)) throw new Error('unexpected List output');
    return arr.map((w: any) => ({ id: Number(w.id), wmClass: String(w.wm_class ?? ''), title: String(w.title ?? '') }));
  }

  async activate(id: number): Promise<void> {
    await this.exec('busctl', [...CALL, 'Activate', 'u', String(id)]);
  }
}

function pick(found: Win[]): Win | 'none' | 'ambiguous' {
  return found.length === 0 ? 'none' : found.length > 1 ? 'ambiguous' : found[0];
}

export function matchVsCode(wins: Win[], workspaceName: string): Win | 'none' | 'ambiguous' {
  const bare = `${workspaceName} - Visual Studio Code`;
  return pick(wins.filter(w => /vscode|^code/i.test(w.wmClass) && (w.title === bare || w.title.endsWith(` - ${bare}`))));
}

export function matchTerminal(wins: Win[], folder: string): Win | 'none' | 'ambiguous' {
  return pick(wins.filter(w => /terminal/i.test(w.wmClass) && w.title.includes(folder)));
}
