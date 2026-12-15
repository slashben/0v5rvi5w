import { useEffect, useState } from 'preact/hooks';
import type { NemotronState, VoiceEngine, VoiceResult } from '@0v5rvi5w/service/voice';
import { addNemotron, cancelNemotron, refreshVoice, removeNemotron, setVoice, setVoiceEngine, useVoice } from './voiceApi';

const LICENCE = 'https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/';
const mb = (bytes: number): number => Math.round(bytes / 2 ** 20);

function adding(n: Extract<NemotronState, { state: 'adding' }>): string {
  if (n.step === 'unpacking') return 'Unpacking…';
  if (n.step === 'checking') return 'Checking that it loads…';
  const what = n.step === 'model' ? 'model' : 'library';
  return n.step === 'model' && n.total > 0 ? `Downloading the ${what}: ${mb(n.received)} of ${mb(n.total)} MB` : `Downloading the ${what}…`;
}

/** The Voice section of the Settings tab: which engine dictates, and the optional Nemotron engine. */
export function VoiceSettings({ browserEngine }: { browserEngine: boolean }) {
  const view = useVoice();
  const [refusal, setRefusal] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const isAdding = view?.nemotron.state === 'adding';
  // The service does the download; the page only looks.
  useEffect(() => {
    if (!isAdding) return;
    const t = setInterval(() => { void refreshVoice(); }, 1000);
    return () => clearInterval(t);
  }, [isAdding]);

  const run = async (action: () => Promise<VoiceResult>): Promise<void> => {
    if (busy) return;
    setBusy(true); setRefusal(undefined);
    const r = await action();
    setBusy(false);
    if (r.ok) setVoice(r.view); else setRefusal(r.reason);
  };

  const body = () => {
    if (view === undefined) return <p>Loading…</p>;
    if (view === null) return <p>Service unreachable <button onClick={() => void refreshVoice()}>Retry</button></p>;
    const n = view.nemotron;
    const engines: Array<[VoiceEngine, string]> = [['browser', 'Browser (on-device)'], ['nemotron', 'Nemotron']];
    const note = view.engine === 'nemotron' && n.state !== 'installed' ? 'Nemotron is not installed: using the browser engine'
      : view.engine === 'browser' && !browserEngine && n.state === 'installed' ? 'This browser has no on-device voice input: using Nemotron'
        : undefined;
    return (
      <>
        <div class="set-row">
          <span class="set-label" id="set-engine">Engine</span>
          <div class="set-choice" role="radiogroup" aria-labelledby="set-engine">
            {engines.map(([e, label]) => (
              <label key={e}>
                <input type="radio" name="voice-engine" value={e} checked={view.engine === e}
                  disabled={busy || (e === 'nemotron' && n.state === 'unsupported')}
                  // The radio shows the saved engine: it moves when the save is confirmed.
                  onClick={ev => { ev.preventDefault(); if (view.engine !== e) void run(() => setVoiceEngine(e)); }} />
                {label}
              </label>
            ))}
          </div>
          {note && <span class="set-note">{note}</span>}
        </div>
        <div class="set-row">
          <span class="set-label">Nemotron</span>
          <div class="set-voice">
            <div class="set-voice-state">
              {n.state === 'unsupported' && <span>{`not available on this machine (${n.platform})`}</span>}
              {n.state === 'absent' && <><span>not installed</span><button disabled={busy} onClick={() => void run(addNemotron)}>Add Nemotron</button></>}
              {n.state === 'adding' && <><span>{adding(n)}</span><button disabled={busy} onClick={() => void run(cancelNemotron)}>Cancel</button></>}
              {n.state === 'installed' && <><span>{`installed, ${mb(n.bytes)} MB`}</span><button disabled={busy} onClick={() => void run(removeNemotron)}>Remove</button></>}
              {n.state === 'failed' && (
                <>
                  <span class="set-note">{n.installed ? n.reason : `Could not add Nemotron: ${n.reason}`}</span>
                  {n.installed && <button disabled={busy} onClick={() => void run(removeNemotron)}>Remove</button>}
                  <button disabled={busy} onClick={() => void run(addNemotron)}>Retry</button>
                </>
              )}
              {refusal && <span class="failure" role="alert">{refusal}</span>}
            </div>
            {n.state !== 'unsupported' && (
              <>
                <p class="set-hint">English only. Downloads about 480 MB, uses about 700 MB of disk and about 1 GB of memory while you dictate.</p>
                <p class="set-hint">
                  Model licensed by NVIDIA Corporation under the <a href={LICENCE} target="_blank" rel="noreferrer">NVIDIA Open Model License</a>.
                </p>
              </>
            )}
          </div>
        </div>
      </>
    );
  };

  return (
    <section>
      <h2>Voice</h2>
      <p class="set-hint">saved to config.json</p>
      {body()}
    </section>
  );
}
