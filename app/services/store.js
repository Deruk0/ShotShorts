const { isDeepStrictEqual } = require('node:util');
const { normalizeSettings: normalizeSatisfyingSettings } = require('../renderer/satisfying-engine');
const {
  migrateLegacyModels, normalizeCustomProviders, normalizeCustomModels, normalizeModelKeyList
} = require('./model-registry');

let storeInstance = null;

async function getStore() {
  if (!storeInstance) {
    const { default: Store } = await import('electron-store');
    if (storeInstance) return storeInstance;
    const schema = {
      customProviders: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            baseUrl: { type: 'string' },
            apiKey: { type: 'string' }
          }
        },
        default: []
      },
      proxy: {
        type: ['object', 'null'],
        properties: {
          type: { type: 'string' },
          host: { type: 'string' },
          port: { type: 'string' },
          username: { type: 'string' },
          password: { type: 'string' }
        },
        default: null
      },
      subtitlesEnabled: { type: 'boolean', default: false },
      subtitleStyle: { type: 'string', default: 'Classic' },
      subtitleLanguage: { type: 'string', default: 'ru' },
      subtitlePosition: { type: 'string', default: 'bottom' },
      subtitleWordsPerLine: { type: 'number', default: 3 },
      subtitleMaxLineMs: { type: 'number', default: 1200 },
      subtitleFontSize: { type: 'number', default: 20 },
      subtitleFontFamily: { type: 'string', default: 'Inter' },
      subtitleMarginV: { type: 'number', default: 40 },
      subtitleKaraoke: { type: 'boolean', default: false },
      subtitleKaraokeMode: { type: 'string', default: 'highlight' },
      subtitleKaraokeEffects: {
        type: 'array',
        items: { type: 'string' },
        default: ['highlight']
      },
      subtitleCase: { type: 'string', default: 'sentence' },
      subtitleOffsetMs: { type: 'number', default: 0 },
      subtitleCustomPos: { type: 'boolean', default: false },
      subtitleX: { type: 'number', default: 540 },
      subtitleY: { type: 'number', default: 1850 },
      analysisModelKey: { type: 'string', default: '' },
      transcriptionChain: {
        type: 'array',
        items: { type: 'string' },
        default: []
      },
      analysisChain: {
        type: 'array',
        items: { type: 'string' },
        default: []
      },
      customModels: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            providerId: { type: 'string' },
            name: { type: 'string' },
            modelId: { type: 'string' }
          }
        },
        default: []
      },
      bannerEnabled: { type: 'boolean', default: false },
      bannerPath: { type: 'string', default: '' },
      bannerX: { type: 'number', default: 740 },
      bannerY: { type: 'number', default: 60 },
      bannerWidth: { type: 'number', default: 300 },
      bannerHeight: { type: 'number', default: 150 },
      bannerChromaKey: { type: 'boolean', default: false },
      bannerOpacity: { type: 'number', default: 100 },
      bannerMode: { type: 'string', default: 'overlay' },
      bannerIntervalSec: { type: 'number', default: 60 },
      generationMode: { type: 'string', default: 'stories' },
      cinemaSceneCount: { type: 'number', default: 10 },
      cinemaFillMode: { type: 'string', default: 'crop' },
      cinemaTargetSec: { type: 'number', default: 45 },
      cinemaMaxSec: { type: 'number', default: 90 },
      cinemaMinSec: { type: 'number', default: 20 },
      cinemaMaxSecEnabled: { type: 'boolean', default: true },
      cinemaReviewEnabled: { type: 'boolean', default: true },
      cinemaBgEnabled: { type: 'boolean', default: false },
      cinemaBgCanvasFill: { type: 'string', default: 'black' },
      cinemaBgLayerOrder: { type: 'string', default: 'movieTop' },
      cinemaClipX: { type: 'number', default: 0 },
      cinemaClipY: { type: 'number', default: 0 },
      cinemaClipWidth: { type: 'number', default: 1080 },
      cinemaClipHeight: { type: 'number', default: 960 },
      cinemaBgX: { type: 'number', default: 0 },
      cinemaBgY: { type: 'number', default: 960 },
      cinemaBgWidth: { type: 'number', default: 1080 },
      cinemaBgHeight: { type: 'number', default: 960 },
      satisfying: { type: 'object', default: {} },
      storiesTargetMinSec: { type: 'number', default: 90 },
      storiesTargetMaxSec: { type: 'number', default: 300 },
      storiesHardMinSec: { type: 'number', default: 60 },
      storiesHardMaxSec: { type: 'number', default: 390 },
      appLanguage: { type: 'string', default: 'en' },
      appTheme: { type: 'string', default: 'dark' },
      activePresetIdStories: {
        type: ['string', 'null'],
        default: null
      },
      activePresetIdCinema: {
        type: ['string', 'null'],
        default: null
      },
      activePresetId: {
        type: ['string', 'null'],
        default: null
      },
      presets: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: true
        },
        default: []
      },
      stats: {
        type: 'object',
        properties: {
          totalVideos: { type: 'number', default: 0 },
          totalRenderTimeMs: { type: 'number', default: 0 },
          lastRun: { type: ['string', 'null'], default: null },
          stageTimesMs: {
            type: 'object',
            additionalProperties: {
              type: 'object',
              properties: {
                totalMs: { type: 'number', default: 0 },
                perMinMs: { type: 'number', default: 0 },
                perChunkMs: { type: 'number', default: 0 },
                samples: { type: 'number', default: 0 }
              }
            },
            default: {}
          }
        },
        default: { totalVideos: 0, totalRenderTimeMs: 0, lastRun: null, stageTimesMs: {} }
      }
    };
    storeInstance = new Store({ schema });
  }
  return storeInstance;
}

