# Nemotron: an optional local dictation engine

Date: 2026-12-15. Size: a project, service and web packages.

Background, measurements and the spike are in `docs/handover/2026-12-14-voice-input.md`. The first engine (the
browser's on-device Web Speech) is described in `docs/superpowers/specs/2026-12-14-voice-web-speech-design.md`,
and the Settings tab in `docs/superpowers/specs/2026-12-14-settings-tab-design.md`.

## Intent

Dictation into the prompt box works today through the browser's on-device speech recognition. It needs Chrome or
Edge 139 or later, writes no punctuation and gets technical terms wrong: in Ben's test it dropped "Kubernetes"
from a sentence that NVIDIA's Nemotron streaming model, run locally, transcribed correctly twice. Ben wants
Nemotron as a second engine that the service runs itself: added from the Settings tab on request, chosen in
configuration, and usable in browsers that have no on-device Web Speech.

## Goals

- A Voice section on the Settings tab: choose the engine, add Nemotron, see download progress, remove it.
- Adding downloads the native speech library and the model onto the user's machine. Neither is in the
  repository, the release tarball or the package's dependencies.
- With Nemotron in use, the mic button and the Space hold behave as they do today. The text has punctuation and
  capitals and appears while the user speaks.
- The engine choice is saved in `config.json` and applies at once, with no reinstall and no restart.
- Audio never leaves the machine and is never written to disk or to a log.

## Non-goals

- Languages other than English. The multilingual Nemotron 3.5 model was tried on 2026-12-15 and rejected: Hebrew
  was unusable and English was no better and slower.
- A choice between models, or between the model's delay variants.
- Vocabulary hints from project or branch names.
- Dictation from a page that is not served from `127.0.0.1` or `localhost`.
- Windows. Proxy support for the download. Resuming an interrupted download.
- Changes to `0v5rvi5w doctor`.

## Anti-goals

- A normal install must not grow: no new runtime dependency, no native code in the tarball.
- The dashboard must not stall while someone dictates. Decoding never runs on the service's own thread.
- Nothing downloaded is run or loaded before its checksum matched a value stored in our code.
- A page on another origin must not be able to open the audio socket, start a download or remove the engine.
- The screen must never say "installed" for an engine that cannot load on this machine.
- The decoder must not hold its memory (about 1 GB) while nobody dictates.

## Decisions

Decided by Ben:

- Web Speech stays the default engine. Nemotron is optional and added from the UI.
- The engine choice is service-wide, saved in `config.json`.
- The licence is shown as a line with a link next to the Add button. There is no tick box.
- Add is offered on every machine for which a prebuilt library exists (Linux and macOS, x64 and arm64), with
  no "untested" label.
- The English model, `sherpa-onnx-nemotron-speech-streaming-en-0.6b-int8-2026-01-14`.
- Approach 1 below.
- From the first voice phase, unchanged: the mic button toggles, Space held for 0.5 s talks, filler words stay,
  dictation never sends the prompt.

Everything else in this document is the author's call, open to correction.

## Approaches

1. **The service fetches the library and the model on Add, and runs a decoder child process (chosen by Ben).**
   Keeps the install light, makes Add and Remove do what they say, and reuses the protocol the spike proved.
   The cost is our own download, verify, unpack and remove code.
2. **The library as an optional dependency of the package; only the model is downloaded.** Less code, but
   every install pulls about 35 MB of native code for a feature most users never turn on, npm skips a failed
   optional dependency silently, and Remove could not remove the library.
3. **Run sherpa-onnx's own prebuilt server program.** No decoder code of ours, but its own protocol and port,
   larger per-platform archives, and no control over loading, idle unload or the origin check.

## Behaviour

### The Voice section

Below Service on the Settings tab.

```
Voice
  Engine      (•) Browser (on-device)   ( ) Nemotron                    saved to config.json
  Nemotron    not installed                                             [ Add Nemotron ]
              English only. Downloads about 480 MB, uses about 700 MB of disk
              and about 1 GB of memory while you dictate.
              Model licensed by NVIDIA Corporation under the NVIDIA Open Model License (link).

  while adding:   Downloading the model: 212 of 469 MB                  [ Cancel ]
                  Unpacking… / Checking that it loads…
  once added:     installed, 700 MB                                     [ Remove ]
  on failure:     Could not add Nemotron: <reason>                      [ Retry ]
  no library:     not available on this machine (<platform> <arch>)
```

- **Engine** is a radio pair. A click saves and applies it at once; it is not part of the Service form and
  its Save button. Nemotron can be chosen before it is installed.
- **The engine a page really uses** is the saved one when it can run there, otherwise the other one when that
  can run, otherwise none (the mic button is disabled with the reason, as today). Nemotron can run when it is
  installed and the page can capture audio; the browser engine can run when `browserRecognizer()` finds it.
  When the page uses the engine that is not the saved one, the mic button's title says which and why, and the
  Voice section shows a note at the Engine row (for example "Nemotron is not installed: using the browser
  engine").
- **Add** is refused before any download, with the reason, when `tar` or `bzip2` is missing or the disk has
  less than 1.5 GB free. The steps are: download the library, download the model, verify, unpack, start the
  decoder once to check that the model loads, then mark it installed. A failure at any step leaves nothing
  behind and shows the reason with Retry.
- **Progress** is kept by the service, so a reload or a second tab shows the same state. A service restart
  during a download discards it; the section then shows "not installed".
- **Cancel** stops the download and deletes what was fetched.
- **Remove** stops the decoder and deletes the folder. The saved engine is not changed.
- **An installed engine that stops loading** (files deleted by hand, a changed system library) is found at the
  next dictation, not at service start: checking at start would cost 2 s and 1 GB each time. That dictation
  fails with the reason, Nemotron's state becomes `failed` ("installed, but it could not be loaded: <reason>")
  with Remove and Retry, where Retry removes and adds again, and pages fall back to the browser engine with
  the note. The state is held in memory, so after a service restart it reads "installed" again until the next
  dictation finds the same fault.
- The licence link goes to NVIDIA's agreement page. The notice wording is the one the licence gives.

### Dictating with Nemotron

- Starting: the page asks for the microphone and opens the audio socket at the same moment. The model takes
  about 2 s to load after idle time; audio is recorded from the first moment and held by the service until the
  decoder is ready, so no words are lost and the text catches up.
- While speaking: partial text replaces the dictated span in the box, exactly as with the browser engine.
- Stopping (button click or Space released): capture stops, and the box stays in a "finishing" state until the
  final text arrives. Normally that is about 0.2 s. On a busy machine it can be many seconds: the partial text
  keeps updating meanwhile, and Escape or the mic button cancels, keeping the text delivered so far.
- If no message arrives for 15 s while finishing, dictation ends with "Nemotron stopped answering" and keeps
  the text so far.
- One dictation at a time for the whole service. A second one (another tab) fails at once with "Dictation is
  already in use in another tab".
- Microphone refusal and a missing microphone give the same messages as the browser engine.
- A dictation longer than 10 minutes is ended as if stopped.

## How it is built

### Configuration

`config.json` gets `voiceEngine`: `"browser"` (default, also for a missing or unknown value) or `"nemotron"`.
It is written with the Settings tab's safe write (atomic, at the real path, keeping mode and unknown keys), and
the running configuration is updated in the same step.

### On disk

`$XDG_DATA_HOME/0v5rvi5w/voice/` (default `~/.local/share/0v5rvi5w/voice/`):

```
node_modules/sherpa-onnx-node/              the library's JavaScript, Apache-2.0
node_modules/sherpa-onnx-<os>-<arch>/       the native files for this machine
model/                                      encoder, decoder, joiner, tokens
installed.json                              written last; its presence means "installed"
```

Downloads and unpacking happen in a sibling `voice.partial/`, renamed to `voice/` at the end. A leftover
`voice.partial/` is deleted when the service starts. `0v5rvi5w uninstall` treats the voice folder as it treats
the state folder today.

### What is downloaded

Pinned in one module, each with its URL, size and checksum:

- `sherpa-onnx-node` 2.0.4 and the one of `sherpa-onnx-linux-x64`, `-linux-arm64`, `-darwin-x64`,
  `-darwin-arm64` 2.0.4 that matches the machine, from `registry.npmjs.org`, checked against npm's `sha512`
  integrity value.
- The model archive from the `asr-models` release of `k2-fsa/sherpa-onnx`, 468,994,262 bytes, `sha256`
  `e4d001a058a6f736fa4f59accfd61bd03465fd2f8b4a8864079b2c3f86c74ac8`.

Archives are unpacked with the system's `tar` into the fresh partial folder, only after the checksum matched.
The model's `test_wavs` are not kept.

### Service

- **Voice state and actions.** `GET /api/voice` (needs the `x-0v5rvi5w` header, like the settings route)
  returns the saved engine and Nemotron's state: `unsupported`, `absent`, `adding` (with step, bytes received
  and total), `installed` (with size on disk) or `failed` (with reason). `POST` routes for setting the engine,
  add, cancel and remove pass `controlAllowed`. The Settings tab polls the state while it shows `adding`.
- **Decoder process.** A script in the service's own `dist`, started with the service's Node binary, that
  loads the library from the voice folder and decodes one stream at a time with 4 CPU threads. The recogniser
  settings are the spike's: features at 16 kHz with 80 dimensions; a transducer model from `encoder.int8.onnx`,
  `decoder.int8.onnx`, `joiner.int8.onnx` and `tokens.txt`; provider `cpu`; no endpoint detection. The service
  starts it on the first dictation and stops it after 5 minutes without one, and when the service exits. If it
  dies, the dictation in progress fails with a message and the next one starts it again. On macOS the library
  may need `DYLD_LIBRARY_PATH` set for the child; the builder verifies what is needed.
- **Audio socket.** `ws://<host>/api/voice/stream`. The upgrade is accepted only when `Origin` is exactly
  `http://127.0.0.1:<port>` or `http://localhost:<port>`; every other upgrade keeps today's rule (no `Origin`
  at all, for the VS Code extension). Protocol, from the spike: binary frames of Float32 little-endian mono
  16 kHz audio, about 100 ms each; the service sends `{"partial": text}` when the text changes; the text
  frame `end` makes the service append 0.8 s of silence, flush, send `{"final": text}` and close. Closing the
  socket early cancels. Failures are sent as `{"failure": reason}` before closing. Frames larger than one
  second of audio, and unknown text frames, close the socket.

