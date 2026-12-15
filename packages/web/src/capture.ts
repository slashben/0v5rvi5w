import { Resampler } from './resample';

export interface Capture { stop(): void }
/** Opens the microphone and calls `onFrame` with 100 ms of 16 kHz mono audio at a time. Rejects with the browser's error. */
export type Open = (onFrame: (f: Float32Array) => void) => Promise<Capture>;

/** The whole worklet: it hands each block it hears to the page, which does the rest. */
const WORKLET = `registerProcessor('pcm-tap', class extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
});`;

export function canCapture(w: any = globalThis): boolean {
  return typeof w.navigator?.mediaDevices?.getUserMedia === 'function'
    && typeof w.AudioContext === 'function' && typeof w.AudioWorkletNode === 'function';
}

export const openMic: Open = async onFrame => {
  const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  let ctx: AudioContext | undefined;
  const release = (): void => { for (const t of media.getTracks()) t.stop(); void ctx?.close().catch(() => {}); };
  try {
    // 16 kHz is asked for, not relied on: some browsers refuse a microphone at another rate than the device's.
    let source: MediaStreamAudioSourceNode;
    try {
      ctx = new AudioContext({ sampleRate: 16000 });
      source = ctx.createMediaStreamSource(media);
    } catch {
      void ctx?.close().catch(() => {});
      ctx = new AudioContext();
      source = ctx.createMediaStreamSource(media);
    }
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const tap = new AudioWorkletNode(ctx, 'pcm-tap', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
    const resampler = new Resampler(ctx.sampleRate);
    tap.port.onmessage = e => { for (const f of resampler.push(e.data as Float32Array)) onFrame(f); };
    source.connect(tap);
    if (ctx.state === 'suspended') await ctx.resume();
    return {
      stop() {
        // The source goes first and the handler is cleared: a tap that is only disconnected keeps delivering
        // silent blocks into whatever is recorded next.
        source.disconnect();
        tap.port.onmessage = null;
        tap.disconnect();
        release();
      },
    };
  } catch (err) {
    release();
    throw err;
  }
};
