import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The part of sherpa-onnx's streaming recogniser that the decoder uses. */
export interface Stream { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void; inputFinished(): void }
export interface Recognizer {
  createStream(): Stream; isReady(s: Stream): boolean; decode(s: Stream): void; getResult(s: Stream): { text: string };
}
export interface Port { on(h: (m: any) => void): void; send(m: unknown): void }

const RATE = 16000;
/** Silence added at the end so the model writes out the last word. */
const TAIL = RATE * 0.8;

/**
 * Decodes one stream at a time. In: `open`, `audio` (16 kHz mono samples), `end`, `drop`. Out: `partial` when
 * the text changed, one `final` after `end`, and `dropped` after every `drop`.
 */
export function serve(rec: Recognizer, port: Port): void {
  let stream: Stream | undefined;
  let last = '';
  const pump = (s: Stream): string => {
    while (rec.isReady(s)) rec.decode(s);
    return rec.getResult(s).text.trim();
  };
  port.on(m => {
    if (m?.t === 'open') { stream = rec.createStream(); last = ''; return; }
    if (m?.t === 'drop') { stream = undefined; port.send({ t: 'dropped' }); return; }
    if (!stream) return;
    if (m?.t === 'audio') {
      stream.acceptWaveform({ samples: m.pcm, sampleRate: RATE });
      const text = pump(stream);
      if (text !== last) { last = text; port.send({ t: 'partial', text }); }
    } else if (m?.t === 'end') {
      stream.acceptWaveform({ samples: new Float32Array(TAIL), sampleRate: RATE });
      stream.inputFinished();
      const text = pump(stream);
      stream = undefined;
      port.send({ t: 'final', text });
    }
  });
}

/** Run as a child of the service: `node decoder.js <voice folder>`. Loads the downloaded library and model. */
function main(dir: string): void {
  const send = (m: unknown): void => { process.send!(m); };
  try {
    const sherpa = createRequire(join(dir, 'node_modules', 'x.js'))('sherpa-onnx-node');
    const model = join(dir, 'model');
    const rec: Recognizer = new sherpa.OnlineRecognizer({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: join(model, 'encoder.int8.onnx'), decoder: join(model, 'decoder.int8.onnx'), joiner: join(model, 'joiner.int8.onnx'),
        },
        tokens: join(model, 'tokens.txt'), numThreads: 4, provider: 'cpu', debug: 0,
      },
    });
    send({ t: 'ready' });
    serve(rec, { on: h => { process.on('message', h); }, send });
    // The service is gone: nothing is left to decode for.
    process.on('disconnect', () => process.exit(0));
  } catch (err) {
    send({ t: 'fault', reason: (err instanceof Error ? err.message : String(err)).split('\n')[0] });
    process.exit(1);
  }
}

/** True when this file is the program that was started, whatever links its path went through. */
function started(): boolean {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}
if (started() && process.send) main(process.argv[2]);
