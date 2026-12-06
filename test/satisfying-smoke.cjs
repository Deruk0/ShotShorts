// Isolated Electron and real FFmpeg. Run from the repository with node test/satisfying-smoke.cjs.
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const appDir = path.resolve(__dirname, '../app');
const ffmpeg = path.join(appDir, 'resources', 'ffmpeg.exe');
const ffprobe = path.join(appDir, 'resources', 'ffprobe.exe');

function run(binary, args) {
  const result = spawnSync(binary, args, { timeout: 60000 });
  assert.equal(result.status, 0, result.stderr?.toString() || String(result.error));
  return result.stdout;
}

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'shotshorts-satisfying-test-'));
  let electron;
  try {
    const source = path.join(temp, 'source.mp4');
    run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x240:r=30:d=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-c:a', 'aac', source]);
    const bootstrap = path.join(temp, 'main.cjs');
    await fs.writeFile(bootstrap, `
      const { app } = require('electron');
      app.setPath('userData', ${JSON.stringify(path.join(temp, 'profile'))});
      const appDir = ${JSON.stringify(appDir)};
      const path = require('node:path');
      const { MediaProcessor } = require(path.join(appDir, 'services/media-processor'));
      const { createSatisfyingRender } = require(path.join(appDir, 'services/satisfying-render'));
      const { normalizeSettings, splitRects, effectFrames, FPS } = require(path.join(appDir, 'renderer/satisfying-engine'));
      global.runSatisfyingSmoke = async ({ mode, placement, root, source }) => {
        const media = new MediaProcessor();
        const config = normalizeSettings({
          library: [
            mode === 'cinema'
              ? { id: 'a', type: 'rings', count: 3, gap: 130, speed: 3.5, launchAngle: 225,
                  reverseOnBreak: true, ballGrowth: 6, ringThickness: 4.4, ringSpacing: 1.82, palette: 0 }
              : { id: 'a', ...(placement === 'split'
                ? { type: 'multipliers', count: 1, speed: 2, palette: 0, levels: 5,
                    levelMultipliers: [4, 2, 8, 3, 5], seed: 2, bounceSpread: 12, ballGrowth: 15 }
                : { type: 'chords', seconds: 1, palette: 0 }) },
            { id: 'b', type: 'chords', seconds: 1, palette: 2 }
          ],
          chains: [
            { id: 'unused', name: 'Unused', order: ['b'] },
            { id: 'export', name: 'Export', order: ['a', 'b'] }
          ],
          activeChainId: 'export', batch: placement === 'overlay' ? 'restart' : 'next',
          [mode]: { enabled: true, mode: placement, ...splitRects(720),
            overlay: { x: 320, y: 960, width: 440, height: 380 } }
        });
        const firstEffectEnd = effectFrames(config.library[0]) / FPS;
        const clipEnd = firstEffectEnd + 1.45;
        const render = createSatisfyingRender(config, mode, cmd => media._runCommand(cmd));
        try {
          const out = [];
          for (const [index, duration] of [[1, clipEnd], [2, 0.55]]) {
            const layer = await render.prepare(duration);
            const chunk = { index, start: 0, end: duration, title: mode + '-' + placement + '-' + index };
            const bg = { all: [source], unused: [source], durations: {} };
            out.push(mode === 'cinema'
              ? await media.assembleCinemaClip(chunk, source, root, { satisfying: layer, fillMode: 'blur' })
              : await media.assembleVideo(chunk, source, bg, root, undefined, null, {}, null, layer));
            render.commit(layer);
          }
          return { out, firstEffectEnd, clipEnd };
        } finally {
          await render.close();
        }
      };
      global.cancelSatisfyingSmoke = async () => {
        const controller = new AbortController();
        const media = new MediaProcessor();
        const config = normalizeSettings({
          library: [{ id: 'mosaic', type: 'mosaic' }], order: ['mosaic'], cinema: { enabled: true }
        });
        const render = createSatisfyingRender(config, 'cinema', cmd => media._runCommand(cmd), controller.signal);
        try {
          await render.prepare(6, () => controller.abort());
          return 'not_cancelled';
        } catch (error) {
          return error.name;
        } finally {
          await render.close();
        }
      };
      require(path.join(appDir, 'main'));
    `);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    electron = await _electron.launch({ args: [bootstrap], env });
    const page = await electron.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => window.SatisfyingPanel);
    await page.evaluate(async bannerPath => window.api.saveSettings({ appLanguage: 'ru', bannerPath }), source);
    await page.reload();
    const settingsPage = name => page.locator('[data-settings-target="' + name + '"]');
    await page.waitForFunction(() => document.querySelector('[data-settings-target="satisfying"]').textContent === 'Залипалки');
    await page.locator('[data-tab="settings"]').click();
    for (const [name, field] of [['interface', '#txt-theme-label'], ['providers', '#title-providers'], ['proxy', '#proxy-toggle'],
      ['generation', '#mode-stories'], ['subtitles', '#txt-sub-style'], ['stats', '#stat-total']]) {
      await settingsPage(name).click();
      assert.equal(await settingsPage(name).getAttribute('aria-current'), 'page');
      assert.ok(await page.locator(field).isVisible(), name + ' shows ' + field);
      assert.equal(await page.locator('[data-settings-page]:visible').count(), 1);
    }
    await settingsPage('satisfying').click();

    await page.locator('#satisfying-go-layout').click();
    const guide = page.locator('#satisfying-frame-guide');
    const size = page.locator('#satisfying-frame-size');
    assert.ok(await guide.isVisible());
    assert.match(await size.textContent(), /Залипалка · 540 × 480/);
    assert.equal(await page.locator('#satisfying-enabled').isChecked(), false);
    await page.waitForFunction(() => document.querySelector('#subtitle-preview-stage').clientHeight > 200);
    await page.setViewportSize({ width: 800, height: 600 });
    const previewCard = await page.locator('.subtitle-preview-card').boundingBox();
    const pageBounds = await page.locator('#settings-pages').boundingBox();
    assert.ok(previewCard.y + previewCard.height < pageBounds.y + pageBounds.height);
    await page.setViewportSize({ width: 900, height: 700 });
    if (process.env.SHOTSHORTS_LAYOUT_SCREENSHOT) {
      await page.screenshot({ path: process.env.SHOTSHORTS_LAYOUT_SCREENSHOT });
    }

    const dragBy = async (target, dx, dy) => {
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 4 });
      await page.mouse.up();
    };
    const corner = guide.locator('.banner-handle[data-axis="se"]');
    assert.equal(await corner.evaluate(handle => getComputedStyle(handle).opacity), '1');
    await dragBy(corner, -34, -26);
    assert.doesNotMatch(await size.textContent(), /540 × 480/);
    await dragBy(page.locator('#satisfying-move-handle'), 18, -35);
    await page.waitForFunction(async () => {
      const { stories, chains } = (await window.api.getSettings()).satisfying;
      return !stories.enabled && !chains[0].order.length && stories.overlay.width < 540 && stories.overlay.y < 1200;
    });

    await page.locator('#satisfying-enabled').check();
    await page.waitForFunction(() => {
      const canvas = document.querySelector('#satisfying-frame-canvas');
      return canvas.getContext('2d').getImageData(0, 0, 1, 1).data[1] > 0;
    });
    assert.equal(await page.evaluate(() => window.SatisfyingPanel.active()), false);
    await page.locator('#satisfying-enabled').uncheck();
    await page.locator('#satisfying-reset-frame').click();
    await settingsPage('satisfying').click();

    const seek = page.locator('#satisfying-editor-seek');
    const editorCanvas = page.locator('#satisfying-editor-canvas');
    const waitForPaint = () => page.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    await page.locator('#satisfying-play').click();
    await seek.press('Home');
    await waitForPaint();
    const firstFrame = await editorCanvas.evaluate(canvas => canvas.toDataURL());
    await seek.press('End');
    await waitForPaint();
    assert.equal(await seek.inputValue(), await seek.getAttribute('max'));
    const [elapsed, duration] = (await page.locator('#satisfying-duration').textContent()).split(' / ');
    assert.equal(elapsed, duration);
    assert.notEqual(await editorCanvas.evaluate(canvas => canvas.toDataURL()), firstFrame);
    await page.locator('#satisfying-replay').click();
    await waitForPaint();
    assert.equal(await seek.inputValue(), '0');
    assert.equal(await editorCanvas.evaluate(canvas => canvas.toDataURL()), firstFrame);

    await page.locator('#satisfying-play').click();
    const seekBox = await seek.boundingBox();
    const seekY = seekBox.y + seekBox.height / 2;
    await page.mouse.move(seekBox.x + seekBox.width / 4, seekY);
    await page.mouse.down();
    await page.mouse.move(seekBox.x + seekBox.width / 2, seekY);
    const heldFrame = Number(await seek.inputValue());
    assert.ok(heldFrame > 0);
    await waitForPaint();
    assert.equal(Number(await seek.inputValue()), heldFrame);
    await page.mouse.up();
    await page.waitForFunction(frame => document.querySelector('#satisfying-editor-seek').valueAsNumber > frame, heldFrame);
    console.log('PASS: seeking the animation preview renders the requested frame and resumes after dragging');

    const drawingCount = await page.evaluate(() => {
      const engine = window.SatisfyingEngine;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 120;
      const ctx = canvas.getContext('2d');
      return Object.keys(engine.presets).filter(type => !engine.presets[type].hidden).filter(type => {
        const effect = engine.normalizeEffect({ type });
        engine.draw(ctx, effect, 0);
        const first = canvas.toDataURL();
        engine.draw(ctx, effect, 19);
        return canvas.toDataURL() !== first;
      }).length;
    });
    assert.equal(drawingCount, 7);
    assert.equal(await page.locator('#satisfying-type option[value="spikes"]').count(), 0);
    assert.equal(await page.locator('#satisfying-type option[value="counter"]').count(), 0);
    const effectType = page.locator('#satisfying-type');
    await effectType.selectOption('chords', { force: true });
    await page.locator('#satisfying-seconds').fill('180');
    assert.equal(await seek.getAttribute('max'), '5400');
    await effectType.selectOption('fans', { force: true });
    const acceleration = page.locator('#satisfying-acceleration');
    await acceleration.fill('8');
    assert.equal(await page.locator('#satisfying-acceleration-range').inputValue(), '8');
    await effectType.selectOption('mosaic', { force: true });
    assert.equal(await page.locator('#satisfying-mosaicCollision option').count(), 2);
    await effectType.selectOption('multipliers', { force: true });
    assert.ok(await page.locator('#satisfying-waveLimit').isVisible());
    assert.ok(await page.locator('#satisfying-launchSpread').isVisible());
    await page.locator('#satisfying-name').fill('Свои уровни');
    await page.locator('#satisfying-bounceSpread').fill('12');
    assert.equal(await page.locator('#satisfying-bounceSpread-range').inputValue(), '12');
    await page.locator('#satisfying-ballGrowth').fill('15');
    assert.equal(await page.locator('#satisfying-ballGrowth-range').inputValue(), '15');
    await page.locator('#satisfying-levels').fill('8');
    const levelFields = page.locator('#satisfying-level-values input:visible');
    assert.equal(await levelFields.count(), 8);
    await levelFields.nth(7).fill('150');
    await page.locator('#satisfying-showTriangle').uncheck();
    await page.locator('#satisfying-add').click();
    await page.waitForFunction(async () => (await window.api.getSettings()).satisfying.library.some(effect =>
      effect.name === 'Свои уровни' && effect.bounceSpread === 12 && effect.levels === 8
      && effect.ballGrowth === 15 && effect.levelMultipliers[7] === 150 && !effect.showTriangle));
    await effectType.selectOption('rings', { force: true });
    await page.locator('#satisfying-showCounter').check();
    await page.locator('#satisfying-reverseOnBreak').check();
    await page.locator('#satisfying-ballGrowth').fill('6');
    assert.equal(await page.locator('#satisfying-ballGrowth-range').inputValue(), '6');
    await page.locator('#satisfying-ringThickness').fill('4.4');
    assert.equal(await page.locator('#satisfying-ringThickness-range').inputValue(), '4.4');
    await page.locator('#satisfying-ringSpacing').fill('1.81');
    await page.locator('#satisfying-ringSpacing-range').press('ArrowRight');
    assert.equal(await page.locator('#satisfying-ringSpacing').inputValue(), '1.82');
    await page.locator('#satisfying-launchAngle').fill('240');
    assert.equal(await page.locator('#satisfying-launchAngle-range').inputValue(), '240');
    await page.locator('#satisfying-appearance-tab').click();
    await page.locator('#satisfying-gradient').uncheck();
    assert.ok(await page.locator('#satisfying-endColor').isDisabled());
    await page.locator('#satisfying-startColor').fill('#fe4691');
    await page.locator('#satisfying-ballColor').fill('#912af0');
    await page.locator('#satisfying-motion-tab').click();
    const countField = page.locator('#satisfying-count');
    const countSlider = page.locator('#satisfying-count-range');
    await countField.fill('12');
    assert.equal(await countSlider.inputValue(), '12');
    await countSlider.press('ArrowRight');
    assert.equal(await countField.inputValue(), '13');
    await countField.fill('999');
    assert.equal(await countSlider.inputValue(), '160');
    await countField.press('Enter');
    assert.equal(await countField.inputValue(), '160');
    await countField.fill('8');
    const valueColumns = await page.locator('.satisfying-value:visible input[type="range"]').evaluateAll(sliders =>
      sliders.map(input => input.getBoundingClientRect().left));
    assert.ok(valueColumns.length >= 4);
    assert.equal(new Set(valueColumns).size, 1);
    await page.setViewportSize({ width: 800, height: 600 });
    assert.ok(await page.locator('#tab-satisfying').evaluate(tab => tab.scrollWidth <= tab.clientWidth + 1));
    await page.setViewportSize({ width: 900, height: 700 });
    await page.locator('#satisfying-name').fill('Мятные кольца');
    await page.locator('#satisfying-add').click();
    await page.waitForFunction(async () => {
      const { library } = (await window.api.getSettings()).satisfying;
      return library.some(effect => effect.showCounter && effect.reverseOnBreak && effect.ballGrowth === 6
        && effect.ringThickness === 4.4 && effect.ringSpacing === 1.82
        && !effect.gradient && effect.startColor === '#fe4691' && effect.ballColor === '#912af0');
    });
    await page.locator('#satisfying-name').fill('Быстрые кольца');
    await page.locator('#satisfying-add').click();
    const addToChain = page.locator('#satisfying-library .satisfying-row').filter({ hasText: 'кольца' })
      .locator('button[aria-label="Добавить в цепочку"]');
    await addToChain.nth(0).click();
    await addToChain.nth(1).click();
    await page.locator('#satisfying-chain button[aria-label="Поднять"]').nth(1).click();
    assert.match(await page.locator('#satisfying-chain li').first().textContent(), /Быстрые кольца/);
    const chainSelect = page.locator('#satisfying-chain-select');
    const primaryChainId = await chainSelect.inputValue();
    const primaryDuration = await page.locator('#satisfying-chain-duration').textContent();
    const ringDuration = await page.locator('#satisfying-library .satisfying-row')
      .filter({ hasText: 'Быстрые кольца' }).locator('.satisfying-row-duration').textContent();
    assert.match(ringDuration, /^\d+:\d{2}/);
    await page.locator('#satisfying-chain-new').click();
    assert.equal(await page.locator('#satisfying-chain-duration').textContent(), '0:00');
    await page.locator('#satisfying-chain-name').fill('Короткая');
    await page.locator('#satisfying-chain-name').press('Enter');
    const shortChainId = await chainSelect.inputValue();
    await addToChain.nth(1).click();
    assert.equal(await page.locator('#satisfying-chain-duration').textContent(), ringDuration);
    await chainSelect.selectOption(primaryChainId, { force: true });
    assert.equal(await page.locator('#satisfying-chain-duration').textContent(), primaryDuration);
    assert.equal(await page.locator('#satisfying-chain li').count(), 2);
    if (process.env.SHOTSHORTS_SATISFYING_SCREENSHOT) {
      await page.locator('#settings-pages').evaluate(pane => { pane.scrollTop = 0; });
      await page.screenshot({ path: process.env.SHOTSHORTS_SATISFYING_SCREENSHOT });
    }

    await page.evaluate(({ source, root }) => {
      sourcePath = source;
      bgFolderPath = root;
    }, { source, root: temp });
    await page.locator('#satisfying-go-layout').click();
    await page.locator('#satisfying-enabled').check();
    await page.locator('#satisfying-frame-preview').waitFor();
    await page.waitForFunction(() => document.querySelector('#satisfying-preview-media').readyState >= 2);
    const previewVideo = page.locator('#satisfying-preview-media');
    const previewSeek = page.locator('#satisfying-preview-seek');
    await previewSeek.scrollIntoViewIfNeeded();
    const previewSeekBox = await previewSeek.boundingBox();
    await page.mouse.move(previewSeekBox.x + previewSeekBox.width / 4, previewSeekBox.y + previewSeekBox.height / 2);
    await page.mouse.down();
    const heldPreviewFrame = Number(await previewSeek.inputValue());
    await waitForPaint();
    assert.equal(Number(await previewSeek.inputValue()), heldPreviewFrame);
    assert.equal(await previewVideo.evaluate(video => video.paused), true);
    await page.mouse.up();
    await page.waitForFunction(frame => document.querySelector('#satisfying-preview-seek').valueAsNumber > frame, heldPreviewFrame);
    await settingsPage('interface').click();
    assert.equal(await previewVideo.evaluate(video => video.paused), true);
    await settingsPage('scene').click();
    await page.waitForFunction(() => !document.querySelector('#satisfying-preview-media').paused);
    await page.locator('#satisfying-placement').evaluate(select => {
      select.value = 'split';
      select.dispatchEvent(new Event('change'));
    });
    const divider = page.locator('#satisfying-divider');
    await dragBy(divider, 0, -35);
    await page.waitForFunction(async () => {
      const { stories } = (await window.api.getSettings()).satisfying;
      return stories.mode === 'split' && stories.base.height < 960
        && stories.effect.y === stories.base.height && stories.effect.height + stories.base.height === 1920;
    });
    const boundary = Number(await divider.getAttribute('aria-valuenow'));
    await divider.press('ArrowDown');
    assert.equal(Number(await divider.getAttribute('aria-valuenow')), boundary + 20);
    await settingsPage('subtitles').click();
    await page.locator('#subtitles-toggle-settings').check();
    await page.locator('[data-open-tool="subtitles"]').click();
    assert.ok(await page.locator('#subtitles-toggle').isChecked());
    assert.equal(await page.evaluate(() => Boolean(subtitlePreviewInterval)), true);
    await page.locator('[data-tab="generator"]').click();
    assert.equal(await page.evaluate(() => Boolean(subtitlePreviewInterval)), false);
    await page.locator('[data-tab="settings"]').click();
    await dragBy(page.locator('#subtitle-preview-text'), 20, -35);
    await page.waitForFunction(async () => {
      const settings = await window.api.getSettings();
      return settings.subtitleCustomPos && settings.subtitleX > 540 && settings.subtitleY < 1850;
    });
    assert.equal(await divider.isVisible(), false);
    await page.locator('[data-scene-tool="banner"]').click();
    await page.locator('#banner-toggle').check();
    const banner = page.locator('#banner-preview-item');
    await banner.waitFor();
    const bannerLeft = await banner.evaluate(item => parseInt(item.style.left, 10));
    await dragBy(banner, 20, -15);
    await page.waitForFunction(async initial => (await window.api.getSettings()).bannerX !== initial, bannerLeft);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#satisfying-enabled').checked);
    await page.locator('[data-tab="settings"]').click();
    await settingsPage('scene').click();
    assert.equal(Number(await divider.getAttribute('aria-valuenow')), boundary + 20);
    await settingsPage('satisfying').click();
    assert.equal(await page.locator('#satisfying-chain li').count(), 2);
    assert.equal(await chainSelect.inputValue(), primaryChainId);
    await chainSelect.selectOption(shortChainId, { force: true });
    assert.equal(await page.locator('#satisfying-chain-name').inputValue(), 'Короткая');
    assert.equal(await page.locator('#satisfying-chain-duration').textContent(), ringDuration);
    assert.deepEqual(errors, []);
    console.log('PASS: settings pages, scene navigation, dragging overlays and split boundary, settings after reload');

    function pixel(file, t, x, y) {
      return [...run(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
        '-vf', `crop=2:2:${x}:${y},format=rgb24`, '-f', 'rawvideo', '-']).subarray(0, 3)];
    }
    for (const [mode, placement] of [['cinema', 'split'], ['stories', 'split'], ['stories', 'overlay'], ['cinema', 'overlay']]) {
      const { out: [first, second], firstEffectEnd, clipEnd } = await electron.evaluate((_electron, args) => global.runSatisfyingSmoke(args),
        { mode, placement, root: temp, source });
      const format = JSON.parse(run(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', first]));
      assert.equal(format.streams[0].width, 1080);
      assert.equal(format.streams[0].height, 1920);
      assert.equal(format.streams[1].codec_type, 'audio');
      assert.ok(Math.abs(Number(format.streams[0].duration) - clipEnd) < 0.06);
      const [x, y] = placement === 'split' ? [10, 738] : [325, 965];
      const before = pixel(first, 0.15, x, y);
      const middle = pixel(first, firstEffectEnd + 0.15, x, y);
      assert.notDeepEqual(before, middle);
      assert.deepEqual(pixel(first, firstEffectEnd + 1.15, x, y), before);
      assert.deepEqual(pixel(second, 0.15, x, y), placement === 'overlay' ? before : middle);
      const above = pixel(first, 0.15, 540, 716);
      const below = pixel(first, 0.15, 10, 728);
      assert.ok(above[2] > 170);
      assert.ok(placement === 'overlay' ? below[2] > 170 : below[2] < 170);
      console.log('PASS:', mode, placement, '1080×1920, animation cut/repeat, batch start and audio');
    }
    assert.equal(await electron.evaluate(() => global.cancelSatisfyingSmoke()), 'AbortError');
    console.log('PASS: cancelling animation encoding interrupts FFmpeg');
  } finally {
    if (electron) await electron.close();
    if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith('shotshorts-satisfying-test-')) {
      await fs.rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