async function getSettings() {
  const store = await getStore();
  const values = store.store;

  // Legacy layouts (models carrying their own baseUrl/apiKey, single-model
  // selects) are migrated once to providers + models + fallback chains.
  const migrated = migrateLegacyModels(values);
  if (migrated) {
    Object.assign(values, migrated);
    store.store = values;
  }

  const customProviders = normalizeCustomProviders(values.customProviders);
  const customModels = normalizeCustomModels(values.customModels, customProviders);
  const transcriptionChain = normalizeModelKeyList(values.transcriptionChain);
  const analysisChain = normalizeModelKeyList(values.analysisChain);

  return {
    proxy: values.proxy,
    subtitlesEnabled: values.subtitlesEnabled,
    subtitleStyle: values.subtitleStyle,
    subtitleLanguage: values.subtitleLanguage,
    subtitlePosition: values.subtitlePosition,
    subtitleWordsPerLine: values.subtitleWordsPerLine,
    subtitleMaxLineMs: values.subtitleMaxLineMs,
    subtitleFontSize: values.subtitleFontSize,
    subtitleFontFamily: values.subtitleFontFamily,
    subtitleMarginV: values.subtitleMarginV,
    subtitleKaraoke: values.subtitleKaraoke,
    subtitleKaraokeMode: values.subtitleKaraokeMode,
    subtitleKaraokeEffects: values.subtitleKaraokeEffects,
    subtitleCase: values.subtitleCase,
    subtitleOffsetMs: values.subtitleOffsetMs,
    subtitleCustomPos: values.subtitleCustomPos,
    subtitleX: values.subtitleX,
    subtitleY: values.subtitleY,
    customProviders,
    customModels,
    transcriptionChain,
    analysisChain,
    bannerEnabled: values.bannerEnabled,
    bannerPath: values.bannerPath,
    bannerX: values.bannerX,
    bannerY: values.bannerY,
    bannerWidth: values.bannerWidth,
    bannerHeight: values.bannerHeight,
    bannerOpacity: values.bannerOpacity,
    bannerChromaKey: values.bannerChromaKey,
    bannerMode: values.bannerMode,
    bannerIntervalSec: values.bannerIntervalSec,
    generationMode: values.generationMode,
    cinemaSceneCount: values.cinemaSceneCount,
    cinemaFillMode: values.cinemaFillMode,
    cinemaTargetSec: values.cinemaTargetSec,
    cinemaMaxSec: values.cinemaMaxSec,
    cinemaMinSec: values.cinemaMinSec,
    cinemaMaxSecEnabled: values.cinemaMaxSecEnabled,
    cinemaReviewEnabled: values.cinemaReviewEnabled,
    cinemaBgEnabled: values.cinemaBgEnabled,
    cinemaBgCanvasFill: values.cinemaBgCanvasFill,
    cinemaBgLayerOrder: values.cinemaBgLayerOrder,
    cinemaClipX: values.cinemaClipX,
    cinemaClipY: values.cinemaClipY,
    cinemaClipWidth: values.cinemaClipWidth,
    cinemaClipHeight: values.cinemaClipHeight,
    cinemaBgX: values.cinemaBgX,
    cinemaBgY: values.cinemaBgY,
    cinemaBgWidth: values.cinemaBgWidth,
    cinemaBgHeight: values.cinemaBgHeight,
    satisfying: normalizeSatisfyingSettings(values.satisfying),
    storiesTargetMinSec: values.storiesTargetMinSec,
    storiesTargetMaxSec: values.storiesTargetMaxSec,
    storiesHardMinSec: values.storiesHardMinSec,
    storiesHardMaxSec: values.storiesHardMaxSec,
    appLanguage: values.appLanguage,
    appTheme: values.appTheme,
    activePresetIdStories: values.activePresetIdStories,
    activePresetIdCinema: values.activePresetIdCinema,
    activePresetId: values.activePresetId,
    presets: values.presets
  };
}

