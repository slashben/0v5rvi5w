// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addNemotron, cancelNemotron, currentVoice, fetchVoice, removeNemotron, resetVoiceForTests, setVoice, setVoiceEngine } from './voiceApi';

const VIEW = { engine: 'browser', nemotron: { state: 'absent' } };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); resetVoiceForTests(); });
const answer = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body });

it('fetchVoice sends the page header and answers the view', async () => {
  fetchMock.mockResolvedValue(answer(VIEW));
  expect(await fetchVoice()).toEqual(VIEW);
  expect(fetchMock).toHaveBeenCalledWith('/api/voice', { headers: { 'X-0v5rvi5w': '1' } });
});

it('fetchVoice is undefined when the service cannot be asked or answers something else', async () => {
  fetchMock.mockRejectedValue(new Error('down'));
  expect(await fetchVoice()).toBeUndefined();
  fetchMock.mockResolvedValue(answer({}, 403));
  expect(await fetchVoice()).toBeUndefined();
  fetchMock.mockResolvedValue(answer({ engine: 'browser' }));
  expect(await fetchVoice()).toBeUndefined();
});

it.each([
  ['engine', () => setVoiceEngine('nemotron'), { engine: 'nemotron' }],
  ['add', addNemotron, {}],
  ['cancel', cancelNemotron, {}],
  ['remove', removeNemotron, {}],
] as const)('%s posts to its route and answers the result', async (path, call, body) => {
  fetchMock.mockResolvedValue(answer({ ok: true, view: VIEW }));
  expect(await call()).toEqual({ ok: true, view: VIEW });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe(`/api/voice/${path}`);
  expect(init.method).toBe('POST');
  expect(JSON.parse(init.body)).toEqual(body);
  expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-0v5rvi5w': '1' });
});

it('a service that cannot be reached is a refusal with a reason', async () => {
  fetchMock.mockRejectedValue(new Error('down'));
  expect(await addNemotron()).toEqual({ ok: false, reason: 'Service unreachable' });
});

it('while Nemotron is being added the state is asked again every second, whatever tab is open', async () => {
  vi.useFakeTimers();
  const ADDING = { engine: 'browser', nemotron: { state: 'adding', step: 'model', received: 1, total: 2 } } as const;
  const DONE = { engine: 'browser', nemotron: { state: 'installed', bytes: 5 } } as const;
  fetchMock.mockResolvedValue(answer(ADDING));
  setVoice(ADDING);
  expect(fetchMock).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockResolvedValue(answer(DONE));
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(currentVoice()).toEqual(DONE);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fetchMock).toHaveBeenCalledTimes(2); // nothing more to wait for
});
