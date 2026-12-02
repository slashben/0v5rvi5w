import { expect, test } from 'vitest';
import { gifArgs } from './record.mjs';

test('ffmpeg arguments make a looping GIF of the requested width from the frames', () => {
  const a = gifArgs({ framesDir: '/f', fps: 8, width: 1200, out: '/o/demo.gif' });
  expect(a.join(' ')).toContain('-framerate 8');
  expect(a.join(' ')).toContain('/f/%05d.png');
  expect(a.join(' ')).toMatch(/scale=1200:-1/);
  expect(a.join(' ')).toMatch(/palettegen.*paletteuse/);
  expect(a.slice(-3)).toEqual(['-loop', '0', '/o/demo.gif']);
});
