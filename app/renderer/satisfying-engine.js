(function (root) {
  'use strict';

  const FPS = 30;
  const TAU = Math.PI * 2;
  const FULL = { x: 0, y: 0, width: 1080, height: 1920 };
  const TOP = { ...FULL, height: 960 };
  const BOTTOM = { ...TOP, y: 960 };
  const OVERLAY = { x: 270, y: 1200, width: 540, height: 480 };
  const MIN_REGION_HEIGHT = 40;
  const physics = typeof module !== 'undefined' ? require('./satisfying-physics') : root.SatisfyingPhysics;
  const motionCache = new Map();
  const durationCache = new Map();
  const palettes = [
    { start: '#78f450', end: '#32dff5', background: '#0a1516' },
    { start: '#543cff', end: '#18d8ff', background: '#070b18' },
    { start: '#ffac62', end: '#f16e5b', background: '#150912' },
    { start: '#e5f678', end: '#abda56', background: '#101323' },
    { start: '#d487ff', end: '#ff5789', background: '#140c1c' }
  ];
  const MAX_MULTIPLIER_LEVELS = 8;
  const MAX_LEVEL_MULTIPLIER = 999;
  const MAX_CHAINS = 100;
  const presets = {
    rings:       { ru: 'Кольца', en: 'Rings', count: 8, maxCount: 160, palette: 0, gap: 18, finite: true },
    doubleRings: { ru: 'Двойной зазор', en: 'Double gap', count: 18, maxCount: 160, palette: 3, gap: 42, finite: true },
    staggered:   { ru: 'Спираль колец', en: 'Ring spiral', count: 18, maxCount: 160, palette: 1, gap: 46, finite: true },
    spikes:      { ru: 'Арена с шипами', en: 'Spike arena', count: 7, maxCount: 16, palette: 4, hidden: true },
    multipliers: { ru: 'Множители', en: 'Multipliers', count: 5, maxCount: 16, palette: 2, finite: true, bounceSpread: 12 },
    chords:      { ru: 'Световые хорды', en: 'Light chords', count: 15, maxCount: 96, palette: 4, bounceSpread: 12 },
    fans:        { ru: 'Битва нитей', en: 'Thread arena', count: 3, minCount: 2, maxCount: 8, palette: 0, finite: true, bounceSpread: 12 },
    mosaic:      { ru: 'Мозаика шариков', en: 'Marble mosaic', count: 18, minCount: 8, maxCount: 42, palette: 0, finite: true, bounceSpread: 12 }
  };

  function clamp(value, fallback, min, max) {
    return value !== '' && value != null && Number.isFinite(Number(value))
      ? Math.min(max, Math.max(min, Number(value))) : fallback;
  }

  function hexColor(value, fallback) {
    return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
  }

  function defaultLaunchAngle(type, seed) {
    if (presets[type].gap) {
      const base = type === 'doubleRings' ? 250 : type === 'staggered' ? 220 : 320;
      return Math.round((base + (seed - 1) * 137.507764) % 360) % 360;
    }
    const angle = type === 'fans' ? seed * 0.618033988749895
      : type === 'mosaic' ? seed * 2.399963229728653
      : seed * 0.071;
    return (Math.round(angle * 180 / Math.PI) % 360 + 360) % 360;
  }

  function normalizeEffect(raw = {}) {
    raw = raw || {};
    const type = Object.hasOwn(presets, raw.type) ? raw.type : 'rings';
    const preset = presets[type];
    const legacyCounter = raw.type === 'counter';
    const palette = Math.round(clamp(raw.palette, legacyCounter ? 2 : preset.palette, 0, palettes.length - 1));
    const colors = palettes[palette];
    const seed = Math.round(clamp(raw.seed, 1, 1, 99999));
    const defaultBall = { multipliers: '#a958ef', mosaic: '#fff3ce' }[type] || '#f5ffff';
    return {
      type, name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '',
      count: Math.round(clamp(raw.count, legacyCounter ? 30 : preset.count, preset.minCount || 1, preset.maxCount || 48)),
      gap: Math.round(clamp(raw.gap, legacyCounter ? 46 : preset.gap || 45, 16, 150)),
      showCounter: Boolean(preset.gap) && (legacyCounter || raw.showCounter === true),
      reverseOnBreak: Boolean(preset.gap) && raw.reverseOnBreak === true,
      ballGrowth: clamp(raw.ballGrowth, 0, 0, 30),
      speed: clamp(raw.speed, 1, 0.5, 4),
      ringRotation: clamp(raw.ringRotation, 1, 0.25, 4),
      ringThickness: Math.round(clamp(raw.ringThickness, 1, 0.25, 6) * 100) / 100,
      ringSpacing: Math.round(clamp(raw.ringSpacing, 1, 0.35, 2) * 100) / 100,
      seconds: clamp(raw.seconds, 12, 1, 180),
      palette, seed,
      launchAngle: Math.round(clamp(raw.launchAngle, defaultLaunchAngle(type, seed), 0, 359)),
      acceleration: clamp(raw.acceleration ?? raw.threadAcceleration, type === 'fans' ? 2.5 : 0, 0, 30),
      bounceSpread: clamp(raw.bounceSpread, preset.bounceSpread ?? 0, 0, 75),
      launchSpread: clamp(raw.launchSpread, 85, 0, 100),
      mosaicCollision: raw.mosaicCollision === 'bounce' ? 'bounce' : 'through',
      waveLimit: Math.round(clamp(raw.waveLimit, 64, 1, 192)),
      levels: Math.round(clamp(raw.levels, 4, 1, MAX_MULTIPLIER_LEVELS)),
      levelMultipliers: Array.from({ length: MAX_MULTIPLIER_LEVELS }, (_, index) =>
        Math.round(clamp(raw.levelMultipliers?.[index], index + 1, 1, MAX_LEVEL_MULTIPLIER))),
      showTriangle: raw.showTriangle !== false,
      gradient: raw.gradient !== false,
      startColor: hexColor(raw.startColor, colors.start),
      endColor: hexColor(raw.endColor, colors.end),
      backgroundColor: hexColor(raw.backgroundColor, colors.background),
      ballColor: hexColor(raw.ballColor, defaultBall),
      trailLength: clamp(raw.trailLength, 45, 0, 200)
    };
  }

  function normalizeRect(raw, fallback) {
    const width = Math.round(clamp(raw?.width, fallback.width, MIN_REGION_HEIGHT, FULL.width) / 2) * 2;
    const height = Math.round(clamp(raw?.height, fallback.height, MIN_REGION_HEIGHT, FULL.height) / 2) * 2;
    return {
      x: Math.round(clamp(raw?.x, fallback.x, 0, FULL.width - width) / 2) * 2,
      y: Math.round(clamp(raw?.y, fallback.y, 0, FULL.height - height) / 2) * 2,
      width, height
    };
  }

  function splitRects(position) {
    const height = Math.round(clamp(position, TOP.height, MIN_REGION_HEIGHT, FULL.height - MIN_REGION_HEIGHT) / 2) * 2;
    return {
      base: { ...FULL, height },
      effect: { ...FULL, y: height, height: FULL.height - height }
    };
  }

  function normalizeLayout(raw, defaultMode) {
    const mode = ['split', 'overlay'].includes(raw?.mode) ? raw.mode : defaultMode;
    const legacyOverlay = mode === 'overlay' && !raw?.overlay;
    return {
      enabled: raw?.enabled === true,
      mode,
      base: normalizeRect(raw?.base, TOP),
      effect: normalizeRect(legacyOverlay ? null : raw?.effect, BOTTOM),
      overlay: normalizeRect(raw?.overlay ?? (legacyOverlay ? raw?.effect : null), OVERLAY)
    };
  }

  function effectRect(layout) {
    return layout.mode === 'split' ? layout.effect : layout.overlay;
  }

  function normalizeSettings(raw = {}) {
    raw = raw || {};
    const library = [];
    const ids = new Set();
    for (const effect of Array.isArray(raw.library) ? raw.library.slice(0, 100) : []) {
      if (typeof effect?.id !== 'string' || !/^[\w-]{1,60}$/.test(effect.id) || ids.has(effect.id)) continue;
      ids.add(effect.id);
      library.push({ ...normalizeEffect(effect), id: effect.id });
    }
    const activeIds = new Set(library.filter(effect => !presets[effect.type].hidden).map(effect => effect.id));
    const normalizeOrder = order => Array.isArray(order) ? order.filter(id => activeIds.has(id)).slice(0, 100) : [];
    const chains = [];
    const chainIds = new Set();
    for (const chain of Array.isArray(raw.chains) ? raw.chains.slice(0, MAX_CHAINS) : []) {
      if (typeof chain?.id !== 'string' || !/^[\w-]{1,60}$/.test(chain.id) || chainIds.has(chain.id)) continue;
      chainIds.add(chain.id);
      chains.push({
        id: chain.id,
        name: typeof chain.name === 'string' ? chain.name.trim().slice(0, 60) : '',
        order: normalizeOrder(chain.order)
      });
    }
    if (!chains.length) chains.push({ id: 'default', name: '', order: normalizeOrder(raw.order) });
    return {
      library,
      chains,
      activeChainId: chainIds.has(raw.activeChainId) ? raw.activeChainId : chains[0].id,
      batch: raw.batch === 'next' ? 'next' : 'restart',
      cinema: normalizeLayout(raw.cinema, 'split'),
      stories: normalizeLayout(raw.stories, 'overlay')
    };
  }
  function effectFrames(effect) {
    if (!presets[effect.type].finite) return Math.round(effect.seconds * FPS);
    const key = motionKey(effect);
    const end = durationCache.get(key) ?? sceneMotion(effect, key).end;
    return Math.ceil(end / effect.speed * FPS);
  }

  function motionKey(effect) {
    const { type, count, gap, seed, launchAngle, mosaicCollision, acceleration, ringRotation, ringThickness, ringSpacing, reverseOnBreak,
      ballGrowth, waveLimit, launchSpread, bounceSpread, levels, levelMultipliers, showTriangle, seconds, speed } = effect;
    return [type, count, gap, seed, launchAngle, mosaicCollision, acceleration, ringRotation, ringThickness, ringSpacing, reverseOnBreak, ballGrowth,
      waveLimit, launchSpread, bounceSpread, levels, levelMultipliers.join(','), showTriangle,
      type === 'chords' ? seconds * speed : ''].join(':');
  }

  function sceneMotion(effect, key = motionKey(effect)) {
    if (!motionCache.has(key)) {
      const { type } = effect;
      const simulation = presets[type].gap ? physics.ringRun : {
        fans: physics.threadRun, mosaic: physics.mosaicRun, multipliers: physics.multiplierRun, chords: physics.chordRun
      }[type];
      if (type === 'multipliers') {
        const waves = [...motionCache.keys()].filter(cacheKey => cacheKey.startsWith('multipliers:'));
        if (waves.length >= 4) motionCache.delete(waves[0]);
      }
      if (motionCache.size >= 24) motionCache.delete(motionCache.keys().next().value);
      const motion = simulation(effect);
      motionCache.set(key, motion);
      if (durationCache.size >= 256 && !durationCache.has(key)) durationCache.delete(durationCache.keys().next().value);
      durationCache.set(key, motion.end);
    }
    return motionCache.get(key);
  }

  function activeChain(settings) {
    return settings.chains.find(chain => chain.id === settings.activeChainId) ?? settings.chains[0];
  }

  function chainFor(settings) {
    const byId = new Map(settings.library.map(effect => [effect.id, effect]));
    return activeChain(settings).order.map(id => byId.get(id));
  }

  function chainFrames(chain) {
    return chain.reduce((total, effect) => total + effectFrames(effect), 0);
  }

  function nextIndex(index, length) {
    return (index + 1) % length;
  }

  function planClip(chain, start, frames) {
    const items = [];
    let index = start;
    for (let remaining = frames; remaining > 0 && chain.length; index = nextIndex(index, chain.length)) {
      const effect = chain[index];
      const used = Math.min(remaining, effectFrames(effect));
      items.push({ effect, frames: used });
      remaining -= used;
    }
    return { items, next: index };
  }

  function frameInChain(chain, frame) {
    return createChainTimeline(chain).at(frame);
  }

  function createChainTimeline(chain) {
    let length = 0;
    const segments = chain.map(effect => {
      const start = length;
      length += effectFrames(effect);
      return { effect, start, end: length };
    });
    return {
      length,
      at(frame) {
        const offset = Math.max(0, frame) % length;
        const segment = segments.find(item => offset < item.end);
        return segment ? { effect: segment.effect, frame: offset - segment.start } : null;
      }
    };
  }

  function point(angle, radius) {
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }

  function rgb(value) {
    const color = parseInt(value.slice(1), 16);
    return [color >>> 16, color >>> 8 & 255, color & 255];
  }

  function rgba(channels, alpha) {
    return 'rgba(' + channels.join(',') + ',' + alpha + ')';
  }

  function hue(value) {
    const [r, g, b] = rgb(value);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max === min) return 0;
    const span = max - min;
    if (max === r) return 60 * (g - b) / span;
    if (max === g) return 120 + 60 * (b - r) / span;
    return 240 + 60 * (r - g) / span;
  }

  function dot(ctx, x, y, radius, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fill();
  }

  function arc(ctx, radius, from, to, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(0, 0, radius, from, to);
    ctx.stroke();
  }

  function line(ctx, a, b, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
  }

  function sphere(ctx, position, radius, tint) {
    const [x, y] = position;
    dot(ctx, x, y, radius, tint);
    dot(ctx, x - radius * 0.25, y - radius * 0.28, radius * 0.34, '#ffffffae');
  }

  function polyline(ctx, points, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
    ctx.stroke();
  }

  function spark(ctx, x, y, age, tint, count = 6) {
    if (age < 0 || age > 1) return;
    for (let i = 0; i < count; i++) {
      const [dx, dy] = point(i * TAU / count + x * 3, age * (0.08 + i % 3 * 0.02));
      dot(ctx, x + dx, y + dy, 0.011 * (1 - age), tint);
    }
  }

  function ballTrail(ctx, run, t, length, tint) {
    if (!length) return;
    const step = length * 0.0004;
    for (let i = 4; i > 0; i--) {
      line(ctx, physics.positionAt(run.legs, t - (i + 1) * step), physics.positionAt(run.legs, t - i * step),
        tint(0.55 - i * 0.105), run.ball * (1.3 - i * 0.16));
    }
  }

  function ringScene(ctx, e, t, color) {
    const run = sceneMotion(e);
    const { rings, period, gap, stroke, viewScale } = run;
    ctx.scale(viewScale, viewScale);
    const ball = physics.ballRadiusAt(run, t);
    const clock = physics.ringRotationAt(run, t);
    let left = 0;
    for (const [i, ring] of rings.entries()) {
      if (ring.cleared > t) left++;
      const fade = Math.max(0, 1 - Math.max(0, t - ring.cleared) / 0.18);
      if (!fade) continue;
      const angle = ring.phase + ring.spin * clock;
      const tint = color(i / Math.max(1, rings.length - 1), fade);
      arc(ctx, ring.radius, angle + gap / 2, angle + period - gap / 2, tint, stroke);
      if (period === Math.PI) arc(ctx, ring.radius, angle + Math.PI + gap / 2, angle + TAU - gap / 2, tint, stroke);
      if (e.type === 'rings') {
        arc(ctx, ring.radius, angle + gap / 2, angle + TAU - gap / 2, 'rgba(255,255,255,' + fade * 0.44 + ')', stroke * 0.23);
      }
    }

    for (let i = run.contacts.length - 1; i >= 0; i--) {
      const hit = run.contacts[i];
      if (hit.t > t) continue;
      if (hit.t < t - 0.22) break;
      const age = (t - hit.t) / 0.22;
      spark(ctx, hit.x, hit.y, age, color(hit.ring / rings.length, 1 - age), hit.broke ? 7 : 3);
    }
    ballTrail(ctx, { legs: run.legs, ball }, t, e.trailLength, opacity => color(0.6, opacity));
    sphere(ctx, physics.positionAt(run.legs, t), ball, e.ballColor);
    if (e.showCounter) {
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 0.24px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(left), 0, 0.022);
    }
  }

  // Consecutive chords reflect at a fixed angle on the circular boundary.
  function bounce(t, phase, stride, radius) {
    const index = Math.floor(t);
    const a = point(phase + index * stride, radius);
    const b = point(phase + (index + 1) * stride, radius);
    const u = t - index;
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  }

  function lightScene(ctx, e, t, color) {
    if (e.bounceSpread || e.ballGrowth) {
      const { legs, contacts, size } = sceneMotion(e);
      const position = physics.positionAt(legs, t);
      const last = contacts.findLastIndex(contact => contact.t <= t);
      const start = Math.max(0, last + 1 - e.count);
      arc(ctx, 0.89, 0, TAU, color(0.7, 0.86), 0.009);
      for (let i = start; i <= last; i++) {
        const from = contacts[i];
        const next = contacts[i + 1];
        line(ctx, [from.x, from.y], i === last ? position : [next.x, next.y],
          color(0.5, 0.67 * (i + 1 - start) / (last + 1 - start)), 0.0045);
      }
      sphere(ctx, position, physics.ballRadiusAt(size, t), e.ballColor);
      return;
    }
    const now = physics.travelTime(t, 1.18, e.acceleration / 100) * 1.18;
    const phase = e.launchAngle * Math.PI / 180;
    const stride = 2.75;
    const radius = 0.865;
    const position = bounce(now, phase, stride, radius);
    arc(ctx, 0.89, 0, TAU, color(0.7, 0.86), 0.009);
    const limit = Math.min(e.count, Math.floor(now) + 1);
    for (let j = limit - 1; j >= 0; j--) {
      const angle = phase + (Math.floor(now) - j) * stride;
      line(ctx, point(angle, radius), j === 0 ? position : point(angle + stride, radius), color(0.5, 0.67 * (1 - j / limit)), 0.0045);
    }
    sphere(ctx, position, 0.022, e.ballColor);
  }

  function threadScene(ctx, e, t, color) {
    const run = sceneMotion(e);
    const { players, size, frameRate, winner, end } = run;
    const radius = physics.ballRadiusAt(size, t);
    arc(ctx, 0.91, 0, TAU, color(0.45, 0.85), 0.012);
    const positions = players.map(player => {
      const frame = Math.min(player.frames.length / 2 - 1, t * frameRate);
      const i = Math.floor(frame) * 2;
      const u = frame - Math.floor(frame);
      const x = player.frames[i];
      const y = player.frames[i + 1];
      return [x + ((player.frames[i + 2] ?? x) - x) * u, y + ((player.frames[i + 3] ?? y) - y) * u];
    });
    const baseHue = hue(e.startColor);
    const tint = (i, opacity = 1) => 'hsla(' + (baseHue + i * 137.508) + ',91%,64%,' + opacity + ')';
    for (const [i, player] of players.entries()) {
      if (player.lost <= t) continue;
      for (const thread of player.threads) {
        if (thread.born > t || thread.cut <= t) continue;
        const opacity = Math.min(0.75, (t - thread.born) * 5 + 0.15);
        line(ctx, positions[i], [thread.x, thread.y], tint(i, opacity), 0.005);
        dot(ctx, thread.x, thread.y, 0.007, tint(i, opacity));
      }
    }
    for (const [i, player] of players.entries()) {
      for (const thread of player.threads) {
        const age = (t - thread.cut) / 0.18;
        if (thread.breakAt && age >= 0 && age < 1) {
          spark(ctx, ...thread.breakAt, age, tint(i, 0.8 - age * 0.7), 3);
        }
      }
      if (player.lost <= t) {
        const age = (t - player.lost) / 0.31;
        spark(ctx, ...positions[i], age, tint(i, 1 - age));
        continue;
      }
      if (i === winner && end - t < 0.85) {
        dot(ctx, ...positions[i], radius * 2.2, tint(i, 0.23));
      }
      sphere(ctx, positions[i], radius, tint(i));
      dot(ctx, ...positions[i], radius * 0.37, e.ballColor);
    }
  }

  function multiplierScene(ctx, e, t, color) {
    const { waves, center, cups, ramp, triangle, size } = sceneMotion(e);
    const wave = waves.findLast(item => item.start <= t);
    const elapsed = t - wave.start;
    const markers = ['#70e1c4', '#db82d1', '#69e779', '#f4d66c', '#ffc489', '#8cc3ff', '#beacff', '#f9a0a9'];
    polyline(ctx, ramp, color(0.3, 0.94), 0.014);
    if (triangle.length) {
      ctx.fillStyle = '#fff1cb';
      ctx.beginPath();
      ctx.moveTo(...triangle[0]);
      ctx.lineTo(...triangle[1]);
      ctx.lineTo(...triangle[2]);
      ctx.fill();
    }

    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const [i, cup] of cups.entries()) {
      const active = wave.balls.some(ball => ball.bin === i && elapsed >= ball.lands && elapsed - ball.lands < 0.25);
      arc(ctx, cup.radius, 0, Math.PI, color(i / Math.max(1, cups.length - 1), active ? 1 : 0.81), active ? 0.018 : 0.013);
      const y = cup.y - center.y;
      dot(ctx, 0, y, cup.targetRadius, markers[i]);
      ctx.fillStyle = '#191324';
      const labelScale = cup.multiplier >= 100 ? 0.68 : cup.multiplier >= 10 ? 0.83 : 1;
      ctx.font = 'bold ' + cup.targetRadius * labelScale + 'px sans-serif';
      ctx.fillText('×' + cup.multiplier, 0, y + 0.001);
    }
    ctx.restore();

    for (const ball of wave.balls) {
      if (elapsed < ball.delay) continue;
      const age = elapsed - ball.lands;
      if (age < 0) {
        const time = elapsed - ball.delay;
        const position = physics.rampBallAt(ball, time);
        if (e.trailLength) {
          line(ctx, physics.rampBallAt(ball, Math.max(0, time - e.trailLength * 0.0009)), position,
            rgba(rgb(e.ballColor), 0.36), 0.026);
        }
        sphere(ctx, position, physics.ballRadiusAt(size, time), e.ballColor);
      } else if (age < 0.23) {
        spark(ctx, ...ball.landing, age / 0.23, color(ball.bin / Math.max(1, cups.length - 1), 1 - age / 0.23), 5);
      }
    }
  }

  function mosaicScene(ctx, e, t, color) {
    const { balls, radius, size, legs, pops } = sceneMotion(e);
    const ballRadius = physics.ballRadiusAt(size, t);
    const palette = palettes[e.palette];
    const rainbow = e.gradient && e.palette === 0 && e.startColor === palette.start && e.endColor === palette.end;
    const marbleColor = (marble, opacity = 1) => rainbow
      ? 'hsla(' + marble.hue + ',82%,47%,' + opacity + ')'
      : color(Math.min(1, marble.hue / 192), opacity);
    arc(ctx, 0.935, 0, TAU, color(0.9), 0.008);
    for (const marble of balls) {
      if (marble.popped <= t) continue;
      sphere(ctx, [marble.x, marble.y], radius, marbleColor(marble));
    }
    for (let i = pops.length - 1; i >= 0; i--) {
      const marble = pops[i];
      if (marble.popped > t) continue;
      if (marble.popped < t - 0.2) break;
      const age = (t - marble.popped) / 0.2;
      spark(ctx, marble.x, marble.y, age, marbleColor(marble, 1 - age), 5);
    }
    ballTrail(ctx, { legs, ball: ballRadius }, t, e.trailLength, opacity => color(0.78, opacity));
    sphere(ctx, physics.positionAt(legs, t), ballRadius, e.ballColor);
  }

  function draw(ctx, effect, frame) {
    const { width, height } = ctx.canvas;
    const start = rgb(effect.startColor);
    const end = rgb(effect.gradient ? effect.endColor : effect.startColor);
    const color = (u, alpha = 1) => rgba(start.map((value, i) => Math.round(value + (end[i] - value) * u)), alpha);
    ctx.fillStyle = effect.backgroundColor;
    ctx.fillRect(0, 0, width, height);
    const size = Math.min(width, height) * 0.495;
    ctx.save();
    ctx.translate(width * 0.5, height * 0.5);
    ctx.scale(size, size);
    ctx.lineCap = 'round';
    const t = frame / FPS * effect.speed;
    if (presets[effect.type].gap) ringScene(ctx, effect, t, color);
    else if (effect.type === 'fans') threadScene(ctx, effect, t, color);
    else if (effect.type === 'multipliers') multiplierScene(ctx, effect, t, color);
    else if (effect.type === 'mosaic') mosaicScene(ctx, effect, t, color);
    else if (effect.type === 'chords') lightScene(ctx, effect, t, color);
    ctx.restore();
  }

  const api = {
    FPS, FULL, TOP, OVERLAY, MIN_REGION_HEIGHT, presets, palettes,
    MAX_MULTIPLIER_LEVELS, MAX_LEVEL_MULTIPLIER, MAX_CHAINS, normalizeEffect, normalizeSettings, normalizeRect, splitRects,
    effectRect, effectFrames, activeChain, chainFor, chainFrames, planClip, frameInChain, createChainTimeline, draw
  };
  if (typeof module !== 'undefined') module.exports = api;
  else root.SatisfyingEngine = api;
})(globalThis);
