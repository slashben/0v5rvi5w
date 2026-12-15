/** One file the voice engine downloads. `digest` is hex for sha256 and base64 for sha512, as npm publishes it. */
export interface Pin { name: string; url: string; algo: 'sha256' | 'sha512'; digest: string; bytes?: number }

export const LIBRARY_VERSION = '2.0.4';
export const MODEL_NAME = 'sherpa-onnx-nemotron-speech-streaming-en-0.6b-int8-2026-01-14';

/** The model's weights: NVIDIA Open Model License. Downloaded on request, never shipped with this project. */
export const MODEL: Pin = {
  name: 'model',
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${MODEL_NAME}.tar.bz2`,
  algo: 'sha256', digest: 'e4d001a058a6f736fa4f59accfd61bd03465fd2f8b4a8864079b2c3f86c74ac8', bytes: 468994262,
};

const npm = (name: string, digest: string): Pin => ({
  name, url: `https://registry.npmjs.org/${name}/-/${name}-${LIBRARY_VERSION}.tgz`, algo: 'sha512', digest,
});

/** The library's JavaScript (Apache-2.0). npm publishes no size for a tarball, so only the checksum is pinned. */
export const LIBRARY: Pin = npm('sherpa-onnx-node', 'VAwp1vsgjFH7k9OyLiAldKujzEGW7fUqXxBLgYfxIA4nQoJL5sHbpuMA+xfT0bo6XIIlOMPQUMTHaVR96++BhA==');

const NATIVE: Record<string, string> = {
  'linux-x64': 'jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ==',
  'linux-arm64': 'iou2bxfwlEhQ+mx5D44dBL3RtpkZGdPmpFUrNEy2wORZRVJHZKSI4o+GyafWw/IkCpRF9eCGGZtFM0K1Nx6eMA==',
  'darwin-x64': '5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q==',
  'darwin-arm64': 's4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q==',
};

/** The native files for a machine, or undefined where the library has no prebuilt version we support. */
export function nativePin(platform: string, arch: string): Pin | undefined {
  const digest = Object.hasOwn(NATIVE, `${platform}-${arch}`) ? NATIVE[`${platform}-${arch}`] : undefined;
  return digest === undefined ? undefined : npm(`sherpa-onnx-${platform}-${arch}`, digest);
}
