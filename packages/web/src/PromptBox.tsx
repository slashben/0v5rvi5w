import { useState } from 'preact/hooks';
import type { SessionView } from '@0v5rvi5w/service/store';
import { interrupt, sendPrompt } from './api';
import { useFailure } from './useFailure';

export function PromptBox({ view }: { view: SessionView }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const { failure, show, clear } = useFailure();

  if (view.control === 'none') {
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
  const submit = async () => {
    if (gated || busy || !text.trim()) return;
    setBusy(true);
    clear();
    const r = await sendPrompt(view.key, text);
    setBusy(false);
    // Text typed but not submitted is already in the terminal: keeping it here would paste a duplicate on retry.
    if (r.ok || r.reason?.startsWith('session started waiting')) setText('');
    if (!r.ok) show(r.reason ?? 'send failed');
  };
  const stop = async () => {
    clear();
    const r = await interrupt(view.key);
    if (!r.ok) show(r.reason ?? 'interrupt failed');
  };

  return (
    <div class="promptbox">
      <div class="prompt-row">
        <textarea
          rows={2}
          placeholder="type a prompt…"
          value={text}
          disabled={gated}
          onInput={e => setText((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void submit(); }
          }}
        />
        <button class="primary" disabled={gated || busy} onClick={() => void submit()}>Send</button>
        <button class="deny" aria-label="Interrupt" title="Interrupt" disabled={!canInterrupt} onClick={() => void stop()}>■</button>
      </div>
      {gated && <div class="dim">Answer the request above first.</div>}
      {failure && <div class="failure">{failure}</div>}
      <div class="dim prompt-foot">{`control: ${view.control}`}</div>
    </div>
  );
}
