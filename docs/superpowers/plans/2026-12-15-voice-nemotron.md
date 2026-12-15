# Nemotron Dictation Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An optional local dictation engine (NVIDIA Nemotron through `sherpa-onnx-node`) that the service downloads on request, runs in a child process, and that the prompt box uses through a same-origin audio WebSocket.

**Architecture:** The service gets a `voice/` folder: pins, an installer with injected network/tar/fs, a decoder child script with a host that starts it on demand and stops it when idle, a facade (`Voice`) behind `/api/voice*`, and an audio socket at `/api/voice/stream`. The web package gets a Voice section in Settings, microphone capture with its own resampler, a Nemotron engine with the same contract as `dictation.ts`, and an engine rule in `useDictation`.

**Tech Stack:** TypeScript, Node 22 (`fetch`, `child_process.fork`, `fs.statfs`), `ws` (already a dependency), Preact, vitest + jsdom + `@testing-library/preact`. No new dependency in any `package.json`.

**Spec:** `docs/superpowers/specs/2026-12-15-voice-nemotron-design.md`. The spike it refers to is untracked at `/home/ben/projects/0v5rvi5w/.worktrees/voice-spike/spikes/voice/` (`server.mjs`, `public/index.html`); read it, do not copy files from it.

## Global Constraints

- No new entry in any `dependencies`, `optionalDependencies` or `devDependencies`. Nothing native in the tarball (`npm run pack:check` must still pass).
- Decoding never runs in the service process.
- Nothing downloaded is unpacked, loaded or run before its checksum matched the pinned value.
- No automated test contacts the network beyond `127.0.0.1`, and none downloads the library or the model.
- Audio is never written to disk or logged.
- Mutating routes pass `controlAllowed`; `GET /api/voice` needs `x-0v5rvi5w: 1`; the audio upgrade needs `Origin` exactly `http://127.0.0.1:<port>` or `http://localhost:<port>`.
- Exact values: config key `voiceEngine` (`"browser"` default, `"nemotron"`); folder `$XDG_DATA_HOME/0v5rvi5w/voice` (default `~/.local/share/0v5rvi5w/voice`), partial folder `voice.partial`; library `sherpa-onnx-node` 2.0.4; model `sherpa-onnx-nemotron-speech-streaming-en-0.6b-int8-2026-01-14`, 468,994,262 bytes, sha256 `e4d001a058a6f736fa4f59accfd61bd03465fd2f8b4a8864079b2c3f86c74ac8`; 4 CPU threads; idle stop 5 minutes; free disk needed 1.5 GB; 0.8 s of silence on `end`; frame limit 16,000 samples; dictation limit 10 minutes; finishing gives up after 15 s without a message.
- Messages fixed by the spec, verbatim: `Dictation is already in use in another tab`, `Nemotron stopped answering`, `Nemotron is not installed: using the browser engine`, `installed, but it could not be loaded: <reason>`, `Could not add Nemotron: <reason>`, `not available on this machine (<platform> <arch>)`, `Model licensed by NVIDIA Corporation under the NVIDIA Open Model License`.
- Commits: plain `git commit -m "..."`. No Co-Authored-By, no AI attribution. The repo is public: no real names, addresses or dictated test sentences in any file.
- Service tests sit next to the code as `*.test.ts`; web tests as `*.test.ts(x)`. Run one file with `npx vitest run <path>`, everything with `npm test`, types with `npm run build`. `claudePathFor` in `packages/service/src/commands.test.ts` fails on this machine on `main` too; it is not this branch's failure.

## Review Focus

1. The tab is closed or reloaded in the middle of a dictation (socket closes with no `end`): the stream is freed, and the next dictation is not refused as "in use". Test in Task 6.
2. The audio socket is opened while Nemotron is absent, being added, or failed: one `{"failure": …}` and a close, never a hang. Test in Task 6.
3. Remove or Cancel is pressed while a dictation or the load check is running: the decoder is stopped first, the dictation ends with a failure, the folder is gone. Tests in Tasks 3 and 5.
4. The network drops or the disk fills during Add: state `failed` with the reason, `voice.partial` deleted, Retry works. Test in Task 3.
5. The microphone is refused after the socket is open: the socket is closed, so the service's single stream is free. Test in Task 9.
6. `config.json` is not valid JSON when the Engine radio is clicked: the click is refused with the Settings tab's message and the file is untouched. Test in Task 1.

## File Structure

```
packages/service/src/
  config.ts                 + voiceEngine, dataDir
  configfile.ts             new: the safe read-modify-write of config.json, moved out of settings.ts
  voice/pins.ts             what is downloaded, per platform
  voice/net.ts              download to a file with hashes, progress and abort
  voice/installer.ts        add / cancel / remove / state
  voice/decoder.ts          child script: loads the library, decodes one stream
  voice/decoderhost.ts      starts, feeds, idles out and restarts the child
  voice/voice.ts            facade for the routes: view, setEngine, add, cancel, remove
  voice/stream.ts           the audio WebSocket
packages/web/src/
  voiceApi.ts               fetch helpers and the shared voice state hook
  VoiceSettings.tsx         the Voice section
  resample.ts               any rate to 16 kHz frames
  capture.ts                microphone to frames
  nemotron.ts               the engine, same contract as dictation.ts `listen`
  engine.ts                 which engine a page uses
```