async function saveSettings(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new TypeError('Invalid settings');
  const store = await getStore();
  const previous = store.store;
  const next = { ...previous };
  if (settings.satisfying !== undefined) next.satisfying = normalizeSatisfyingSettings(settings.satisfying);

  if (settings.proxy !== undefined) {
    next.proxy = settings.proxy;
  }
  if (settings.subtitlesEnabled !== undefined) next.subtitlesEnabled = !!settings.subtitlesEnabled;
  if (settings.subtitleStyle !== undefined) next.subtitleStyle = settings.subtitleStyle;
  if (settings.subtitleLanguage !== undefined) next.subtitleLanguage = settings.subtitleLanguage;
  if (settings.subtitlePosition !== undefined) next.subtitlePosition = settings.subtitlePosition;
  if (settings.subtitleFontFamily !== undefined) next.subtitleFontFamily = settings.subtitleFontFamily;
  if (settings.subtitleKaraoke !== undefined) next.subtitleKaraoke = !!settings.subtitleKaraoke;
  if (settings.subtitleKaraokeMode !== undefined) next.subtitleKaraokeMode = settings.subtitleKaraokeMode;
  if (settings.subtitleKaraokeEffects !== undefined) {
    const effects = Array.isArray(settings.subtitleKaraokeEffects)
      ? settings.subtitleKaraokeEffects.filter((e) => typeof e === 'string')
      : [];
    next.subtitleKaraokeEffects = effects.length > 0 ? effects : ['highlight'];
  }
  if (settings.subtitleCase !== undefined) next.subtitleCase = settings.subtitleCase;
  if (settings.subtitleCustomPos !== undefined) next.subtitleCustomPos = !!settings.subtitleCustomPos;
  if (settings.customProviders !== undefined) {
    next.customProviders = normalizeCustomProviders(settings.customProviders);
  }
  if (settings.customModels !== undefined) {
    next.customModels = normalizeCustomModels(settings.customModels, next.customProviders);
  }
  if (settings.transcriptionChain !== undefined) {
    next.transcriptionChain = normalizeModelKeyList(settings.transcriptionChain);
  }
  if (settings.analysisChain !== undefined) {
    next.analysisChain = normalizeModelKeyList(settings.analysisChain);
  }
  if (settings.bannerEnabled !== undefined) next.bannerEnabled = !!settings.bannerEnabled;
  if (settings.bannerPath !== undefined) next.bannerPath = String(settings.bannerPath || '');
  if (settings.bannerChromaKey !== undefined) next.bannerChromaKey = settings.bannerChromaKey === true;
  if (settings.bannerMode !== undefined) next.bannerMode = ['overlay', 'interstitial'].includes(settings.bannerMode) ? settings.bannerMode : 'overlay';
  if (settings.bannerIntervalSec !== undefined) next.bannerIntervalSec = Math.max(1, Math.min(3600, Number(settings.bannerIntervalSec) || 60));
  if (settings.generationMode !== undefined) {
    next.generationMode = settings.generationMode === 'cinema' ? 'cinema' : 'stories';
  }
  if (settings.cinemaSceneCount !== undefined) {
    const sceneCount = Math.round(Number(settings.cinemaSceneCount));
    next.cinemaSceneCount = Math.max(5, Math.min(20, Number.isFinite(sceneCount) ? sceneCount : 10));
  }
  if (settings.cinemaFillMode !== undefined) {
    next.cinemaFillMode = settings.cinemaFillMode === 'blur' ? 'blur' : 'crop';
  }
  if (settings.cinemaTargetSec !== undefined) {
    const target = Number(settings.cinemaTargetSec);
    next.cinemaTargetSec = Number.isFinite(target) ? Math.max(10, Math.min(300, Math.round(target))) : 45;
  }
  if (settings.cinemaMinSec !== undefined) {
    const min = Number(settings.cinemaMinSec);
    next.cinemaMinSec = Number.isFinite(min) ? Math.max(5, Math.min(300, Math.round(min))) : 20;
  }
  if (settings.cinemaMaxSecEnabled !== undefined) {
    next.cinemaMaxSecEnabled = settings.cinemaMaxSecEnabled !== false;
  }
  if (settings.cinemaReviewEnabled !== undefined) {
    next.cinemaReviewEnabled = settings.cinemaReviewEnabled !== false;
  }
  if (settings.cinemaBgEnabled !== undefined) next.cinemaBgEnabled = !!settings.cinemaBgEnabled;
  if (settings.cinemaBgCanvasFill !== undefined) {
    next.cinemaBgCanvasFill = ['black', 'blurMovie', 'blurBg'].includes(settings.cinemaBgCanvasFill) ? settings.cinemaBgCanvasFill : 'black';
  }
  if (settings.cinemaBgLayerOrder !== undefined) {
    next.cinemaBgLayerOrder = settings.cinemaBgLayerOrder === 'bgTop' ? 'bgTop' : 'movieTop';
  }
  // The renderer and media layout functions clamp these when applying them.
  for (const key of [
    'subtitleWordsPerLine', 'subtitleMaxLineMs', 'subtitleFontSize', 'subtitleMarginV',
    'subtitleOffsetMs', 'subtitleX', 'subtitleY',
    'bannerX', 'bannerY', 'bannerWidth', 'bannerHeight', 'bannerOpacity',
    'cinemaClipX', 'cinemaClipY', 'cinemaClipWidth', 'cinemaClipHeight',
    'cinemaBgX', 'cinemaBgY', 'cinemaBgWidth', 'cinemaBgHeight'
  ]) {
    if (settings[key] === undefined || settings[key] === null) continue;
    const number = Number(settings[key]);
    if (Number.isFinite(number)) next[key] = number;
  }
  if (settings.cinemaMaxSec !== undefined) {
    const max = Number(settings.cinemaMaxSec);
    // The soft max only applies when the limit is enabled; otherwise any
    // scene length is allowed in cinema mode.
    const maxEnabled = settings.cinemaMaxSecEnabled !== undefined
      ? settings.cinemaMaxSecEnabled !== false
      : next.cinemaMaxSecEnabled !== false;
    const target = Number(next.cinemaTargetSec) || 45;
    const clamped = Number.isFinite(max) ? Math.max(15, Math.min(600, Math.round(max))) : 90;
    next.cinemaMaxSec = maxEnabled ? Math.max(target, clamped) : clamped;
  }
  if (settings.storiesTargetMinSec !== undefined ||
      settings.storiesTargetMaxSec !== undefined ||
      settings.storiesHardMinSec !== undefined ||
      settings.storiesHardMaxSec !== undefined) {
    // Keep the chain consistent: hardMin <= targetMin <= targetMax <= hardMax.
    const clampSec = (value, min, max, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
    };
    const prev = {
      targetMin: clampSec(next.storiesTargetMinSec, 15, 1800, 90),
      targetMax: clampSec(next.storiesTargetMaxSec, 15, 1800, 300),
      hardMin: clampSec(next.storiesHardMinSec, 15, 1800, 60),
      hardMax: clampSec(next.storiesHardMaxSec, 15, 1800, 390)
    };
    const lengths = { ...prev };
    if (settings.storiesHardMinSec !== undefined) lengths.hardMin = clampSec(settings.storiesHardMinSec, 15, 1800, prev.hardMin);
    if (settings.storiesTargetMinSec !== undefined) lengths.targetMin = clampSec(settings.storiesTargetMinSec, 15, 1800, prev.targetMin);
    if (settings.storiesTargetMaxSec !== undefined) lengths.targetMax = clampSec(settings.storiesTargetMaxSec, 15, 1800, prev.targetMax);
    if (settings.storiesHardMaxSec !== undefined) lengths.hardMax = clampSec(settings.storiesHardMaxSec, 15, 1800, prev.hardMax);

    lengths.targetMin = Math.max(lengths.hardMin, lengths.targetMin);
    lengths.targetMax = Math.max(lengths.targetMin, lengths.targetMax);
    lengths.hardMax = Math.max(lengths.targetMax, lengths.hardMax);

    next.storiesHardMinSec = lengths.hardMin;
    next.storiesTargetMinSec = lengths.targetMin;
    next.storiesTargetMaxSec = lengths.targetMax;
    next.storiesHardMaxSec = lengths.hardMax;
  }
  if (settings.appLanguage !== undefined) next.appLanguage = settings.appLanguage;
  if (settings.appTheme !== undefined) next.appTheme = settings.appTheme;
  if (settings.activePresetId !== undefined) next.activePresetId = settings.activePresetId || null;
  if (settings.activePresetIdStories !== undefined) next.activePresetIdStories = settings.activePresetIdStories || null;
  if (settings.activePresetIdCinema !== undefined) next.activePresetIdCinema = settings.activePresetIdCinema || null;
  if (settings.presets !== undefined) {
    const presets = Array.isArray(settings.presets) ? settings.presets : [];
    next.presets = presets;
  }
  if (!isDeepStrictEqual({ ...previous }, next)) store.store = next;
}

async function getProxy() {
  const store = await getStore();
  return store.get('proxy');
}

async function getStats() {
  const store = await getStore();
  return store.get('stats') || { totalVideos: 0, totalRenderTimeMs: 0, lastRun: null, stageTimesMs: {} };
}

async function saveStats(stats) {
  const store = await getStore();
  store.set('stats', stats);
}

module.exports = {
  getSettings,
  saveSettings,
  getProxy,
  getStats,
  saveStats
};
