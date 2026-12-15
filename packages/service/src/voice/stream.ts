import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { DecoderHost, Session } from './decoderhost.js';
import type { NemotronState } from './installer.js';

/** One second of 16 kHz Float32 audio; the page sends about a tenth of that per frame. */
const MAX_FRAME_BYTES = 64000;

/**
 * The audio socket of a dictation. In: binary frames of Float32 little-endian mono 16 kHz audio, then the text
 * frame `end`. Out: `{"partial"}` as the text grows, then `{"final"}` or `{"failure"}`, and the socket closes.
 * Who may connect is decided by the HTTP server before `handleUpgrade`.
 */
export class VoiceSocket {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  constructor(private deps: {
    host: Pick<DecoderHost, 'open'>; state(): NemotronState;
    /** The longest dictation; after it the socket behaves as if the page had sent `end`. */
    maxMs: number; setTimer: typeof setTimeout; clearTimer: typeof clearTimeout;
  }) {}

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.wss.handleUpgrade(req, socket, head, ws => {
      // A frame over the limit ends the connection with an error; the close handler does the rest.
      ws.on('error', () => {});
      this.attach(ws);
    });
  }

  attach(ws: Pick<WebSocket, 'send' | 'close' | 'on'>): void {
    let open = true;
    let ending = false;
    let session: Session | undefined;
    let limit: ReturnType<typeof setTimeout> | undefined;
    /** Says the last word, if any, and closes. The session is over for the decoder already. */
    const finish = (last?: object): void => {
      if (!open) return;
      open = false;
      session = undefined;
      if (limit !== undefined) this.deps.clearTimer(limit);
      if (last) ws.send(JSON.stringify(last));
      ws.close();
    };
    /** Leaves in the middle: the decoder is told to forget the stream. */
    const abandon = (): void => {
      const s = session;
      finish();
      s?.drop();
    };
    const end = (): void => {
      if (ending || !session) return;
      ending = true;
      session.end();
    };

    if (this.deps.state().state !== 'installed') return finish({ failure: 'Nemotron is not installed' });
    session = this.deps.host.open({
      onPartial: text => { if (open) ws.send(JSON.stringify({ partial: text })); },
      onFinal: text => finish({ final: text }),
      onFailure: reason => finish({ failure: reason }),
    });
    if (!session) return finish({ failure: 'Dictation is already in use in another tab' });
    limit = this.deps.setTimer(end, this.deps.maxMs);

    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (!open) return;
      if (!isBinary) { if (data.toString() === 'end') end(); else abandon(); return; }
      if (data.byteLength === 0 || data.byteLength % 4 !== 0 || data.byteLength > MAX_FRAME_BYTES) return abandon();
      if (ending) return;
      // Copied: the buffer belongs to the socket and may not be aligned to four bytes.
      const pcm = new Float32Array(data.byteLength / 4);
      Buffer.from(pcm.buffer).set(data);
      session?.audio(pcm);
    });
    ws.on('close', abandon);
  }
}
