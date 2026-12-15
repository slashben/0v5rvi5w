import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { CommandList } from '@0v5rvi5w/service/commands';
import type { SessionView } from '@0v5rvi5w/service/store';
import { fetchCommands, interrupt, sendPrompt } from './api';
import { HOLD_MS, NO_VOICE, splice } from './dictation';
import { commandOf, suggest, typingCommand } from './slash';
import { useDictation } from './useDictation';
import { useFailure } from './useFailure';

const NO_COMMANDS: CommandList = { commands: [], available: false };

/** Where dictated text goes: the text and selection as they were when listening started. */
interface Spot { base: string; start: number; end: number; caret: number }

function MicIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
      <rect x="5.5" y="1.5" width="5" height="8" rx="2.5" />
      <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" />
    </svg>
  );
}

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
  const area = useRef<HTMLTextAreaElement>(null);
  const spot = useRef<Spot | undefined>();
  const controllable = view.control !== 'none';
  // No terminal behind this route: the text reaches the session as a message from another session, so there are
  // no slash commands to offer and no key to interrupt with.
  const message = view.control === 'message';

  // Same rule as the service: a prompt's Enter would land in an open dialog, so prompts wait for any block.
  const gated = view.state === 'blocked' || view.asks.length > 0;

  const edit = (t: string) => { setText(t); setPick(0); setDismissed(false); setUnknown(undefined); };

  const voice = useDictation({
    onText: spoken => {
      const s = spot.current;
      if (!s) return;
      const out = splice(s.base, s.start, s.end, spoken);
      const after = s.base.slice(s.end);
      s.caret = spoken ? out.length - after.length - (after && !/^\s/.test(after) ? 1 : 0) : s.start;
      edit(out);
    },
    onFailure: reason => show(reason),
  });
  // Finishing: the microphone is off and the last words are still being written. The box stays the dictation's.
  const finishing = voice.state === 'finishing';
  const listening = voice.state === 'downloading' || voice.state === 'listening' || finishing;
  /** Starts dictation at the selection, or at `at` when the caller has just changed the text itself. */
  const dictate = (at?: { base: string; caret: number }) => {
    const el = area.current;
    if (gated || voice.state !== 'ready') return;
    const start = at?.caret ?? el?.selectionStart ?? text.length;
    spot.current = { base: at?.base ?? text, start, end: at?.caret ?? el?.selectionEnd ?? start, caret: start };
    clear();
    voice.start();
  };
  // Space held in the box: `timer` runs until the hold counts, `talking` is set once the hold started dictation.
  const [arming, setArming] = useState(false);
  const hold = useRef<{ timer?: ReturnType<typeof setTimeout>; talking: boolean }>({ talking: false });
  // The hold's timer fires in a later render, so it reaches these through a ref.
  const live = useRef({ dictate, edit, ready: false });
  live.current = { dictate, edit, ready: voice.state === 'ready' && !gated };
  const endHold = () => {
    const h = hold.current;
    if (h.timer !== undefined) { clearTimeout(h.timer); h.timer = undefined; setArming(false); }
    if (h.talking) { h.talking = false; voice.stop(); }
  };
  const beginHold = () => {
    const h = hold.current;
    setArming(true);
    h.timer = setTimeout(() => {
      h.timer = undefined;
      setArming(false);
      const el = area.current;
      // Dictation that started another way during the hold (the button) keeps the space and is not this hold's.
      if (!el || !live.current.ready) return;
      // The space this hold typed is taken back; it was a trigger, not text.
      let base = el.value;
      let caret = el.selectionStart;
      if (caret > 0 && el.selectionEnd === caret && base[caret - 1] === ' ') {
        base = base.slice(0, caret - 1) + base.slice(caret);
        caret -= 1;
        live.current.edit(base);
      }
      h.talking = true;
      live.current.dictate({ base, caret });
    }, HOLD_MS);
  };
  useEffect(() => () => clearTimeout(hold.current.timer), []);
  /** Ends dictation at once, dropping words not yet delivered: the text is about to change another way. */
  const quitVoice = () => {
    const h = hold.current;
    if (h.timer !== undefined) { clearTimeout(h.timer); h.timer = undefined; setArming(false); }
    // A box that turns disabled gets no keyup, so the hold is forgotten here.
    h.talking = false;
    spot.current = undefined;
    voice.cancel();
  };

  // A request that arrives, or another session in the panel, ends dictation: the box is no longer this prompt's.
  useEffect(() => { if (gated) quitVoice(); }, [gated]);
  useEffect(() => () => quitVoice(), [view.key]);
  // A read-only box does not scroll by itself, so it follows the dictated text as it grows. The place is
  // estimated from the caret's share of the text; the browser keeps it inside the box's range.
  useLayoutEffect(() => {
    const el = area.current;
    const s = spot.current;
    if (!listening || !el || !s || !text) return;
    el.scrollTop = Math.max(0, el.scrollHeight * (s.caret / text.length) - el.clientHeight / 2);
  }, [text, listening]);
  // When listening ends the caret goes to the end of what was said, where typing continues.
  useEffect(() => {
    const s = spot.current;
    if (listening || !s) return;
    spot.current = undefined;
    area.current?.setSelectionRange(s.caret, s.caret);
  }, [listening]);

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

  // Same rule as the service: after a panel answer the session stays blocked while the tool runs.
  const canInterrupt = view.state === 'working' || (view.state === 'blocked' && !view.awaitingAnswer);

  const typed = typingCommand(text);
  const options = typed === undefined || dismissed || gated || message ? [] : suggest(known.commands, typed);
  const exact = typed !== undefined && known.commands.some(c => c.name === typed);
  const picked = options[Math.min(pick, options.length - 1)];

  const accept = (name: string) => { quitVoice(); edit(`/${name} `); };

  const submit = async () => {
    if (gated || busy || !text.trim()) return;
    // Words that arrive after the send would put the sent text back in the box.
    quitVoice();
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
    const h = hold.current;
    // Escape ends dictation at once and keeps what has been written so far.
    if (e.key === 'Escape' && listening) { e.preventDefault(); endHold(); voice.cancel(); return; }
    if (e.key === ' ') {
      // Key repeat while Space is held would fill the box with spaces.
      if (h.timer !== undefined || h.talking) { e.preventDefault(); return; }
      // The first Space is typed as usual: most of them are just spaces.
      if (!e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && voice.state === 'ready' && !gated) beginHold();
    } else if (h.timer !== undefined) {
      endHold();
    }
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
          ref={area}
          rows={2}
          readOnly={listening}
          placeholder={message ? 'type a message…' : 'type a prompt, or / for commands…'}
          value={text}
          disabled={gated}
          onInput={e => edit((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={onKeyDown}
          onKeyUp={e => { if (e.key === ' ') endHold(); }}
          onBlur={endHold}
        />
        <button
          class={`mic${listening ? ' listening' : arming ? ' arming' : ''}`}
          aria-label="Dictate" aria-pressed={listening}
          title={voice.state === 'unsupported' ? NO_VOICE
            : `Dictate (or hold Space)${voice.fallback ? (voice.engine === 'nemotron' ? ' — using Nemotron' : ' — using the browser engine') : ''}`}
          disabled={gated || voice.state === 'unsupported'}
          // mousedown, not click: the textarea must keep focus and its selection
          onMouseDown={e => e.preventDefault()}
          onClick={() => (finishing ? voice.cancel() : listening ? voice.stop() : dictate())}
        >
          <MicIcon />
        </button>
        <button class="primary" disabled={gated || busy} onClick={() => void submit()}>Send</button>
        {!message && (
          <button class="deny" aria-label="Interrupt" title="Interrupt" disabled={!canInterrupt} onClick={() => void stop()}>■</button>
        )}
      </div>
      {voice.state === 'downloading' && <div class="dim">Downloading the speech pack…</div>}
      {finishing && <div class="dim">Finishing…</div>}
      {gated && <div class="dim">Answer the request above first.</div>}
      {unknown !== undefined && unknown === text && (
        <div class="failure">{`/${commandOf(text)} is not in this session's command list. Send again to send it anyway.`}</div>
      )}
      {failure && <div class="failure">{failure}</div>}
      <div class="dim prompt-foot">{`control: ${view.control}`}</div>
    </div>
  );
}