---

### Task 1: `voiceEngine` in the config, and one safe writer for `config.json`

**Files:**
- Create: `packages/service/src/configfile.ts`, `packages/service/src/configfile.test.ts`
- Modify: `packages/service/src/config.ts`, `packages/service/src/config.test.ts`, `packages/service/src/settings.ts`

**Interfaces:**
- Produces:
  - `config.ts`: `export type VoiceEngine = 'browser' | 'nemotron'`; `Config` gains `voiceEngine: VoiceEngine` and `dataDir: string` (`join(env.XDG_DATA_HOME || join(home, '.local', 'share'), '0v5rvi5w')`).
  - `configfile.ts`: `export function patchConfigFile(env: NodeJS.ProcessEnv, home: string, patch: (raw: Record<string, unknown>) => void): { ok: true } | { ok: false; reason: string }`. Reads the file at its real path, refuses with the three existing `reason` strings from `settings.ts` (`config.json could not be read (…)`, `config.json is not a JSON object; repair it by hand`, `config.json could not be written (…)`), applies `patch` to the parsed object (or `{}` when there is no file), writes atomically keeping the mode.

- [ ] **Step 1: Failing tests.** In `config.test.ts`: `voiceEngine` is `'browser'` for a missing key, for `"whisper"` and for `7`, and `'nemotron'` for `"nemotron"`; `dataDir` honours `XDG_DATA_HOME` and defaults to `<home>/.local/share/0v5rvi5w`. In `configfile.test.ts` (temp dirs): a patch on a file with an unknown key keeps that key; no file creates one; a file holding `[1]` or `{bad` returns `{ ok: false, reason: 'config.json is not a JSON object; repair it by hand' }` and the bytes on disk are unchanged; a file reached through a symlink is written at its real path and the link survives; mode `0600` is kept.
- [ ] **Step 2:** `npx vitest run packages/service/src/config.test.ts packages/service/src/configfile.test.ts`. Expected: FAIL (`patchConfigFile` missing, `voiceEngine` undefined).
- [ ] **Step 3:** Implement both, then make `Settings.save` call `patchConfigFile` for its write (its patch sets `port`, `configDirs`, `defaultWorkspace` as today) and map `{ ok: false, reason }` to `{ ok: false, field: 'file', reason }`.
- [ ] **Step 4:** `npx vitest run packages/service/src/config.test.ts packages/service/src/configfile.test.ts packages/service/src/settings.test.ts`. Expected: PASS, with `settings.test.ts` unchanged.
- [ ] **Step 5:** `git commit -m "refactor(service): one safe writer for config.json; voiceEngine and dataDir in the config"`

### Task 2: Pins and the download primitive

**Files:**
- Create: `packages/service/src/voice/pins.ts`, `pins.test.ts`, `net.ts`, `net.test.ts`

**Interfaces:**
- Produces, `pins.ts`:
  - `export interface Pin { name: string; url: string; algo: 'sha256' | 'sha512'; digest: string; bytes?: number }` (`digest` is hex for sha256 and base64 for sha512, as npm publishes it).
  - `export const MODEL: Pin` (name `model`, url `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-speech-streaming-en-0.6b-int8-2026-01-14.tar.bz2`, sha256 and bytes from Global Constraints).
  - `export const LIBRARY: Pin` (`sherpa-onnx-node`, `https://registry.npmjs.org/sherpa-onnx-node/-/sherpa-onnx-node-2.0.4.tgz`, sha512 `VAwp1vsgjFH7k9OyLiAldKujzEGW7fUqXxBLgYfxIA4nQoJL5sHbpuMA+xfT0bo6XIIlOMPQUMTHaVR96++BhA==`).
  - `export function nativePin(platform: string, arch: string): Pin | undefined` for `linux`/`darwin` × `x64`/`arm64`, name `sherpa-onnx-<platform>-<arch>`, url `https://registry.npmjs.org/<name>/-/<name>-2.0.4.tgz`, sha512:
    - linux-x64 `jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ==`
    - linux-arm64 `iou2bxfwlEhQ+mx5D44dBL3RtpkZGdPmpFUrNEy2wORZRVJHZKSI4o+GyafWw/IkCpRF9eCGGZtFM0K1Nx6eMA==`
    - darwin-x64 `5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q==`
    - darwin-arm64 `s4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q==`
  - The spec asks for a pinned size for each download; npm publishes none for a tarball, so library pins carry no `bytes` and the progress total for them comes from `Content-Length`.
