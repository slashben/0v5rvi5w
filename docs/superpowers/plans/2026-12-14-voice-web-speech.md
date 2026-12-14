# Voice Input (On-device Web Speech) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dictate into the dashboard's prompt box with a microphone button or by holding Space, recognised on the device by the browser.

**Architecture:** `dictation.ts` wraps the browser's `SpeechRecognition` behind a small engine function and holds the pure text helper. `useDictation.ts` turns the engine into component state. `PromptBox.tsx` owns the two triggers (button, Space hold) and where the text goes. Nothing changes in the service.

**Tech Stack:** Preact, TypeScript, vitest with jsdom and `@testing-library/preact` (all already in the repo). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-14-voice-web-speech-design.md`

## Global Constraints

- Web package only (`packages/web/src`), plus `CHANGELOG.md` and `README.md`. No new runtime dependency.
- `processLocally = true` is set in exactly one place (`listen` in `dictation.ts`), and no other code calls a recogniser's `start()`.
- No fallback to remote recognition in any state.
- Voice never sends the prompt.
- Hold threshold: **500 ms**, exported as `HOLD_MS`.
- Exact copy:
  - Unsupported title: `Voice input needs Chrome or Edge 139 or later`
  - Download line: `Downloading the speech pack…`
  - Button `aria-label`: `Dictate`
- CSS uses existing theme variables only; `theme.css.test.ts` rejects literal colours outside the theme blocks.
- Commits: plain `git commit`, no Co-Authored-By line, no AI attribution.
- Test commands: one file with `npx vitest run <path>`; the whole suite with `npm test`; types with `npm run build`.

## Review Focus

1. Stop pressed while the language pack downloads: listening must not start afterwards. (Task 1 test)
2. The recogniser ends by itself or reports `no-speech`/`aborted`: state returns to ready, text is kept, no failure line. (Task 1 test)
3. Switching sessions while listening: listening stops and a late result does not write into the box. (Task 2 test)
4. Fast typing with key rollover (Space down, next letter down, Space up): the hold is cancelled, the letter is typed, nothing is swallowed. (Task 3 test)
5. Space with Ctrl, Alt, Meta or Shift held is never a hold. (Task 3 test)

---

### Task 1: Recognition engine and text helper

**Files:**
- Create: `packages/web/src/dictation.ts`
- Create: `packages/web/src/dictation.fake.ts` (test utility, imported only by tests)
- Test: `packages/web/src/dictation.test.ts`

**Interfaces:**
- Produces:

```ts
export const HOLD_MS = 500;
export type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
export interface Recognizer {
  lang: string; continuous: boolean; interimResults: boolean; processLocally: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
}
export interface RecognizerClass {
  new (): Recognizer;
  available?(o: { langs: string[]; processLocally: boolean }): Promise<Availability>;
  install?(o: { langs: string[]; processLocally: boolean }): Promise<boolean>;
}
/** The browser's class, or undefined unless it has both `available` and `install` (the on-device API). */
export function browserRecognizer(w?: any): RecognizerClass | undefined;
export interface Handlers {
  onPhase(p: 'downloading' | 'listening'): void;
  onText(spoken: string): void;       // everything recognised so far in this session, trimmed
  onEnd(failure?: string): void;      // called exactly once
}
export function listen(Rec: RecognizerClass, lang: string, h: Handlers): { stop(): void };
export function splice(base: string, start: number, end: number, spoken: string): string;
export function failureText(code: string, lang: string): string;
```

- `dictation.fake.ts` produces `class FakeRecognizer implements Recognizer` with statics `availability: Availability` (default `'available'`), `installs: number`, `last: FakeRecognizer | undefined`, `reset()`, `available()`, `install()` (increments `installs`, sets `availability = 'available'`, resolves `true`); instance fields `started`, `stopped`; and helpers `say(...parts: string[])` (fires `onresult` with one result per part), `fail(code)` (fires `onerror`), `end()` (fires `onend`). Its `stop()` sets `stopped` and fires `onend`. The constructor sets `FakeRecognizer.last`.

- [ ] **Step 1: Write `dictation.fake.ts` and the failing tests**

```ts
// dictation.test.ts
const run = (lang = 'en-US') => {
  const phases: string[] = []; const texts: string[] = []; const ends: (string | undefined)[] = [];
  const s = listen(FakeRecognizer, lang, { onPhase: p => phases.push(p), onText: t => texts.push(t), onEnd: f => ends.push(f) });
  return { s, phases, texts, ends };
};
const settle = () => new Promise(r => setTimeout(r, 0));
beforeEach(() => FakeRecognizer.reset());

