# Remote Control Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a claude.ai link on the session box and in the panel header for sessions with Remote Control on (issue #8).

**Architecture:** The registry scan reads `bridgeSessionId`; the store's `view()` turns it into an optional `SessionView.remoteUrl`; Box and Panel render an anchor when it is set. The existing registry rescan plus the store's view-signature diff push changes to the web.

**Tech Stack:** TypeScript, Node service, Preact web, vitest + @testing-library/preact.

**Spec:** `docs/superpowers/specs/2026-12-01-claude-ai-link-design.md`

## Global Constraints

- Work in this worktree (`.worktrees/remote-control-link`, branch `feat/remote-control-link`); another agent uses the main checkout.
- Valid ID: `^session_[A-Za-z0-9]+$`. URL: `https://claude.ai/code/<id>`.
- Tooltip copy (box and panel), exact: `Remote Control on, open on claude.ai (may be reconnecting)`.
- Panel link text, exact: `Open on claude.ai`. Box icon: `☁`.
- Anchors: `target="_blank" rel="noopener noreferrer"`.
- Commits: `git commit -s`, no Co-Authored-By, no AI attribution.
- Tests: `npx vitest run --exclude '.worktrees/**' <file>` from the worktree root (run `npm install` first if `node_modules` is missing).

## Review Focus

1. Remote Control turned off in a running session (field becomes `null`): the link disappears on the next refresh. Pinned in Task 1 (store test).
2. A value with URL-significant characters (`session_x/../evil`, `https://…`) yields no link. Pinned in Task 1 (registry test).
3. Clicking the box icon must not open the panel or mark the session seen. Pinned in Task 2.
4. Keyboard: Enter on the focused icon follows the link and does not trigger the box's Enter handler (the handler already checks `e.target === e.currentTarget`; no change needed, no test).
5. Field appears on a session already on the board (Remote Control turned on later): view updates and listeners fire. Pinned in Task 1 (store test).

---

### Task 1: Registry field and view URL

**Files:**
- Modify: `packages/service/src/registry.ts` (RegistryEntry, scanRegistry)
- Modify: `packages/service/src/store.ts` (SessionView, view())
- Test: `packages/service/src/registry.test.ts`, `packages/service/src/store.test.ts`

**Interfaces:**
- Produces: `RegistryEntry.bridgeSessionId?: string` (only valid IDs); `SessionView.remoteUrl?: string` (key omitted when absent, like `model`).

- [ ] **Step 1: Write failing registry test**

```ts
test('bridgeSessionId is kept only when it is a plain session_ id', () => {
  const ids = (v: unknown) => { put('3.json', valid({ bridgeSessionId: v })); return scanRegistry([dir], () => '77')[0].bridgeSessionId; };
  expect(ids('session_01BNx7qgMSqayeTFYw6sc2HT')).toBe('session_01BNx7qgMSqayeTFYw6sc2HT');
  expect(ids(null)).toBeUndefined();
  expect(ids(undefined)).toBeUndefined();
  expect(ids(42)).toBeUndefined();
  expect(ids('session_x/../evil')).toBeUndefined();
  expect(ids('https://evil.example')).toBeUndefined();
  expect(ids('cse_01abc')).toBeUndefined();
});
```

- [ ] **Step 2: Write failing store test**

```ts
test('remoteUrl follows the registry bridgeSessionId', () => {
  const s = mk();
  entries = [entry()];
  s.refresh();
  expect(s.views()[0]).not.toHaveProperty('remoteUrl');
  let fired = 0; s.onChange(() => fired++);
  entries = [entry({ bridgeSessionId: 'session_abc123' })];
  s.refresh();
  expect(s.views()[0].remoteUrl).toBe('https://claude.ai/code/session_abc123');
  expect(fired).toBe(1);
  entries = [entry()];
  s.refresh();
  expect(s.views()[0]).not.toHaveProperty('remoteUrl');
});
```

- [ ] **Step 3: Run both, expect FAIL**

Run: `npx vitest run --exclude '.worktrees/**' packages/service/src/registry.test.ts packages/service/src/store.test.ts`
Expected: the two new tests fail (property undefined / missing).

- [ ] **Step 4: Implement**

