// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { LaunchOptions } from '@0v5rvi5w/service/launch';

vi.mock('./api', () => ({
  fetchLaunchOptions: vi.fn(),
  launchSession: vi.fn(),
  browseFolder: vi.fn(),
}));
import * as api from './api';
import { NewSession } from './NewSession';

const options: LaunchOptions = {
  configDirs: ['/h/.claude', '/h/.claude-personal'], defaultWorkspace: '/h/work',
  models: ['opus', 'fable', 'sonnet', 'haiku'], defaultModel: 'opus', recent: ['/w/a', '/w/b'], home: '/h',
};
beforeEach(() => {
  vi.mocked(api.fetchLaunchOptions).mockResolvedValue(options);
  vi.mocked(api.launchSession).mockResolvedValue({ ok: true });
  vi.mocked(api.browseFolder).mockResolvedValue({ ok: false, cancelled: true });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;
async function open(onClose = vi.fn()) {
  const r = render(<NewSession onClose={onClose} />);
  await waitFor(() => expect(field('Workspace').value).toBe('/h/work'));
  return { ...r, onClose };
}
const type = (label: string, value: string) => fireEvent.input(field(label), { target: { value } });
const start = () => screen.getByRole('button', { name: /^Start/ }) as HTMLButtonElement;

describe('NewSession', () => {
  it('is a modal dialog with defaults from the options', async () => {
    const { container } = await open();
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(field('Config folder').value).toBe('/h/.claude');
    expect([...(field('Config folder') as HTMLSelectElement).options].map(o => o.textContent)).toEqual(['~/.claude', '~/.claude-personal']);
    expect(field('Model').value).toBe('opus');
    expect([...(field('Model') as HTMLSelectElement).options].map(o => [o.value, o.textContent]))
      .toEqual([['opus', 'opus'], ['fable', 'fable'], ['sonnet', 'sonnet'], ['haiku', 'haiku'], ['', "Claude Code's default"]]);
    expect(field('Name').value).toBe('');
    expect(field('Extra arguments').value).toBe('');
    expect([...container.querySelectorAll('datalist option')].map(o => o.getAttribute('value'))).toEqual(['/w/a', '/w/b']);
    expect(field('Workspace').getAttribute('list')).toBe(container.querySelector('datalist')!.id);
  });

  it('Start posts the values and closes on ok', async () => {
    const { onClose } = await open();
    fireEvent.change(field('Config folder'), { target: { value: '/h/.claude-personal' } });
    type('Workspace', '/w/proj');
    fireEvent.change(field('Model'), { target: { value: '' } });
    type('Name', 'my <b>x</b>');
    type('Extra arguments', '--foo "a b"');
    fireEvent.click(start());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(api.launchSession).toHaveBeenCalledWith(
      { configDir: '/h/.claude-personal', cwd: '/w/proj', model: '', name: 'my <b>x</b>', extraArgs: '--foo "a b"' });
    expect(document.querySelector('b')).toBeNull();
  });

  it('review focus 4: Start is disabled while pending and a second click sends nothing', async () => {
    let finish!: (v: { ok: boolean; reason?: string }) => void;
    vi.mocked(api.launchSession).mockReturnValue(new Promise(r => { finish = r; }));
    const { onClose } = await open();
    fireEvent.click(start());
    await waitFor(() => expect(start().textContent).toBe('Starting…'));
    expect(start().disabled).toBe(true);
    fireEvent.click(start());
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    expect(api.launchSession).toHaveBeenCalledTimes(1);
    finish({ ok: false, reason: 'service unreachable' });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('service unreachable'));
    expect(onClose).not.toHaveBeenCalled();
    expect(field('Workspace').value).toBe('/h/work');
    expect(start().disabled).toBe(false);
    expect(start().textContent).toBe('Start');
  });

  it('a refusal shows the reason and keeps the values', async () => {
    vi.mocked(api.launchSession).mockResolvedValue({ ok: false, reason: 'folder not found' });
    const { onClose } = await open();
    type('Workspace', '/nope');
    type('Name', 'n');
    fireEvent.click(start());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('folder not found'));
    expect(field('Workspace').value).toBe('/nope');
    expect(field('Name').value).toBe('n');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Start is disabled with an empty workspace', async () => {
    await open();
    type('Workspace', '   ');
    expect(start().disabled).toBe(true);
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    expect(api.launchSession).not.toHaveBeenCalled();
  });

  it('with no default workspace the field starts empty', async () => {
    vi.mocked(api.fetchLaunchOptions).mockResolvedValue({ ...options, defaultWorkspace: undefined });
    render(<NewSession onClose={() => {}} />);
    await waitFor(() => expect(field('Model').value).toBe('opus'));
    expect(field('Workspace').value).toBe('');
    expect(start().disabled).toBe(true);
  });

  it('Browse puts the chosen folder in the field, starting from the current value', async () => {
    vi.mocked(api.browseFolder).mockResolvedValue({ ok: true, path: '/w/picked' });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(field('Workspace').value).toBe('/w/picked'));
    expect(api.browseFolder).toHaveBeenCalledWith('/h/work', expect.any(AbortSignal));
  });

  it('closing the form while the folder dialog is open cancels the request', async () => {
    vi.mocked(api.browseFolder).mockReturnValue(new Promise(() => {}));
    const { unmount } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(api.browseFolder).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(api.browseFolder).mock.calls[0][1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('a cancelled Browse changes nothing; a failed one shows the reason', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(api.browseFolder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Browse…' }) as HTMLButtonElement).disabled).toBe(false));
    expect(field('Workspace').value).toBe('/h/work');
    expect(screen.queryByRole('alert')).toBeNull();
    vi.mocked(api.browseFolder).mockResolvedValue({ ok: false, reason: 'zenity not found' });
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('zenity not found'));
    expect(field('Workspace').value).toBe('/h/work');
  });

  it('options that cannot be loaded disable Start', async () => {
    vi.mocked(api.fetchLaunchOptions).mockResolvedValue(undefined);
    render(<NewSession onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('service unreachable'));
    expect(start().disabled).toBe(true);
  });

  it('Esc and Cancel close', async () => {
    const { onClose } = await open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
