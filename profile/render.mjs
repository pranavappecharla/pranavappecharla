// Draws every card in light and dark into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = (path) => new URL(path, import.meta.url);
const require = createRequire(import.meta.url);
const config = JSON.parse(await readFile(here('config.json'), 'utf8'));
const LOOP = config.loopSeconds;
if (!(LOOP >= 10 && LOOP <= 14)) throw new Error('loopSeconds must be between 10 and 14');
if (!/^[A-Z0-9 -]{1,8}$/.test(config.name)) throw new Error('name must be 1 to 8 characters: A-Z, 0-9, space or hyphen');

const FULL = 1280;
const HALF = 630;
const PAD = 40;

// ---------- helpers ----------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v) => String(Math.round(v * 100) / 100);
const fmt = (v) => v.toLocaleString('en-US');
const plural = (count, word) => `${fmt(count)} ${word}${count === 1 ? '' : 's'}`;
const range = (count) => Array.from({ length: count }, (_, i) => i);

// Seeded random numbers, so the same input always draws the same card.
function random(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
function ramp(stops, count) {
  return range(count).map((i) => {
    const at = (i / (count - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(at), stops.length - 2);
    return mix(stops[k], stops[k + 1], at - k);
  });
}

const fontFiles = {};
for (const weight of [400, 700]) {
  fontFiles[weight] = await readFile(require.resolve(`@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff2`));
}
const textWidth = (s, size) => s.length * size * 0.6; // JetBrains Mono letters are all 0.6em wide
const fitSize = (s, size, width) => Math.min(size, Math.floor((width / (s.length * 0.6)) * 10) / 10);

function wrap(text, size, width) {
  const lines = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && textWidth(`${last} ${word}`, size) <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

const at = (percent, rules) => `${n(percent)}%{${rules}}`;
const sec = (seconds) => (seconds / LOOP) * 100;
// Every moving part runs the same loop, shifted by its own delay: appear, hold, clear.
const KEYFRAMES = {
  pop: at(0, 'transform:scale(0)') + at(sec(0.28), 'transform:scale(1.18)') + at(sec(0.45), 'transform:scale(1)') +
    at(sec(LOOP - 0.7), 'transform:scale(1)') + '97%,100%{transform:scale(0)}',
  fade: at(0, 'opacity:0') + at(sec(0.35), 'opacity:1') + at(sec(LOOP - 0.7), 'opacity:1') + '97%,100%{opacity:0}',
  drop: at(0, 'opacity:0;transform:translateY(-70px)') + at(sec(0.12), 'opacity:1') + at(sec(0.34), 'transform:translateY(0)') +
    at(sec(0.42), 'transform:translateY(-5px)') + at(sec(0.5), 'transform:translateY(0)') +
    at(sec(LOOP - 0.7), 'opacity:1;transform:translateY(0)') + '97%,100%{opacity:0;transform:translateY(0)}',
  flip: at(0, 'transform:scaleX(0)') + at(sec(0.35), 'transform:scaleX(1.06)') + at(sec(0.5), 'transform:scaleX(1)') +
    at(sec(LOOP - 0.7), 'transform:scaleX(1)') + '97%,100%{transform:scaleX(0)}',
  // Noise is the reverse: on at the start, gone in the finished card.
  noise: '0%{opacity:1}' + at(sec(0.3), 'opacity:0') + at(sec(LOOP - 0.9), 'opacity:0') + '100%{opacity:1}',
};

class Card {
  constructor(name, width, height, theme, label) {
    Object.assign(this, { name, width, height, theme, label });
    this.c = config.colors[theme];
    this.sq = this.c.squares;
    this.body = [];
    this.defs = [];
    this.css = [];
    this.letters = { 400: new Set(), 700: new Set() };
    this.delays = new Map();
    this.used = new Set();
  }
  add(...parts) { this.body.push(...parts); return this; }
  // Class names for an animation and its delay in seconds.
  anim(kind, delay = 0) {
    this.used.add(kind);
    const ms = Math.round(delay * 50) * 20;
    if (!this.delays.has(ms)) this.delays.set(ms, `d${this.delays.size}`);
    return `class="${kind} ${this.delays.get(ms)}"`;
  }
  text(x, y, str, { size = 22, weight = 400, fill = this.c.text, anchor, attrs = '' } = {}) {
    for (const ch of String(str)) this.letters[weight].add(ch);
    return `<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}"${weight === 700 ? ' font-weight="700"' : ''} fill="${fill}"` +
      `${anchor ? ` text-anchor="${anchor}"` : ''}${attrs ? ' ' + attrs : ''}>${esc(str)}</text>`;
  }
  square(x, y, size, fill, attrs = '') {
    return `<rect x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" rx="${n(size * 0.2)}" fill="${fill}"${attrs ? ' ' + attrs : ''}/>`;
  }
  // Many same-coloured squares as one path, which keeps the file small.
  squares(cells, size, fill, attrs = '') {
    if (!cells.length) return '';
    const r = n(size * 0.2);
    const s = n(size - 2 * (size * 0.2));
    const d = cells.map(([x, y]) => `M${n(x + size * 0.2)} ${n(y)}h${s}a${r} ${r} 0 0 1 ${r} ${r}v${s}a${r} ${r} 0 0 1-${r} ${r}h-${s}a${r} ${r} 0 0 1-${r}-${r}v-${s}a${r} ${r} 0 0 1 ${r}-${r}z`);
    return `<path fill="${fill}" d="${d.join('')}"${attrs ? ' ' + attrs : ''}/>`;
  }
  title(str) {
    this.add(
      this.squares([[PAD, 41], [PAD + 11, 41], [PAD, 52]], 9, this.sq[3]),
      this.square(PAD + 11, 52, 9, this.sq[1]),
      this.text(PAD + 34, 59, str, { size: 24, weight: 700 }),
    );
  }
  sample() {
    if (!isSample) return;
    const w = textWidth('Sample data', 17) + 24;
    this.add(
      `<rect x="${n(this.width - PAD - w)}" y="35" width="${n(w)}" height="32" rx="6" fill="none" stroke="${this.c.muted}"/>`,
      this.text(this.width - PAD - w / 2, 57, 'Sample data', { size: 17, fill: this.c.muted, anchor: 'middle' }),
    );
  }
  async save() {
    const faces = [];
    for (const weight of [400, 700]) {
      const letters = [...this.letters[weight]].sort().join('');
      if (!letters) continue;
      const font = await subsetFont(fontFiles[weight], letters, { targetFormat: 'woff2' });
      faces.push(`@font-face{font-family:"JetBrains Mono";font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`);
    }
    const css = [
      ...faces,
      'text{font-family:"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;white-space:pre;font-variant-ligatures:none}',
      ...[...this.used].map((k) => `.${k}{animation:${k} ${LOOP}s ease-out infinite both;transform-box:fill-box;transform-origin:center}@keyframes ${k}{${KEYFRAMES[k]}}`),
      ...this.css,
      ...[...this.delays].map(([ms, id]) => `.${id}{animation-delay:${ms}ms}`),
      '@media (prefers-reduced-motion:reduce){*{animation:none!important}}',
    ].join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${this.width}" height="${this.height}" viewBox="0 0 ${this.width} ${this.height}" role="img" aria-label="${esc(this.label)}">` +
      `<style>${css}</style>${this.defs.length ? `<defs>${this.defs.join('')}</defs>` : ''}` +
      `<rect x="1" y="1" width="${this.width - 2}" height="${this.height - 2}" rx="16" fill="${this.c.card}" stroke="${this.c.border}" stroke-width="2"/>` +
      `${this.body.join('')}</svg>\n`;
    await writeFile(here(`cards/${this.name}-${this.theme}.svg`), svg);
  }
}

// ---------- icons ----------

const LINE_ICONS = {
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M15.5 4.3a3.5 3.5 0 0 1 0 6.4M18 14.2a6.5 6.5 0 0 1 3.5 5.8',
  envelope: 'M3 5.5h18v13H3zM3.5 6l8.5 7 8.5-7',
  calendar: 'M4 5.5h16v15H4zM4 10h16M8 3v4M16 3v4M8 14h3v3H8z',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z',
  briefcase: 'M3.5 8h17v12h-17zM8.5 8V4.5h7V8M3.5 13h17M12 12v2.5',
  square: 'M5 5h14v14H5z',
};
function icon(id, x, y, size, color) {
  const place = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`;
  if (!id.startsWith('line:')) {
    const logo = simpleIcons['si' + id[0].toUpperCase() + id.slice(1)];
    if (logo) return `<path ${place} fill="${color}" d="${logo.path}"/>`;
    console.warn(`simple-icons has no "${id}", drawing a plain square icon instead.`);
  }
  const d = LINE_ICONS[id.replace('line:', '')] ?? LINE_ICONS.square;
  return `<path ${place} fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`;
}

// "logo:name" is an official logo file in profile/logos/. Add name-dark.svg for a dark mode version.
let logoCount = 0;
function logo(id, x, y, size, theme) {
  const name = id.replace('logo:', '');
  const find = (ext) => [`${name}-dark.${ext}`, `${name}.${ext}`].slice(theme === 'dark' ? 0 : 1).map((f) => here(`logos/${f}`)).find(existsSync);
  const box = `x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}"`;
  const png = find('png');
  if (png) return `<image ${box} href="data:image/png;base64,${readFileSync(png).toString('base64')}"/>`;
  const file = find('svg');
  if (!file) return null;
  const [, attrs, inner] = /<svg([^>]*)>([\s\S]*)<\/svg>/.exec(readFileSync(file, 'utf8'));
  const view = /viewBox=["']([^"']+)["']/.exec(attrs)[1];
  const fill = /\sfill=["']([^"']+)["']/.exec(attrs)?.[1];
  // Give ids their own prefix, so logos that share a card don't mix up their colours.
  const prefix = `l${logoCount++}-`;
  const body = inner
    .replace(/xlink:href/g, 'href')
    .replace(/\sid=(["'])/g, ` id=$1${prefix}`)
    .replace(/url\((["']?)#/g, `url($1#${prefix}`)
    .replace(/href=(["'])#/g, `href=$1#${prefix}`);
  return `<svg ${box} viewBox="${view}"${fill ? ` fill="${fill}"` : ''}>${body}</svg>`;
}

const brightness = (color) => rgb(color).reduce((sum, v, i) => sum + v * [0.3, 0.59, 0.11][i], 0);
// Logos in their own colours. Near-black ones turn light in dark mode.
function colorIcon(id, x, y, size, theme) {
  if (id.startsWith('logo:')) return logo(id, x, y, size, theme);
  const brand = simpleIcons['si' + id[0].toUpperCase() + id.slice(1)];
  const c = config.colors[theme];
  const color = !brand ? c.squares[3] : theme === 'dark' && brightness(`#${brand.hex}`) < 60 ? c.text : `#${brand.hex}`;
  return icon(id, x, y, size, color);
}

// ---------- data ----------

function sampleData() {
  const rand = random('sample');
  const start = Date.parse(config.contributionsSince);
  const days = range(181).map((i) => {
    const busy = i >= 118 && i < 130;
    const level = busy ? 1 + Math.floor(rand() * 4) : rand() < 0.55 ? 0 : Math.ceil(rand() ** 2 * 4);
    return { date: new Date(start + i * 864e5).toISOString().slice(0, 10), count: level * 2, level };
  });
  return {
    commits: 240, pullRequests: 18, issues: 9, stars: 12, repos: 8,
    languages: { Python: 46, JavaScript: 27, HTML: 14, CSS: 8, Go: 5 },
    totalContributions: days.reduce((sum, d) => sum + d.count, 0),
    days,
  };
}

const dataFile = here('data/github.json');
const isSample = !existsSync(dataFile);
const data = isSample ? sampleData() : JSON.parse(await readFile(dataFile, 'utf8'));

function streaks(days) {
  const runs = [];
  days.forEach((d, i) => {
    if (!d.count) return;
    const run = runs.at(-1);
    if (run && run.end === i - 1) run.end = i;
    else runs.push({ start: i, end: i });
  });
  const length = (r) => (r ? r.end - r.start + 1 : 0);
  const longest = runs.reduce((best, r) => (length(r) > length(best) ? r : best), null);
  // Today may still be empty, so a streak that ended yesterday is still running.
  const last = runs.at(-1);
  const current = last && last.end >= days.length - 2 ? last : null;
  return { longest, current, length };
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dates(run) {
  if (!run) return 'None yet';
  const show = (i) => { const [, m, d] = data.days[i].date.split('-'); return `${MONTHS[m - 1]} ${Number(d)}`; };
  return run.start === run.end ? show(run.start) : `${show(run.start)} to ${show(run.end)}`;
}
const sinceText = `${MONTHS[config.contributionsSince.slice(5, 7) - 1]} ${Number(config.contributionsSince.slice(8))}, ${config.contributionsSince.slice(0, 4)}`;
const { longest, current, length: runLength } = streaks(data.days);

// Whole percentages that always add up to 100.
function percentages(languages, keep = 4) {
  const sorted = Object.entries(languages).filter(([, size]) => size > 0).sort((a, b) => b[1] - a[1]);
  const total = sorted.reduce((sum, [, size]) => sum + size, 0);
  if (!total) return [];
  const top = sorted.slice(0, sorted.length === keep + 1 ? keep + 1 : keep);
  const rest = sorted.slice(top.length).reduce((sum, [, size]) => sum + size, 0);
  if (rest) top.push(['Other', rest]);
  const parts = top.map(([name, size]) => ({ name, exact: (size / total) * 100, percent: Math.floor((size / total) * 100) }));
  let left = 100 - parts.reduce((sum, p) => sum + p.percent, 0);
  for (const p of [...parts].sort((a, b) => (b.exact % 1) - (a.exact % 1))) if (left-- > 0) p.percent++;
  return parts;
}
const languages = percentages(data.languages).map((l) => ({ ...l, name: l.name === 'Jupyter Notebook' ? 'Jupyter' : l.name }));
const sampleNote = isSample ? 'Sample data. ' : '';

// ---------- 1. header ----------

const PIXEL_FONT = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01110', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10011 10001 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00110 01000 10000 11111', 3: '11110 00001 00001 01110 00001 00001 11110',
  4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '01110 10000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00001 01110',
  ' ': '00000 00000 00000 00000 00000 00000 00000', '-': '00000 00000 00000 11111 00000 00000 00000',
};

const GRID = 40;
const SHADES = 7;

// Returns a 40x40 list of brightness steps, 0 (darkest) to 6 (brightest), or -1 for background.
async function portrait() {
  const file = here(config.photo.file);
  if (!existsSync(file)) {
    console.warn('No photo found, drawing a plain silhouette.');
    return range(GRID * GRID).map((i) => {
      const x = (i % GRID) - 19.5;
      const y = Math.floor(i / GRID);
      if ((x / 8.5) ** 2 + ((y - 14) / 10.5) ** 2 < 1) return 4;
      return y > 27 && (x / 17) ** 2 + ((y - 41) / 14) ** 2 < 1 ? 2 : -1;
    });
  }
  const upright = await sharp(await readFile(file)).rotate().removeAlpha().toColourspace('srgb').png().toBuffer();
  const { width, height } = await sharp(upright).metadata();
  const { crop, outline, sharpness = 3.2, weights = [0.3, 0.59, 0.11] } = config.photo;
  const side = Math.floor(Math.min(crop.size * width, width - crop.x * width, height - crop.y * height));
  const area = { left: Math.round(crop.x * width), top: Math.round(crop.y * height), width: side, height: side };
  // Local contrast keeps the eyes, nose and mouth readable at this size.
  const tile = Math.max(3, Math.round(width / 5));
  const evened = await sharp(upright).clahe({ width: tile, height: tile, maxSlope: 2 }).blur(side / GRID / 3).sharpen({ sigma: Math.min(10, side / GRID), m1: sharpness, m2: sharpness, x1: 2, y2: 60, y3: 60 }).png().toBuffer();
  let cut = evened;
  if (outline?.length) {
    const points = outline.map(([x, y]) => `${x * width},${y * height}`).join(' ');
    const shape = (attrs) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><polygon points="${points}" ${attrs}/></svg>`);
    // Cut along the outline, then trim a little more so no background shows at the edge.
    cut = await sharp(evened).ensureAlpha()
      .composite([{ input: shape(''), blend: 'dest-in' }, { input: shape(`fill="none" stroke="#000" stroke-width="${width * 0.03}"`), blend: 'dest-out' }])
      .png().toBuffer();
  }
  const cropped = await sharp(cut).extract(area).ensureAlpha().png().toBuffer();
  const small = await sharp(cropped).resize(GRID, GRID, { kernel: 'cubic' }).raw().toBuffer();
  const px = [];
  for (const i of range(GRID * GRID)) px.push(small[i * 4], small[i * 4 + 1], small[i * 4 + 2]);
  const color = (i) => [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]];
  // How much red, green and blue count towards brightness. More red brings out lips and skin.
  const light = (i) => color(i).reduce((sum, v, ch) => sum + v * weights[ch], 0);

  let background;
  if (outline?.length) {
    background = (i) => small[i * 4 + 3] < 128;
  } else {
    // No outline: on a plain backdrop, spread inwards from the top and sides through similar colours.
    const edge = range(GRID).flatMap((k) => (k < GRID * 0.6 ? [k * GRID, k * GRID + GRID - 1, k] : [k]));
    const middle = [0, 1, 2].map((ch) => edge.map((i) => color(i)[ch]).sort((a, b) => a - b)[edge.length >> 1]);
    const near = (i) => Math.hypot(...color(i).map((v, ch) => v - middle[ch])) < 48;
    const seen = new Set(edge.filter(near));
    for (const i of seen) {
      const x = i % GRID;
      for (const j of [x && i - 1, x < GRID - 1 && i + 1, i - GRID, i + GRID]) {
        if (j !== false && j >= 0 && j < GRID * GRID && near(j)) seen.add(j);
      }
    }
    background = (i) => seen.has(i);
  }

  // Give each shade about the same share of the subject, blended with the true brightness.
  const subject = range(GRID * GRID).filter((i) => !background(i));
  const sorted = subject.map(light).sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.02)];
  const high = sorted[Math.floor(sorted.length * 0.98)];
  return range(GRID * GRID).map((i) => {
    if (background(i)) return -1;
    const v = light(i);
    const rank = sorted.findIndex((s) => s >= v) / sorted.length;
    const linear = Math.min(1, Math.max(0, (v - low) / (high - low)));
    return Math.min(SHADES - 1, Math.floor((rank * 0.6 + linear * 0.4) * SHADES));
  });
}
const face = await portrait();

function header(theme) {
  const card = new Card('header', FULL, 420, theme, `${config.fullName}. ${config.role}. ${config.location}`);
  const { sq } = card;
  const dark = theme === 'dark';

  const pitch = 8.5;
  const size = 7.5;
  const spot = (i) => [PAD + (i % GRID) * pitch, PAD + Math.floor(i / GRID) * pitch];
  card.add(card.squares(range(GRID * GRID).map(spot), size, sq[0]));
  const shades = dark
    ? ramp([sq[1], sq[2], sq[3], sq[4], mix(sq[4], '#FFFFFF', 0.65)], SHADES)
    : ramp([mix(sq[4], '#000000', 0.45), sq[4], sq[3], sq[2], sq[1]], SHADES);
  // Squares appear in scattered clusters that ripple from the top left corner.
  const rand = random('face');
  const clusters = new Map();
  face.forEach((shade, i) => {
    if (shade < 0) return;
    const wave = Math.floor(((i % GRID) + Math.floor(i / GRID)) / 5);
    const key = wave * 4 + Math.floor(rand() * 4);
    if (!clusters.has(key)) clusters.set(key, range(SHADES).map(() => []));
    clusters.get(key)[shade].push(spot(i));
  });
  for (const key of [...clusters.keys()].sort((a, b) => a - b)) {
    const paths = clusters.get(key).map((cells, s) => card.squares(cells, size, shades[s])).join('');
    card.add(`<g ${card.anim('fade', key * 0.025)}>${paths}</g>`);
  }

  // Name on a contribution grid.
  const letters = [...config.name].map((ch) => PIXEL_FONT[ch].split(' '));
  const columns = letters.length * 6 - 1 + 2;
  const rows = 11;
  const left = 428;
  const space = FULL - PAD - left;
  const step = Math.min(22, space / columns);
  const cell = step * 0.86;
  const allColumns = Math.floor((space + step - cell) / step);
  const offset = Math.floor((allColumns - columns) / 2) + 1;
  const blockHeight = rows * step + 78;
  const top = (420 - blockHeight) / 2;
  const lit = new Set();
  letters.forEach((glyph, l) => glyph.forEach((row, r) => [...row].forEach((bit, c) => {
    if (bit === '1') lit.add(`${offset + l * 6 + c},${r + 2}`);
  })));
  const grid = random('name grid');
  const quiet = [[], []];
  const noise = range(allColumns).map(() => [[], [], [], []]);
  for (const c of range(allColumns)) for (const r of range(rows)) {
    const spotAt = [left + c * step, top + r * step];
    quiet[!lit.has(`${c},${r}`) && grid() < 0.16 ? 1 : 0].push(spotAt);
    const level = Math.floor(grid() * 6) - 1;
    if (level >= 1) noise[c][level - 1].push(spotAt);
  }
  card.add(card.squares(quiet[0], cell, sq[0]));
  card.add(card.squares(quiet[1], cell, mix(sq[0], sq[1], dark ? 0.45 : 0.4)));
  const begin = 0.9;
  noise.forEach((byLevel, c) => {
    card.add(`<g opacity="0" ${card.anim('noise', begin + c * 0.045)}>${byLevel.map((cells, l) => card.squares(cells, cell, sq[l + 1])).join('')}</g>`);
  });
  const nameFill = dark ? sq[4] : sq[3];
  const lights = [...lit].map((k) => k.split(',').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [c, r] of lights) {
    card.add(card.square(left + c * step, top + r * step, cell, nameFill, card.anim('pop', begin + 0.05 + c * 0.045 + r * 0.02)));
  }
  // A soft light that crosses the name once it is built.
  const wide = allColumns * step;
  card.defs.push(
    `<clipPath id="name">${card.squares(lights.map(([c, r]) => [left + c * step, top + r * step]), cell, '#000')}</clipPath>`,
    `<linearGradient id="light"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
  );
  card.css.push(
    `.sweep{animation:sweep ${LOOP}s ease-in-out infinite both}` +
    `@keyframes sweep{0%,${n(sec(3.6))}%{transform:translateX(0);opacity:1}${n(sec(5.2))}%,${n(sec(7.2))}%{transform:translateX(${n(wide + 220)}px);opacity:1}` +
    `${n(sec(7.21))}%{transform:translateX(0);opacity:1}${n(sec(8.8))}%,100%{transform:translateX(${n(wide + 220)}px);opacity:1}}`,
  );
  card.add(`<g clip-path="url(#name)"><rect class="sweep" x="${left - 220}" y="${n(top)}" width="220" height="${n(rows * step)}" fill="url(#light)"/></g>`);

  const under = top + rows * step;
  card.add(
    card.text(left, under + 38, config.role, { size: fitSize(config.role, 27, space), weight: 700 }),
    card.square(left, under + 57, 14, sq[3]),
    card.text(left + 26, under + 72, config.location, { size: 22, fill: card.c.muted }),
  );
  return card;
}

// ---------- 2. about ----------

function about(theme) {
  const rowHeight = 62;
  const first = 118;
  const card = new Card('about', FULL, first + (config.about.length - 1) * rowHeight + 48, theme,
    `About, newest first: ${config.about.map((a) => `${a.message} (${a.date})`).join('; ')}`);
  const { sq, c } = card;
  card.title('git log --graph');
  const head = '(HEAD -> main) ';
  const size = Math.min(23, ...config.about.map((a, i) =>
    fitSize(`1234567  ${i ? '' : head}${a.message}   ${a.date}`, 23, FULL - PAD * 2 - 46)));
  config.about.forEach((entry, i) => {
    const y = first + i * rowHeight;
    const time = 0.2 + i * 0.4;
    const hash = createHash('sha1').update(entry.message).digest('hex').slice(0, 7);
    if (i) {
      for (const k of range(3)) card.add(card.square(PAD + 7, y - rowHeight + 20 + k * 12.5, 8, sq[2], card.anim('pop', time - 0.3 + k * 0.1)));
    }
    card.add(card.square(PAD, y - 11, 22, i ? sq[3] : sq[4], card.anim('pop', time)));
    const start = PAD + 46;
    const body = start + textWidth('1234567  ', size);
    const base = y + size * 0.35;
    card.add(`<g ${card.anim('fade', time + 0.1)}>` +
      card.text(start, base, hash, { size, fill: theme === 'dark' ? sq[4] : sq[3] }) +
      (i ? '' : card.text(body, base, head.trim(), { size, weight: 700, fill: theme === 'dark' ? sq[4] : sq[3] })) +
      card.text(body + (i ? 0 : textWidth(head, size)), base, entry.message, { size }) +
      card.text(FULL - PAD, base, entry.date, { size, fill: c.muted, anchor: 'end' }) + '</g>');
  });
  return card;
}

// ---------- 3. stack ----------

function stack(theme) {
  const gap = 16;
  const tile = (FULL - PAD * 2 - gap * 7) / 8;
  const rows = Math.ceil(config.stack.length / 8);
  const top = 88;
  const card = new Card('stack', FULL, top + rows * (tile + gap) - gap + PAD, theme, `Stack: ${config.stack.map((s) => s.name).join(', ')}`);
  card.title('Stack');
  config.stack.slice(0, 16).forEach((tool, i) => {
    const x = PAD + (i % 8) * (tile + gap);
    const y = top + Math.floor(i / 8) * (tile + gap);
    const lines = wrap(tool.name, 17, tile - 10);
    const size = Math.min(...lines.map((l) => fitSize(l, 17, tile - 10)));
    const labelTop = lines.length > 1 ? y + 96 : y + 106;
    card.add(`<g ${card.anim('flip', 0.1 + i * 0.1)}><rect x="${n(x)}" y="${n(y)}" width="${n(tile)}" height="${n(tile)}" rx="14" fill="${card.sq[0]}"/>` +
      (colorIcon(tool.icon, x + tile / 2 - 26, y + (lines.length > 1 ? 18 : 24), 52, theme) ?? '') +
      lines.map((l, k) => card.text(x + tile / 2, labelTop + k * 21, l, { size, anchor: 'middle' })).join('') + '</g>');
  });
  return card;
}

// ---------- 4. stats ----------

const STATS = [['commits', data.commits], ['PRs', data.pullRequests], ['issues', data.issues], ['stars', data.stars], ['repos', data.repos]];

function stats(theme) {
  const card = new Card('stats', HALF, 410, theme, `${sampleNote}${STATS.map(([name, v]) => plural(v, name.slice(0, -1))).join(', ')}`);
  card.title('Stats');
  card.sample();
  const most = Math.max(...STATS.map(([, v]) => v), 1);
  const step = 22;
  const size = 19;
  const floor = 340;
  const column = (HALF - PAD * 2) / STATS.length;
  STATS.forEach(([name, value], i) => {
    const middle = PAD + column * (i + 0.5);
    const x = middle - (step * 3 - (step - size)) / 2;
    const height = value ? 1 + Math.round((8 * Math.log(1 + value)) / Math.log(1 + most)) : 0;
    const row = (k) => range(3).map((j) => [x + j * step, floor - (k + 1) * step]);
    if (!height) card.add(card.squares(row(0), size, card.sq[0]));
    for (const k of range(height)) {
      const shade = card.sq[height === 1 ? 3 : Math.min(4, 1 + Math.floor((k / (height - 1)) * 3.01))];
      card.add(card.squares(row(k), size, shade, card.anim('drop', 0.1 + i * 0.16 + k * 0.1)));
    }
    card.add(
      `<g ${card.anim('fade', 0.3 + i * 0.16 + height * 0.1)}>${card.text(middle, floor - Math.max(height, 1) * step - 14, fmt(value), { size: 26, weight: 700, anchor: 'middle' })}</g>`,
      card.text(middle, floor + 29, name, { size: 19, fill: card.c.muted, anchor: 'middle' }),
    );
  });
  return card;
}

// ---------- 5. languages ----------

function languageCard(theme) {
  const card = new Card('languages', HALF, 410, theme, `${sampleNote}Languages: ${languages.map((l) => `${l.name} ${l.percent}%`).join(', ') || 'none yet'}`);
  card.title('Languages');
  card.sample();
  const { sq } = card;
  const colors = theme === 'dark'
    ? [mix(sq[4], '#FFFFFF', 0.6), sq[4], sq[3], sq[2], sq[1]]
    : [sq[4], sq[3], mix(sq[3], sq[2], 0.55), sq[2], sq[1]];
  const order = languages.flatMap((l, i) => Array(l.percent).fill(colors[i]));
  const step = 29;
  const top = 88;
  for (const i of range(100)) {
    const x = PAD + (i % 10) * step;
    const y = top + Math.floor(i / 10) * step;
    card.add(card.square(x, y, 25, sq[0]));
    if (order[i]) card.add(card.square(x, y, 25, order[i], card.anim('pop', 0.1 + i * 0.018)));
  }
  const left = PAD + 10 * step + 28;
  if (!languages.length) card.add(card.text(left, top + 20, 'None yet', { size: 20, fill: card.c.muted }));
  const spacing = Math.min(56, 286 / Math.max(languages.length, 1));
  languages.forEach((l, i) => {
    const y = top + 21 + i * spacing;
    card.add(
      card.square(left, y - 17, 20, colors[i]),
      card.text(left + 32, y, l.name, { size: fitSize(l.name, 20, 135) }),
      card.text(HALF - PAD, y, `${l.percent}%`, { size: 20, weight: 700, anchor: 'end' }),
    );
  });
  return card;
}

// ---------- 6. streak ----------

function streak(theme) {
  const card = new Card('streak', FULL, 330, theme,
    `${sampleNote}${plural(data.totalContributions, 'contribution')} since ${sinceText}. Current streak: ${plural(runLength(current), 'day')}. Longest streak: ${plural(runLength(longest), 'day')}${longest ? `, ${dates(longest)}` : ''}`);
  card.title('Streak');
  card.sample();
  const { sq, c } = card;
  const step = 16;
  const size = 13.5;
  const top = 130;
  // The graph shows the whole calendar year. Days that haven't come yet stay faint.
  const year = Number((data.days.at(-1)?.date ?? config.contributionsSince).slice(0, 4));
  const firstDay = Date.UTC(year, 0, 1);
  const shift = new Date(firstDay).getUTCDay();
  const length = (Date.UTC(year + 1, 0, 1) - firstDay) / 864e5;
  const weeks = Math.ceil((length + shift) / 7);
  const dayOf = (date) => (Date.parse(date) - firstDay) / 864e5;
  const spot = (i) => [PAD + Math.floor((i + shift) / 7) * step, top + ((i + shift) % 7) * step];
  const shown = data.days.filter((d) => d.date.startsWith(`${year}-`));
  const counted = new Set(shown.map((d) => dayOf(d.date)));

  MONTHS.forEach((month, m) => {
    const week = Math.floor(((Date.UTC(year, m, 1) - firstDay) / 864e5 + shift) / 7);
    card.add(card.text(PAD + week * step, top - 12, month, { size: 17, fill: c.muted }));
  });
  card.add(
    card.squares(range(length).filter((i) => !counted.has(i)).map(spot), size, mix(c.card, sq[0], 0.5)),
    card.squares([...counted].map(spot), size, sq[0]),
  );
  for (const w of range(weeks)) {
    const byLevel = [[], [], [], []];
    for (const d of shown) {
      const i = dayOf(d.date);
      if (d.level && Math.floor((i + shift) / 7) === w) byLevel[d.level - 1].push(spot(i));
    }
    if (byLevel.some((l) => l.length)) {
      card.add(`<g ${card.anim('fade', 0.1 + w * 0.025)}>${byLevel.map((cells, l) => card.squares(cells, size, sq[l + 1])).join('')}</g>`);
    }
  }
  if (longest) {
    const days = runLength(longest);
    const each = Math.min(0.14, 1.6 / days);
    for (const k of range(days)) {
      const { date } = data.days[longest.start + k];
      if (!date.startsWith(`${year}-`)) continue;
      const [x, y] = spot(dayOf(date));
      card.add(card.square(x - 0.5, y - 0.5, size + 1, theme === 'dark' ? '#FFFFFF' : c.text, card.anim('pop', 1.7 + k * each)));
    }
  }
  const legend = top + 7 * step + 34;
  card.add(
    card.square(PAD, legend - 13, size, theme === 'dark' ? '#FFFFFF' : c.text),
    card.text(PAD + 24, legend, 'Longest streak', { size: 17, fill: c.muted }),
    card.text(PAD + weeks * step - 2 - 5 * step - 56, legend, 'Less', { size: 17, fill: c.muted, anchor: 'end' }),
    ...range(5).map((l) => card.square(PAD + weeks * step - 2 - 5 * step - 47 + l * step, legend - 13, size, sq[l])),
    card.text(PAD + weeks * step - 2, legend, 'More', { size: 17, fill: c.muted, anchor: 'end' }),
  );
  const x = PAD + weeks * step + 46;
  [
    [fmt(data.totalContributions), 'contributions', `since ${sinceText}`],
    [fmt(runLength(current)), 'current streak', dates(current)],
    [fmt(runLength(longest)), 'longest streak', dates(longest)],
  ].forEach(([value, name, when], i) => {
    const y = 128 + i * 72;
    const numberWidth = Math.max(textWidth(fmt(data.totalContributions), 40), 72) + 20;
    card.add(
      card.text(x, y, value, { size: 40, weight: 700, fill: theme === 'dark' ? sq[4] : sq[3] }),
      card.text(x + numberWidth, y - 16, name, { size: 19 }),
      card.text(x + numberWidth, y + 7, when, { size: 16, fill: c.muted }),
    );
  });
  return card;
}

// ---------- 7. projects ----------

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const LANGUAGE_COLORS = {
  Python: '#3572A5', JavaScript: '#F1E05A', TypeScript: '#3178C6', Go: '#00ADD8', HTML: '#E34C26', CSS: '#663399', Java: '#B07219',
  C: '#8A8A8A', 'C++': '#F34B7D', Rust: '#DEA584', Shell: '#89E051', Swift: '#F05138', Kotlin: '#A97BFF', Ruby: '#CC342D', 'Jupyter Notebook': '#DA5B0B',
};

function heading(theme) {
  const card = new Card('projects', FULL, 100, theme, 'Projects');
  card.title('Projects');
  const rand = random('projects');
  for (const i of range(30)) for (const r of range(2)) {
    const level = Math.floor(rand() * 5);
    card.add(card.square(FULL - PAD - 30 * 16 + 2.5 + i * 16, 36 + r * 16, 13.5, card.sq[level], card.anim('pop', 0.1 + i * 0.04 + r * 0.06)));
  }
  return card;
}

function project(theme, item, width = HALF) {
  const card = new Card(`project-${slug(item.name)}`, width, width === FULL ? 232 : 270, theme, `${item.name}: ${item.description} ${[item.language, ...item.tags].join(', ')}`);
  const { c, sq } = card;
  // A small mirrored pattern made from the project's name.
  const rand = random(item.name);
  const step = 15;
  const left = width - PAD - step * 5 + 2;
  for (const r of range(5)) for (const k of range(3)) {
    const level = rand() < 0.55 ? 2 + Math.floor(rand() * 3) : 0;
    for (const col of new Set([k, 4 - k])) {
      card.add(card.square(left + col * step, 36 + r * step, 13, sq[0]));
      if (level) card.add(card.square(left + col * step, 36 + r * step, 13, sq[level], card.anim('pop', 0.1 + (r + col) * 0.12)));
    }
  }
  card.add(card.text(PAD, 68, item.name, { size: fitSize(item.name, 32, 440), weight: 700 }));
  const lines = wrap(item.description, 20, width - 175);
  if (lines.length > 4) console.warn(`The description of ${item.name} is too long for its card.`);
  card.add(`<g ${card.anim('fade', 0.35)}>${lines.map((l, i) => card.text(PAD, 108 + i * 28, l, { size: 20, fill: c.muted })).join('')}</g>`);
  const y = card.height - 36;
  card.add(card.square(PAD, y - 14, 15, LANGUAGE_COLORS[item.language] ?? sq[3]), card.text(PAD + 24, y, item.language, { size: 18 }));
  let x = PAD + 24 + textWidth(item.language, 18) + 22;
  item.tags.forEach((tag, i) => {
    const w = textWidth(tag, 17) + 22;
    card.add(`<g ${card.anim('pop', 0.6 + i * 0.15)}><rect x="${n(x)}" y="${y - 22}" width="${n(w)}" height="32" rx="7" fill="${sq[0]}"/>${card.text(x + w / 2, y, tag, { size: 17, anchor: 'middle' })}</g>`);
    x += w + 10;
  });
  return card;
}

// ---------- certifications ----------

function certifications(theme) {
  const rows = Math.ceil(config.certifications.length / 2);
  const rowHeight = 70;
  const card = new Card('certifications', FULL, 112 + rows * rowHeight, theme, `Certifications: ${config.certifications.map((x) => `${x.name} (${x.issuer})`).join(', ')}`);
  card.title('Certifications');
  const tick = ['00001', '00011', '10110', '11100', '01000'];
  const tile = 54;
  config.certifications.forEach((item, i) => {
    const x = PAD + Math.floor(i / rows) * ((FULL - PAD * 2) / 2 + 10);
    const y = 92 + (i % rows) * rowHeight;
    const time = 0.1 + i * 0.16;
    let mark = item.icon && colorIcon(item.icon, x + 9, y + 9, tile - 18, theme);
    if (!mark) {
      console.warn(`No logo for ${item.issuer}, drawing a tick instead.`);
      mark = card.squares(tick.flatMap((row, r) => [...row].flatMap((bit, k) => (bit === '1' ? [[x + 9 + k * 7.4, y + 9 + r * 7.4]] : []))), 6.4, theme === 'dark' ? card.sq[4] : card.sq[3]);
    }
    card.add(`<g ${card.anim('pop', time)}><rect x="${n(x)}" y="${n(y)}" width="${tile}" height="${tile}" rx="10" fill="${card.sq[0]}"/>${mark}</g>`);
    card.add(`<g ${card.anim('fade', time + 0.1)}>${card.text(x + tile + 18, y + 23, item.name, { size: fitSize(item.name, 22, 500), weight: 700 })}${card.text(x + tile + 18, y + 48, item.issuer, { size: 18, fill: card.c.muted })}</g>`);
  });
  return card;
}

// ---------- 8. links ----------

const LINKS_PER_ROW = config.links.length > 4 ? 3 : 4;

function link(theme, item) {
  const cardWidth = LINKS_PER_ROW === 3 ? 412 : 300;
  const card = new Card(`link-${slug(item.name)}`, cardWidth, 84, theme, item.name);
  const size = 24;
  const x = (cardWidth - 44 - textWidth(item.name, size)) / 2;
  const color = theme === 'dark' ? card.sq[4] : card.sq[3];
  card.add(`<g ${card.anim('pop', 0.1)}>${icon(item.icon, x, 25, 30, color)}</g>`, card.text(x + 44, 48.5, item.name, { size, weight: 700 }));
  const count = Math.floor((cardWidth - 24) / 12);
  const left = (cardWidth - count * 12 + 3.5) / 2;
  for (const i of range(count)) {
    const shade = card.sq[1 + Math.floor((i / count) * 4)];
    card.add(card.square(left + i * 12, 68, 8.5, card.sq[0]), card.square(left + i * 12, 68, 8.5, shade, card.anim('pop', 0.2 + i * 0.04)));
  }
  return card;
}

// ---------- 9. footer ----------

function footer(theme) {
  const card = new Card('footer', FULL, 170, theme, 'git push origin main. Everything up-to-date.');
  const count = 60;
  card.add(
    card.text(PAD, 54, '$', { size: 23, weight: 700, fill: theme === 'dark' ? card.sq[4] : card.sq[3] }),
    card.text(PAD + 28, 54, 'git push origin main', { size: 23 }),
  );
  for (const i of range(count)) {
    const x = PAD + i * 20.05;
    card.add(card.square(x, 76, 17, card.sq[0]), card.square(x, 76, 17, card.sq[Math.min(4, 1 + Math.floor((i / count) * 4))], card.anim('pop', 0.3 + i * 0.03)));
  }
  card.add(`<g ${card.anim('fade', 2.3)}>${card.text(PAD, 134, 'Everything up-to-date', { size: 23, fill: card.c.muted })}</g>`);
  return card;
}

// ---------- draw everything ----------

await rm(here('cards/'), { recursive: true, force: true });
await mkdir(here('cards/'), { recursive: true });

const labels = {};
async function draw(make) {
  let name;
  for (const theme of ['light', 'dark']) {
    const card = make(theme);
    await card.save();
    ({ name } = card);
    labels[name] = card.label;
  }
  return name;
}
const picture = (name, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg">` +
  `<img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(labels[name])}"></picture>`;
const linked = (url, name, width) => `<a href="${esc(url)}">${picture(name, width)}</a>`;
const row = (...parts) => `<p align="center">\n${parts.map((p) => `  ${p}`).join('\n')}\n</p>`;

const sections = [];
sections.push(row(picture(await draw(header), '100%')));
sections.push(row(picture(await draw(about), '100%')));
sections.push(row(picture(await draw(stack), '100%')));
sections.push(row(picture(await draw(stats), '49%'), picture(await draw(languageCard), '49%')));
sections.push(row(picture(await draw(streak), '100%')));
sections.push(row(picture(await draw(heading), '100%')));
const projects = [];
// With an odd number of projects, the first one gets a full-width card so the rest pair up.
const [first, ...others] = config.projects;
const paired = config.projects.length % 2 ? others : config.projects;
if (paired === others) sections.push(row(linked(first.url, await draw((t) => project(t, first, FULL)), '100%')));
for (const item of paired) projects.push(linked(item.url, await draw((t) => project(t, item)), '49%'));
for (let i = 0; i < projects.length; i += 2) sections.push(row(...projects.slice(i, i + 2)));
if (config.certifications?.length) sections.push(row(picture(await draw(certifications), '100%')));
const links = [];
for (const item of config.links) {
  const name = await draw((t) => link(t, item));
  if (item.url) links.push(linked(item.url, name, LINKS_PER_ROW === 3 ? '32%' : '23%'));
  else console.warn(`The ${item.name} link has no url in config.json, so it is left out of README.md.`);
}
for (let i = 0; i < links.length; i += LINKS_PER_ROW) sections.push(row(...links.slice(i, i + LINKS_PER_ROW)));
sections.push(row(picture(await draw(footer), '100%')));

await writeFile(here('../README.md'), `<!-- Made by profile/render.mjs. Edit profile/config.json instead of this file. -->\n\n${sections.join('\n\n')}\n`);
console.log(`Drew ${Object.keys(labels).length} cards in light and dark${isSample ? ' with sample data' : ''}.`);
