import { useState } from 'preact/hooks';
import type { Answer, AskQuestion, AskView } from '@0v5rvi5w/core';
import { answerAsk } from './api';
import { useFailure } from './useFailure';

/** The answer text for one question: free text wins over the toggled options. */
function answerOf(selected: string[] | undefined, other: string | undefined): string {
  const t = (other ?? '').trim();
  return t || (selected ?? []).join(', ');
}

function QuestionBlock({ q, selected, other, busy, onPick, onOther }: {
  q: AskQuestion; selected: string[]; other: string; busy: boolean;
  onPick: (label: string) => void; onOther: (t: string) => void;
}) {
  const typed = other.trim() !== '';
  return (
    <div class="ask-question">
      {q.header && <div class="ask-header">{q.header}</div>}
      <div class="ask-qtext">{q.question}</div>
      {q.options.map(o => (
        <button
          key={o.label}
          class={`ask-option${!typed && selected.includes(o.label) ? ' active' : ''}`}
          aria-pressed={!typed && selected.includes(o.label)}
          disabled={busy}
          onClick={() => onPick(o.label)}
        >
          <span class="ask-label">{o.label}</span>
          {o.description && <span class="ask-desc">{o.description}</span>}
        </button>
      ))}
      <input
        class="ask-other"
        type="text"
        placeholder="Other…"
        value={other}
        disabled={busy}
        onInput={e => onOther((e.currentTarget as HTMLInputElement).value)}
      />
    </div>
  );
}

export function AskCard({ sessionKey, ask }: { sessionKey: string; ask: AskView }) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [denying, setDenying] = useState(false);
  const [message, setMessage] = useState('');
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [others, setOthers] = useState<Record<string, string>>({});
  const { failure, show, clear } = useFailure();
  const tag = ask.agentId ? <span class="ask-tag">subagent</span> : null;

  const send = async (a: Omit<Answer, 'askId'>) => {
    setBusy(true);
    clear();
    const r = await answerAsk(sessionKey, { askId: ask.id, ...a });
    setBusy(false);
    if (!r.ok) show(r.reason ?? 'answer failed');
  };

  if (ask.kind === 'permission') {
    return (
      <div class="ask-card">
        <div class="ask-title">{`Permission: ${ask.tool}`}{tag}</div>
        <div class="ask-summary">{ask.summary}</div>
        <button class="toolline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾ input' : '▸ input'}</button>
        {open && <div class="tooldetail"><pre>{JSON.stringify(ask.input, null, 2)}</pre></div>}
        <div class="ask-actions">
          <button class="primary" disabled={busy} onClick={() => void send({ behavior: 'allow' })}>Allow</button>
          {ask.suggestions.map(s => (
            <button key={s.index} disabled={busy} onClick={() => void send({ behavior: 'allow', suggestion: s.index })}>{s.label}</button>
          ))}
          <button class="deny" disabled={busy} onClick={() => setDenying(true)}>Deny</button>
        </div>
        {denying && (
          <div class="ask-deny">
            <input
              type="text"
              placeholder="Message (optional)"
              value={message}
              disabled={busy}
              onInput={e => setMessage((e.currentTarget as HTMLInputElement).value)}
            />
            <button class="deny" disabled={busy} onClick={() => void send(message ? { behavior: 'deny', message } : { behavior: 'deny' })}>Confirm deny</button>
          </div>
        )}
        {failure && <div class="failure">{failure}</div>}
      </div>
    );
  }

  const questions = ask.questions ?? [];
  const answers = (sel: Record<string, string[]>, oth: Record<string, string>) =>
    Object.fromEntries(questions.map(q => [q.question, answerOf(sel[q.question], oth[q.question])]));
  const complete = questions.length > 0 && questions.every(q => answerOf(picked[q.question], others[q.question]) !== '');
  const autoSubmit = questions.length === 1 && !questions[0]!.multiSelect;

  const pick = (q: AskQuestion, label: string) => {
    const cur = picked[q.question] ?? [];
    const next = q.multiSelect ? (cur.includes(label) ? cur.filter(l => l !== label) : [...cur, label]) : [label];
    const sel = { ...picked, [q.question]: next };
    setPicked(sel);
    if (autoSubmit && !(others[q.question] ?? '').trim()) void send({ behavior: 'allow', answers: answers(sel, others) });
  };

  return (
    <div class="ask-card">
      <div class="ask-title">Question{tag}</div>
      {questions.map(q => (
        <QuestionBlock
          key={q.question}
          q={q}
          selected={picked[q.question] ?? []}
          other={others[q.question] ?? ''}
          busy={busy}
          onPick={l => pick(q, l)}
          onOther={t => setOthers({ ...others, [q.question]: t })}
        />
      ))}
      <div class="ask-actions">
        <button class="primary" disabled={busy || !complete} onClick={() => void send({ behavior: 'allow', answers: answers(picked, others) })}>Submit</button>
        <button class="deny" disabled={busy} onClick={() => void send({ behavior: 'deny' })}>Dismiss</button>
      </div>
      {failure && <div class="failure">{failure}</div>}
    </div>
  );
}
