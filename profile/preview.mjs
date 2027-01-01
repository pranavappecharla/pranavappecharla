// Shows README.md in light and dark at GitHub's README width: npm run preview
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const PORT = Number(process.env.PORT ?? 4173);

export async function page() {
  const readme = await readFile(new URL('README.md', root), 'utf8');
  const themed = (theme) =>
    readme
      .replace(/<!--.*?-->/gs, '')
      .replace(/<source[^>]*>/g, '')
      .replace(/-light\.svg/g, `-${theme}.svg`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>README preview</title>
<style>
body{margin:0;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
section{padding:32px 16px}section>div{max-width:846px;margin:auto}
h2{font-size:14px;font-weight:600;margin:0 0 16px}p{margin:0 0 16px}img{max-width:100%;vertical-align:middle}
.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}
</style>
<section class="light"><div><h2>Light</h2>${themed('light')}</div></section>
<section class="dark"><div><h2>Dark</h2>${themed('dark')}</div></section></html>`;
}

createServer(async (req, res) => {
  const card = /^\/profile\/cards\/([a-z0-9-]+\.svg)$/.exec(req.url);
  try {
    if (card) {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.end(await readFile(new URL(`profile/cards/${card[1]}`, root)));
    } else if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end(await page());
    } else {
      res.writeHead(404).end();
    }
  } catch {
    res.writeHead(404).end();
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Preview: http://localhost:${PORT}`));
