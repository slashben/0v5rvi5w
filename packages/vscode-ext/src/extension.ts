import * as vscode from 'vscode';
import WebSocket from 'ws';
import { buildState, workspacePathOf, latestOnly, parseShow, parseType, reconnectDelay, shownReply, typedReply } from './protocol';

export function activate(context: vscode.ExtensionContext): void {
  let ws: WebSocket | undefined;
  let timer: NodeJS.Timeout | undefined;
  let disposed = false;

  const beginState = latestOnly();
  const sendState = async (): Promise<void> => {
    const sock = ws;
    if (!sock || sock.readyState !== WebSocket.OPEN) return;
    const isLatest = beginState();
    const pids = await Promise.all(vscode.window.terminals.map(t => t.processId));
    const active = await vscode.window.activeTerminal?.processId;
    const path = workspacePathOf(vscode.workspace.workspaceFile, vscode.workspace.workspaceFolders?.map(f => f.uri));
    const msg = buildState(vscode.workspace.name, pids, active, vscode.window.state.focused, path);
    if (isLatest() && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(msg));
  };

  const connect = (): void => {
    const port = vscode.workspace.getConfiguration('0v5rvi5w').get<number>('port', 4777);
    const sock = new WebSocket(`ws://127.0.0.1:${port}/ext`);
    ws = sock;
    sock.on('open', () => { void sendState(); });
    const findTerminal = async (pid: number): Promise<vscode.Terminal | undefined> => {
      for (const t of vscode.window.terminals) if ((await t.processId) === pid) return t;
      return undefined;
    };
    sock.on('message', data => {
      const raw = String(data);
      const show = parseShow(raw);
      if (show) {
        void (async () => {
          const t = await findTerminal(show.pid);
          t?.show(false);
          if (sock.readyState === WebSocket.OPEN) sock.send(shownReply(show.id, t !== undefined));
        })();
        return;
      }
      const typ = parseType(raw);
      if (!typ) return;
      void (async () => {
        const t = await findTerminal(typ.pid);
        t?.sendText(typ.text, false);
        if (sock.readyState === WebSocket.OPEN) sock.send(typedReply(typ.id, t !== undefined));
      })();
    });
    let retried = false;
    const retry = (): void => {
      if (retried) return;
      retried = true;
      const delay = reconnectDelay(disposed);
      if (delay !== undefined) timer = setTimeout(connect, delay);
    };
    sock.on('close', retry);
    sock.on('error', retry);
  };

  context.subscriptions.push(
    vscode.window.onDidOpenTerminal(() => void sendState()),
    vscode.window.onDidCloseTerminal(() => void sendState()),
    vscode.window.onDidChangeActiveTerminal(() => void sendState()),
    vscode.window.onDidChangeWindowState(() => void sendState()),
    { dispose: () => { disposed = true; if (timer) clearTimeout(timer); ws?.terminate(); } },
  );
  connect();
}

export function deactivate(): void {}