- Produces, `net.ts`: `export function download(pin: Pin, dest: string, onBytes: (received: number, total: number) => void, signal: AbortSignal): Promise<void>`. Streams to `dest` while hashing; rejects with `Error('checksum mismatch for <name>')` (and deletes `dest`) when the digest or a pinned `bytes` differs; rejects with the HTTP status on a non-200; rejects on abort.

- [ ] **Step 1: Failing tests.** `pins.test.ts`: `nativePin('win32','x64')`, `('linux','ia32')` are `undefined`; the four supported pairs give the names and digests above; every pin URL is `https://` on `registry.npmjs.org` or `github.com`. `net.test.ts` against an `http.createServer` on `127.0.0.1` (the test builds pins pointing at it): a matching sha256 leaves the file with the served bytes and reports a last `onBytes(n, n)`; a wrong digest rejects with `checksum mismatch for x` and leaves no file; a right digest with wrong `bytes` rejects the same way; a 404 rejects with a message containing `404`; a redirect is followed; aborting mid-body rejects and leaves no file.
- [ ] **Step 2:** `npx vitest run packages/service/src/voice`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement with global `fetch`, `node:crypto` and a write stream.
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(service): pinned voice downloads and a checksummed download"`

### Task 3: The installer

**Files:**
- Create: `packages/service/src/voice/installer.ts`, `installer.test.ts`

**Interfaces:**
- Consumes: `Pin`, `MODEL`, `LIBRARY`, `nativePin`, `download`.
- Produces:
  ```ts
  export type NemotronState =
    | { state: 'unsupported'; platform: string }                       // "<platform> <arch>"
    | { state: 'absent' }
    | { state: 'adding'; step: 'library' | 'model' | 'unpacking' | 'checking'; received: number; total: number }
    | { state: 'installed'; bytes: number }
    | { state: 'failed'; reason: string; installed: boolean };         // installed: the folder is there
  export interface InstallerDeps {
    dir: string;                                                        // …/0v5rvi5w/voice
    platform: string; arch: string;
    download: typeof download;
    /** Runs the system tar; rejects with what it printed. */
    untar(archive: string, into: string, kind: 'gz' | 'bz2', exclude?: string): Promise<void>;
    /** undefined when everything needed is there, otherwise the reason to show. */
    missingTool(): string | undefined;
    freeBytes(dir: string): number;
    /** Starts the decoder once on the given folder and resolves when the model loaded. */
    loadCheck(dir: string): Promise<void>;
  }
  export class Installer {
    constructor(deps: InstallerDeps);
    state(): NemotronState;
    /** Starts adding and returns at once; progress is in state(). A no-op while adding. */
    add(): void;
    cancel(): Promise<void>;
    remove(): Promise<void>;
    /** Marks an installed engine as not loading; cleared by remove() and add(). */
    broken(reason: string): void;
    /** Deletes a leftover voice.partial. Called once at service start. */
    sweep(): void;
    /** Resolves when the running add has ended, either way (for tests and for remove). */
    settled(): Promise<void>;
  }
  ```
- Layout written by `add` into `<dir>.partial`, then renamed to `<dir>`: `node_modules/sherpa-onnx-node/`, `node_modules/<native name>/` (both untarred `gz`, stripping the leading `package/`), `model/` (untarred `bz2`, stripping the top folder, excluding `test_wavs`), and `installed.json` (`{ "model": "<model name>", "library": "2.0.4" }`) written last. `state()` is `installed` only when `<dir>/installed.json` exists; `bytes` is the folder's size, computed once per install.
- Refusals before any download, as `failed` with `installed: false`: the `missingTool()` reason, or `needs 1.5 GB of free disk space in <parent of dir>`.

- [ ] **Step 1: Failing tests**, with fakes for every dep and a temp dir (the fake `untar` creates a file in `into`; the fake `download` creates `dest`):
  - `unsupported` with `platform: 'win32', arch: 'x64'` → `{ state: 'unsupported', platform: 'win32 x64' }`, and `add()` changes nothing.
  - a full add calls, in order, download library, download native, download model, untar ×3, loadCheck, and ends `installed` with `installed.json` present and no `voice.partial`.
  - `state()` during the model download is `{ state: 'adding', step: 'model', received, total }` with the numbers the fake reported.
  - each of: download rejects, untar rejects, loadCheck rejects → `{ state: 'failed', reason: <message>, installed: false }`, neither `voice` nor `voice.partial` exists, and a second `add()` succeeds.
  - `missingTool` returning `'bzip2 is not installed'` → failed with that reason and `download` never called; `freeBytes` of `1e9` → reason `needs 1.5 GB of free disk space in …`.
  - `cancel()` during a download aborts the signal, ends `absent`, leaves nothing on disk.
  - `remove()` on an installed folder ends `absent`; `remove()` while adding cancels first.
  - `broken('x')` on an installed engine → `{ state: 'failed', reason: 'installed, but it could not be loaded: x', installed: true }`; `add()` after it removes the folder and installs again.
  - `sweep()` deletes a leftover `voice.partial` and leaves `voice` alone.
