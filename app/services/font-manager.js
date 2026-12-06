const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { app } = require('electron');
const { throwIfAborted } = require('./cancellation');

const FONT_WEIGHTS = new Map([
  ['Inter', [400, 700]],
  ['JetBrains Mono', [400, 700]],
  ['Montserrat', [500, 700]],
  ['Oswald', [500, 700]]
]);
const TTF_DIR = path.join(app ? app.getPath('userData') : path.join(os.homedir(), '.shotshorts'), 'fonts', 'ttf');
const TTF_UA = 'Mozilla/4.0 (compatible; MSIE 8.0; Windows NT 6.1; Trident/4.0)';

async function fetchFont(url, signal) {
  const deadline = AbortSignal.timeout(8000);
  const response = await fetch(url, {
    headers: { 'User-Agent': TTF_UA },
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Font server returned HTTP ${response.status}`);
  }
  return response;
}

function isTtf(bytes) {
  return bytes.length >= 4 && ['\x00\x01\x00\x00', 'OTTO', 'ttcf', 'true'].includes(bytes.subarray(0, 4).toString('latin1'));
}

async function ensureSubtitleFont(family, signal) {
  const weights = FONT_WEIGHTS.get(family);
  if (!weights) return null;

  throwIfAborted(signal);
  await fs.mkdir(TTF_DIR, { recursive: true });
  const safeName = family.replace(/\s+/g, '_');
  const existing = (await fs.readdir(TTF_DIR)).filter(name => name.startsWith(`${safeName}_`) && name.endsWith('.ttf'));
  const marker = path.join(TTF_DIR, `.${safeName}.ok`);
  const cached = await fs.readFile(marker, 'utf8').catch(() => null);
  if (cached !== null) {
    const expected = cached.split('\n').filter(Boolean);
    const names = expected.length ? expected : existing;
    if ((expected.length || names.length >= weights.length) && names.every(name => existing.includes(name))) {
      const verified = await Promise.all(names.map(async name => isTtf(await fs.readFile(path.join(TTF_DIR, name)).catch(() => Buffer.alloc(0)))));
      if (verified.every(Boolean)) return TTF_DIR;
    }
  }

  const familyQuery = encodeURIComponent(family).replace(/%20/g, '+');
  const css = await (await fetchFont(`https://fonts.googleapis.com/css2?family=${familyQuery}:wght@${weights.join(';')}&display=swap`, signal)).text();
  const urls = [...new Set([...css.matchAll(/url\(\s*['"]?(https:\/\/fonts\.gstatic\.com\/[^'"\s)]+\.ttf)['"]?\s*\)/gi)].map(match => match[1]))];
  if (!urls.length) throw new Error('Font server did not return TrueType files');

  const names = [];
  for (const [index, url] of urls.entries()) {
    throwIfAborted(signal);
    const name = `${safeName}_${index}.ttf`;
    const target = path.join(TTF_DIR, name);
    const bytes = Buffer.from(await (await fetchFont(url, signal)).arrayBuffer());
    if (!isTtf(bytes)) throw new Error('Font server returned an invalid TrueType file');
    const pending = `${target}.part`;
    try {
      await fs.writeFile(pending, bytes, { signal });
      await fs.rename(pending, target);
    } finally {
      await fs.unlink(pending).catch(() => {});
    }
    names.push(name);
  }
  await fs.writeFile(marker, names.join('\n'), { signal });
  return TTF_DIR;
}

module.exports = { ensureSubtitleFont };
