// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { NemotronState, VoiceResult, VoiceView } from '@0v5rvi5w/service/voice';

import * as api from './voiceApi';
import { VoiceSettings } from './VoiceSettings';

// A stand-in for the service: what GET /api/voice answers, and what each POST answers.
let served: VoiceView | undefined;
let results: Record<string, VoiceResult>;
let calls: Array<{ path: string; body?: unknown }>;
const gets = (): number => calls.filter(c => c.path === '/api/voice').length;
const posts = (what: string) => calls.filter(c => c.path === `/api/voice/${what}`);

const view = (nemotron: NemotronState, engine: VoiceView['engine'] = 'browser'): VoiceView => ({ engine, nemotron });
const ABSENT: NemotronState = { state: 'absent' };
const INSTALLED: NemotronState = { state: 'installed', bytes: 734003200 };
beforeEach(() => {
  api.resetVoiceForTests();
  served = undefined; results = {}; calls = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    calls.push({ path, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
    if (path === '/api/voice') return served ? { ok: true, status: 200, json: async () => served } : { ok: false, status: 503, json: async () => ({}) };
    const r = results[path.slice('/api/voice/'.length)];
    if (!r) throw new Error('down');
    return { ok: true, status: 200, json: async () => r };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function open(v: VoiceView | undefined, browserEngine = true) {
  served = v;
  render(<VoiceSettings browserEngine={browserEngine} />);
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
}
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
const button = (name: string) => screen.getByRole('button', { name });

describe('VoiceSettings', () => {
  it('shows the section, with Nemotron not installed, its cost and its licence', async () => {
    await open(view(ABSENT));
    expect(screen.getByRole('heading', { name: 'Voice' })).toBeTruthy();
    expect(screen.getByText('saved to config.json')).toBeTruthy();
    expect(radio('Browser (on-device)').checked).toBe(true);
    expect(radio('Nemotron').checked).toBe(false);
    expect(screen.getByText('not installed')).toBeTruthy();
    expect(screen.getByText('English only. Downloads about 480 MB, uses about 700 MB of disk and about 1 GB of memory while you dictate.')).toBeTruthy();
    expect(screen.getByText(/Model licensed by NVIDIA Corporation under the/)).toBeTruthy();
    const link = screen.getByRole('link', { name: 'NVIDIA Open Model License' }) as HTMLAnchorElement;
    expect(link.href).toBe('https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noreferrer');
  });

  it('Add Nemotron starts the add and shows its state', async () => {
    await open(view(ABSENT));
    results.add = { ok: true, view: view({ state: 'adding', step: 'library', received: 0, total: 0 }) };
    fireEvent.click(button('Add Nemotron'));
    await waitFor(() => expect(button('Cancel')).toBeTruthy());
    expect(posts('add')).toHaveLength(1);
    expect(screen.getByText('Downloading the library…')).toBeTruthy();
  });

  it('shows the model download in MB, and asks again every second while adding', async () => {
    vi.useFakeTimers();
    served = view({ state: 'adding', step: 'model', received: 222298112, total: 468994262 });
    render(<VoiceSettings browserEngine />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Downloading the model: 212 of 447 MB')).toBeTruthy();
    expect(gets()).toBe(1);
    served = view({ state: 'adding', step: 'unpacking', received: 0, total: 0 });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(gets()).toBe(2);
    expect(screen.getByText('Unpacking…')).toBeTruthy();
    served = view({ state: 'adding', step: 'checking', received: 0, total: 0 });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByText('Checking that it loads…')).toBeTruthy();
    served = view(INSTALLED);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByText('installed, 700 MB')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(gets()).toBe(4); // no more asking once it is installed
  });

  it('Cancel cancels the add', async () => {
    await open(view({ state: 'adding', step: 'model', received: 1, total: 2 }));
    results.cancel = { ok: true, view: view(ABSENT) };
    fireEvent.click(button('Cancel'));
    await waitFor(() => expect(button('Add Nemotron')).toBeTruthy());
  });

  it('an installed engine shows its size and can be removed', async () => {
    await open(view(INSTALLED));
    expect(screen.getByText('installed, 700 MB')).toBeTruthy();
    results.remove = { ok: true, view: view(ABSENT) };
    fireEvent.click(button('Remove'));
    await waitFor(() => expect(screen.getByText('not installed')).toBeTruthy());
  });

  it('a failed add shows the reason and Retry', async () => {
    await open(view({ state: 'failed', reason: 'checksum mismatch for model', installed: false }));
    expect(screen.getByText('Could not add Nemotron: checksum mismatch for model')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    results.add = { ok: true, view: view({ state: 'adding', step: 'library', received: 0, total: 0 }) };
    fireEvent.click(button('Retry'));
    await waitFor(() => expect(posts('add')).toHaveLength(1));
  });

  it('an installed engine that does not load shows the reason, Remove and Retry', async () => {
    await open(view({ state: 'failed', reason: 'installed, but it could not be loaded: tokens.txt is missing', installed: true }));
    expect(screen.getByText('installed, but it could not be loaded: tokens.txt is missing')).toBeTruthy();
    expect(button('Remove')).toBeTruthy();
    expect(button('Retry')).toBeTruthy();
  });

  it('a machine without a prebuilt library says so and offers nothing', async () => {
    await open(view({ state: 'unsupported', platform: 'win32 x64' }));
    expect(screen.getByText('not available on this machine (win32 x64)')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(radio('Nemotron').disabled).toBe(true);
  });

  it('choosing an engine saves it at once', async () => {
    await open(view(INSTALLED));
    results.engine = { ok: true, view: view(INSTALLED, 'nemotron') };
    fireEvent.click(radio('Nemotron'));
    await waitFor(() => expect(radio('Nemotron').checked).toBe(true));
    expect(posts('engine')[0].body).toEqual({ engine: 'nemotron' });
  });

  it('an engine that could not be saved stays as it was, with the reason', async () => {
    await open(view(INSTALLED));
    results.engine = { ok: false, reason: 'config.json is not a JSON object; repair it by hand' };
    fireEvent.click(radio('Nemotron'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('config.json is not a JSON object; repair it by hand'));
    expect(radio('Browser (on-device)').checked).toBe(true);
    expect(radio('Nemotron').checked).toBe(false);
  });

  it('an action that is refused shows the reason', async () => {
    await open(view(ABSENT));
    fireEvent.click(button('Add Nemotron'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Service unreachable'));
  });

  it('says when Nemotron is chosen but not installed', async () => {
    await open(view(ABSENT, 'nemotron'));
    expect(screen.getByText('Nemotron is not installed: using the browser engine')).toBeTruthy();
  });

  it('says when the browser engine is chosen but this browser has none', async () => {
    await open(view(INSTALLED, 'browser'), false);
    expect(screen.getByText('This browser has no on-device voice input: using Nemotron')).toBeTruthy();
  });

  it.each([
    ['both can run', view(INSTALLED, 'nemotron'), true],
    ['browser chosen and present', view(ABSENT, 'browser'), true],
    ['browser chosen, absent, Nemotron not installed', view(ABSENT, 'browser'), false],
  ] as const)('has no engine note when %s', async (_n, v, browserEngine) => {
    await open(v, browserEngine);
    expect(screen.queryByText(/using/)).toBeNull();
  });

  it('opening the section asks the service again, whatever the page already believed', async () => {
    api.setVoice(view(INSTALLED)); // what a prompt box learned earlier
    served = view({ state: 'failed', reason: 'installed, but it could not be loaded: tokens.txt is missing', installed: true });
    render(<VoiceSettings browserEngine />);
    await waitFor(() => expect(screen.getByText('installed, but it could not be loaded: tokens.txt is missing')).toBeTruthy());
    expect(screen.queryByText('installed, 700 MB')).toBeNull();
  });

  it('says when the service cannot be asked, and retries', async () => {
    await open(undefined);
    expect(screen.getByText(/Service unreachable/)).toBeTruthy();
    served = view(ABSENT);
    fireEvent.click(button('Retry'));
    await waitFor(() => expect(screen.getByText('not installed')).toBeTruthy());
  });
});
