import { useEffect, useState } from 'preact/hooks';
import type { SaveResult, SettingsView } from '@0v5rvi5w/service/settings';
import { fetchSettings, saveSettings } from './api';
import { browserRecognizer } from './dictation';
import { THEMES, type Theme } from './theme';
import { VoiceSettings } from './VoiceSettings';

interface Props { theme: Theme; onTheme: (t: Theme) => void; group: boolean; onGroup: (on: boolean) => void }
/** What is in the fields. The port stays text until it is sent. */
interface Form { defaultWorkspace: string; configDirs: string[]; port: string }
type Refusal = Extract<SaveResult, { ok: false }>;

const formOf = (v: SettingsView): Form => ({ ...v.values, configDirs: [...v.values.configDirs], port: String(v.values.port) });
const same = (a: Form, b: Form): boolean =>
  a.defaultWorkspace === b.defaultWorkspace && a.port === b.port
  && a.configDirs.length === b.configDirs.length && a.configDirs.every((d, i) => d === b.configDirs[i]);

/** The Settings tab: what this browser remembers, and the service's config file. */
export function Settings({ theme, onTheme, group, onGroup }: Props) {
  // undefined: not here yet; null: the service could not be asked.
  const [view, setView] = useState<SettingsView | null | undefined>();
  const [form, setForm] = useState<Form | undefined>();
  const [refusal, setRefusal] = useState<Refusal | undefined>();
  const [saving, setSaving] = useState(false);

  const take = (v: SettingsView): void => { setView(v); setForm(formOf(v)); setRefusal(undefined); };
  const load = (): void => {
    setView(undefined);
    void fetchSettings().then(v => { if (v) take(v); else setView(null); });
  };
  useEffect(load, []);

  const edit = (next: Form): void => { setForm(next); setRefusal(undefined); };
  const save = async (e: Event): Promise<void> => {
    e.preventDefault();
    if (!form || saving) return;
    setSaving(true);
    const r = await saveSettings({
      defaultWorkspace: form.defaultWorkspace, configDirs: form.configDirs,
      port: /^\d+$/.test(form.port.trim()) ? Number(form.port) : NaN,
    });
    setSaving(false);
    if (r.ok) take(r.view); else setRefusal(r);
  };

  const alertFor = (on: boolean) => on && refusal && <span class="failure" role="alert">{refusal.reason}</span>;
  // A refusal that names a folder goes on that folder's row; one that names none goes under the list.
  const refusedRow = refusal?.field === 'configDirs' && refusal.dir !== undefined && form ? form.configDirs.indexOf(refusal.dir) : -1;
  const notes = view?.notes ?? [];

  return (
    <div class="settings">
      <section>
        <h2>Appearance</h2>
        <p class="set-hint">kept in this browser</p>
        <div class="set-row">
          <span class="set-label" id="set-theme">Theme</span>
          <div class="set-choice" role="radiogroup" aria-labelledby="set-theme">
            {THEMES.map(t => (
              <label key={t}>
                <input type="radio" name="theme" value={t} checked={t === theme} onChange={() => onTheme(t)} />
                {t}
              </label>
            ))}
          </div>
        </div>
        <div class="set-row">
          <span class="set-label" id="set-group">Group by workspace</span>
          <button role="switch" aria-checked={group} aria-labelledby="set-group" onClick={() => onGroup(!group)}>{group ? 'on' : 'off'}</button>
        </div>
      </section>
      <section>
        <h2>Service</h2>
        <p class="set-hint">saved to config.json</p>
        {view === undefined && <p>Loading…</p>}
        {view === null && <p>Service unreachable <button onClick={load}>Retry</button></p>}
        {view && form && (
          <form onSubmit={save}>
            {/* Nothing typed during a save can be lost or mislabelled by its answer. */}
            <fieldset disabled={saving}>
            <div class="set-row">
              <label class="set-label" for="set-ws">Default workspace</label>
              <input id="set-ws" value={form.defaultWorkspace} placeholder="none" spellcheck={false}
                onInput={e => edit({ ...form, defaultWorkspace: e.currentTarget.value })} />
              {notes.filter(n => n.field === 'defaultWorkspace').map(n => <span class="set-note" key={n.text}>{n.text}</span>)}
              {alertFor(refusal?.field === 'defaultWorkspace')}
            </div>
            <div class="set-row set-folders">
              <span class="set-label">Config folders</span>
              <div>
                {form.configDirs.map((d, i) => (
                  <div class="set-folder" key={i}>
                    <input aria-label={`Config folder ${i + 1}`} value={d} spellcheck={false}
                      onInput={e => edit({ ...form, configDirs: form.configDirs.map((x, j) => (j === i ? e.currentTarget.value : x)) })} />
                    <button type="button" aria-label={`Remove ${d || `folder ${i + 1}`}`}
                      onClick={() => edit({ ...form, configDirs: form.configDirs.filter((_, j) => j !== i) })}>x</button>
                    {notes.filter(n => n.field === 'configDirs' && n.dir === d).map(n => <span class="set-note" key={n.text}>{n.text}</span>)}
                    {alertFor(refusedRow === i)}
                  </div>
                ))}
                <button type="button" onClick={() => edit({ ...form, configDirs: [...form.configDirs, ''] })}>Add folder</button>
                {notes.filter(n => n.field === 'configDirs' && n.dir === undefined).map(n => <span class="set-note" key={n.text}>{n.text}</span>)}
                {alertFor(refusal?.field === 'configDirs' && refusedRow < 0)}
              </div>
            </div>
            <div class="set-row">
              <label class="set-label" for="set-port">Port</label>
              <input id="set-port" class="set-port" inputMode="numeric" value={form.port}
                onInput={e => edit({ ...form, port: e.currentTarget.value })} />
              {notes.filter(n => n.field === 'port').map(n => <span class="set-note" key={n.text}>{n.text}</span>)}
              {alertFor(refusal?.field === 'port')}
            </div>
            <div class="set-actions">
              {alertFor(refusal?.field === 'file')}
              <button type="submit" class="primary" disabled={saving || same(form, formOf(view))}>Save</button>
            </div>
            </fieldset>
          </form>
        )}
      </section>
      <VoiceSettings browserEngine={browserRecognizer() !== undefined} />
    </div>
  );
}
