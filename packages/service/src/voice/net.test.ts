import { afterAll, beforeAll, beforeEach, afterEach, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { download } from './net.js';
import type { Pin } from './pins.js';

const BODY = Buffer.alloc(300_000, 7);
const SHA256 = createHash('sha256').update(BODY).digest('hex');
const SHA512 = createHash('sha512').update(BODY).digest('base64');
let server: http.Server;
let base: string;
let dir: string;
let dest: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/file') { res.writeHead(200, { 'content-length': BODY.length }); res.end(BODY); return; }
    if (req.url === '/moved') { res.writeHead(302, { location: '/file' }); res.end(); return; }
    if (req.url === '/slow') {
      res.writeHead(200, { 'content-length': BODY.length });
      res.write(BODY.subarray(0, 1000)); // the rest never comes
      return;
    }
    res.writeHead(404); res.end('no');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'net-')); dest = join(dir, 'out'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pin = (path: string, over: Partial<Pin> = {}): Pin => ({ name: 'x', url: base + path, algo: 'sha256', digest: SHA256, ...over });
const never = new AbortController().signal;

test('a file whose checksum matches is kept, and progress ends at the full size', async () => {
  const seen: Array<[number, number]> = [];
  await download(pin('/file'), dest, (r, t) => seen.push([r, t]), never);
  expect(readFileSync(dest).equals(BODY)).toBe(true);
  expect(seen.at(-1)).toEqual([BODY.length, BODY.length]);
});

test('npm integrity values (sha512, base64) are checked the same way', async () => {
  await download(pin('/file', { algo: 'sha512', digest: SHA512 }), dest, () => {}, never);
  expect(existsSync(dest)).toBe(true);
});

test('a wrong checksum is refused and nothing is left', async () => {
  await expect(download(pin('/file', { digest: 'ab'.repeat(32) }), dest, () => {}, never)).rejects.toThrow('checksum mismatch for x');
  expect(existsSync(dest)).toBe(false);
});

test('a right checksum with the wrong pinned size is refused', async () => {
  await expect(download(pin('/file', { bytes: 5 }), dest, () => {}, never)).rejects.toThrow('checksum mismatch for x');
  expect(existsSync(dest)).toBe(false);
});

test('a missing file is reported with its status', async () => {
  await expect(download(pin('/gone'), dest, () => {}, never)).rejects.toThrow('404');
  expect(existsSync(dest)).toBe(false);
});

test('a redirect is followed', async () => {
  await download(pin('/moved'), dest, () => {}, never);
  expect(readFileSync(dest).equals(BODY)).toBe(true);
});

test('aborting in the middle rejects and leaves nothing', async () => {
  const ac = new AbortController();
  const p = download(pin('/slow'), dest, r => { if (r > 0) ac.abort(); }, ac.signal);
  await expect(p).rejects.toThrow();
  expect(existsSync(dest)).toBe(false);
});