- [ ] **Step 2:** `npx vitest run packages/service/src/voice/installer.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Real `untar`, `missingTool` and `freeBytes` are exported from the same file as `realInstallerDeps(dir, loadCheck)`: `tar` via `execFile` with `--no-same-owner`; GNU tar needs the `bzip2` program, macOS `tar` does not, so `bzip2` is required only when `platform === 'linux'`; `freeBytes` from `statfsSync` of the nearest existing parent.
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(service): add, cancel and remove the Nemotron engine"`

### Task 4: The decoder child and its host

**Files:**
- Create: `packages/service/src/voice/decoder.ts`, `decoder.test.ts`, `decoderhost.ts`, `decoderhost.test.ts`

**Interfaces:**
- Messages over the fork channel (`serialization: 'advanced'`):
  - to the child: `{ t: 'open' }`, `{ t: 'audio'; pcm: Float32Array }`, `{ t: 'end' }`, `{ t: 'drop' }`
  - from the child: `{ t: 'ready' }` (model loaded, sent once), `{ t: 'partial'; text: string }`, `{ t: 'final'; text: string }`, `{ t: 'fault'; reason: string }` (then the child exits)
- `decoder.ts`:
  - `export interface Recognizer { createStream(): Stream; isReady(s: Stream): boolean; decode(s: Stream): void; getResult(s: Stream): { text: string } }`, `Stream` with `acceptWaveform({ samples, sampleRate })` and `inputFinished()`.
  - `export function serve(rec: Recognizer, port: { on(h: (m: any) => void): void; send(m: any): void }): void`, the loop: `open` starts a stream, `audio` feeds and decodes and sends `partial` when the trimmed text changed, `end` appends `new Float32Array(12800)` (0.8 s), calls `inputFinished`, decodes, sends `final`, `drop` discards the stream.
  - When run as the main module with the voice folder as `argv[2]`: loads `sherpa-onnx-node` with `createRequire(join(dir, 'node_modules', 'x.js'))`, builds the recogniser with the spec's settings (16 kHz, 80 feature dimensions, transducer from `model/encoder.int8.onnx`, `decoder.int8.onnx`, `joiner.int8.onnx`, `model/tokens.txt`, `numThreads: 4`, provider `cpu`, `debug: 0`), sends `ready`, calls `serve`. Any throw becomes a `fault`.
- `decoderhost.ts`:
  ```ts
  export interface Child { send(m: unknown): void; on(ev: 'message', h: (m: any) => void): void; on(ev: 'exit', h: () => void): void; kill(): void }
  export interface Session { audio(pcm: Float32Array): void; end(): void; drop(): void }
  export interface SessionEvents { onPartial(text: string): void; onFinal(text: string): void; onFailure(reason: string): void }
  export class DecoderHost {
    constructor(deps: { spawn(): Child; idleMs: number; setTimer: typeof setTimeout; clearTimer: typeof clearTimeout; onLoadFailure?(reason: string): void });
    /** undefined when a session is already open. Starts the child if needed; audio sent before `ready` is held and sent in order. */
    open(ev: SessionEvents): Session | undefined;
    busy(): boolean;
    /** Kills the child; an open session gets onFailure('Nemotron was stopped'). */
    stop(): void;
  }
  export function realSpawn(node: string, script: string, dir: string, nativeName: string): () => Child
  ```
  `realSpawn` forks with `LD_LIBRARY_PATH` and `DYLD_LIBRARY_PATH` set to `<dir>/node_modules/<nativeName>` in front of the inherited values.
  A `fault` or an exit before `ready` calls `onLoadFailure(reason)` and fails the session with the same reason; an exit after `ready` fails the session with `Nemotron stopped unexpectedly`. The idle timer starts when a session ends and is cleared by `open`.

