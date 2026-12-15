// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import type { SettingsView } from '@0v5rvi5w/service/settings';

vi.mock('./api', () => ({ fetchSettings: vi.fn(), saveSettings: vi.fn() }));
// The Voice section has its own tests; here it only has to be on the tab.
vi.mock('./VoiceSettings', () => ({ VoiceSettings: (p: { browserEngine: boolean }) => <section data-testid="voice" data-browser={String(p.browserEngine)} /> }));
import * as api from './api';
import { Settings } from './Settings';

const view = (over: Partial<SettingsView> = {}): SettingsView => ({
  values: { defaultWorkspace: '~/work', configDirs: ['~/.claude', '~/.claude-personal'], port: 4777 },
  runningPort: 4777, notes: [], ...over,
});
beforeEach(() => {
  vi.mocked(api.fetchSettings).mockResolvedValue(view());
  vi.mocked(api.saveSettings).mockResolvedValue({ ok: true, view: view() });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.input(field(label), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
function show(over: Partial<Parameters<typeof Settings>[0]> = {}) {
  const props = { theme: 'green' as const, onTheme: vi.fn(), group: false, onGroup: vi.fn(), ...over };
  return { ...render(<Settings {...props} />), props };
}
async function open(over: Partial<Parameters<typeof Settings>[0]> = {}) {
  const r = show(over);
  await waitFor(() => expect(field('Port').value).toBe('4777'));
  return r;
}

describe('Settings', () => {
  it('shows the two sections and the fetched values', async () => {
    await open();
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Service' })).toBeTruthy();
    expect(screen.getByText('kept in this browser')).toBeTruthy();
    expect(screen.getByText('saved to config.json')).toBeTruthy();
    expect(field('Default workspace').value).toBe('~/work');
    expect(field('Config folder 1').value).toBe('~/.claude');
    expect(field('Config folder 2').value).toBe('~/.claude-personal');
  });

  it('has the Voice section, told whether this browser can dictate by itself', async () => {
    await open();
    expect(screen.getByTestId('voice').dataset.browser).toBe('false'); // jsdom has no speech recognition
  });

  it('shows Loading… until the values arrive', () => {
    vi.mocked(api.fetchSettings).mockReturnValue(new Promise(() => {}));
    show();
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByLabelText('Port')).toBeNull();
  });

  it('choosing a theme calls onTheme with it', async () => {
    const { props } = await open({ theme: 'dark' });
    const radios = within(screen.getByRole('radiogroup', { name: 'Theme' })).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map(r => [r.value, r.checked])).toEqual([['green', false], ['dark', true], ['light', false]]);
    fireEvent.click(screen.getByRole('radio', { name: 'light' }));
    expect(props.onTheme).toHaveBeenCalledWith('light');
  });

  it('the group switch calls onGroup with the opposite', async () => {
    const { props } = await open({ group: true });
    const sw = screen.getByRole('switch', { name: 'Group by workspace' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    expect(props.onGroup).toHaveBeenCalledWith(false);
  });

  it('Save is disabled until something changes', async () => {
    await open();
    expect(save().disabled).toBe(true);
    type('Port', '4780');
    expect(save().disabled).toBe(false);
    type('Port', '4777');
    expect(save().disabled).toBe(true);
  });

  it('Save sends the typed values, the port as a number', async () => {
    await open();
    type('Port', '4780');
    type('Default workspace', '~/other');
    type('Config folder 2', '~/p');
    fireEvent.click(save());
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ defaultWorkspace: '~/other', configDirs: ['~/.claude', '~/p'], port: 4780 }));
  });

  it('Add folder and Remove change the list that is sent', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    type('Config folder 3', '~/third');
    fireEvent.click(screen.getByRole('button', { name: 'Remove ~/.claude' }));
    expect(field('Config folder 1').value).toBe('~/.claude-personal');
    fireEvent.click(save());
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ defaultWorkspace: '~/work', configDirs: ['~/.claude-personal', '~/third'], port: 4777 }));
  });

  it('a successful save shows the returned values and notes', async () => {
    vi.mocked(api.saveSettings).mockResolvedValue({
      ok: true,
      view: view({ values: { defaultWorkspace: '~/work', configDirs: ['~/.claude', '~/.claude-personal'], port: 4780 }, notes: [{ field: 'port', text: 'running on 4777: run `0v5rvi5w install` to apply' }] }),
    });
    await open();
    type('Port', '04780');
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByText('running on 4777: run `0v5rvi5w install` to apply')).toBeTruthy());
    expect(field('Port').value).toBe('4780');
    expect(save().disabled).toBe(true);
  });

  it('a folder note shows on its folder row', async () => {
    vi.mocked(api.fetchSettings).mockResolvedValue(view({ notes: [{ field: 'configDirs', dir: '~/.claude-personal', text: 'hooks missing: run `0v5rvi5w install`' }] }));
    await open();
    const row = field('Config folder 2').closest('.set-folder') as HTMLElement;
    expect(within(row).getByText('hooks missing: run `0v5rvi5w install`')).toBeTruthy();
    expect(within(field('Config folder 1').closest('.set-folder') as HTMLElement).queryByText(/hooks missing/)).toBeNull();
  });

  it('notes about the whole folder list and the default workspace show at those fields', async () => {
    vi.mocked(api.fetchSettings).mockResolvedValue(view({ notes: [
      { field: 'configDirs', text: 'changed in the file: restart the service to apply' },
      { field: 'defaultWorkspace', text: 'workspace note' },
    ] }));
    await open();
    expect(within(field('Config folder 1').closest('.set-folders') as HTMLElement).getByText('changed in the file: restart the service to apply')).toBeTruthy();
    expect(within(field('Default workspace').closest('.set-row') as HTMLElement).getByText('workspace note')).toBeTruthy();
  });

  it('the fields cannot be edited while a save is in flight', async () => {
    vi.mocked(api.saveSettings).mockReturnValue(new Promise(() => {}));
    await open();
    type('Port', '4780');
    fireEvent.click(save());
    await waitFor(() => expect((field('Port').closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true));
  });

  it('a refused save shows the reason at the field and keeps the typed text', async () => {
    vi.mocked(api.saveSettings).mockResolvedValue({ ok: false, field: 'configDirs', dir: '~/nope', reason: 'not an existing folder' });
    await open();
    type('Config folder 2', '~/nope');
    fireEvent.click(save());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('not an existing folder');
    expect((field('Config folder 2').closest('.set-folder') as HTMLElement).contains(alert)).toBe(true);
    expect(field('Config folder 2').value).toBe('~/nope');
    expect(save().disabled).toBe(false);
  });

  it('a refused port shows the reason next to the port', async () => {
    vi.mocked(api.saveSettings).mockResolvedValue({ ok: false, field: 'port', reason: 'port must be a whole number from 1 to 65535' });
    await open();
    type('Port', '0');
    fireEvent.click(save());
    const alert = await screen.findByRole('alert');
    expect((field('Port').closest('.set-row') as HTMLElement).contains(alert)).toBe(true);
  });

  it('typing after a refusal clears the reason', async () => {
    vi.mocked(api.saveSettings).mockResolvedValue({ ok: false, field: 'port', reason: 'port must be a whole number from 1 to 65535' });
    await open();
    type('Port', '0');
    fireEvent.click(save());
    await screen.findByRole('alert');
    type('Port', '4781');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('an unreachable service on open shows a Retry that fetches again', async () => {
    vi.mocked(api.fetchSettings).mockResolvedValueOnce(undefined);
    show();
    await screen.findByText('Service unreachable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(field('Port').value).toBe('4777'));
  });

  it('an unreachable service on save shows the reason and keeps the typed text', async () => {
    vi.mocked(api.saveSettings).mockResolvedValue({ ok: false, field: 'file', reason: 'service unreachable' });
    await open();
    type('Port', '4780');
    fireEvent.click(save());
    expect((await screen.findByRole('alert')).textContent).toBe('service unreachable');
    expect(field('Port').value).toBe('4780');
  });

  it('Save is disabled while a save is in flight', async () => {
    let done!: (r: { ok: true; view: SettingsView }) => void;
    vi.mocked(api.saveSettings).mockReturnValue(new Promise(r => { done = r; }));
    await open();
    type('Port', '4780');
    fireEvent.click(save());
    await waitFor(() => expect(save().disabled).toBe(true));
    expect(api.saveSettings).toHaveBeenCalledTimes(1);
    done({ ok: true, view: view() });
  });
});
