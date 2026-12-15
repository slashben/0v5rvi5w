import { expect, test } from 'vitest';
import { LIBRARY, MODEL, nativePin } from './pins.js';

test('machines without a prebuilt library have no pin', () => {
  expect(nativePin('win32', 'x64')).toBeUndefined();
  expect(nativePin('linux', 'ia32')).toBeUndefined();
  expect(nativePin('freebsd', 'arm64')).toBeUndefined();
});

test.each([
  ['linux', 'x64', 'jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ=='],
  ['linux', 'arm64', 'iou2bxfwlEhQ+mx5D44dBL3RtpkZGdPmpFUrNEy2wORZRVJHZKSI4o+GyafWw/IkCpRF9eCGGZtFM0K1Nx6eMA=='],
  ['darwin', 'x64', '5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q=='],
  ['darwin', 'arm64', 's4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q=='],
])('the native library for %s %s is pinned', (platform, arch, digest) => {
  const name = `sherpa-onnx-${platform}-${arch}`;
  expect(nativePin(platform, arch)).toEqual({
    name, url: `https://registry.npmjs.org/${name}/-/${name}-2.0.4.tgz`, algo: 'sha512', digest,
  });
});

test('the model is pinned by size and sha256', () => {
  expect(MODEL.bytes).toBe(468994262);
  expect(MODEL.algo).toBe('sha256');
  expect(MODEL.digest).toBe('e4d001a058a6f736fa4f59accfd61bd03465fd2f8b4a8864079b2c3f86c74ac8');
});

test('everything comes over https from npm or GitHub', () => {
  const pins = [MODEL, LIBRARY, nativePin('linux', 'x64')!, nativePin('darwin', 'arm64')!];
  for (const p of pins) expect(['registry.npmjs.org', 'github.com']).toContain(new URL(p.url).hostname);
  for (const p of pins) expect(new URL(p.url).protocol).toBe('https:');
});
