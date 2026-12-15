import type { Config, VoiceEngine } from '../config.js';
import { patchConfigFile } from '../configfile.js';
import type { DecoderHost } from './decoderhost.js';
import type { Installer, NemotronState } from './installer.js';

export type { VoiceEngine } from '../config.js';
export type { NemotronState } from './installer.js';
/** What the Voice section shows: the saved engine and the state of the optional one. */
export interface VoiceView { engine: VoiceEngine; nemotron: NemotronState }
export type VoiceResult = { ok: true; view: VoiceView } | { ok: false; reason: string };

/** The voice settings and the Nemotron engine's install actions, for the routes. */
export class Voice {
  constructor(private deps: {
    env: NodeJS.ProcessEnv; home: string;
    /** The service's live configuration; `setEngine` replaces its voiceEngine. */
    running: Config;
    installer: Pick<Installer, 'state' | 'add' | 'cancel' | 'remove'>;
    host: Pick<DecoderHost, 'stop'>;
  }) {}

  view(): VoiceView { return { engine: this.deps.running.voiceEngine, nemotron: this.deps.installer.state() }; }
  private ok(): VoiceResult { return { ok: true, view: this.view() }; }

  /** Saves the engine to the config file and applies it. Nemotron may be chosen before it is installed. */
  setEngine(body: unknown): VoiceResult {
    const engine = (body as { engine?: unknown } | null | undefined)?.engine;
    if (engine !== 'browser' && engine !== 'nemotron') return { ok: false, reason: 'the engine was not understood' };
    const wrote = patchConfigFile(this.deps.env, this.deps.home, raw => { raw.voiceEngine = engine; });
    if (!wrote.ok) return wrote;
    this.deps.running.voiceEngine = engine;
    return this.ok();
  }

  add(): VoiceResult { this.deps.installer.add(); return this.ok(); }
  async cancel(): Promise<VoiceResult> { await this.deps.installer.cancel(); return this.ok(); }
  async remove(): Promise<VoiceResult> {
    // The decoder holds the files open and would go on answering from a folder that is gone.
    this.deps.host.stop();
    await this.deps.installer.remove();
    return this.ok();
  }
}
