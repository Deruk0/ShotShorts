(function () {
  'use strict';
  const engine = window.SatisfyingEngine;
  const el = id => document.getElementById('satisfying-' + id);
  const text = (en, ru) => uiLang === 'ru' ? ru : en;
  const studio = document.getElementById('tab-satisfying');
  const sceneTab = document.getElementById('tab-scene');
  const settingsTab = document.getElementById('tab-settings');
  const stage = $('#subtitle-preview-stage');
  const divider = el('divider');
  const editorCanvas = el('editor-canvas');
  const frameCanvas = el('frame-canvas');
  const editorContext = editorCanvas.getContext('2d', { alpha: false });
  const frameContext = frameCanvas.getContext('2d', { alpha: false });
  const video = el('preview-media');
  const backdrop = document.createElement('canvas');
  backdrop.width = 360;
  backdrop.height = 320;
  backdrop.className = 'satisfying-blurred-base';
  const blurContext = backdrop.getContext('2d');
  video.before(backdrop);
  const numericInputs = ['count', 'speed', 'gap', 'seconds', 'launchAngle', 'acceleration', 'bounceSpread', 'ballGrowth',
    'ringRotation', 'ringThickness', 'ringSpacing', 'waveLimit', 'launchSpread', 'levels', 'trailLength'];
  const colorInputs = ['startColor', 'endColor', 'ballColor', 'backgroundColor'];
  const checkboxInputs = ['gradient', 'showCounter', 'reverseOnBreak', 'showTriangle'];
  const inputs = ['type', 'name', 'palette', 'mosaicCollision', ...numericInputs, ...colorInputs, ...checkboxInputs];
  const levelInputs = Array.from({ length: engine.MAX_MULTIPLIER_LEVELS }, () => {
    const row = document.createElement('label');
    row.className = 'satisfying-level-value';
    const caption = document.createElement('span');
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '1';
    input.max = String(engine.MAX_LEVEL_MULTIPLIER);
    input.step = '1';
    input.inputMode = 'numeric';
    row.append(caption, input);
    el('level-values').append(row);
    return { row, caption, input };
  });
  const staticLabels = [...document.querySelectorAll('[data-sat-ru]')]
    .map(node => ({ node, en: node.textContent, ru: node.dataset.satRu }));
  let editedId = null;
  let draft = engine.normalizeEffect();
  let previewDraft = draft;
  let previewDraftFrames = 1;
  let draftPreviewTimer = null;
  let timeline = engine.createChainTimeline([]);
  let editorFrame = 0;
  let editorSeekPointer = null;
  let previewSeekPointer = null;
  let previewFrame = 0;
  let editorPlaying = true;
  let previewPlaying = true;
  let lastTime = 0;
  let lastEditorFrame = -1;
  let lastPreviewFrame = -1;
  let requestId = 0;
  let backdropRequest = null;
  let draggedIndex = null;
  let mediaKey = '';
  let mediaRequest = 0;
  let previewMode = null;

  function state() {
    settings.satisfying ??= engine.normalizeSettings();
    return settings.satisfying;
  }

  const layout = () => state()[currentGenerationMode()];
  const selectedChain = () => engine.activeChain(state());
  const active = () => layout().enabled && selectedChain().order.length > 0;
  const settingsVisible = () => !document.hidden && settingsTab.style.display !== 'none';
  const sceneVisible = () => settingsVisible() && !sceneTab.hidden;
  const editingLayout = () => sceneVisible() && sceneTab.dataset.tool === 'loops';
  const layoutVisible = () => sceneVisible() && layout().enabled;
  const editorVisible = () => settingsVisible() && !studio.hidden;
  const mediaVisible = () => sceneVisible() && !isCinemaBgActive() && !video.error && Boolean(video.getAttribute('src'));
  const previewVisible = () => layoutVisible() || mediaVisible();
  const displayName = effect => effect.name || engine.presets[effect.type][uiLang === 'ru' ? 'ru' : 'en'];
  const chainName = chain => chain.name || text('Main chain', 'Основная цепочка');

  function fillOptions(select, options, value) {
    select.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
    select.value = String(value);
    window.SharpSelect?.refresh(select);
  }

  function translate() {
    for (const { node, en, ru } of staticLabels) node.textContent = text(en, ru);
    fillOptions(el('type'), Object.entries(engine.presets).filter(([, label]) => !label.hidden)
      .map(([id, label]) => [id, text(label.en, label.ru)]), draft.type);
    const names = [['Mint and cyan', 'Мята и бирюза'], ['Electric blue', 'Синий неон'],
      ['Sunset', 'Закат'], ['Lime', 'Лайм'], ['Orchid', 'Орхидея']];
    fillOptions(el('palette'), names.map(([en, ru], index) => [index, text(en, ru)]), draft.palette);
    window.SharpSelect?.refresh(el('mosaicCollision'));
    el('editor-seek').setAttribute('aria-label', text('Seek animation preview', 'Перемотка предпросмотра залипалки'));
    el('preview-seek').setAttribute('aria-label', text('Preview position', 'Позиция предпросмотра'));
    el('move-handle').title = text('Move animation', 'Переместить залипалку');
    divider.setAttribute('aria-label', text('Boundary between the clip and the satisfying loop', 'Граница между роликом и залипалкой'));
    el('ballGrowth-label').title = text('The ball grows up to twice its initial size, within the space available.', 'Шар растёт до двойного размера с учётом свободного места.');
    updatePlaybackLabels();
    updateDraftLabels();
    renderCollections();
    refresh();
  }

  function updatePlaybackLabels() {
    el('play').textContent = editorPlaying ? text('Pause', 'Пауза') : text('Play', 'Воспроизвести');
    el('preview-play').textContent = previewPlaying ? text('Pause', 'Пауза') : text('Play', 'Воспроизвести');
  }

  function updateDraftPreview(deferred) {
    clearTimeout(draftPreviewTimer);
    if (deferred) {
      // Complex multiplier simulations can take several hundred milliseconds.
      // Keep entry and dragging responsive by rendering the latest value once.
      draftPreviewTimer = setTimeout(() => updateDraftPreview(false), 150);
      return;
    }
    draftPreviewTimer = null;
    previewDraft = draft;
    previewDraftFrames = engine.effectFrames(previewDraft);
    editorFrame = Math.min(editorFrame, previewDraftFrames);
    el('editor-seek').max = String(previewDraftFrames);
    updateEditorTimeline(Math.floor(editorFrame), previewDraftFrames);
    lastEditorFrame = lastPreviewFrame = -1;
    scheduleFrame();
  }

  function updateDraftLabels(deferPreview = false) {
    const preset = engine.presets[draft.type];
    const multiplier = draft.type === 'multipliers';
    const countLabel = {
      multipliers: ['Waves', 'Волны'],
      chords: ['Trails', 'Следы'],
      fans: ['Players', 'Участники'],
      mosaic: ['Density', 'Плотность']
    }[draft.type] || ['Rings', 'Кольца'];
    el('count-label').textContent = text(...countLabel);
    el('gap-field').hidden = !preset.gap;
    el('ring-switches').hidden = !preset.gap;
    el('ringRotation-field').hidden = !preset.gap;
    el('ringThickness-field').hidden = !preset.gap;
    el('ringSpacing-field').hidden = !preset.gap || draft.count < 2;
    el('seconds-field').hidden = Boolean(preset.finite);
    el('acceleration-field').hidden = multiplier;
    el('mosaicCollision-field').hidden = draft.type !== 'mosaic';
    el('waveLimit-field').hidden = !multiplier;
    el('launchAngle-field').hidden = multiplier;
    el('angle-hint').hidden = multiplier;
    el('launchSpread-field').hidden = !multiplier;
    el('multiplier-settings').hidden = !multiplier;
    for (const [index, { row, caption }] of levelInputs.entries()) {
      row.hidden = index >= draft.levels;
      caption.textContent = text('Level ', 'Уровень ') + (index + 1) + ' · ×';
    }
    el('trailLength-field').hidden = !(preset.gap || multiplier || draft.type === 'mosaic');
    el('endColor').disabled = !draft.gradient;
    el('count').min = preset.minCount || 1;
    el('count').max = preset.maxCount || 48;
    el('update').hidden = !editedId;
    for (const key of numericInputs) {
      const number = el(key);
      const slider = el(key + '-range');
      slider.min = number.min;
      slider.max = number.max;
      slider.step = number.step;
      slider.value = String(draft[key]);
    }
    updateDraftPreview(deferPreview);
  }

  function showDraft() {
    for (const key of inputs) {
      if (checkboxInputs.includes(key)) el(key).checked = draft[key];
      else el(key).value = String(draft[key]);
    }
    for (const [index, { input }] of levelInputs.entries()) input.value = String(draft.levelMultipliers[index]);
    window.SharpSelect?.refresh(el('type'));
    window.SharpSelect?.refresh(el('palette'));
    window.SharpSelect?.refresh(el('mosaicCollision'));
    editorFrame = 0;
    updateDraftLabels();
  }

  function command(label, handle, title = label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn satisfying-command';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', handle);
    return button;
  }

  function commit({ resetPreview = false } = {}) {
    if (resetPreview) seekPreview(0);
    lastPreviewFrame = -1;
    renderCollections();
    applyGenerationModeUi();
    saveSettings();
  }

  function renderCollections() {
    const { library, chains } = state();
    const selection = selectedChain();
    const { order } = selection;
    const chain = engine.chainFor(state());
    timeline = engine.createChainTimeline(chain);
    fillOptions(el('chain-select'), chains.map(item => [item.id, chainName(item)]), selection.id);
    el('chain-name').value = chainName(selection);
    el('chain-new').disabled = chains.length >= engine.MAX_CHAINS;
    const deleteChain = el('chain-delete');
    deleteChain.disabled = chains.length <= 1;
    deleteChain.title = text('Delete chain', 'Удалить цепочку');
    deleteChain.setAttribute('aria-label', deleteChain.title);
    el('chain-duration').textContent = timeLabel(timeline.length, true);
    const libraryNodes = library.filter(effect => !engine.presets[effect.type].hidden).map(effect => {
      const row = document.createElement('div');
      row.className = 'satisfying-row';
      row.classList.toggle('is-editing', effect.id === editedId);
      const name = command(displayName(effect), () => {
        editedId = effect.id;
        draft = { ...effect };
        showDraft();
        renderCollections();
      });
      name.classList.add('satisfying-row-name');
      const duration = document.createElement('span');
      duration.className = 'satisfying-row-duration';
      duration.textContent = timeLabel(engine.effectFrames(effect), true);
      row.append(name, duration, command('+', () => {
        if (order.length < 100) {
          order.push(effect.id);
          commit({ resetPreview: true });
        }
      }, text('Add to chain', 'Добавить в цепочку')), command('×', () => {
        state().library = library.filter(item => item.id !== effect.id);
        for (const item of chains) item.order = item.order.filter(id => id !== effect.id);
        if (editedId === effect.id) {
          editedId = null;
          updateDraftLabels();
        }
        commit({ resetPreview: true });
      }, text('Delete animation', 'Удалить анимацию')));
      return row;
    });
    const rows = chain.map((effect, index) => {
      const row = document.createElement('li');
      row.className = 'satisfying-row';
      row.draggable = true;
      const name = document.createElement('span');
      name.className = 'satisfying-row-name';
      name.textContent = (index + 1) + '. ' + displayName(effect);
      const up = command('↑', () => move(index, index - 1), text('Move up', 'Поднять'));
      const down = command('↓', () => move(index, index + 1), text('Move down', 'Опустить'));
      up.disabled = index === 0;
      down.disabled = index === order.length - 1;
      row.append(name, up, down, command('×', () => {
        order.splice(index, 1);
        commit({ resetPreview: true });
      }, text('Remove from chain', 'Убрать из цепочки')));
      row.addEventListener('dragstart', event => {
        draggedIndex = index;
        event.dataTransfer.setData('text/plain', String(index + 1));
        event.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragover', event => {
        if (draggedIndex !== null) event.preventDefault();
      });
      row.addEventListener('drop', event => {
        event.preventDefault();
        if (draggedIndex !== null) move(draggedIndex, index);
        draggedIndex = null;
      });
      row.addEventListener('dragend', () => { draggedIndex = null; });
      return row;
    });
    el('library').replaceChildren(...libraryNodes);
    el('chain').replaceChildren(...rows);
    if (!libraryNodes.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = text('Save an effect to start your library.', 'Сохрани эффект, чтобы создать библиотеку.');
      el('library').append(empty);
    }
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.className = 'hint satisfying-empty';
      empty.textContent = text('Use + in the library to build a chain.', 'Нажимай + в библиотеке, чтобы собрать цепочку.');
      el('chain').append(empty);
    }
    el('add').disabled = library.length >= 100;
  }

  function move(from, to) {
    const { order } = selectedChain();
    if (from === to || to < 0 || to >= order.length) return;
    order.splice(to, 0, order.splice(from, 1)[0]);
    commit({ resetPreview: true });
  }

  function setPosition(item, rect) {
    Object.assign(item.style, {
      left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px'
    });
  }

  function updatePosition() {
    const config = layout();
    const base = el('base-preview');
    const layer = el('frame-preview');
    const guide = el('frame-guide');
    const split = config.mode === 'split';
    const showSplit = split && (layoutVisible() || editingLayout());
    const rect = engine.effectRect(config);
    const blur = currentGenerationMode() === 'cinema' && settings.cinemaFillMode === 'blur';
    const showBase = sceneVisible() && !isCinemaBgActive();
    base.style.display = showBase ? '' : 'none';
    layer.style.display = layoutVisible() || editingLayout() ? '' : 'none';
    guide.style.display = !split && editingLayout() ? '' : 'none';
    layer.classList.toggle('satisfying-outline', !config.enabled);
    layer.classList.toggle('satisfying-overlay-editable', !split && editingLayout());
    guide.classList.toggle('satisfying-outline', !config.enabled);
    frameCanvas.hidden = !config.enabled;
    $('#subtitle-preview-frame').classList.toggle('satisfying-composite', showBase);
    base.classList.toggle('satisfying-fit', blur);
    const baseRect = showSplit ? config.base : engine.FULL;
    setPosition(base, baseRect);
    const backdropScale = 360 / Math.max(baseRect.width, baseRect.height);
    const backdropWidth = Math.max(2, Math.round(baseRect.width * backdropScale));
    const backdropHeight = Math.max(2, Math.round(baseRect.height * backdropScale));
    if (backdrop.width !== backdropWidth || backdrop.height !== backdropHeight) {
      backdrop.width = backdropWidth;
      backdrop.height = backdropHeight;
      syncBackdrop(true);
    }
    setPosition(layer, rect);
    setPosition(guide, rect);
    divider.hidden = !split || !editingLayout();
    const boundary = config.base.y + config.base.height;
    const percent = Math.round(boundary / engine.FULL.height * 100);
    divider.style.top = (boundary / engine.FULL.height * 100) + '%';
    divider.setAttribute('aria-valuemin', String(engine.MIN_REGION_HEIGHT));
    divider.setAttribute('aria-valuemax', String(engine.FULL.height - engine.MIN_REGION_HEIGHT));
    divider.setAttribute('aria-valuenow', String(boundary));
    divider.setAttribute('aria-valuetext', text(`Clip ${percent}%, loop ${100 - percent}%`, `Ролик ${percent}%, залипалка ${100 - percent}%`));
    const size = el('frame-size');
    size.hidden = !editingLayout();
    size.textContent = text('Animation', 'Залипалка') + ' · ' + rect.width + ' × ' + rect.height + text(' px', ' пикс.');
    const factor = Math.min(1, 620 / Math.max(rect.width, rect.height));
    const width = Math.max(2, Math.round(rect.width * factor));
    const height = Math.max(2, Math.round(rect.height * factor));
    if (frameCanvas.width !== width || frameCanvas.height !== height) {
      frameCanvas.width = width;
      frameCanvas.height = height;
      lastPreviewFrame = -1;
    }
    syncSharedPreviewFrame();
    scheduleFrame();
  }

  function showLayoutHint() {
    const hint = el('layout-hint');
    const drag = layout().mode === 'split'
      ? text('Drag the divider up or down to resize both areas.', 'Потяни разделитель вверх или вниз, чтобы изменить высоту обеих частей.')
      : text('Drag the animation to move it. Use the handles to resize it.',
        'Перетащи залипалку в нужное место. Потяни за маркеры, чтобы изменить размер.');
    if (!layout().enabled) {
      hint.textContent = drag + text(' Enable the chain to play the preview.', ' Включи цепочку, чтобы посмотреть движение в кадре.');
    } else if (!timeline.length) {
      hint.textContent = drag + text(' The preview shows the draft. Add it to the chain for export.',
        ' В кадре показан черновик. Для экспорта добавь эффект в цепочку.');
    } else {
      const missing = video.readyState < 2;
      const media = video.error
        ? text(' For a live preview, choose an MP4 or WebM file.', ' Для живого предпросмотра выбери MP4 или WebM.')
        : text(' Select a video or background folder in Generator to see it here.',
          ' Выбери видео или папку с фонами во вкладке «Генератор», чтобы увидеть их здесь.');
      hint.textContent = drag + (missing ? media : '');
    }
  }

  async function loadMedia() {
    const folder = currentGenerationMode() === 'stories';
    const file = folder ? bgFolderPath : sourcePath;
    const key = folder + ':' + file;
    if (!sceneVisible() || key === mediaKey) return;
    mediaKey = key;
    const token = ++mediaRequest;
    video.pause();
    video.removeAttribute('src');
    video.load();
    seekPreview(0);
    try {
      const url = file ? await window.api.satisfyingPreview?.(file, folder) : null;
      if (token !== mediaRequest || !url) return;
      video.src = url;
      refresh();
    } catch (error) {
      console.error('Animation preview media:', error);
    }
    showLayoutHint();
  }

  function refresh() {
    if (previewMode !== currentGenerationMode()) {
      previewMode = currentGenerationMode();
      seekPreview(0);
    }
    el('enabled').checked = layout().enabled;
    el('placement').value = layout().mode;
    el('batch').value = state().batch;
    window.SharpSelect?.refresh(el('placement'));
    window.SharpSelect?.refresh(el('batch'));
    el('preview-play').hidden = !previewVisible();
    el('reset-frame').hidden = !editingLayout();
    el('preview-timeline').hidden = !previewVisible();
    if (previewVisible()) lastPreviewFrame = -1;
    updatePosition();
    showLayoutHint();
    loadMedia();
    if (mediaVisible() && previewPlaying && previewSeekPointer === null) video.play().catch(() => {});
    else video.pause();
    syncBackdrop(true);
  }

  function previewLength() {
    const cinema = currentGenerationMode() === 'cinema';
    const target = cinema ? Number(settings.cinemaTargetSec) || 45 : Number(settings.storiesTargetMinSec) || 90;
    const usable = cinema && Number.isFinite(video.duration) ? Math.min(target, video.duration) : target;
    return Math.max(1, Math.ceil(usable * engine.FPS) - 1);
  }

  function seekPreview(frame) {
    previewFrame = frame;
    lastTime = 0;
    lastPreviewFrame = -1;
    if (Number.isFinite(video.duration) && video.duration > 0) {
      video.currentTime = (frame / engine.FPS) % video.duration;
    }
    scheduleFrame();
  }

  function timeLabel(frame, precise = false) {
    const seconds = Math.floor(frame / engine.FPS);
    const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    const fraction = Math.round(frame % engine.FPS * 100 / engine.FPS);
    return precise && fraction ? time + text('.', ',') + String(fraction).padStart(2, '0') : time;
  }

  function updateEditorTimeline(frame, length) {
    const seek = el('editor-seek');
    if (seek.valueAsNumber !== frame) seek.value = String(frame);
    const position = timeLabel(frame) + ' / ' + timeLabel(length);
    const label = el('duration');
    if (label.textContent !== position) {
      label.textContent = position;
      seek.setAttribute('aria-valuetext', position);
    }
  }

  function seekEditor(frame) {
    editorFrame = frame;
    lastEditorFrame = -1;
    lastTime = 0;
    scheduleFrame();
  }

  function scheduleFrame() {
    const needsFrame = (editorVisible() && ((editorPlaying && editorSeekPointer === null) || lastEditorFrame < 0))
      || (previewVisible() && ((previewPlaying && previewSeekPointer === null) || lastPreviewFrame < 0));
    if (needsFrame) {
      if (!requestId) requestId = requestAnimationFrame(renderFrame);
    } else {
      if (requestId) cancelAnimationFrame(requestId);
      requestId = 0;
      lastTime = 0;
    }
  }

  function drawBackdrop() {
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;
    const scale = Math.max(backdrop.width / video.videoWidth, backdrop.height / video.videoHeight);
    const width = backdrop.width / scale;
    const height = backdrop.height / scale;
    blurContext.drawImage(video, (video.videoWidth - width) / 2, (video.videoHeight - height) / 2,
      width, height, 0, 0, backdrop.width, backdrop.height);
  }

  function syncBackdrop(paintCurrent = false) {
    const visible = sceneVisible() && !isCinemaBgActive()
      && el('base-preview').classList.contains('satisfying-fit');
    if (visible && video.getAttribute('src')) {
      if (paintCurrent && video.readyState >= 2) drawBackdrop();
      if (backdropRequest === null) {
        backdropRequest = video.requestVideoFrameCallback(() => {
          backdropRequest = null;
          drawBackdrop();
          syncBackdrop();
        });
      }
    } else {
      if (backdropRequest !== null) video.cancelVideoFrameCallback(backdropRequest);
      backdropRequest = null;
    }
  }

  function renderFrame(now) {
    requestId = 0;
    const delta = lastTime ? (now - lastTime) / 1000 * engine.FPS : 0;
    lastTime = now;
    if (editorVisible()) {
      const length = previewDraftFrames;
      if (editorPlaying && editorSeekPointer === null && delta > 0) {
        editorFrame = (editorFrame + Math.min(delta, engine.FPS / 10)) % length;
      }
      const frame = Math.floor(editorFrame);
      if (frame !== lastEditorFrame) {
        updateEditorTimeline(frame, length);
        engine.draw(editorContext, previewDraft, Math.min(frame, length - 1));
        lastEditorFrame = frame;
      }
    }
    if (previewVisible()) {
      const end = previewLength();
      if (previewPlaying && previewSeekPointer === null) {
        if (mediaVisible() && Number.isFinite(video.duration) && video.duration > 0) {
          if (!video.seeking) {
            const relative = video.currentTime * engine.FPS;
            const period = video.duration * engine.FPS;
            const loops = Math.max(0, Math.round((previewFrame + delta - relative) / period));
            previewFrame = Math.max(previewFrame, loops * period + relative);
          }
        } else {
          previewFrame += delta;
        }
      }
      if (previewFrame >= end) {
        previewFrame = end;
        if (previewPlaying) {
          previewPlaying = false;
          video.pause();
          updatePlaybackLabels();
        }
      }
      const next = Math.floor(previewFrame);
      const seek = el('preview-seek');
      if (seek.max !== String(end)) seek.max = String(end);
      if (next !== lastPreviewFrame) {
        seek.value = String(next);
        const label = el('preview-position');
        const position = timeLabel(next) + ' / ' + timeLabel(end + 1);
        if (label.textContent !== position) label.textContent = position;
        if (layoutVisible()) {
          const scene = timeline.at(next);
          if (scene) engine.draw(frameContext, scene.effect, scene.frame);
          else engine.draw(frameContext, previewDraft, next % previewDraftFrames);
        }
        lastPreviewFrame = next;
      }
    }
    scheduleFrame();
  }

  for (const id of inputs) {
    el(id).addEventListener('input', () => {
      if (id === 'type') {
        draft = engine.normalizeEffect({ type: el(id).value, name: el('name').value });
        showDraft();
      } else if (id === 'palette') {
        draft = engine.normalizeEffect({
          ...draft, palette: el(id).value, startColor: null, endColor: null, backgroundColor: null
        });
        for (const key of colorInputs) el(key).value = draft[key];
        updateDraftLabels();
      } else {
        const value = el(id);
        if (numericInputs.includes(id) && value.value === '') return;
        draft = engine.normalizeEffect({ ...draft, [id]: checkboxInputs.includes(id) ? value.checked : value.value });
        if (id === 'launchAngle' || id === 'launchSpread') editorFrame = 0;
        updateDraftLabels(draft.type === 'multipliers' && numericInputs.includes(id));
      }
    });
  }
  for (const name of ['motion', 'appearance']) {
    el(name + '-tab').addEventListener('click', () => {
      for (const panel of ['motion', 'appearance']) {
        el(panel).hidden = panel !== name;
        el(panel + '-tab').setAttribute('aria-pressed', String(panel === name));
      }
    });
  }
  el('new-launch').addEventListener('click', () => {
    const seed = (crypto.getRandomValues(new Uint32Array(1))[0] % 99999) + 1;
    draft = engine.normalizeEffect({ ...draft, seed, launchAngle: undefined });
    showDraft();
  });
  for (const id of numericInputs) {
    const number = el(id);
    const slider = el(id + '-range');
    slider.addEventListener('input', () => {
      number.value = slider.value;
      number.dispatchEvent(new Event('input'));
    });
    const settle = () => { number.value = String(draft[id]); };
    number.addEventListener('blur', settle);
    number.addEventListener('keydown', event => {
      if (event.key === 'Enter') settle();
    });
  }
  for (const [index, { input }] of levelInputs.entries()) {
    input.addEventListener('input', () => {
      if (input.value === '') return;
      const levelMultipliers = [...draft.levelMultipliers];
      levelMultipliers[index] = input.value;
      draft = engine.normalizeEffect({ ...draft, levelMultipliers });
      updateDraftLabels(true);
    });
    const settle = () => { input.value = String(draft.levelMultipliers[index]); };
    input.addEventListener('blur', settle);
    input.addEventListener('keydown', event => { if (event.key === 'Enter') settle(); });
  }
  el('add').addEventListener('click', () => {
    if (state().library.length >= 100) return;
    editedId = crypto.randomUUID();
    state().library.push({ ...draft, id: editedId });
    updateDraftLabels();
    commit();
  });
  el('update').addEventListener('click', () => {
    state().library = state().library.map(effect => effect.id === editedId ? { ...draft, id: editedId } : effect);
    commit({ resetPreview: true });
  });
  el('chain-select').addEventListener('change', event => {
    state().activeChainId = event.target.value;
    draggedIndex = null;
    commit({ resetPreview: true });
  });
  el('chain-new').addEventListener('click', () => {
    const { chains } = state();
    if (chains.length >= engine.MAX_CHAINS) return;
    const id = crypto.randomUUID();
    const label = text('Chain ', 'Цепочка ');
    const names = new Set(chains.map(chainName));
    let number = chains.length + 1;
    while (names.has(label + number)) number++;
    chains.push({ id, name: label + number, order: [] });
    state().activeChainId = id;
    commit({ resetPreview: true });
    el('chain-name').focus();
    el('chain-name').select();
  });
  el('chain-name').addEventListener('change', event => {
    const selection = selectedChain();
    selection.name = event.target.value.trim() || chainName(selection);
    commit();
  });
  el('chain-name').addEventListener('keydown', event => {
    if (event.key === 'Enter') event.target.blur();
  });
  el('chain-delete').addEventListener('click', () => {
    const config = state();
    if (config.chains.length <= 1 || !window.confirm(text('Delete this chain?', 'Удалить эту цепочку?'))) return;
    const index = config.chains.indexOf(selectedChain());
    config.chains.splice(index, 1);
    config.activeChainId = config.chains[Math.min(index, config.chains.length - 1)].id;
    commit({ resetPreview: true });
  });
  el('play').addEventListener('click', () => {
    editorPlaying = !editorPlaying;
    updatePlaybackLabels();
    scheduleFrame();
  });
  el('replay').addEventListener('click', () => seekEditor(0));
  el('editor-seek').addEventListener('input', event => seekEditor(event.target.valueAsNumber));
  el('editor-seek').addEventListener('pointerdown', event => {
    if (event.isPrimary && event.button === 0) editorSeekPointer = event.pointerId;
  });
  const endEditorSeek = event => {
    if (editorSeekPointer === null || (event.type !== 'blur' && editorSeekPointer !== event.pointerId)) return;
    editorSeekPointer = null;
    lastTime = 0;
    scheduleFrame();
  };
  window.addEventListener('pointerup', endEditorSeek);
  window.addEventListener('pointercancel', endEditorSeek);
  window.addEventListener('blur', endEditorSeek);
  el('preview-play').addEventListener('click', () => {
    previewPlaying = !previewPlaying;
    if (previewPlaying && previewFrame >= previewLength()) seekPreview(0);
    updatePlaybackLabels();
    refresh();
  });
  el('preview-seek').addEventListener('input', () => seekPreview(Number(el('preview-seek').value)));
  el('preview-seek').addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    previewSeekPointer = event.pointerId;
    video.pause();
  });
  const endPreviewSeek = event => {
    if (previewSeekPointer === null || (event.type !== 'blur' && previewSeekPointer !== event.pointerId)) return;
    previewSeekPointer = null;
    lastTime = 0;
    refresh();
  };
  window.addEventListener('pointerup', endPreviewSeek);
  window.addEventListener('pointercancel', endPreviewSeek);
  window.addEventListener('blur', endPreviewSeek);
  el('reset-frame').addEventListener('click', () => {
    if (layout().mode === 'split') Object.assign(layout(), engine.splitRects());
    else layout().overlay = { ...engine.OVERLAY };
    commit();
  });
  el('go-layout').addEventListener('click', () => {
    selectSceneTool('loops');
    openSettingsPage('scene');
  });
  el('go-chain').addEventListener('click', () => {
    openSettingsPage('satisfying');
  });
  el('enabled').addEventListener('change', () => {
    layout().enabled = el('enabled').checked;
    seekPreview(0);
    commit();
  });
  el('placement').addEventListener('change', () => {
    layout().mode = el('placement').value;
    commit();
  });
  el('batch').addEventListener('change', () => {
    state().batch = el('batch').value;
    saveSettings();
  });
  video.addEventListener('error', refresh);
  video.addEventListener('loadeddata', () => {
    seekPreview(previewFrame);
    syncBackdrop();
    showLayoutHint();
  });

  function moveDivider(position) {
    Object.assign(layout(), engine.splitRects(position));
    updatePosition();
  }

  let dividerOffset = 0;
  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0 || isProcessing) return;
    dividerOffset = event.clientY - divider.getBoundingClientRect().top - divider.offsetHeight / 2;
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener('pointermove', event => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const bounds = stage.getBoundingClientRect();
    moveDivider((event.clientY - bounds.top - dividerOffset) / bounds.height * engine.FULL.height);
  });
  divider.addEventListener('lostpointercapture', () => saveSettings());
  divider.addEventListener('keydown', event => {
    const delta = { ArrowUp: -20, ArrowDown: 20, Home: -engine.FULL.height, End: engine.FULL.height }[event.key];
    if (!delta || isProcessing) return;
    event.preventDefault();
    moveDivider(layout().base.y + layout().base.height + delta);
    saveSettings();
  });

  makeCinemaRectDraggable('#satisfying-frame-preview', () => layout().overlay,
    rect => { layout().overlay = engine.normalizeRect(rect, engine.OVERLAY); },
    () => editingLayout() && layout().mode === 'overlay', updatePosition, '#satisfying-frame-guide');

  window.SatisfyingPanel = { active, refresh, translate };
  document.addEventListener('visibilitychange', refresh);
  translate();
  showDraft();
})();