- [ ] **Step 1: Failing tests.** `decoder.test.ts` with a fake recogniser whose text is a function of the samples fed: `open`+`audio` sends `partial` only when the text changed; `end` feeds exactly 12,800 zero samples, then sends one `final` with the last text; `drop` then `open` starts clean; `audio` with no open stream is ignored. `decoderhost.test.ts` with a fake child and fake timers: the first `open` spawns, a second `open` while one is active returns `undefined`; audio sent before `ready` reaches the child after `ready`, in order; `partial`/`final` reach the events and `final` ends the session (`busy()` false); the child is killed `idleMs` after a session ends and not if `open` comes first; a `fault` before `ready` calls `onLoadFailure` and `onFailure` with its reason; an exit mid-session calls `onFailure('Nemotron stopped unexpectedly')` and the next `open` spawns again; `stop()` fails the open session with `Nemotron was stopped`; `drop()` frees the host without waiting.
- [ ] **Step 2:** `npx vitest run packages/service/src/voice/decoder.test.ts packages/service/src/voice/decoderhost.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command. Expected: PASS. Then `npm run build -w @0v5rvi5w/service` and check `packages/service/dist/voice/decoder.js` exists.
- [ ] **Step 5:** `git commit -m "feat(service): the Nemotron decoder child and its host"`

### Task 5: The `Voice` facade and its routes

**Files:**
- Create: `packages/service/src/voice/voice.ts`, `voice.test.ts`
- Modify: `packages/service/src/http.ts`, `http.test.ts`, `packages/service/package.json` (add `"./voice": { "types": "./dist/voice/voice.d.ts" }` to `exports`)

**Interfaces:**
- Consumes: `Installer`, `NemotronState`, `DecoderHost`, `patchConfigFile`, `Config`, `VoiceEngine`.
- Produces:
  ```ts
  export interface VoiceView { engine: VoiceEngine; nemotron: NemotronState }
  export type VoiceResult = { ok: true; view: VoiceView } | { ok: false; reason: string };
  export class Voice {
    constructor(deps: { env: NodeJS.ProcessEnv; home: string; running: Config; installer: Installer; host: Pick<DecoderHost, 'stop'> });
    view(): VoiceView;
    setEngine(body: unknown): VoiceResult;   // body { engine }; writes voiceEngine with patchConfigFile, then sets running.voiceEngine
    add(): VoiceResult;
    cancel(): Promise<VoiceResult>;
    remove(): Promise<VoiceResult>;          // host.stop() first
  }
  ```
  `view().engine` is `running.voiceEngine`. `ServerDeps` gains `voice?: Pick<Voice, 'view' | 'setEngine' | 'add' | 'cancel' | 'remove'>`.
- Routes, placed next to the settings routes: `GET /api/voice` (403 without `x-0v5rvi5w: 1`) → `VoiceView`; `POST /api/voice/engine`, `/api/voice/add`, `/api/voice/cancel`, `/api/voice/remove` (403 unless `controlAllowed`) → `VoiceResult`.

- [ ] **Step 1: Failing tests.** `voice.test.ts` (temp config dir, a real `Installer` on fakes): `setEngine({ engine: 'nemotron' })` writes `"voiceEngine": "nemotron"`, keeps an unknown key, and `view().engine` is `nemotron` at once; `setEngine({ engine: 'x' })` and `setEngine(null)` → `{ ok: false, reason: 'the engine was not understood' }`; with a config file holding `{bad` → `{ ok: false, reason: 'config.json is not a JSON object; repair it by hand' }`, file bytes unchanged, `view().engine` unchanged; `remove()` calls `host.stop()` before the folder goes. `http.test.ts`: GET without the header 403, with it 200 and the view; each POST without `Origin`, with a foreign `Origin`, and without the header is 403 and calls nothing; with all three it calls the method.
- [ ] **Step 2:** `npx vitest run packages/service/src/voice/voice.test.ts packages/service/src/http.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(service): voice state and actions over HTTP"`

### Task 6: The audio socket

**Files:**
- Create: `packages/service/src/voice/stream.ts`, `stream.test.ts`
- Modify: `packages/service/src/http.ts`, `http.test.ts`

**Interfaces:**
- Consumes: `DecoderHost.open`, `Installer.state`.
- Produces:
  - `http.ts`: `export function pageOrigin(req: IncomingMessage, port: number): boolean` (the origin test `controlAllowed` already does; `controlAllowed` uses it). `ServerDeps` gains `onVoiceUpgrade?: (req, socket, head) => void`. In the `upgrade` handler: a request whose path is `/api/voice/stream` goes to `onVoiceUpgrade` only if `allowed(req) && pageOrigin(req, port)`, and is destroyed otherwise or when there is no `onVoiceUpgrade`; every other upgrade keeps today's rule unchanged.
  - `stream.ts`:
    ```ts
    export class VoiceSocket {
      constructor(deps: { host: Pick<DecoderHost, 'open'>; state(): NemotronState; maxMs: number; setTimer: typeof setTimeout; clearTimer: typeof clearTimeout });
      handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
      /** For tests: the same logic on an already accepted socket. */
      attach(ws: Pick<WebSocket, 'send' | 'close' | 'on'>): void;
    }
    ```
  - Protocol: on attach, if `state().state !== 'installed'` send `{"failure":"Nemotron is not installed"}` and close; if `host.open` returns `undefined` send `{"failure":"Dictation is already in use in another tab"}` and close. Binary frame: byte length must be a multiple of 4 and at most 64,000 bytes, else close; it is copied into a `Float32Array` and passed to `session.audio`. Text frame `end` → `session.end()`; any other text frame closes. `onPartial` → `{"partial": text}`; `onFinal` → `{"final": text}` then close; `onFailure` → `{"failure": reason}` then close. A close from the page before `final` → `session.drop()`. After `maxMs` (600,000) the socket behaves as if `end` arrived.

- [ ] **Step 1: Failing tests.** `stream.test.ts` with a fake socket and fake host: the two refusals above; frames reach `session.audio` as `Float32Array` with the sent values; a 6-byte frame, a 64,004-byte frame and the text frame `hello` each close the socket and drop the session; `end` then `onFinal('a b')` sends `{"final":"a b"}` and closes; a page close mid-stream calls `drop()` exactly once (Review Focus 1); `maxMs` elapsing calls `end()`; nothing is sent after close. `http.test.ts` with a real server and `ws` client: an upgrade to `/api/voice/stream` with `Origin: http://127.0.0.1:<port>` reaches `onVoiceUpgrade`; with `http://localhost:<port>` too; with no `Origin`, with `http://evil.test`, with `http://127.0.0.1:<other port>` it is destroyed; an upgrade to the extension's path with no `Origin` still reaches `onUpgrade`, and with an `Origin` is still destroyed.
- [ ] **Step 2:** `npx vitest run packages/service/src/voice/stream.test.ts packages/service/src/http.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement (`WebSocketServer({ noServer: true, maxPayload: 64000 })`).
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(service): a same-origin audio socket for dictation"`

### Task 7: Wiring, uninstall, packaging

**Files:**
- Modify: `packages/service/src/cli.ts`, `packages/service/src/install/install.ts` and its test, `scripts/pack-check.mjs` if it lists expected files

**Interfaces:**
- Consumes: everything above. In `serve()`: `dir = join(config.dataDir, 'voice')`; one `DecoderHost` (`idleMs` 300,000, `realSpawn(process.execPath, <dist>/voice/decoder.js, dir, nativePin(...)!.name)`, `onLoadFailure: r => installer.broken(r)`); one `Installer` on `realInstallerDeps(dir, loadCheck)` where `loadCheck` opens a session on a throwaway `DecoderHost` for that folder, resolves on `ready`-then-idle (send `end` at once and wait for `final`), rejects on failure or after 60 s, and stops it; `installer.sweep()` at start; `Voice` and `VoiceSocket` passed to `createServer`; `host.stop()` on `SIGTERM`/`SIGINT` next to whatever the service does today on exit.
- The decoder script's path is derived from `import.meta.url` of `cli.js` (`new URL('./voice/decoder.js', import.meta.url)`).

- [ ] **Step 1: Failing test.** In the install test file: `uninstall` with an existing `<dataDir>/voice` emits a line that starts with `kept ` and contains the folder and `rm -r`, in the style of the state-folder line; without the folder it emits nothing about it.
- [ ] **Step 2:** Run that test file. Expected: FAIL.
- [ ] **Step 3:** Implement the uninstall line and the wiring.
- [ ] **Step 4:** `npm run build && npm test && npm run pack:check`. Expected: build clean; tests pass except the known `claudePathFor`; pack check passes and the tarball lists `dist/voice/decoder.js` and no `.node` or `.so` file.
- [ ] **Step 5:** Start a scratch service on another port and state (`PORT`-free: write a temp `XDG_CONFIG_HOME` with `{"port": 4791}`, a temp `XDG_DATA_HOME`, run `node packages/service/dist/cli.js serve`), then `curl -s -H 'x-0v5rvi5w: 1' http://127.0.0.1:4791/api/voice`. Expected: `{"engine":"browser","nemotron":{"state":"absent"}}`. Stop it. Never use port 4777 or the real config.
- [ ] **Step 6:** `git commit -m "feat(service): wire the voice engine into the service"`

### Task 8: The Voice section

**Files:**
- Create: `packages/web/src/voiceApi.ts`, `voiceApi.test.ts`, `VoiceSettings.tsx`, `VoiceSettings.test.tsx`
- Modify: `packages/web/src/Settings.tsx`, `packages/web/src/theme.css`

**Interfaces:**
- Consumes: types `VoiceView`, `VoiceResult`, `NemotronState` from `@0v5rvi5w/service/voice`.
- Produces, `voiceApi.ts`:
  - `fetchVoice(): Promise<VoiceView | undefined>`; `setVoiceEngine(engine)`, `addNemotron()`, `cancelNemotron()`, `removeNemotron()`: each `Promise<VoiceResult>` (a network failure is `{ ok: false, reason: 'Service unreachable' }`).
  - `useVoice(): VoiceView | undefined`: one module-level copy shared by every caller, fetched on first use; `refreshVoice(): Promise<void>` and `setVoice(v: VoiceView): void` update it and re-render the callers. `resetVoiceForTests()`.
- `VoiceSettings.tsx`: `export function VoiceSettings(props: { browserEngine: boolean })`, rendered by `Settings` as a third `<section>` with `<h2>Voice</h2>` and the hint `saved to config.json`. Rows and texts as in the spec's sketch. While `nemotron.state === 'adding'` it polls `refreshVoice()` every second. The licence line is `Model licensed by NVIDIA Corporation under the NVIDIA Open Model License` where the last five words link to `https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/` (`target="_blank" rel="noreferrer"`). Sizes shown in MB, rounded. The Engine-row note is `Nemotron is not installed: using the browser engine` when the saved engine is `nemotron` and the state is not `installed`, and `This browser has no on-device voice input: using Nemotron` when it is `browser`, `browserEngine` is false and Nemotron is installed.

- [ ] **Step 1: Failing tests** (`fetch` stubbed):
  - `absent` shows `not installed`, the sizes line and the licence link with that `href`, and a button `Add Nemotron` that POSTs `/api/voice/add`.
  - `adding` with step `model`, 222298112 of 468994262 shows `Downloading the model: 212 of 447 MB` and `Cancel`; steps `unpacking` and `checking` show `Unpacking…` and `Checking that it loads…`; a second fetch happens after 1 s (fake timers).
  - `installed` with `bytes: 734003200` shows `installed, 700 MB` and `Remove`.
  - `failed`, `installed: false`, reason `x` shows `Could not add Nemotron: x` and `Retry` (POSTs add); `installed: true` shows the reason as given, with `Remove` and `Retry`.
  - `unsupported` with `platform: 'win32 x64'` shows `not available on this machine (win32 x64)` and no button.
  - clicking the `Nemotron` radio POSTs `/api/voice/engine` with `{"engine":"nemotron"}` and checks it on `{ ok: true }`; on `{ ok: false, reason }` the radio stays and the reason shows with `role="alert"`.
  - the two Engine-row notes appear under exactly the conditions above.
  - service unreachable shows `Service unreachable` and `Retry`.
- [ ] **Step 2:** `npx vitest run packages/web/src/VoiceSettings.test.tsx packages/web/src/voiceApi.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement, reusing `.set-row`, `.set-label`, `.set-choice`, `.set-note`, `.set-hint`, `.failure`. `Settings` passes `browserEngine={browserRecognizer() !== undefined}`.
- [ ] **Step 4:** Same command plus `packages/web/src/Settings.test.tsx`. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(web): the Voice section of the Settings tab"`

### Task 9: Capture and the Nemotron engine in the page

**Files:**
- Create: `packages/web/src/resample.ts`, `resample.test.ts`, `capture.ts`, `nemotron.ts`, `nemotron.test.ts`

**Interfaces:**
- `resample.ts`: `export class Resampler { constructor(fromRate: number, frame?: number /* 1600 */); push(block: Float32Array): Float32Array[] }`. Returns zero or more complete 16 kHz frames; keeps the remainder. Same rate is a pass-through re-chunker; a higher rate averages the input samples that fall in each output sample; a lower rate interpolates linearly.
- `capture.ts`: `export interface Capture { stop(): void }`, `export type Open = (onFrame: (f: Float32Array) => void) => Promise<Capture>`, `export const openMic: Open`. Asks for `getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })`, tries `new AudioContext({ sampleRate: 16000 })` and falls back to the default rate, loads a worklet that only posts each input block, and feeds a `Resampler(ctx.sampleRate)`. `stop()` disconnects the media source node, clears the worklet port's handler, stops the tracks and closes the context. Rejects with the DOMException name (`NotAllowedError`, `NotFoundError`, …). The worklet source is a string turned into a Blob URL. `export function canCapture(w?: any): boolean`: `getUserMedia`, `AudioContext` and `AudioWorkletNode` all exist.
- `nemotron.ts`: `export function listenNemotron(h: Handlers, deps?: { open?: Open; socket?: (url: string) => WebSocket; url?: string; quietMs?: number /* 15000 */ }): { stop(): void; cancel(): void }` with `Handlers` from `dictation.ts`, whose `onPhase` gains `'finishing'`. Behaviour: opens the socket and the microphone together; frames captured before the socket is open are held and sent in order; `onPhase('listening')` once the microphone is open; each `{partial}` and the `{final}` call `onText`; `stop()` stops capture, sends `end`, calls `onPhase('finishing')`; `{final}` or socket close → `onEnd()`; `{failure}` → `onEnd(reason)`; no message for `quietMs` while finishing → `onEnd('Nemotron stopped answering')`; `cancel()` closes the socket, stops capture, `onEnd()`. A microphone rejection closes the socket and ends with `failureText('not-allowed' | 'audio-capture' | name, 'en-US')` mapped from `NotAllowedError`/`NotFoundError`. `onEnd` is called exactly once on every path.

- [ ] **Step 1: Failing tests.** `resample.test.ts`: 16 kHz in, three blocks of 128 … up to 1,600 samples gives exactly one frame equal to the input; 48 kHz constant `0.5` for 4,800 samples gives one frame of 1,600 values all `0.5`; 44.1 kHz for one second gives 9 or 10 frames and the next pushes make up the rest (total output samples within 1 of `in * 16000 / 44100`); 8 kHz ramp gives a monotone output. `nemotron.test.ts` with a fake socket and fake `open`: frames before socket-open are sent after it, in order, as `ArrayBuffer`s of 6,400 bytes; `{partial:'a'}` → `onText('a')`; `stop()` sends the text frame `end`, stops capture, phase `finishing`; `{final:'a b'}` → `onText('a b')` then `onEnd()` once; `{failure:'x'}` → `onEnd('x')`; 15 s of fake time in finishing with no message → `onEnd('Nemotron stopped answering')`, and a partial at 10 s restarts the wait; `cancel()` closes the socket and nothing is reported after it; `open` rejecting `NotAllowedError` closes the socket (Review Focus 5) and ends with the microphone-denied text of `dictation.ts`; socket error before open → `onEnd('Voice input failed: the service did not answer')`.
- [ ] **Step 2:** `npx vitest run packages/web/src/resample.test.ts packages/web/src/nemotron.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. `capture.ts` has no unit test (jsdom has no audio graph); it is covered by the manual check in Task 11.
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(web): microphone capture and the Nemotron engine"`

### Task 10: Choosing the engine in the prompt box

**Files:**
- Create: `packages/web/src/engine.ts`, `engine.test.ts`
- Modify: `packages/web/src/useDictation.ts`, `packages/web/src/PromptBox.tsx`, `PromptBox.test.tsx`, `packages/web/src/dictation.ts` (the `'finishing'` phase), `theme.css`

**Interfaces:**
- `engine.ts`: `export function pickEngine(saved: VoiceEngine, can: { browser: boolean; nemotron: boolean }): { engine?: VoiceEngine; fallback: boolean }`: the saved one if it can run, else the other if it can (`fallback: true`), else `{ fallback: false }`.
- `useDictation` returns `{ state: 'unsupported' | 'ready' | 'downloading' | 'listening' | 'finishing'; engine?: VoiceEngine; fallback: boolean; start(); stop(); cancel() }`. It reads `useVoice()`; `can.nemotron` is `view?.nemotron.state === 'installed' && canCapture()`; while the view is not loaded it behaves as today (browser engine if present). With Nemotron, `stop()` does not arm the 1 s `STOP_WAIT_MS` cancel. New optional test seams: `listenNemotron`, `canCapture`.
- `PromptBox`: `finishing` counts as listening for the read-only box and the pressed mic button; the mic button's click while `finishing` calls `voice.cancel()`; Escape while listening or finishing calls `voice.cancel()` and keeps the text in the box; a line `Finishing…` (class `dim`) shows while finishing; the mic title is `Dictate (or hold Space)`, with ` — using Nemotron` or ` — using the browser engine` appended when `fallback` is true; `unsupported` keeps `NO_VOICE`.

- [ ] **Step 1: Failing tests.** `engine.test.ts`: the six combinations of saved × abilities. `PromptBox.test.tsx` (voice view injected through `setVoice`, engines faked): saved `nemotron` + installed → the mic starts the Nemotron engine, not the recogniser; saved `nemotron` + absent → the recogniser, and the title ends ` — using the browser engine`; saved `browser` with no recogniser + installed → Nemotron and title ` — using Nemotron`; neither → disabled with `NO_VOICE`; after `stop`, `Finishing…` shows, the box is read-only, and 1 s later the dictated text is still there and the final text still lands; Escape while finishing keeps the partial text and returns to `ready`; releasing a held Space with Nemotron sends `end` and does not cancel. All existing PromptBox dictation tests pass unchanged.
- [ ] **Step 2:** `npx vitest run packages/web/src/engine.test.ts packages/web/src/PromptBox.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test && npm run build`. Expected: PASS (known `claudePathFor` aside), build clean.
- [ ] **Step 5:** `git commit -m "feat(web): the prompt box dictates with the chosen engine"`

### Task 11: Documentation and the manual check

**Files:**
- Modify: `README.md`, `CHANGELOG.md`

- [ ] **Step 1:** README: a "Voice input" part: the two engines and when each is used; what Add downloads (the `sherpa-onnx-node` library from npm, the model from the sherpa-onnx release, about 480 MB, about 700 MB on disk in `~/.local/share/0v5rvi5w/voice/`, about 1 GB of memory while dictating, released after 5 idle minutes); English only; `tar` (and `bzip2` on Linux) needed; the licence notice with its link; Remove, and the `rm -r` for after an uninstall. CHANGELOG under `## [Unreleased]`.
- [ ] **Step 2:** Manual check on a scratch service (port 4791, temp `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `XDG_DATA_HOME`; never 4777). To avoid a second 469 MB download during development, the first run may point `XDG_DATA_HOME` at a folder prepared from the spike's files; the final run does the real Add from the UI. Record in the pull request: Add to `installed`; dictate in Chrome with partial text and punctuation; the decoder process is gone 5 minutes later and the next dictation works; a second tab is refused while the first dictates; dictate in Firefox; Remove deletes the folder and the page falls back.
- [ ] **Step 3:** `git commit -m "docs: the Nemotron voice engine"`
