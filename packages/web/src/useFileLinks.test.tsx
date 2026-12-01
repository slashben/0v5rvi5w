// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/preact';

vi.mock('./api', () => ({ resolveFiles: vi.fn() }));
import * as api from './api';
import { resetFileLinks, useFileLinks } from './useFileLinks';

const file = (path: string) => ({ kind: 'file' as const, path });
function Show({ k, texts, ask }: { k: string; texts: string[]; ask: string[] }) {
  const lookup = useFileLinks(k, texts);
  const say = (a: string) => { const v = lookup(a); return v === undefined ? 'unknown' : JSON.stringify(v); };
  return <div data-testid="out">{ask.map(a => `${a}=${say(a)}`).join(' ')}</div>;
}
const out = () => screen.getByTestId('out').textContent;
const calls = () => vi.mocked(api.resolveFiles).mock.calls;

beforeEach(() => {
  resetFileLinks();
  vi.mocked(api.resolveFiles).mockReset();
  vi.mocked(api.resolveFiles).mockImplementation(async (_k, c) => c.map(x => (x.startsWith('no') ? null : file(x))));
});
afterEach(cleanup);

describe('useFileLinks', () => {
  it('asks once for the candidates of the texts', async () => {
    const r = render(<Show k="1" texts={['see `a.ts` and `no.ts`', 'and `a.ts`']} ask={['a.ts', 'no.ts']} />);
    expect(out()).toBe('a.ts=unknown no.ts=unknown');
    await waitFor(() => expect(out()).toBe('a.ts={"kind":"file","path":"a.ts"} no.ts=null'));
    expect(calls()).toEqual([['1', ['a.ts', 'no.ts']]]);
    r.rerender(<Show k="1" texts={['see `a.ts` and `no.ts`', 'and `a.ts`']} ask={['a.ts', 'no.ts']} />);
    r.rerender(<Show k="1" texts={['see `a.ts` and `no.ts`', 'and `a.ts`', 'new `b.ts`']} ask={['b.ts']} />);
    await waitFor(() => expect(out()).toBe('b.ts={"kind":"file","path":"b.ts"}'));
    expect(calls()).toHaveLength(2);
    expect(calls()[1]).toEqual(['1', ['b.ts']]);
  });

  it('asks in batches of at most 50', async () => {
    const text = Array.from({ length: 120 }, (_, i) => `\`f${i}.ts\``).join(' ');
    render(<Show k="1" texts={[text]} ask={['f119.ts']} />);
    await waitFor(() => expect(out()).toContain('"path":"f119.ts"'));
    expect(calls().map(c => c[1].length)).toEqual([50, 50, 20]);
  });

  it('asks again on reopening only for what was not a file', async () => {
    const texts = ['`a.ts` `no.ts`'];
    const r = render(<Show k="1" texts={texts} ask={['a.ts']} />);
    await waitFor(() => expect(out()).toContain('"path":"a.ts"'));
    r.unmount();
    render(<Show k="1" texts={texts} ask={['a.ts', 'no.ts']} />);
    expect(out()).toContain('a.ts={"kind":"file","path":"a.ts"}');
    await waitFor(() => expect(calls()).toHaveLength(2));
    expect(calls()[1]).toEqual(['1', ['no.ts']]);
  });

  it("keeps one session's answers away from another's", async () => {
    let answerA!: (v: unknown) => void;
    vi.mocked(api.resolveFiles).mockImplementationOnce(() => new Promise(res => { answerA = res; }) as never);
    vi.mocked(api.resolveFiles).mockImplementationOnce(async (_k, c) => c.map(() => null));
    const r = render(<Show k="A" texts={['`x.ts`']} ask={['x.ts']} />);
    r.rerender(<Show k="B" texts={['`x.ts`']} ask={['x.ts']} />);
    await waitFor(() => expect(out()).toBe('x.ts=null'));
    answerA([file('x.ts')]);
    await new Promise(res => setTimeout(res, 0));
    expect(out()).toBe('x.ts=null');
    r.rerender(<Show k="A" texts={['`x.ts`']} ask={['x.ts']} />);
    expect(out()).toBe('x.ts={"kind":"file","path":"x.ts"}');
    expect(calls().map(c => c[0])).toEqual(['A', 'B']);
  });

  it('makes no request when there is nothing to ask', () => {
    render(<Show k="1" texts={['plain text', '']} ask={[]} />);
    expect(calls()).toHaveLength(0);
  });
});
