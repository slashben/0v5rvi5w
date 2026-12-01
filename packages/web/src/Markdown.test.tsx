// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/preact';
import { Markdown, safeHref } from './Markdown';

afterEach(cleanup);
const md = (text: string) => render(<Markdown text={text} />).container;

describe('Markdown', () => {
  it('renders headings, emphasis, inline code and lists as elements', () => {
    const c = md('## Title\n\nsome **bold** and *it* and `x<y`\n\n- one\n- two\n\n1. a\n2. b\n');
    expect(c.querySelector('h2')!.textContent).toBe('Title');
    expect(c.querySelector('strong')!.textContent).toBe('bold');
    expect(c.querySelector('em')!.textContent).toBe('it');
    expect(c.querySelector('p code')!.textContent).toBe('x<y');
    expect([...c.querySelectorAll('ul > li')].map(l => l.textContent)).toEqual(['one', 'two']);
    expect(c.querySelectorAll('ol > li')).toHaveLength(2);
    expect(c.textContent).not.toContain('**');
  });

  it('keeps fenced code verbatim, including markup and markdown characters', () => {
    const c = md('```html\n<b>*not em*</b>\n  indented\n```\n');
    expect(c.querySelector('pre code')!.textContent).toBe('<b>*not em*</b>\n  indented');
    expect(c.querySelector('pre b, pre em')).toBeNull();
  });

  it('renders tables inside a scroll box', () => {
    const c = md('| a | b |\n|---|--:|\n| 1 | 2 |\n');
    expect(c.querySelector('.md-table table')).not.toBeNull();
    expect([...c.querySelectorAll('th')].map(t => t.textContent)).toEqual(['a', 'b']);
    expect([...c.querySelectorAll('td')].map(t => t.textContent)).toEqual(['1', '2']);
  });

  it('never turns raw HTML into elements', () => {
    const evil = '<script>alert(1)</script><b>x</b>\n\ninline <img src=x onerror=alert(1)> here\n\n<div onclick="x()">hi</div>\n';
    const c = md(evil);
    expect(c.querySelector('script, b, img, [onclick]')).toBeNull();
    expect(c.textContent).toContain('<script>alert(1)</script><b>x</b>');
    expect(c.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('opens http links in a new tab and leaves other schemes as text', () => {
    const c = md('[ok](https://example.com/a) [bad](javascript:alert(1)) [data](data:text/html,x) ![pic](https://example.com/p.png)');
    const links = [...c.querySelectorAll('a')];
    expect(links.map(a => a.getAttribute('href'))).toEqual(['https://example.com/a', 'https://example.com/p.png']);
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
    expect(c.querySelector('img')).toBeNull();
    expect(c.textContent).toContain('[bad](javascript:alert(1))');
  });

  it('keeps single line breaks and shows task list state', () => {
    const c = md('line one\nline two\n\n- [x] done\n- [ ] todo\n');
    expect(c.querySelector('p br')).not.toBeNull();
    const boxes = [...c.querySelectorAll('input[type=checkbox]')] as HTMLInputElement[];
    expect(boxes.map(b => b.checked)).toEqual([true, false]);
    expect(boxes.every(b => b.disabled)).toBe(true);
  });

  it('safeHref allows only http, https and mailto', () => {
    expect(safeHref('https://a.example/x')).toBe('https://a.example/x');
    expect(safeHref('mailto:a@example.com')).toBe('mailto:a@example.com');
    expect(safeHref('JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeHref('file:///etc/passwd')).toBeNull();
    expect(safeHref('/relative')).toBeNull();
  });
});

describe('file links', () => {
  const md = '[doc](docs/a.md) and [web](https://e.example/x)';
  it('shows a file link as its raw text when nothing handles it', () => {
    const { container } = render(<Markdown text={md} />);
    expect(container.textContent).toContain('[doc](docs/a.md)');
    expect(container.querySelectorAll('a')).toHaveLength(1);
  });
  it('lets the caller turn it into a link, a disabled link, or leave it', () => {
    const onClick = vi.fn();
    const seen: string[] = [];
    const states = { link: { state: 'link' as const, onClick }, disabled: { state: 'disabled' as const, title: 'why' }, none: undefined };
    for (const k of ['link', 'disabled', 'none'] as const) {
      const { container, unmount } = render(<Markdown text={md} fileLink={href => { seen.push(href); return states[k]; }} />);
      if (k === 'link') {
        const a = [...container.querySelectorAll('a')].find(e => e.textContent === 'doc')!;
        fireEvent.click(a);
        expect(onClick).toHaveBeenCalledTimes(1);
      } else if (k === 'disabled') {
        const sp = container.querySelector('.disabled-link')!;
        expect(sp.textContent).toBe('doc');
        expect(sp.getAttribute('title')).toBe('why');
      } else {
        expect(container.textContent).toContain('[doc](docs/a.md)');
      }
      unmount();
    }
    expect(new Set(seen)).toEqual(new Set(['docs/a.md']));
  });
});

describe('code span links', () => {
  it('wraps a code span the caller recognises, and leaves the others', () => {
    const onClick = vi.fn();
    const asked: string[] = [];
    const codeLink = (span: string) => {
      asked.push(span);
      if (span === 'a.ts') return { state: 'link' as const, onClick };
      if (span === 'out.ts') return { state: 'disabled' as const, title: 'why' };
      return undefined;
    };
    const { container } = render(<Markdown text={'`a.ts` `out.ts` `plain`\n\n```\na.ts\n```\n'} codeLink={codeLink} />);
    const a = container.querySelector('a.file-link')!;
    expect(a.querySelector('code')!.textContent).toBe('a.ts');
    fireEvent.click(a);
    expect(onClick).toHaveBeenCalledTimes(1);
    const off = container.querySelector('.disabled-link')!;
    expect(off.getAttribute('title')).toBe('why');
    expect(off.querySelector('code')!.textContent).toBe('out.ts');
    const plain = [...container.querySelectorAll('code')].find(c => c.textContent === 'plain')!;
    expect(plain.closest('a')).toBeNull();
    expect(asked).toEqual(['a.ts', 'out.ts', 'plain']);
    expect(container.querySelector('pre a')).toBeNull();
  });
});