it('starts on-device, continuous, with interim results', async () => {
  const { phases } = run('en-GB'); await settle();
  const r = FakeRecognizer.last!;
  expect([r.started, r.processLocally, r.continuous, r.interimResults, r.lang]).toEqual([true, true, true, true, 'en-GB']);
  expect(phases).toEqual(['listening']);
});
it('reports the joined, trimmed text of all results', async () => {
  const { texts } = run(); await settle();
  FakeRecognizer.last!.say(' fix the', ' flaky test ');
  expect(texts).toEqual(['fix the flaky test']);
});
it('installs a downloadable pack, then listens', async () => {
  FakeRecognizer.availability = 'downloadable';
  const { phases } = run(); await settle();
  expect(FakeRecognizer.installs).toBe(1);
  expect(phases).toEqual(['downloading', 'listening']);
});
it('does not start when stopped during the download', async () => {
  FakeRecognizer.availability = 'downloadable';
  const { s, ends } = run(); s.stop(); await settle();
  expect(FakeRecognizer.last).toBeUndefined();
  expect(ends).toEqual([undefined]);
});
it('fails without starting when the language has no on-device pack', async () => {
  FakeRecognizer.availability = 'unavailable';
  const { ends } = run('he-IL'); await settle();
  expect(FakeRecognizer.last).toBeUndefined();
  expect(ends).toEqual(['On-device voice input is not available for he-IL.']);
});
it('stop ends once, with no failure', async () => {
  const { s, ends } = run(); await settle(); s.stop(); s.stop();
  expect(ends).toEqual([undefined]);
});
it('a denied microphone ends with a reason', async () => {
  const { ends } = run(); await settle();
  FakeRecognizer.last!.fail('not-allowed'); FakeRecognizer.last!.end();
  expect(ends).toEqual(["Microphone access was denied. Allow it for this page in the browser's site settings."]);
});
it.each(['no-speech', 'aborted'])('%s is not a failure', async code => {
  const { ends } = run(); await settle();
  FakeRecognizer.last!.fail(code); FakeRecognizer.last!.end();
  expect(ends).toEqual([undefined]);
});
it('browserRecognizer needs the on-device API', () => {
  class Old { }
  expect(browserRecognizer({ SpeechRecognition: Old })).toBeUndefined();
  expect(browserRecognizer({ webkitSpeechRecognition: Old })).toBeUndefined();
  expect(browserRecognizer({})).toBeUndefined();
  expect(browserRecognizer({ SpeechRecognition: FakeRecognizer })).toBe(FakeRecognizer);
});
it.each([
  ['fix', 3, 3, 'the test', 'fix the test'],
  ['fix ', 4, 4, 'the test', 'fix the test'],
  ['', 0, 0, 'hello', 'hello'],
  ['ab cd', 2, 2, 'x', 'ab x cd'],
  ['one two three', 4, 7, '2', 'one 2 three'],
  ['abc', 1, 2, '', 'abc'],
])('splice(%j, %i, %i, %j) is %j', (base, a, b, spoken, want) => {
  expect(splice(base, a, b, spoken)).toBe(want);
});
it('failureText', () => {
  expect(failureText('audio-capture', 'en-US')).toBe('No microphone was found.');
  expect(failureText('service-not-allowed', 'en-US')).toBe(failureText('not-allowed', 'en-US'));
  expect(failureText('network', 'en-US')).toBe('Voice input failed: network');
});
```

- [ ] **Step 2: Run and see it fail**

Run: `npx vitest run packages/web/src/dictation.test.ts`
Expected: FAIL, `dictation` has no such exports.

- [ ] **Step 3: Implement `dictation.ts`**

`listen` first asks `Rec.available({ langs: [lang], processLocally: true })`; on `downloadable` or `downloading` it reports the `downloading` phase, awaits `Rec.install(...)` and asks again; anything but `available` ends with `failureText('language-not-supported', lang)`. A `stop()` before the recogniser exists ends with no failure and prevents the start. A rejected `available`/`install` ends with `failureText` of the error's message. `splice` returns `base` unchanged for empty `spoken`; otherwise it replaces `base.slice(start, end)` and adds one space on a side only when that side is non-empty and has no whitespace at the join.

- [ ] **Step 4: Run and see it pass**

Run: `npx vitest run packages/web/src/dictation.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/dictation.ts packages/web/src/dictation.fake.ts packages/web/src/dictation.test.ts
git commit -m "feat(web): on-device speech recognition engine for dictation"
```

---

### Task 2: Microphone button in the prompt box

**Files:**
- Create: `packages/web/src/useDictation.ts`
- Modify: `packages/web/src/PromptBox.tsx`
- Modify: `packages/web/src/theme.css` (next to `.prompt-row`, line 261)
- Test: `packages/web/src/PromptBox.test.tsx`

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces:

```ts
export type DictationState = 'unsupported' | 'ready' | 'downloading' | 'listening';
export function useDictation(o: {
  onText(spoken: string): void; onFailure(reason: string): void;
  Rec?: RecognizerClass;   // default: browserRecognizer()
  lang?: string;           // default: navigator.language || 'en-US'
}): { state: DictationState; start(): void; stop(): void };
```

`start()` does nothing unless the state is `ready`. `stop()` is safe in any state. The hook stops on unmount. After `stop()` or the end of a session, a late `onText` from that session is ignored.

In `PromptBox`: a `dictate(anchor?: number)` function (Task 3 calls it with an explicit caret) records `{ base: text, start, end }` from the textarea's selection (or `anchor` for both) and calls `start()`; each `onText` calls `edit(splice(base, start, end, spoken))`.

- [ ] **Step 1: Write the failing tests** (in `PromptBox.test.tsx`; stub the browser class with `vi.stubGlobal('SpeechRecognition', FakeRecognizer)` in a `describe('dictation')` block, `FakeRecognizer.reset()` and `vi.unstubAllGlobals()` after each)

```tsx
const mic = () => screen.getByRole('button', { name: 'Dictate' }) as HTMLButtonElement;
const on = async () => { fireEvent.click(mic()); await waitFor(() => expect(FakeRecognizer.last?.started).toBe(true)); };

