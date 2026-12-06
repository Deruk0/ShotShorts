const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const ffmpeg = require('fluent-ffmpeg');
const { BrowserWindow } = require('electron');
const { onAbort, throwIfAborted } = require('./cancellation');
const { FPS, chainFor, planClip, effectRect } = require('../renderer/satisfying-engine');

function createSatisfyingRender(settings, mode, runCommand, signal, tempDir = os.tmpdir()) {
  const layout = settings[mode];
  const chain = chainFor(settings);
  if (!layout.enabled || !chain.length) return null;
  const rect = effectRect(layout);

  let directory;
  let window;
  let startIndex = 0;
  let fileIndex = 0;
  const cache = new Map();
  const removeAbort = onAbort(signal, () => {
    if (window && !window.isDestroyed()) window.destroy();
  });

  async function encode(effect, frames, name, onProgress) {
    if (!window) {
      window = new BrowserWindow({
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false }
      });
      await window.loadFile(path.join(__dirname, '../renderer/satisfying-render.html'));
    }

    const stream = new PassThrough();
    const cmd = ffmpeg(stream).inputFormat('image2pipe')
      .inputOptions(['-framerate', String(FPS), '-c:v', 'mjpeg'])
      .outputOptions(['-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '16',
        '-pix_fmt', 'yuv420p', '-bf', '0', '-video_track_timescale', '30000'])
      .output(path.join(directory, name));
    let failed = false;
    cmd.on('start', () => {
      if (failed || signal?.aborted) cmd.kill('SIGKILL');
    });
    const encoding = runCommand(cmd);
    const stopEncoding = onAbort(signal, () => cmd.kill('SIGKILL'));
    // Break a pending stream write if FFmpeg closes its input early.
    encoding.catch(error => stream.destroy(error));
    stream.on('error', () => {});

    try {
      for (let start = 0; start < frames; start += 8) {
        throwIfAborted(signal);
        const request = { effect, width: rect.width, height: rect.height, start, end: Math.min(start + 8, frames) };
        const images = await window.webContents.executeJavaScript('window.renderSatisfyingFrames(' + JSON.stringify(request) + ')');
        const bytes = Buffer.concat(images.map(data => Buffer.from(data, 'base64')));
        await new Promise((resolve, reject) => {
          stream.write(bytes, error => error ? reject(error) : resolve());
        });
        onProgress?.(request.end / frames);
      }
      stream.end();
      await encoding;
    } catch (error) {
      failed = true;
      stream.destroy(error);
      cmd.kill('SIGKILL');
      await encoding.catch(() => {});
      throwIfAborted(signal);
      throw error;
    } finally {
      stopEncoding();
    }
  }

  return {
    async prepare(duration, onProgress) {
      throwIfAborted(signal);
      directory ??= await fs.mkdtemp(path.join(tempDir, 'ss-satisfying-'));
      const { items, next } = planClip(chain, startIndex, Math.max(1, Math.ceil(duration * FPS - 1e-7)));
      const needed = new Map();
      for (const { effect, frames } of items) {
        needed.set(effect, Math.max(frames, needed.get(effect) || 0));
      }
      const missing = [...needed].filter(([effect, frames]) => (cache.get(effect.id)?.frames || 0) < frames);
      for (const [i, [effect, frames]] of missing.entries()) {
        const previous = cache.get(effect.id);
        const name = 'effect-' + fileIndex++ + '.mp4';
        await encode(effect, frames, name, progress => onProgress?.({
          step: 'Rendering animations',
          percent: Math.round(20 * (i + progress) / missing.length),
          message: effect.name || effect.type
        }));
        cache.set(effect.id, { frames, name });
        if (previous) await fs.unlink(path.join(directory, previous.name)).catch(() => {});
      }

      const manifest = path.join(directory, 'chain.ffconcat');
      // Earlier occurrences always use the full asset. The final occurrence
      // can use a longer cached asset and will be cut with the finished clip.
      const entries = items.map(({ effect }) => 'file ' + cache.get(effect.id).name);
      await fs.writeFile(manifest, ['ffconcat version 1.0', ...entries, ''].join('\n'));
      return { mode: layout.mode, base: layout.base, effect: rect, path: manifest, next };
    },
    commit(layer) {
      startIndex = settings.batch === 'next' ? layer.next : 0;
    },
    async close() {
      removeAbort();
      if (window && !window.isDestroyed()) window.destroy();
      if (directory) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  };
}

function addSatisfyingInput(cmd, layer) {
  cmd.input(layer.path).inputOptions(['-f', 'concat', '-safe', '1']);
}

function addSatisfyingFilters(filters, { layer, inputIndex, baseLabel, fillMode, duration }) {
  const { base, effect, mode } = layer;
  let background = baseLabel;
  if (mode === 'split') {
    if (fillMode === 'blur') {
      filters.push(
        `[${baseLabel}]split=2[sbasebg][sbasefg]`,
        `[sbasebg]scale=${base.width}:${base.height}:force_original_aspect_ratio=increase,crop=${base.width}:${base.height},gblur=sigma=30,eq=brightness=-0.06[sblur]`,
        `[sbasefg]scale=${base.width}:${base.height}:force_original_aspect_ratio=decrease[sfit]`,
        '[sblur][sfit]overlay=(W-w)/2:(H-h)/2,setsar=1[srect]'
      );
    } else {
      filters.push(`[${baseLabel}]scale=${base.width}:${base.height}:force_original_aspect_ratio=increase,crop=${base.width}:${base.height},setsar=1[srect]`);
    }
    filters.push(
      `color=c=black:s=1080x1920:r=${FPS}:d=${(duration + 1).toFixed(3)}[scanvas]`,
      `[scanvas][srect]overlay=${base.x}:${base.y}[sbackground]`
    );
    background = 'sbackground';
  }
  filters.push(
    `[${inputIndex}:v]setpts=N/(${FPS}*TB),setsar=1[seffect]`,
    `[${background}][seffect]overlay=${effect.x}:${effect.y}:eof_action=repeat:format=yuv420[scomposite]`
  );
  return 'scomposite';
}

module.exports = { createSatisfyingRender, addSatisfyingInput, addSatisfyingFilters };
