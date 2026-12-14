// Records the Cloud Studies films the page opens on (demos/clouds/films/<name>/): each sky is painted live by the
// demo itself in headless Chrome on WebGPU, and its frames and finished sheet are saved as the page recorded them.
//   node scripts/lab/clouds-films.mjs [name ...]      (needs Chrome with WebGPU; run from the repo root)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

const FILMS = {
  'seed-7': { seed: 7 },      // cumulus over the sea
  'seed-5': { seed: 5 },      // Auto picks breaking light over mountains
  'seed-27': { seed: 27 },    // and a storm over the downs
};
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OUT = path.join(ROOT, 'demos/clouds/films');
const PORT = 8190, FPS = 10;

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(FILMS);
const server = spawn(process.execPath, [path.join(ROOT, 'demos/clouds/serve.mjs'), ROOT, String(PORT)], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 500));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] });
try {
  for (const name of names) {
    const { seed, regime = 'auto', land = 'auto' } = FILMS[name];
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    // land=... in the address makes the page paint live rather than open on a shipped film
    await page.goto(`http://127.0.0.1:${PORT}/demos/clouds/?seed=${seed}&regime=${regime}&land=${land}`);
    await page.waitForFunction(() => window.cloudStudy?.seed, null, { timeout: 180000, polling: 500 });
    const { backend } = await page.evaluate(() => window.cloudStudy);
    if (backend !== 'gpu') throw new Error(`${name}: painted on ${backend}, not WebGPU`);
    const { manifest, pngs, final } = await page.evaluate(() => window.cloudFilm.export());
    const dir = path.join(OUT, name), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clouds-film-'));
    fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    pngs.forEach((url, i) => fs.writeFileSync(path.join(tmp, `${String(i).padStart(3, '0')}.png`), Buffer.from(url.split(',')[1], 'base64')));
    // one H.264 video for the frames (the paper grain barely changes, so one keyframe keeps it small), the finished sheet as WebP
    execFileSync('ffmpeg', ['-v', 'error', '-framerate', String(FPS), '-i', path.join(tmp, '%03d.png'), '-c:v', 'libx264', '-crf', '22', '-g', '600', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(dir, 'frames.mp4')]);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, 'final.webp'), Buffer.from(final.split(',')[1], 'base64'));
    fs.writeFileSync(path.join(dir, 'film.json'), JSON.stringify({ ...manifest, video: 'frames.mp4', fps: FPS, final: 'final.webp' }) + '\n');
    const bytes = fs.readdirSync(dir).reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
    console.log(`${name}: ${manifest.frames.length} frames, ${(bytes / 1024).toFixed(0)} KB, painted in ${(manifest.done.elapsedMs / 1000).toFixed(1)} s`);
    await page.close();
  }
} finally {
  await browser.close();
  server.kill();
}