it('the button toggles listening and shows it', async () => {
  render(<PromptBox view={view} />);
  expect(mic().getAttribute('aria-pressed')).toBe('false');
  await on();
  expect(mic().getAttribute('aria-pressed')).toBe('true');
  expect(box().readOnly).toBe(true);
  fireEvent.click(mic());
  await waitFor(() => expect(mic().getAttribute('aria-pressed')).toBe('false'));
  expect(FakeRecognizer.last!.stopped).toBe(true);
  expect(box().readOnly).toBe(false);
});
it('puts partial text at the cursor and replaces it as it is revised', async () => {
  render(<PromptBox view={view} />);
  type('fix now'); box().setSelectionRange(3, 3);
  await on();
  FakeRecognizer.last!.say('the tess');
  await waitFor(() => expect(box().value).toBe('fix the tess now'));
  FakeRecognizer.last!.say('the test');
  await waitFor(() => expect(box().value).toBe('fix the test now'));
  fireEvent.click(mic());
  await waitFor(() => expect(box().readOnly).toBe(false));
  expect(box().value).toBe('fix the test now');
  expect(box().selectionStart).toBe('fix the test'.length);
});
it('never sends', async () => {
  render(<PromptBox view={view} />);
  await on(); FakeRecognizer.last!.say('deploy it'); FakeRecognizer.last!.end();
  await waitFor(() => expect(box().value).toBe('deploy it'));
  expect(api.sendPrompt).not.toHaveBeenCalled();
});
it('dictated slash text opens the command menu', async () => {
  vi.mocked(api.fetchCommands).mockResolvedValueOnce({ available: true, commands: [{ name: 'compact', description: 'd' }] });
  render(<PromptBox view={view} />);
  await on(); FakeRecognizer.last!.say('/comp');
  await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
});
it('is disabled with a reason where on-device recognition is missing', () => {
  vi.unstubAllGlobals();
  render(<PromptBox view={view} />);
  expect(mic().disabled).toBe(true);
  expect(mic().title).toBe('Voice input needs Chrome or Edge 139 or later');
});
it('shows the pack download', async () => {
  FakeRecognizer.availability = 'downloadable';
  FakeRecognizer.install = () => new Promise(() => {});
  render(<PromptBox view={view} />);
  fireEvent.click(mic());
  await waitFor(() => expect(screen.getByText('Downloading the speech pack…')).toBeTruthy());
});
it('shows why it failed', async () => {
  render(<PromptBox view={view} />);
  await on(); FakeRecognizer.last!.fail('not-allowed'); FakeRecognizer.last!.end();
  await waitFor(() => expect(screen.getByText(/Microphone access was denied/)).toBeTruthy());
});
it('is disabled while a request waits, and stops if one arrives', async () => {
  const { rerender } = render(<PromptBox view={view} />);
  await on();
  rerender(<PromptBox view={{ ...view, state: 'blocked' }} />);
  await waitFor(() => expect(FakeRecognizer.last!.stopped).toBe(true));
  expect(mic().disabled).toBe(true);
});
it('stops on a session switch and ignores a late result', async () => {
  const { rerender } = render(<PromptBox view={view} />);
  await on(); const r = FakeRecognizer.last!;
  rerender(<PromptBox view={{ ...view, key: 'other' }} />);
  await waitFor(() => expect(r.stopped).toBe(true));
  r.say('late words');
  expect(box().value).toBe('');
});
it('the message box has the button too', () => {
  render(<PromptBox view={{ ...view, control: 'message' }} />);
  expect(mic()).toBeTruthy();
});
```

(`FakeRecognizer.reset()` must restore the static `install`. If `SessionView`'s command type needs more fields than `name` and `description`, copy the shape used by the existing slash-menu tests in this file.)

- [ ] **Step 2: Run and see it fail**

Run: `npx vitest run packages/web/src/PromptBox.test.tsx`
Expected: the new tests FAIL (no button named "Dictate"); the existing ones pass.

- [ ] **Step 3: Implement `useDictation.ts`, the button, and the CSS**

Button: in `.prompt-row` before Send, class `mic` plus `listening` while listening, `aria-label="Dictate"`, `aria-pressed`, `disabled` when unsupported or gated, `title` = the unsupported copy or `Dictate (or hold Space)`, `onMouseDown` prevent-default so the textarea keeps focus and selection. The textarea gets `readOnly` while the state is `downloading` or `listening`. The download line is a `div.dim` under the row. Failures go through the existing `show()`. Effects stop dictation when `gated` becomes true and when `view.key` changes. When a session ends, the caret is set to the end of the dictated text.

- [ ] **Step 4: Run and see it pass**

Run: `npx vitest run packages/web/src/PromptBox.test.tsx packages/web/src/theme.css.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/useDictation.ts packages/web/src/PromptBox.tsx packages/web/src/PromptBox.test.tsx packages/web/src/theme.css
git commit -m "feat(web): microphone button dictates into the prompt box"
```

---

### Task 3: Hold Space to talk, and docs

**Files:**
- Modify: `packages/web/src/PromptBox.tsx`
- Modify: `packages/web/src/theme.css`
- Modify: `CHANGELOG.md` (under `## [Unreleased]`, an `### Added` entry)
- Modify: `README.md` (the section that describes sending a prompt from the panel)
- Test: `packages/web/src/PromptBox.test.tsx`