`registry.ts`: add `bridgeSessionId?: string` to `RegistryEntry`; in `scanRegistry` set it to `j.bridgeSessionId` when it is a string matching `/^session_[A-Za-z0-9]+$/`, else `undefined`.
`store.ts`: add `/** claude.ai link while Remote Control is on; may be reconnecting. */ remoteUrl?: string` to `SessionView`; in `view()` spread `...(e.bridgeSessionId ? { remoteUrl: \`https://claude.ai/code/${e.bridgeSessionId}\` } : {})`.

- [ ] **Step 5: Run, expect PASS; run full service suite**

Run: `npx vitest run --exclude '.worktrees/**' packages/service`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add packages/service/src/registry.ts packages/service/src/store.ts packages/service/src/registry.test.ts packages/service/src/store.test.ts
git commit -s -m "feat(service): carry the Remote Control link on the session view (#8)"
```

### Task 2: Link on the box and in the panel header

**Files:**
- Modify: `packages/web/src/Box.tsx` (box-top), `packages/web/src/Panel.tsx` (panel-head), `packages/web/src/theme.css`
- Test: `packages/web/src/Box.test.tsx`, `packages/web/src/Panel.test.tsx`

**Interfaces:**
- Consumes: `SessionView.remoteUrl?: string` from Task 1.

- [ ] **Step 1: Write failing Box tests**

```ts
it('shows no Remote Control link when remoteUrl is absent', () => {
  expect(box(view).querySelector('a.remote')).toBeNull();
});
it('Remote Control link opens claude.ai in a new tab without opening the box', () => {
  const onOpen = vi.fn();
  const { container } = render(<Box view={{ ...view, remoteUrl: 'https://claude.ai/code/session_abc' }} now={0} selected={false} onOpen={onOpen} />);
  const a = container.querySelector('a.remote') as HTMLAnchorElement;
  expect(a.getAttribute('href')).toBe('https://claude.ai/code/session_abc');
  expect(a.getAttribute('target')).toBe('_blank');
  expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  expect(a.title).toBe('Remote Control on, open on claude.ai (may be reconnecting)');
  expect(a.textContent).toBe('☁');
  fireEvent.click(a);
  expect(onOpen).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Write failing Panel test**

```ts
it('panel header links to claude.ai only while Remote Control is on', () => {
  const { container, rerender } = render(<Panel view={view} now={Date.now()} onClose={() => {}} />);
  expect(container.querySelector('a.remote-link')).toBeNull();
  rerender(<Panel view={{ ...view, remoteUrl: 'https://claude.ai/code/session_abc' }} now={Date.now()} onClose={() => {}} />);
  const a = container.querySelector('a.remote-link') as HTMLAnchorElement;
  expect(a.textContent).toBe('Open on claude.ai');
  expect(a.getAttribute('href')).toBe('https://claude.ai/code/session_abc');
  expect(a.getAttribute('target')).toBe('_blank');
  expect(a.title).toBe('Remote Control on, open on claude.ai (may be reconnecting)');
});
```

- [ ] **Step 3: Run, expect FAIL**

Run: `npx vitest run --exclude '.worktrees/**' packages/web/src/Box.test.tsx packages/web/src/Panel.test.tsx`

- [ ] **Step 4: Implement**

Box: in `box-top`, before the jump button, `{view.remoteUrl && <a class="remote" …>☁</a>}` with the constraints' attributes, `aria-label` = the tooltip, `onClick={e => e.stopPropagation()}` (do not preventDefault). Put the tooltip string in one exported constant (e.g. in `format.ts`) used by both components.
Panel: in `panel-meta`, inside the first `<span>` after the model, `{view.remoteUrl && <a class="remote-link" …>Open on claude.ai</a>}`.
CSS: `.remote` styled like `.jump` (dim, colored on hover, no underline); `.remote-link` dim, small, underline on hover.

- [ ] **Step 5: Run, expect PASS; full suite and build**

Run: `npx vitest run --exclude '.worktrees/**'` then `npm run build`
Expected: all tests pass, build clean.

- [ ] **Step 6: Commit**

```bash
git add packages/web/src/Box.tsx packages/web/src/Panel.tsx packages/web/src/theme.css packages/web/src/format.ts packages/web/src/Box.test.tsx packages/web/src/Panel.test.tsx
git commit -s -m "feat(web): Remote Control link on the box and panel header (Fixes #8)"
```
