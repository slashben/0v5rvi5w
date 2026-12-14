# Voice input for the prompt box: handover

Date: 2026-12-14. Status: research and spikes done, direction decided, nothing designed or built in the product yet.

This document hands the work to whoever designs and builds the feature. It records what was decided, what the
evidence is, and what is still open.

## Goal

Dictate a prompt into the dashboard's prompt box by voice, the way Claude Code's `/voice` and the Claude apps
allow, without sending audio off the machine by default.

## Decision

Ben decided on 2026-12-14:

1. **Default engine: the browser's Web Speech API in on-device mode** (`processLocally = true`). No install, no
   model handled by us.
2. **Optional engine: Nemotron streaming, run by the service.** The user adds it from the UI (the model is
   downloaded on request), and switches between engines in configuration.

The in-browser model engines (Moonshine, Whisper through Transformers.js) are dropped.

## Why

### Claude's own voice-to-text cannot be reused

Claude Code's `/voice` streams audio to Anthropic's servers and works only with a claude.ai sign-in. Its
documentation describes no API, SDK, flag or hook that exposes transcription to other tools
(<https://code.claude.com/docs/en/voice-dictation>). Not checked: the Claude desktop and mobile apps, and
whether the Anthropic API has an audio endpoint.

One idea worth copying from it: it adds the project name and the git branch name as recognition hints.

### Measurements on the development laptop

Machine: 12-thread Intel laptop with Iris Xe graphics, Linux, Chrome 159. Clip: a 6.6 s public-domain test
recording that ships with the Nemotron model. "Wait" is the time from the end of the audio to the final text.

| Engine | Runs in | Wait | Notes |
|---|---|---|---|
| Nemotron streaming 0.6b int8 | Node service, 4 CPU threads | about 0.15 s with a live microphone | Partial text while speaking; decodes about 5x faster than real time; model loads in about 2 s |
| Moonshine tiny | Browser, WASM | about 0.35 s | English only |
| Moonshine base | Browser, WASM | about 0.6 s | English only |
| Whisper base | Browser, WASM | about 1.7 s | Multilingual |
| Whisper base | Browser, WebGPU | about 1.2 s | |
| Moonshine base | Browser, WebGPU | about 1.2 s | Slower than WASM on this GPU |

All of them transcribed the clean test clip correctly. The clip does not separate them; real speech does.

### Ben's test with his own voice

Ben read the same passage of about 17 s to every engine. The passage had a company name, a threat-actor name and
terms such as "Kubernetes ARC" and "GitHub hosted runners". The passage itself is not recorded here.

| Engine | Wait | Result |
|---|---|---|
| Nemotron streaming | 0.15 s | Whole passage right, including both names; one stray comma |
| Web Speech, on-device | about 0.02 s | Two short phrases wrong ("GitHub hosted" and "it is"); names right; no punctuation |
| Web Speech, default mode | about 0.02 s | Three terms wrong; no punctuation |
| Whisper base (WebGPU) | 1.9 s | Three errors, including the company name |
| Moonshine base (WASM and WebGPU) | 1.6 to 2.2 s | Three errors per run, both names wrong |
| Whisper small (WebGPU) | 5.0 s | Four errors |
| Moonshine tiny (WebGPU) | 1.6 s | Most of the passage wrong |

This is one passage from one speaker. It is a strong signal and not a benchmark.

## The two engines

### Web Speech, on-device (default)

- Set `recognition.processLocally = true`. With the default `false` the browser decides whether audio goes to a
  remote service, so the product must never start recognition without the flag.
- Before starting, call `SpeechRecognition.available({ langs, processLocally: true })`. If it answers
  `downloadable`, call `SpeechRecognition.install(...)` to fetch the language pack. With no pack, `start()`
  fails with `language-not-supported`; it does not fall back to remote.
- Available in desktop Chrome and Edge from version 139. Not in Firefox or Safari as far as the research found.
  A Brave bug where `install()` never resolves was reported. The product needs a clear "not available in this
  browser" state that points to the Nemotron option.
- No punctuation or sentence capitals in the output.
- Reference: <https://developer.mozilla.org/docs/Web/API/SpeechRecognition/processLocally>.
- It worked in Ben's Chrome on Linux. Not tried on macOS or in other browsers.

### Nemotron streaming (optional)

- Library: `sherpa-onnx-node` 2.0.4, a native addon with prebuilt binaries for Linux x64 and arm64, macOS x64
  and arm64, and Windows. The Linux x64 binary package is 35 MB. Only Linux x64 was run.
- Model: `sherpa-onnx-nemotron-speech-streaming-en-0.6b-int8-2026-01-14`, from the `asr-models` release of
  <https://github.com/k2-fsa/sherpa-onnx>. The download is 447 MB and unpacks to 633 MB.
- Licence: the weights are under the NVIDIA Open Model License, which is not an OSI open-source licence. The
  plan is to download them onto the user's machine on request and never ship them in the repository or the
  release tarball. Read the licence before building the download.
- English only.
- Protocol used in the spike: a WebSocket; the browser sends Float32 mono 16 kHz PCM in 100 ms frames while the
  key is held, the service answers with partial text, and a text frame `end` returns the final text. About
  0.8 s of silence is appended before finishing so the last word is flushed.
- Vocabulary hints (hotwords) were not tried.

## The spike

Branch `spike/voice`, folder `spikes/voice/`. Throwaway code: no tests, not wired into the product.

- `server.mjs`: static page plus the Nemotron WebSocket, on `127.0.0.1:4790`.
- `public/index.html`: engine picker, push-to-talk (button or Space), a results table, and a "Run test clip"
  button that needs no microphone.
- `bench-nemotron.cjs`, `bench-tjs.mjs`: timings in Node.
- `cdp-test.mjs`: drives a headless Chrome with a fake microphone through the page.

To run it: `npm install` in `spikes/voice/`, download and unpack the model into `spikes/voice/models/`, then
`node server.mjs`. `models/` and `node_modules/` are ignored by git.

A capture detail that cost a bug: on stop, disconnect the media source node and clear the worklet's message
handler. Disconnecting only the worklet node leaves it delivering silent frames into the next recording.

## Open questions for the design

1. **Interaction in the prompt box.** Push-to-talk key or a microphone button, or both; where the partial text
   shows; whether dictated text is appended at the cursor; that voice never sends the prompt by itself.
2. **Adding Nemotron from the UI.** Where the model and the native library live on disk, how download progress
   and failure are shown, how it is removed, and whether the native library is an optional dependency of the
   service or fetched together with the model.
3. **Configuration.** The service reads `~/.config/0v5rvi5w/config.json`. Decide the setting name and whether
   the UI can write it.
4. **When the default is unavailable.** What a Firefox or Safari user sees.
5. **Microphone permission and remote access.** Browsers allow the microphone only on `localhost` or HTTPS.
   This matters for remote access to the dashboard (issue #17).
6. **Memory.** The loaded Nemotron model stays in the service's memory. Decide whether to load it on first use
   and unload it after idle time; the service was recently made lighter when idle (issue #39).
7. **Vocabulary hints.** Whether to pass the project and branch names as hints, and whether either engine
   supports that well.
8. **macOS.** Neither engine has been tried there.
9. **Other languages.** Web Speech on-device supports a limited set of languages; Nemotron is English only.

## Not covered by the research

Nothing was verified about how comparable tools do voice input (Aider, the VS Code Speech extension, Handy,
nerd-dictation), about Vosk or faster-whisper, or about cloud providers other than Deepgram. Cloud
transcription is not part of the decided direction.
