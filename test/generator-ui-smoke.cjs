// Isolated Electron settings and mocked processing. Run with node test/generator-ui-smoke.cjs.
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'shotshorts-generator-ui-'));
  let electron;
  try {
    const bootstrap = path.join(temp, 'main.cjs');
    await fs.writeFile(bootstrap, `
      const { app, ipcMain } = require('electron');
      app.setPath('userData', ${JSON.stringify(path.join(temp, 'profile'))});
      require(${JSON.stringify(path.resolve(__dirname, '../app/main.js'))});
      app.whenReady().then(() => {
        ipcMain.removeHandler('dialog:openFile');
        ipcMain.handle('dialog:openFile', () => 'new-cinema.mp4');
        ipcMain.removeHandler('process:start');
        ipcMain.removeAllListeners('cinema:reviewDecision');
        let run = 0;
        ipcMain.handle('process:start', (event) => new Promise(resolve => {
          if (run++) {
            resolve({ success: false, error: 'Second clip failed', outputFiles: ['cinema-out/first.mp4'] });
            return;
          }
          global.requestReview = () => event.sender.send('process:progress', {
            step: 'Review Scenes', percent: 48, message: 'Select scenes',
            reviewScenes: [{ index: 0, title: 'Preview', start: 5, end: 27, durationSec: 22 }]
          });
          ipcMain.once('cinema:reviewDecision', (_event, decision) => {
            global.reviewReply = decision;
            resolve({ success: true, outputFiles: [] });
          });
        }));
      });
    `);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    electron = await _electron.launch({ args: [bootstrap], env });
    const page = await electron.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const profiles = {
      customProviders: [{ id: 'local', name: 'Local', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'fixture' }],
      customModels: [{ id: 'model', providerId: 'local', name: 'Test', modelId: 'test' }],
      transcriptionChain: ['custom:model'],
      analysisChain: ['custom:model']
    };
    await page.evaluate(async config => {
      await window.api.saveSettings({
        ...config,
        generationMode: 'stories',
        activePresetId: 'stories',
        activePresetIdStories: 'stories',
        activePresetIdCinema: 'cinema',
        storiesTargetMinSec: 120,
        presets: [
          { id: 'stories', name: 'Story preset', settings: { ...config, generationMode: 'stories', storiesTargetMinSec: 120 },
            paths: { sourcePath: 'stories.mp4', bgFolderPath: 'background', outputFolderPath: 'story-out' } },
          { id: 'cinema', name: 'Cinema preset', settings: { ...config, generationMode: 'cinema', cinemaTargetSec: 63, cinemaMaxSecEnabled: false },
            paths: { sourcePath: 'cinema.mp4', outputFolderPath: 'cinema-out' } }
        ]
      });
    }, profiles);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#source-label').textContent === 'stories.mp4');
    await page.setViewportSize({ width: 800, height: 600 });
    await page.locator('[data-tab="settings"]').click();
    await page.locator('[data-settings-target="generation"]').click();
    await page.locator('#mode-cinema').click();
    assert.equal(await page.locator('#cinema-target-sec').inputValue(), '63');
    assert.equal(await page.locator('#source-label').textContent(), 'cinema.mp4');
    assert.equal(await page.locator('#output-label').textContent(), 'cinema-out');
    await page.locator('#mode-stories').click();
    assert.equal(await page.locator('#stories-target-min-sec').inputValue(), '120');
    assert.equal(await page.locator('#source-label').textContent(), 'stories.mp4');
    await page.locator('#mode-cinema').click();
    await page.waitForFunction(async () => (await window.api.getSettings()).generationMode === 'cinema');
    const saved = await page.evaluate(() => window.api.getSettings());
    assert.equal(saved.presets.find(preset => preset.id === 'stories').paths.sourcePath, 'stories.mp4');
    assert.equal(saved.presets.find(preset => preset.id === 'cinema').settings.cinemaTargetSec, 63);

    await page.locator('[data-settings-target="interface"]').click();
    const theme = page.locator('#app-theme-sharp-trigger');
    await theme.press('f');
    await theme.press('Enter');
    assert.equal(await page.locator('#app-theme').inputValue(), 'forest');

    await page.locator('[data-tab="generator"]').click();
    await page.locator('#pick-source').press('Enter');
    await page.waitForFunction(() => document.querySelector('#source-label').textContent === 'new-cinema.mp4');
    await page.locator('#btn-generate').click();
    await page.locator('[data-tab="settings"]').click();
    await page.locator('[data-settings-target="generation"]').click();
    assert.ok(await page.locator('#cinema-min-sec').isDisabled());
    assert.ok(await page.locator('#cinema-review-enabled').isDisabled());
    await electron.evaluate(() => global.requestReview());
    await page.locator('#cinema-review-section').waitFor();
    const start = page.locator('.cinema-review-boundary input').first();
    await start.fill('');
    await page.locator('#btn-review-render').click();
    await page.locator('#btn-generate').waitFor();
    const reply = await electron.evaluate(() => global.reviewReply);
    assert.deepEqual(reply, { accept: true, scenes: [{ index: 0, include: true, start: undefined, end: 27 }] });
    await page.locator('[data-tab="settings"]').click();
    assert.ok(await page.locator('#cinema-min-sec').isEnabled());
    assert.ok(await page.locator('#cinema-max-sec').isDisabled());
    await page.locator('[data-tab="generator"]').click();
    await page.locator('#btn-generate').click();
    await page.waitForFunction(async () => (await window.api.getStats()).totalVideos === 1);
    assert.match(await page.locator('#progress-message').textContent(), /Second clip failed\s+Rendered clips: 1/);
    assert.equal(await page.locator('#tt-generated option').last().textContent(), 'first.mp4');
    assert.deepEqual(errors, []);
    console.log('PASS: mode presets, keyboard dropdown and file picker, scene review, and partial renders at 800×600');
  } finally {
    if (electron) await electron.close();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
