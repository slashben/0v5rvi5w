// Drives the demo board in headless Chrome, as a person would, and turns what the page showed into a GIF.
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SESSIONS, STEPS } from './lib.mjs';

const exec = promisify(execFile);
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const PROMPT = 'Add a discount field to the cart and apply it to the total';

/** Two passes in one filter graph: build a palette from all frames, then draw with it. */
export function gifArgs({ framesDir, fps, width, out }) {
  const filter = `scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`;
  return ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(framesDir, '%05d.png'), '-vf', filter, '-loop', '0', out];
}

// Headless frames show no mouse pointer, so the page draws one where the mouse is.
const POINTER = `(() => {
  const dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;left:-50px;top:-50px;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;' +
    'background:rgba(255,196,0,.55);border:2px solid rgba(40,40,40,.85);z-index:2147483647;pointer-events:none;transition:transform .12s';
  document.body.appendChild(dot);
  addEventListener('mousemove', e => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; }, true);
  addEventListener('mousedown', () => { dot.style.transform = 'scale(.6)'; }, true);
  addEventListener('mouseup', () => { dot.style.transform = ''; }, true);
})()`;

/**
 * Records the storyboard into `out`. `workDir` holds the frames and Chrome's profile; the caller removes it.
 * Returns the number of frames and the seconds they cover.
 */
export async function record({ url, out, workDir, chrome = 'google-chrome', fps = 8, width = 1200, height = 720, log = () => {} }) {
  const { default: puppeteer } = await import('puppeteer-core');
  const framesDir = join(workDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const { stdout } = await exec('sh', ['-c', `command -v ${chrome}`]);
  const browser = await puppeteer.launch({
    executablePath: stdout.trim(), headless: true, userDataDir: join(workDir, 'chrome'),
    args: ['--no-first-run', '--disable-gpu', `--window-size=${width},${height}`],
    // Chrome keeps caches and certificates under its home: it gets the demo's folder, not the real one.
    env: { ...process.env, HOME: workDir },
    // The caller removes the demo on Ctrl-C; puppeteer's own handlers would exit the process before that.
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    // The page's "seen" rule asks whether the window has focus; a headless window says no unless told.
    await (await page.createCDPSession()).send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page.goto(url);
    await page.waitForFunction(n => document.querySelectorAll('.box').length === n, {}, SESSIONS.length);
    await page.evaluate(POINTER);

    let frames = 0;
    let recording = true;
    // Ends quietly when a step failed and the page is gone: the step's own error is the one to report.
    const capture = (async () => {
      while (recording) {
        const due = Date.now() + 1000 / fps;
        let shot;
        try { shot = await page.screenshot({ type: 'png' }); } catch { return; }
        writeFileSync(join(framesDir, `${String(frames).padStart(5, '0')}.png`), shot);
        frames += 1;
        await sleep(Math.max(0, due - Date.now()));
      }
    })();

    const target = SESSIONS.find(s => STEPS[s.key].some(st => st.onPrompt)).name;
    const centre = async find => {
      const r = await page.evaluate(find, target);
      if (!r) throw new Error('demo: an element of the page was not found');
      return r;
    };
    const boxCentre = () => centre(name => {
      const el = [...document.querySelectorAll('.box')].find(b => b.querySelector('.name')?.textContent === name);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    const centreOf = selector => centre(new Function('name', `
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];`));
    const moveClick = async ([x, y]) => {
      await page.mouse.move(x, y, { steps: 14 });
      await sleep(250);
      await page.mouse.down(); await sleep(90); await page.mouse.up();
    };
    const inColumn = title => page.waitForFunction((name, t) => {
      const el = [...document.querySelectorAll('.box')].find(b => b.querySelector('.name')?.textContent === name);
      return !!el && el.closest('.column').querySelector('h2').textContent.toLowerCase().startsWith(t.toLowerCase());
    }, { timeout: 20000 }, target, title);

    await page.mouse.move(width / 2, height - 60);
    await sleep(1200);
    log('open the session');
    await moveClick(await boxCentre());
    await page.waitForSelector('.promptbox textarea');
    await sleep(700);
    log('type and send the prompt');
    await moveClick(await centreOf('.promptbox textarea'));
    await sleep(400); // the panel widens
    await page.keyboard.type(PROMPT, { delay: 35 });
    await sleep(400);
    await moveClick(await centreOf('.promptbox button.primary'));
    await inColumn('Working');
    log('answer the permission request');
    await page.waitForSelector('.panel .ask-actions button.primary', { timeout: 20000 });
    await sleep(1100);
    await moveClick(await centreOf('.panel .ask-actions button.primary'));
    await sleep(900);
    log('close the panel and wait for the turn to end');
    await moveClick(await centreOf('.panel .close'));
    await page.mouse.move(width / 2, height - 60, { steps: 14 });
    await inColumn('Waiting');
    await sleep(1600);
    log('look at the finished session');
    await moveClick(await boxCentre());
    await inColumn('Idle');
    await sleep(1500);

    recording = false;
    await capture;
    await exec('ffmpeg', gifArgs({ framesDir, fps, width, out }));
    return { frames, seconds: frames / fps, framesDir };
  } finally {
    await browser.close();
  }
}