**Interfaces:**
- Consumes: `HOLD_MS`, `dictate(anchor?)`, and `stop()` from Task 2.

Rules, all on the textarea and only when dictation is `ready` (or already started by this hold):
- A Space keydown with no modifier, not a repeat, not composing, starts a pending hold and is otherwise left alone, so it types a space.
- Repeated Space keydowns are prevented while a hold is pending or listening was started by a hold.
- Any other keydown, a Space keyup, or a blur cancels a pending hold.
- At `HOLD_MS`: if the character before the caret is a space, remove it; call `dictate(caret)` at the resulting position.
- A Space keyup or a blur stops listening that a hold started. Listening started by the button is not affected by Space.
- While a hold is pending the button has the class `arming`.
- Where dictation is unsupported, nothing above applies.

- [ ] **Step 1: Write the failing tests** (same `describe('dictation')` block; `vi.useFakeTimers()` in these tests, `vi.useRealTimers()` after)

```tsx
const down = (init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key: ' ', ...init });
const up = () => fireEvent.keyUp(box(), { key: ' ' });
/** What the browser does for an unprevented Space: jsdom does not type. */
const typeSpace = () => { type(box().value + ' '); box().setSelectionRange(box().value.length, box().value.length); };

it('holding Space for 500 ms removes the space and listens until release', async () => {
  render(<PromptBox view={view} />);
  type('fix'); expect(down()).toBe(true); typeSpace();
  expect(mic().className).toContain('arming');
  expect(down({ repeat: true })).toBe(false);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(box().value).toBe('fix');
  expect(FakeRecognizer.last!.started).toBe(true);
  FakeRecognizer.last!.say('the test');
  await vi.advanceTimersByTimeAsync(0);
  expect(box().value).toBe('fix the test');
  up();
  expect(FakeRecognizer.last!.stopped).toBe(true);
});
it('a tap leaves one space and does not listen', async () => {
  render(<PromptBox view={view} />);
  type('fix'); down(); typeSpace();
  await vi.advanceTimersByTimeAsync(HOLD_MS - 1); up();
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(box().value).toBe('fix ');
  expect(FakeRecognizer.last).toBeUndefined();
  expect(mic().className).not.toContain('arming');
});
it('another key during the hold cancels it and is not swallowed', async () => {
  render(<PromptBox view={view} />);
  down(); typeSpace();
  expect(fireEvent.keyDown(box(), { key: 'b' })).toBe(true);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(FakeRecognizer.last).toBeUndefined();
});
it.each([{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }])('Space with %j is not a hold', async mod => {
  render(<PromptBox view={view} />);
  down(mod);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(FakeRecognizer.last).toBeUndefined();
});
it('blur stops a hold', async () => {
  render(<PromptBox view={view} />);
  down(); typeSpace();
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  fireEvent.blur(box());
  expect(FakeRecognizer.last!.stopped).toBe(true);
});
it('Space does not stop listening started by the button', async () => {
  render(<PromptBox view={view} />);
  fireEvent.click(mic()); await vi.advanceTimersByTimeAsync(0);
  down(); up();
  expect(FakeRecognizer.last!.stopped).toBe(false);
});
it('holding Space repeats as usual where dictation is unsupported', () => {
  vi.unstubAllGlobals();
  render(<PromptBox view={view} />);
  down();
  expect(down({ repeat: true })).toBe(true);
});
```

