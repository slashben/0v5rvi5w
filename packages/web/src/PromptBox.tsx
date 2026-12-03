import { useEffect, useState } from 'preact/hooks';
import type { CommandList } from '@0v5rvi5w/service/commands';
import type { SessionView } from '@0v5rvi5w/service/store';
import { fetchCommands, interrupt, sendPrompt } from './api';
import { commandOf, suggest, typingCommand } from './slash';
import { useFailure } from './useFailure';

const NO_COMMANDS: CommandList = { commands: [], available: false };

/** `onSent` and `onInterrupt` are called only when the send or the interrupt went through. */
export function PromptBox({ view, onSent, onInterrupt }: { view: SessionView; onSent?: () => void; onInterrupt?: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [known, setKnown] = useState<CommandList>(NO_COMMANDS);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  // The text an unknown command was last refused with; sending the same text again goes through.
  const [unknown, setUnknown] = useState<string | undefined>();
  const { failure, show, clear } = useFailure();
  const controllable = view.control !== 'none';
  // No terminal behind this route: the text reaches the session as a message from another session, so there are
  // no slash commands to offer and no key to interrupt with.
  const message = view.control === 'message';

  // The list takes a few seconds the first time, so it is fetched when the panel opens, not at the first "/".
  useEffect(() => {
    if (!controllable || message) return;
    let live = true;
    setKnown(NO_COMMANDS);
    void fetchCommands(view.key).then(l => { if (live) setKnown(l); });
    return () => { live = false; };
  }, [view.key, controllable, message]);

  if (!controllable && view.controlHint === 'tmux-missing') {
    return (
      <div class="promptbox">
        <div class="dim">
          tmux is not installed, so this session cannot be typed into from here. Install it (<code>{view.controlFix ?? 'sudo apt install tmux'}</code>) and start the session again.
        </div>
      </div>
    );
  }
  if (!controllable) {
    return (
      <div class="promptbox">
        <div class="dim">No remote input for this terminal. Start the session with "0v5rvi5w claude" or in a VS Code terminal.</div>
      </div>
    );
  }

  // Same rule as the service: a prompt's Enter would land in an open dialog, so prompts wait for any block.
  const gated = view.state === 'blocked' || view.asks.length > 0;
  // Same rule as the service: after a panel answer the session stays blocked while the tool runs.
  const canInterrupt = view.state === 'working' || (view.state === 'blocked' && !view.awaitingAnswer);

  const typed = typingCommand(text);
  const options = typed === undefined || dismissed || gated || message ? [] : suggest(known.commands, typed);
  const exact = typed !== undefined && known.commands.some(c => c.name === typed);
  const picked = options[Math.min(pick, options.length - 1)];

  const edit = (t: string) => { setText(t); setPick(0); setDismissed(false); setUnknown(undefined); };
  const accept = (name: string) => edit(`/${name} `);

  const submit = async () => {
    if (gated || busy || !text.trim()) return;
    // The terminal runs its top suggestion for a name it does not know, which may be a different command.
    const name = commandOf(text);
    if (!message && name !== undefined && known.available && !known.commands.some(c => c.name === name) && unknown !== text) {
      setUnknown(text);
      return;
    }
    setBusy(true);
    clear();
    setUnknown(undefined);
    const r = await sendPrompt(view.key, text);
    setBusy(false);
    // Text typed but not submitted is already in the terminal: keeping it here would paste a duplicate on retry.
    if (r.ok || r.reason?.startsWith('session started waiting')) setText('');
    if (r.ok) onSent?.();
    else show(r.reason ?? 'send failed');
  };
  const stop = async () => {
    clear();
    const r = await interrupt(view.key);
    if (r.ok) onInterrupt?.();
    else show(r.reason ?? 'interrupt failed');
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (picked) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = options.length;
        setPick((Math.min(pick, n - 1) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed(true); return; }
      // A complete command name is sent as it is; anything shorter is completed first.
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !exact)) { e.preventDefault(); accept(picked.name); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(); }
  };

  return (
    <div class="promptbox">
      {picked && (
        <ul class="slash-menu" role="listbox" aria-label="Commands">
          {options.map(c => (
            <li
              key={c.name} role="option" aria-selected={c === picked} class={c === picked ? 'picked' : undefined}
              // mousedown, not click: the textarea must keep focus
              onMouseDown={e => { e.preventDefault(); accept(c.name); }}
            >
              <span class="slash-name">{`/${c.name}`}</span>
              {c.argumentHint && <span class="slash-hint">{c.argumentHint}</span>}
              <span class="slash-desc">{c.description}</span>
            </li>
          ))}
        </ul>
      )}
      {message && (
        <div class="message-head">
          <div class="message-title">Message to session</div>
          <div class="dim">Arrives as a message from another session, not as a typed prompt. Slash commands do not work.</div>
          {view.controlHint === 'tmux-missing' && (
            <div class="dim">
              For a full prompt box, install tmux (<code>{view.controlFix ?? 'sudo apt install tmux'}</code>) and start the session again.
            </div>
          )}
          {view.controlHint === 'use-wrapper' && (
            <div class="dim">For a full prompt box, start the session with "0v5rvi5w claude" or in a VS Code terminal.</div>
          )}
        </div>
      )}
      <div class="prompt-row">
        <textarea
          rows={2}
          placeholder={message ? 'type a message…' : 'type a prompt, or / for commands…'}
          value={text}
          disabled={gated}
          onInput={e => edit((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={onKeyDown}
        />
        <button class="primary" disabled={gated || busy} onClick={() => void submit()}>Send</button>
        {!message && (
          <button class="deny" aria-label="Interrupt" title="Interrupt" disabled={!canInterrupt} onClick={() => void stop()}>■</button>
        )}
      </div>
      {gated && <div class="dim">Answer the request above first.</div>}
      {unknown !== undefined && unknown === text && (
        <div class="failure">{`/${commandOf(text)} is not in this session's command list. Send again to send it anyway.`}</div>
      )}
      {failure && <div class="failure">{failure}</div>}
      <div class="dim prompt-foot">{`control: ${view.control}`}</div>
    </div>
  );
}
