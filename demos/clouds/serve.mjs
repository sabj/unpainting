// Local static server for the demos (node demos/clouds/serve.mjs, then open http://127.0.0.1:8124/demos/clouds/).
// Serves the repo root so the page can reach demos/lab/media and the stepfull.wgsl shader; no caching.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const ROOT = path.resolve(process.argv[2] ?? path.join(path.dirname(new URL(import.meta.url).pathname), "../..")), PORT = +(process.argv[3] ?? 8124);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wgsl': 'text/plain', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = path.join(ROOT, p);
  if (!f.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  fs.readFile(f, (err, buf) => { if (err) { res.writeHead(404).end('not found'); return; } res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store' }); res.end(buf); });
}).listen(PORT, '127.0.0.1', () => console.log(`Cloud Studies: http://127.0.0.1:${PORT}/demos/clouds/`));