- [ ] **Step 2: Run and see it fail**

Run: `npx vitest run packages/web/src/PromptBox.test.tsx`
Expected: the seven new tests FAIL; the rest pass.

- [ ] **Step 3: Implement the hold in `PromptBox.tsx` and the `arming` style**

Keep the hold in a ref (`{ timer, byHold }`), cleared on unmount. Add `onKeyUp` and `onBlur` to the textarea; the Space handling goes at the top of the existing `onKeyDown`, after the `isComposing` check, and must not change the slash-menu keys.

- [ ] **Step 4: Run and see it pass**

Run: `npx vitest run packages/web/src/PromptBox.test.tsx`
Expected: PASS.

- [ ] **Step 5: Changelog and README**

Changelog, under `## [Unreleased]`:

```markdown
### Added

- Voice input in the prompt box: click the microphone button, or hold Space for half a second, and speak. The text is recognised on your machine by the browser and is never sent by voice. Needs Chrome or Edge 139 or later.
```

README: two or three sentences in the prompt section saying the same, plus that the first use may download the browser's speech pack and that Firefox and Safari show the button disabled.

- [ ] **Step 6: Whole suite and types**

Run: `npm test && npm run build`
Expected: all tests pass; the build ends with no TypeScript error.

- [ ] **Step 7: Commit**

```bash
git add packages/web/src/PromptBox.tsx packages/web/src/PromptBox.test.tsx packages/web/src/theme.css CHANGELOG.md README.md
git commit -m "feat(web): hold Space to dictate; docs for voice input"
```

---

## After the tasks: check by hand

In real Chrome, against a build of this branch (not Ben's running service on port 4777 without his go-ahead): button toggle, Space hold, a tap of Space while typing fast, denied microphone permission, first-use pack download, and the disabled button in Firefox.
