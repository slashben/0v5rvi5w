import { useEffect, useRef, useState } from 'preact/hooks';
import type { LaunchOptions } from '@0v5rvi5w/service/launch';
import { browseFolder, fetchLaunchOptions, launchSession } from './api';

/** `/home/me/x` shown as `~/x`. */
function short(path: string, home: string): string {
  return path === home ? '~' : home && path.startsWith(home + '/') ? '~' + path.slice(home.length) : path;
}

/** The form that starts a session in a new terminal window. All checks are the service's; this only collects values. */
export function NewSession({ onClose }: { onClose: () => void }) {
  const [options, setOptions] = useState<LaunchOptions | undefined>();
  const [configDir, setConfigDir] = useState('');
  const [cwd, setCwd] = useState('');
  const [model, setModel] = useState('');
  const [name, setName] = useState('');
  const [extraArgs, setExtraArgs] = useState('');
  const [pending, setPending] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  // State updates land after the event: a ref keeps a second click in the same tick from sending twice.
  const busy = useRef(false);
  const first = useRef<HTMLSelectElement>(null);
  // Aborted when the form goes away, so a folder dialog left open (perhaps behind the browser) is closed too.
  const gone = useRef(new AbortController());
  useEffect(() => () => gone.current.abort(), []);

  useEffect(() => {
    let live = true;
    void fetchLaunchOptions().then(o => {
      if (!live) return;
      if (!o) { setFailure('service unreachable'); return; }
      setOptions(o);
      setConfigDir(o.configDirs[0] ?? '');
      setCwd(o.defaultWorkspace ?? '');
      setModel(o.defaultModel);
    });
    first.current?.focus();
    return () => { live = false; };
  }, []);

  const ready = options !== undefined && cwd.trim() !== '' && !pending;

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!ready || busy.current) return;
    busy.current = true;
    setPending(true);
    setFailure(undefined);
    const r = await launchSession({ configDir, cwd: cwd.trim(), model, name, extraArgs });
    busy.current = false;
    setPending(false);
    if (r.ok) onClose(); else setFailure(r.reason ?? 'could not start the session');
  };

  const browse = async () => {
    if (browsing) return;
    setBrowsing(true);
    setFailure(undefined);
    const r = await browseFolder(cwd.trim(), gone.current.signal);
    if (gone.current.signal.aborted) return;
    setBrowsing(false);
    if (r.ok) setCwd(r.path);
    else if ('reason' in r) setFailure(r.reason);
  };

  const text = (set: (v: string) => void) => (e: Event) => set((e.currentTarget as HTMLInputElement).value);

  return (
    <div class="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="ns-title"
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
        <h2 id="ns-title">New session</h2>
        <form onSubmit={submit}>
          <label for="ns-config">Config folder</label>
          <select id="ns-config" ref={first} value={configDir} onChange={text(setConfigDir)}>
            {(options?.configDirs ?? []).map(d => <option key={d} value={d}>{short(d, options!.home)}</option>)}
          </select>

          <label for="ns-cwd">Workspace</label>
          <div class="ns-row">
            <input id="ns-cwd" type="text" list="ns-recent" value={cwd} onInput={text(setCwd)}
              autocomplete="off" spellcheck={false} />
            <button type="button" onClick={browse} disabled={browsing}>Browse…</button>
          </div>
          <datalist id="ns-recent">
            {(options?.recent ?? []).map(p => <option key={p} value={p} />)}
          </datalist>

          <label for="ns-model">Model</label>
          <select id="ns-model" value={model} onChange={text(setModel)}>
            {(options?.models ?? []).map(m => <option key={m} value={m}>{m}</option>)}
            <option value="">Claude Code's default</option>
          </select>

          <label for="ns-name">Name</label>
          <input id="ns-name" type="text" value={name} onInput={text(setName)} placeholder="optional"
            autocomplete="off" spellcheck={false} />

          <label for="ns-extra">Extra arguments</label>
          <input id="ns-extra" type="text" value={extraArgs} onInput={text(setExtraArgs)} placeholder="optional"
            autocomplete="off" spellcheck={false} />

          {failure && <div class="failure" role="alert">{failure}</div>}
          <div class="ns-actions">
            <button type="button" onClick={onClose}>Cancel</button>
            <button type="submit" class="primary" disabled={!ready}>{pending ? 'Starting…' : 'Start'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
