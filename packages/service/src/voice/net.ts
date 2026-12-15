import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { Pin } from './pins.js';

/**
 * Downloads a pinned file to `dest`. The file is there afterwards only if its checksum (and its size, where one
 * is pinned) matched; on any failure or an abort nothing is left.
 */
export async function download(
  pin: Pin, dest: string, onBytes: (received: number, total: number) => void, signal: AbortSignal,
): Promise<void> {
  const out = await open(dest, 'w');
  try {
    const res = await fetch(pin.url, { signal, redirect: 'follow' });
    if (res.status !== 200 || !res.body) throw new Error(`${pin.name}: the download answered ${res.status}`);
    const total = pin.bytes ?? (Number(res.headers.get('content-length')) || 0);
    const hash = createHash(pin.algo);
    let received = 0;
    onBytes(0, total);
    for await (const chunk of res.body) {
      hash.update(chunk);
      received += chunk.byteLength;
      await out.write(chunk);
      onBytes(received, total);
    }
    await out.close();
    const digest = hash.digest(pin.algo === 'sha256' ? 'hex' : 'base64');
    if (digest !== pin.digest || (pin.bytes !== undefined && received !== pin.bytes)) throw new Error(`checksum mismatch for ${pin.name}`);
  } catch (err) {
    await out.close().catch(() => {});
    rmSync(dest, { force: true });
    throw err;
  }
}