### Web

- **Capture.** `getUserMedia` and an `AudioWorklet` deliver 16 kHz mono frames. The worklet resamples from
  whatever rate the audio context runs at; the page does not rely on the browser granting a 16 kHz context
  (Firefox is reported to refuse a microphone stream at a different rate; not verified). On stop, the media source node
  is disconnected, the worklet's message handler is cleared and the tracks are stopped (the spike lost a bug
  to this).
- **One shape for both engines.** The Nemotron engine implements the same `listen`-style contract as
  `dictation.ts` (`Handlers`: phase, text so far, one end with an optional failure), so `PromptBox` keeps its
  logic. `useDictation` picks the engine by the rule above and gains the "finishing" state.
- **Knowing the engine.** The page reads `GET /api/voice` when it loads and again after any change made in
  the Voice section. Another open tab learns of a change when it is reloaded.

## Left to the builder

- Module and function names, the shape of the JSON bodies, how the service and the decoder exchange audio
  (Node's IPC channel or pipes), the poll interval, and the exact wording of messages not given above.
- Styling of the Voice section, following the classes the Settings tab already has.
- How the disk-space and `tar`/`bzip2` checks are done on each platform.

## Testing

- Unit tests with injected fakes for the network, `tar`, the file system and the child process: the add steps
  in order, every failure leaving nothing behind, cancel, remove, checksum mismatch, the origin rule on the
  upgrade, the socket protocol, idle stop, a decoder that dies, the engine rule in the page, the finishing
  state and its cancel.
- No automated test downloads the library or the model, and CI never does.
- One manual check, recorded in the pull request: add from the UI, dictate, let it idle out, dictate again,
  remove. On Linux x64 in Chrome, and the dictation part in Firefox as well, since browsers without Web Speech
  are a reason for the feature. Safari and other platforms as someone can run them; they do not block.

## Documentation

README: a short "Voice input" part covering the two engines, what Add downloads and where, the licence notice
with its link, and how to remove it. CHANGELOG under Unreleased.

## Licence note

The model's weights are under the NVIDIA Open Model License (version of 2025-10-24). As read from NVIDIA's
page: use, including commercial use, is allowed at no charge; the licence is accepted by using the model; the
duties to pass on a copy of the agreement and a notice file fall on whoever distributes the model. This project
does not distribute it: the user's machine downloads it from the sherpa-onnx release. That reading comes from a
summary of the page and is not legal advice. The library is Apache-2.0.
