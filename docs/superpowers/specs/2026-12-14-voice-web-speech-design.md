# Voice input in the prompt box, step 1: on-device Web Speech

Date: 2026-12-14. Size: a small change, web package only.
Background and evidence: `docs/handover/2026-12-14-voice-input.md`.

## Intent

Dictate a prompt into the dashboard's prompt box instead of typing it, without audio leaving the machine. This
step ships the default engine only: the browser's Web Speech API in on-device mode. The optional Nemotron engine
is a later, separate design.

## Goals

- Dictate into the prompt box with a microphone button or by holding Space.
- Audio is recognised on the device. Recognition is never started without `processLocally = true`.
- Typing, slash commands and sending keep working exactly as today.

## Non-goals

- Nemotron, a settings screen, writing `config.json`, any change to the service.
- Vocabulary hints, punctuation fixing, voice commands ("send", "new line").
- Dictation outside the prompt box (ask cards, the new-session form).

## Anti-goals

- Voice must never send the prompt. Sending stays Enter or the Send button.
- No fallback to the browser's remote recognition, in any state.
- Holding Space must never leave a run of spaces in the box.

## Approaches

1. **A `useDictation` hook wrapping `SpeechRecognition`, used by `PromptBox` (chosen).** The hook owns the
   browser API and its states; the prompt box owns the triggers and where text goes. The browser API is behind
   one small interface, so tests fake it, and the Nemotron engine can later sit behind the same interface.
2. **Everything inline in `PromptBox.tsx`.** Fewer files, but the component already carries slash-menu, gating
   and send logic, and the recognition lifecycle would be hard to test there.
3. **Capture audio ourselves (worklet, as in the spike) and feed it to recognition.** Not needed: Web Speech
   takes the microphone itself. Only the Nemotron engine needs our own capture.

Ben handed over the how; approach 1 is my call.

## Behaviour

### Microphone button

- Sits in the prompt row, before Send. `aria-label` "Dictate", `aria-pressed` while listening.
- Click starts listening; click again stops. Listening also ends when the browser reports the end of speech.
- Uses mousedown-prevent-default like the slash menu, so the textarea keeps focus and its cursor position.

### Holding Space

- Active only while the textarea has focus, and not during IME composition.
- The first Space keydown types a space as usual. Repeated keydowns (`e.repeat`) are swallowed.
- When the hold reaches **500 ms**, the space typed by this hold is removed and listening starts. Releasing
  Space stops it. A blur or a lost keyup also stops it.
- A release before 500 ms leaves the one space and does nothing else.
- While the hold is pending the microphone button shows a "arming" state, so the user sees when to speak.

### Text

- Dictated text is inserted at the cursor position that was current when listening started (replacing a
  selection if there was one), through the existing `edit()` path. The slash menu and the unknown-command
  check therefore apply to dictated text as they do to typed text.
- Partial results are shown live in place and replaced as they are revised; the final result stays. A space is
  added between existing text and dictated text when neither side has one.
- The textarea is read-only while listening, so typing cannot fight the live text. (My call.)
- Stopping keeps whatever text has been recognised so far.

### States

| State | Button | Note |
|---|---|---|
| Unsupported (no `SpeechRecognition`, or no `processLocally`/`available`) | disabled, title "Voice input needs Chrome or Edge 139 or later" | Holding Space types spaces as it does today |
| Ready | enabled | |
| Arming (Space held under 500 ms) | highlighted | |
| Downloading language pack | busy, line "Downloading the speech pack…" below the box | `available()` answered `downloadable`; `install()` is running; listening starts when it resolves if the trigger is still held or toggled on |
| Listening | pressed | |
| Failed | enabled | Reason shown through the existing `useFailure` line: microphone denied, language not supported on-device, or the browser's error text |

- Gated box (a request is waiting): button disabled and Space hold inactive, as for typing. If the box becomes
  gated while listening, listening stops.
- The message route (`control: message`) gets dictation too; it is still a text box.
- Switching to another session stops listening.

### Language

`navigator.language`, falling back to `en-US`. If the browser has no on-device pack for it and cannot download
one, the failure line says so. No language setting in this step. (My call.)

## Constraints

- Web package only; no new runtime dependency.
- The on-device flag is set in exactly one place, and `start()` is reachable only through it.
- Tests run in jsdom, which has no `SpeechRecognition`: the hook takes the recogniser constructor as an
  injectable argument (default: the browser's), and tests pass a fake.
- Themes: the button uses existing theme variables.

## Left to the builder

- File and identifier names, the button's glyph and CSS.
- The exact shape of the engine interface, as long as it carries: availability, start, stop, partial text,
  final text, error.
- Changelog and README wording.

## To verify by hand before merge

Real Chrome on Linux: button toggle, Space hold, a tap of Space while typing, denied microphone permission,
first-use pack download, and the disabled state in Firefox.
