// Run with node test/generator-smoke.cjs. Only the AI provider and file dialogs are simulated.
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const appDir = path.resolve(__dirname, '../app');
const ffmpeg = path.join(appDir, 'resources', 'ffmpeg.exe');
const ffprobe = path.join(appDir, 'resources', 'ffprobe.exe');

function run(binary, args) {
  const result = spawnSync(binary, args, { timeout: 60000 });
  assert.equal(result.status, 0, result.stderr?.toString() || String(result.error));
  return result.stdout.toString();
}

const transcript = [
  { start: 0, end: 5, text: 'Я опоздал на последний поезд.' },
  { start: 5, end: 10, text: 'Водитель автобуса решил мне помочь.' },
  { start: 10, end: 15, text: 'В итоге я добрался домой вовремя.' },
  { start: 15, end: 20, text: 'Так закончилась моя поездка.' }
];
const story = {
  title: 'Поездка домой', start_block_id: 1, end_block_id: 4, has_setup: true,
  has_resolution: true, starts_mid_thought: false, ends_mid_thought: false,
  end_may_continue: false, confidence: 0.95, complete: true
};

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'shotshorts-generator-'));
  const profile = path.join(temp, 'профиль #1');
  const source = path.join(temp, 'Длинная запись #1.mp4');
  const silent = path.join(temp, 'Без звука.mp4');
  const output = path.join(temp, 'Готовые ролики');
  let stallUpload = false;
  const calls = [];
  const provider = http.createServer(async (req, res) => {
    try {
      const body = [];
      for await (const chunk of req) body.push(chunk);
      calls.push(req.url);
      if (req.url === '/v1/audio/transcriptions') {
        if (stallUpload) {
          res.on('close', () => provider.emit('fixture-disconnect'));
          provider.emit('fixture-upload');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ duration: 20, segments: transcript }));
      } else if (req.url === '/v1/chat/completions') {
        const { messages } = JSON.parse(Buffer.concat(body));
        const prompt = messages[0].content;
        const data = prompt.includes('choosing the most captivating scenes')
          ? { scenes: [{ ...story, hook: 'Успеет ли он домой?', intensity: 0.95 }] }
          : { stories: [story], story };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }] }));
      } else {
        res.writeHead(404);
        res.end();
      }
    } catch {
      res.destroy();
    }
  });
  let electron;
  try {
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x240:r=30:d=20',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20', '-c:v', 'libx264', '-c:a', 'aac', source]);
    run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x240:r=30:d=15', '-vf',
      "drawbox=color=yellow:width=iw:height=ih:t=fill:enable='lt(mod(t,4),2)'", '-c:v', 'libx264', silent]);
    const bootstrap = path.join(temp, 'main.cjs');
    await fs.writeFile(bootstrap, `
      const { app, dialog } = require('electron');
      app.setPath('userData', ${JSON.stringify(profile)});
      global.fixtureSource = ${JSON.stringify(source)};
      dialog.showOpenDialog = (_window, { properties }) => Promise.resolve({ canceled: false, filePaths: [
        properties.includes('openFile') ? global.fixtureSource :
        properties.includes('createDirectory') ? ${JSON.stringify(output)} : ${JSON.stringify(temp)}
      ] });
      require(${JSON.stringify(path.join(appDir, 'main.js'))});
    `);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    electron = await _electron.launch({ args: [bootstrap], env });
    const page = await electron.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => !!window.api);

    const models = {
      customProviders: [{ id: 'local', name: 'Local test', baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'fixture' }],
      customModels: [{ id: 'model', providerId: 'local', name: 'Test', modelId: 'test-model' }],
      transcriptionChain: ['custom:model'], analysisChain: ['custom:model']
    };
    const save = settings => page.evaluate(config => window.api.saveSettings(config), settings);
    await save({
      ...models, appLanguage: 'en', generationMode: 'stories', subtitlesEnabled: true, subtitleFontFamily: 'Arial',
      cinemaMinSec: 5, cinemaTargetSec: 15, cinemaReviewEnabled: true, storiesHardMinSec: 15, storiesTargetMinSec: 15
    });
    await page.reload();

    const selectFiles = async (needsBackground) => {
      await page.locator('#pick-source').click();
      if (needsBackground) await page.locator('#pick-background').click();
      await page.locator('#pick-output').click();
      await page.locator('#btn-generate').click();
    };
    const checkedVideos = new Set();
    const verifyResult = async (runNumber, expectedDuration) => {
      await page.waitForFunction(() => /done|error/.test(document.querySelector('#status-dot').className), null, { timeout: 90000 });
      const message = await page.locator('#progress-message').textContent();
      assert.match(message, /Rendered clips: 1/);
      await page.waitForFunction(async count => (await window.api.getStats()).totalVideos === count, runNumber);
      const videos = (await fs.readdir(output)).filter(file => file.endsWith('.mp4'));
      assert.equal(videos.length, runNumber);
      const newVideos = videos.filter(file => !checkedVideos.has(file));
      assert.equal(newVideos.length, 1);
      const [file] = newVideos;
      checkedVideos.add(file);
      const result = JSON.parse(run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path.join(output, file)]));
      const duration = Number(result.format.duration);
      assert.ok(expectedDuration ? Math.abs(duration - expectedDuration) < 0.1 : duration >= 15, file + ' duration ' + duration);
      assert.ok(result.streams.some(stream => stream.width === 1080 && stream.height === 1920));
      assert.ok(result.streams.some(stream => stream.codec_type === 'audio'));
    };
    const confirmReview = async () => {
      await page.waitForFunction(() => !document.querySelector('#btn-review-render').disabled
        || document.querySelector('#status-dot').classList.contains('error'), null, { timeout: 90000 });
      assert.ok(await page.locator('#btn-review-render').isEnabled(), await page.locator('#progress-message').textContent());
      const bounds = await page.locator('.cinema-review-boundary input').evaluateAll(inputs => inputs.map(input => input.valueAsNumber));
      assert.equal(bounds.length, 2);
      await page.locator('#btn-review-render').click();
      return bounds[1] - bounds[0];
    };
    await selectFiles(true);
    await verifyResult(1);

    await page.locator('[data-tab="settings"]').click();
    await page.locator('[data-settings-target="generation"]').click();
    await page.locator('#mode-cinema').click();
    await page.locator('[data-tab="generator"]').click();
    await selectFiles(false);
    await verifyResult(2, await confirmReview());
    assert.equal(calls.filter(url => url === '/v1/audio/transcriptions').length, 2);
    assert.ok(calls.filter(url => url === '/v1/chat/completions').length >= 2);
    const modelCalls = calls.length;
    await save({ customProviders: [], customModels: [], transcriptionChain: [], analysisChain: [] });
    await electron.evaluate((_electron, file) => { global.fixtureSource = file; }, silent);
    await page.reload();
    await selectFiles(false);
    await verifyResult(3, await confirmReview());
    assert.equal(calls.length, modelCalls);
    assert.deepEqual(errors, []);

    await save(models);
    await electron.evaluate((_electron, file) => { global.fixtureSource = file; }, source);
    await page.reload();
    stallUpload = true;
    const upload = once(provider, 'fixture-upload', { signal: AbortSignal.timeout(30000) });
    await selectFiles(false);
    await upload;
    const disconnected = once(provider, 'fixture-disconnect', { signal: AbortSignal.timeout(30000) });
    await electron.close();
    electron = null;
    await disconnected;
    const leftovers = await fs.readdir(path.join(profile, 'processing-temp')).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    assert.deepEqual(leftovers, []);
    console.log('PASS: Stories, Cinema with and without audio, scene review, vertical MP4, statistics, and close during transcription.');
  } finally {
    try {
      if (electron) await electron.close();
    } finally {
      provider.closeAllConnections();
      provider.close();
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
