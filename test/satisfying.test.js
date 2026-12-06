const test = require('node:test');
const assert = require('node:assert/strict');
const { FPS, presets, normalizeSettings, normalizeEffect, splitRects, effectRect, effectFrames, chainFor, chainFrames, planClip, frameInChain, draw } = require('../app/renderer/satisfying-engine');
const physics = require('../app/renderer/satisfying-physics');

test('chain repeats, cuts on frame boundaries, and reports the next effect for the following clip', () => {
  const config = normalizeSettings({
    library: [
      { id: 'a', type: 'chords', seconds: 1 },
      { id: 'b', type: 'chords', seconds: 2 },
      { id: 'c', type: 'chords', seconds: 1 }
    ],
    order: ['a', 'b', 'c']
  });
  const chain = chainFor(config);
  const cut = planClip(chain, 0, 5 * FPS + 7);
  assert.deepEqual(cut.items.map(({ effect, frames }) => [effect.id, frames]), [
    ['a', 30], ['b', 60], ['c', 30], ['a', 30], ['b', 7]
  ]);
  assert.equal(cut.next, 2);
  assert.equal(planClip(chain, cut.next, 10).items[0].effect.id, 'c');
  assert.equal(planClip(chain, 0, 10).items[0].effect.id, 'a');
  assert.equal(planClip(chain, 0, 4 * FPS).next, 0);
  assert.deepEqual(frameInChain(chain, 5 * FPS + 6), { effect: chain[1], frame: 6 });
});

test('reference effects have bounded parameters and finite effects use their action length', () => {
  assert.equal(Object.values(presets).filter(preset => !preset.hidden).length, 7);
  const fast = normalizeEffect({ type: 'rings', speed: 2, seconds: 60 });
  const slow = normalizeEffect({ ...fast, speed: 0.5, seconds: 1 });
  assert.ok(effectFrames(fast) < effectFrames(slow));
  assert.equal(effectFrames(normalizeEffect({ type: 'chords', seconds: 4, speed: 2 })), 120);
  assert.ok(effectFrames(normalizeEffect({ type: 'rings' })) > 20 * FPS);
  const oldSettings = normalizeSettings();
  assert.deepEqual(chainFor(oldSettings), []);
  assert.equal(oldSettings.stories.enabled, false);
  assert.equal(oldSettings.cinema.mode, 'split');
  assert.deepEqual(normalizeSettings({ cinema: { effect: { x: 900, y: -10, width: 1080, height: 1080 } } }).cinema.effect,
    { x: 0, y: 0, width: 1080, height: 1080 });
  const saved = normalizeSettings({ library: [{ id: 'a', type: 'spikes' }, { id: 'b', type: 'fans' }], order: ['a', 'b'] });
  assert.equal(saved.library.length, 2);
  assert.deepEqual(chainFor(saved).map(effect => effect.type), ['fans']);
});

test('legacy orders migrate and named chains resolve independently with exact durations', () => {
  const library = [
    { id: 'a', type: 'chords', seconds: 1.5 },
    { id: 'b', type: 'chords', seconds: 2 }
  ];
  const legacy = normalizeSettings({ library, order: ['a', 'missing', 'a', 'b'] });
  assert.deepEqual(legacy.chains[0].order, ['a', 'a', 'b']);
  assert.equal(chainFrames(chainFor(legacy)), 5 * FPS);

  const config = normalizeSettings({
    ...legacy,
    chains: [...legacy.chains, { id: 'short', name: ' Short ', order: ['missing', 'b'] }],
    activeChainId: 'short'
  });
  assert.equal(config.chains[1].name, 'Short');
  assert.deepEqual(chainFor(config).map(effect => effect.id), ['b']);
  assert.equal(chainFrames(chainFor(config)), 2 * FPS);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(config))), config);
  assert.equal(normalizeSettings({ ...config, activeChainId: 'missing' }).activeChainId, legacy.activeChainId);
});

test('overlay keeps its own rectangle and moving the divider creates two adjacent export regions', () => {
  const overlay = { x: 118, y: 1200, width: 608, height: 416 };
  const restored = normalizeSettings({ stories: { mode: 'overlay', effect: overlay } }).stories;
  assert.deepEqual(effectRect(restored), overlay);
  const split = normalizeSettings({ stories: { ...restored, mode: 'split', ...splitRects(743) } }).stories;
  assert.deepEqual(split.base, { x: 0, y: 0, width: 1080, height: 744 });
  assert.deepEqual(effectRect(split), { x: 0, y: 744, width: 1080, height: 1176 });
  assert.deepEqual(effectRect({ ...split, mode: 'overlay' }), overlay);
  assert.equal(splitRects(-100).base.height, 40);
  assert.equal(splitRects(4000).effect.height, 40);
  assert.equal(normalizeSettings({ cinema: { mode: 'overlay' } }).cinema.mode, 'overlay');
});

test('legacy countdown entries become rings with the same visible counter and custom colors survive normalization', () => {
  const saved = normalizeSettings({ library: [{ id: 'legacy', type: 'counter', count: 25, name: 'Old' }], order: ['legacy'] });
  assert.equal(presets.counter, undefined);
  const [effect] = chainFor(saved);
  assert.equal(effect.type, 'rings');
  assert.equal(effect.showCounter, true);
  assert.equal(effect.count, 25);
  assert.equal(effect.name, 'Old');
  const edited = normalizeEffect({ ...effect, showCounter: false, gradient: false, startColor: '#12AABB',
    endColor: '#9da0f1', ballColor: '#5c17ad', backgroundColor: '#111820', launchAngle: 210, acceleration: 4.5 });
  assert.equal(edited.showCounter, false);
  assert.equal(edited.gradient, false);
  assert.equal(edited.startColor, '#12aabb');
  assert.equal(edited.ballColor, '#5c17ad');
  assert.equal(edited.launchAngle, 210);
  assert.equal(edited.acceleration, 4.5);
  assert.ok(normalizeEffect({ type: 'doubleRings', showCounter: true }).showCounter);
  assert.ok(normalizeEffect({ type: 'staggered', showCounter: true }).showCounter);
});

test('launch angle sets the initial flight and acceleration changes the ball speed independently of ring rotation', () => {
  const settings = normalizeEffect({ type: 'rings', launchAngle: 0, ringRotation: 0.8 });
  const fixed = physics.ringRun(settings);
  const accelerated = physics.ringRun({ ...settings, acceleration: 10 });
  const down = physics.ringRun({ ...settings, launchAngle: 90 });
  assert.ok(Math.abs(fixed.legs[0].vy) < 1e-8);
  assert.ok(Math.abs(down.legs[0].vx) < 1e-8 && down.legs[0].vy > 0);
  assert.equal(fixed.rings[0].spin, accelerated.rings[0].spin);
  assert.ok(accelerated.legs[0].end < fixed.legs[0].end);
  assert.ok(accelerated.legs[1].speed > accelerated.legs[0].speed);
});

test('rings clear without a position jump, including narrow rotating gaps and dense layers', () => {
  const arcs = [];
  let counter;
  const noop = () => {};
  const ctx = {
    canvas: { width: 640, height: 568 }, fillRect: noop, beginPath: noop, fill: noop, stroke: noop,
    moveTo: noop, lineTo: noop, translate: noop, scale: noop, save: noop, restore: noop,
    arc: (x, y, radius) => arcs.push({ x, y, radius }),
    fillText: value => { counter = Number(value); }
  };
  for (const [type, count, seed] of [['rings', 8, 625], ['doubleRings', 21, 31], ['staggered', 24, 71], ['counter', 48, 7]]) {
    const effect = normalizeEffect({ type, count, seed, gap: 16, speed: 2 });
    const run = physics.ringRun(effect);
    assert.ok(run.complete);
    assert.equal(run.contacts.filter(hit => hit.broke).length, count);
    assert.ok(run.rings.every((ring, i) => i === 0 || ring.spin > run.rings[i - 1].spin));
    for (const hit of run.contacts.filter(contact => contact.broke)) {
      const ring = run.rings[hit.ring];
      const offset = Math.atan2(hit.y, hit.x) - (ring.phase + ring.spin * hit.t);
      const difference = offset - run.period * Math.round(offset / run.period);
      assert.ok(Math.abs(difference) < run.gap / 2);
    }
    const frames = effectFrames(effect);
    const renderFrame = frame => {
      arcs.length = 0;
      draw(ctx, effect, frame);
      return arcs.at(-2);
    };
    for (const contact of run.contacts) {
      const frame = Math.floor(contact.t / effect.speed * FPS);
      const first = renderFrame(frame);
      const second = renderFrame(Math.min(frames - 1, frame + 1));
      assert.ok(Math.hypot(first.x - second.x, first.y - second.y) < 0.15);
    }
    const last = renderFrame(frames - 1);
    assert.ok(Math.hypot(last.x, last.y) > 0.95);
  }
  assert.equal(counter, 0);
});

test('all ring variants start with the openings at the top and reverse continuously at each break', () => {
  for (const type of ['rings', 'doubleRings', 'staggered']) {
    const effect = normalizeEffect({ type, count: 6, reverseOnBreak: true, gap: 44, launchAngle: 220 });
    const run = physics.ringRun(effect);
    const breaks = run.contacts.filter(contact => contact.broke);
    assert.ok(run.complete);
    assert.ok(run.rings.every(ring => Math.abs(ring.phase + Math.PI / 2) < 0.15));
    assert.equal(run.turns.length, 1 + breaks.length);
    for (const [i, hit] of breaks.entries()) {
      const current = physics.ringRotationAt(run, hit.t);
      const before = physics.ringRotationAt(run, hit.t - 0.0001);
      const after = physics.ringRotationAt(run, hit.t + 0.0001);
      assert.equal(Math.sign(current - before), i % 2 === 0 ? 1 : -1);
      assert.equal(Math.sign(after - current), i % 2 === 0 ? -1 : 1);
      assert.ok(Math.abs(before - after) < 1e-8);
      const ring = run.rings[hit.ring];
      const offset = Math.atan2(hit.y, hit.x) - (ring.phase + ring.spin * current);
      assert.ok(Math.abs(offset - run.period * Math.round(offset / run.period)) < run.gap / 2);
    }
    const fixed = physics.ringRun({ ...effect, reverseOnBreak: false });
    assert.equal(physics.ringRotationAt(fixed, 19.3), 19.3);
  }
});

test('ring collisions use the growing ball radius and growth stops at the limit for the gap', () => {
  const effect = normalizeEffect({ count: 8, gap: 16, launchAngle: 140, ballGrowth: 12, acceleration: 9, reverseOnBreak: true });
  const run = physics.ringRun(effect);
  assert.ok(run.complete);
  assert.equal(physics.ringBallRadius(run, 0), run.ball);
  assert.ok(physics.ringBallRadius(run, 1) > run.ball);
  assert.ok(physics.ringBallRadius(run, 90) <= run.ball * 2);
  assert.equal(physics.ringBallRadius(run, 90), run.ballLimit);
  for (const contact of run.contacts) {
    const radius = physics.ringBallRadius(run, contact.t);
    const wall = run.rings[contact.ring].radius - run.stroke / 2;
    assert.ok(Math.abs(Math.hypot(contact.x, contact.y) + radius - wall) < 1e-7);
  }
});

test('ring thickness and spacing change the geometry used by collisions and constrain dense layouts', () => {
  const effect = normalizeEffect({ count: 8, gap: 54 });
  const defaults = physics.ringRun(effect);
  const thicker = physics.ringRun({ ...effect, ringThickness: 1.5 });
  const closer = physics.ringRun({ ...effect, ringSpacing: 0.6 });
  const pitch = run => run.rings[1].radius - run.rings[0].radius;
  assert.equal(effect.ringThickness, 1);
  assert.equal(effect.ringSpacing, 1);
  assert.ok(Math.abs(thicker.stroke - defaults.stroke * 1.5) < 1e-8);
  assert.equal(pitch(thicker), pitch(defaults));
  assert.ok(Math.abs(pitch(closer) - pitch(defaults) * 0.6) < 1e-8);
  for (const run of [thicker, closer]) {
    const hit = run.contacts[0];
    assert.ok(Math.abs(Math.hypot(hit.x, hit.y) + run.ball + run.stroke / 2 - run.rings[0].radius) < 1e-7);
  }
  const dense = physics.ringRun(normalizeEffect({ count: 96, gap: 16, ringThickness: 3, ringSpacing: 0.35, ballGrowth: 15 }));
  assert.ok(dense.complete);
  assert.ok(dense.stroke < pitch(dense));
});

test('expanded effect settings reach the simulation and wide rings fit the preview', () => {
  const effect = normalizeEffect({
    count: 160, ringThickness: 6, ringSpacing: 2, ringRotation: 4, speed: 4, bounceSpread: 75,
    gap: 150, ballGrowth: 30, acceleration: 30, trailLength: 200
  });
  const run = physics.ringRun(effect);
  assert.equal(run.rings.length, 160);
  assert.equal(effect.ringThickness, 6);
  assert.equal(effect.ringSpacing, 2);
  assert.equal(effect.speed, 4);
  assert.equal(effect.bounceSpread, 75);
  assert.ok(run.viewScale < 1);
  assert.ok((run.rings.at(-1).radius + run.stroke / 2) * run.viewScale <= 0.96 + 1e-8);
  assert.ok(run.complete);

  const levels = normalizeEffect({
    type: 'multipliers', count: 16, levels: 8, levelMultipliers: Array(8).fill(999), waveLimit: 192
  });
  assert.equal(levels.count, 16);
  const multipliers = physics.multiplierRun({ ...levels, count: 2 });
  assert.equal(multipliers.cups.length, 8);
  assert.equal(multipliers.waves[0].total, 999);
  assert.equal(multipliers.waves[1].count, 192);
  assert.equal(effectFrames(normalizeEffect({ type: 'chords', seconds: 180 })), 180 * FPS);
});

test('mosaic pops every marble and only reflects at a marble in bounce mode', () => {
  for (const mosaicCollision of ['through', 'bounce']) {
    const effect = normalizeEffect({ type: 'mosaic', count: 16, seed: 51, mosaicCollision });
    const run = physics.mosaicRun(effect);
    assert.ok(run.complete);
    assert.equal(run.pops.length, run.balls.length);
    assert.equal(new Set(run.pops).size, run.pops.length);
    const contact = run.legs.findIndex(flight => flight.end === run.pops[0].popped);
    const incoming = run.legs[contact];
    const outgoing = run.legs[contact + 1];
    const difference = Math.hypot(incoming.vx - outgoing.vx, incoming.vy - outgoing.vy);
    assert.ok(mosaicCollision === 'through' ? difference < 1e-8 : difference > 0.01);
    assert.ok(Math.hypot(...physics.positionAt(run.legs, run.end)) <= 0.935 - run.ballRadius + 1e-7);
  }
});

test('thread cuts remove a player only after losing their last thread and leave one winner', () => {
  const effect = normalizeEffect({ type: 'fans', count: 4, seed: 48, threadAcceleration: 2.5 });
  const run = physics.threadRun(effect);
  assert.ok(run.winner >= 0);
  assert.equal(run.players.filter(player => player.lost === Infinity).length, 1);
  assert.equal(run.players[run.winner].lost, Infinity);
  assert.ok(run.players.some(player => player.threads.length > 10));
  for (const [i, player] of run.players.entries()) {
    const intact = player.threads.filter(thread => thread.cut === Infinity).length;
    for (const thread of player.threads.filter(thread => Number.isFinite(thread.cut))) {
      assert.ok(thread.cut >= thread.born && thread.breakAt.every(Number.isFinite));
    }
    if (i !== run.winner) assert.equal(intact, 0);
  }
  const faster = physics.threadRun({ ...effect, acceleration: 15 });
  assert.ok(faster.end < run.end);
});

test('bounce spread changes the outgoing angle within its limit and repeats with the same seed', () => {
  const effect = normalizeEffect({ type: 'rings', launchAngle: 0, gap: 18 });
  const still = physics.ringRun(effect);
  const draft = { ...effect, bounceSpread: 32 };
  const varied = physics.ringRun(draft);
  assert.equal(varied.contacts[0].broke, false);
  assert.deepEqual(varied.contacts[0], still.contacts[0]);
  const angle = flight => Math.atan2(flight.vy, flight.vx);
  const difference = angle(varied.legs[1]) - angle(still.legs[1]);
  assert.ok(Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference))) <= 32 * Math.PI / 180 + 1e-8);
  assert.notDeepEqual(varied.legs[1], still.legs[1]);
  assert.deepEqual(varied.contacts, physics.ringRun(draft).contacts);
});

test('non-ring effects vary their trajectories by default and respect zero bounce spread', () => {
  const trajectories = {
    chords: effect => physics.chordRun(effect).legs,
    mosaic: effect => physics.mosaicRun(effect).legs,
    fans: effect => physics.threadRun(effect).players[0].frames,
    multipliers: effect => physics.multiplierRun(effect).waves[0].balls[0].samples
  };
  for (const [type, trajectory] of Object.entries(trajectories)) {
    const effect = normalizeEffect({ type, seed: 2 });
    const fixed = normalizeEffect({ ...effect, bounceSpread: 0 });
    assert.ok(effect.bounceSpread > 0, type);
    assert.equal(fixed.bounceSpread, 0, type);
    const varied = trajectory(effect);
    assert.notDeepEqual(varied, trajectory(fixed), type);
    assert.deepEqual(varied, trajectory(effect), type);
  }
});

test('ball growth changes collision geometry in every non-ring effect', () => {
  const grown = type => normalizeEffect({ type, seed: 2, ballGrowth: 30 });
  const chords = physics.chordRun(grown('chords'));
  const { t, x, y } = chords.contacts[1];
  assert.ok(Math.abs(Math.hypot(x, y) + physics.ballRadiusAt(chords.size, t) - 0.887) < 1e-6);

  const mosaic = physics.mosaicRun(grown('mosaic'));
  const marble = mosaic.pops[0];
  const [ballX, ballY] = physics.positionAt(mosaic.legs, marble.popped);
  const contact = mosaic.radius + physics.ballRadiusAt(mosaic.size, marble.popped);
  assert.ok(Math.abs(Math.hypot(ballX - marble.x, ballY - marble.y) - contact) < 1e-6);

  const threads = physics.threadRun(grown('fans'));
  assert.ok(threads.winner >= 0);
  assert.notDeepEqual(threads.players[0].frames, physics.threadRun({ ...grown('fans'), ballGrowth: 0 }).players[0].frames);

  const multipliers = physics.multiplierRun(grown('multipliers'));
  const ball = multipliers.waves[0].balls[0];
  const cup = multipliers.cups[ball.bin];
  const landingRadius = Math.hypot(ball.landing[0] - cup.x, ball.landing[1] - cup.y) - cup.targetRadius;
  assert.ok(landingRadius > multipliers.size.ball && landingRadius <= multipliers.size.ballLimit + 1e-6);
});

test('waves multiply only at contact with a custom level marker and wait for every ball', () => {
  const effect = normalizeEffect({ type: 'multipliers', count: 6, seed: 5, waveLimit: 64, levels: 5, levelMultipliers: [4, 2, 8, 3, 5] });
  const { waves, cups, ballRadius } = physics.multiplierRun(effect);
  assert.equal(waves.length, 6);
  assert.equal(waves[0].count, 1);
  assert.deepEqual(cups.map(cup => cup.multiplier), [4, 2, 8, 3, 5]);
  for (const [i, wave] of waves.entries()) {
    assert.equal(wave.total, wave.balls.reduce((sum, ball) => sum + cups[ball.bin].multiplier, 0));
    for (const ball of wave.balls) {
      assert.ok(ball.bin >= 0 && ball.bin < 5);
      assert.ok(physics.rampBallAt(ball, 0)[0] > 0.8);
      const marker = cups[ball.bin];
      const impact = Math.hypot(ball.landing[0] - marker.x, ball.landing[1] - marker.y);
      assert.ok(Math.abs(impact - (marker.targetRadius + ballRadius)) < 0.0001);
      assert.ok(ball.lands > ball.exit.time + ball.delay);
      assert.ok(wave.end > wave.start + ball.lands);
      const atLaunch = physics.rampBallAt(ball, ball.exit.time);
      const before = physics.rampBallAt(ball, ball.exit.time - 0.0001);
      assert.ok(Math.hypot(atLaunch[0] - before[0], atLaunch[1] - before[1]) < 0.001);
    }
    if (i < waves.length - 1) {
      assert.equal(waves[i + 1].count, Math.min(effect.waveLimit, wave.total));
      assert.equal(waves[i + 1].start, wave.end);
    }
  }
});

test('the centered upper triangle can deflect a ball and disappears with its collider when disabled', () => {
  const effect = normalizeEffect({ type: 'multipliers', seed: 2, count: 1 });
  const withTriangle = physics.multiplierRun(effect);
  const withoutTriangle = physics.multiplierRun({ ...effect, showTriangle: false });
  assert.equal(withTriangle.triangle[0][0], -withTriangle.triangle[1][0]);
  assert.equal(withTriangle.triangle[2][0], 0);
  assert.ok(withTriangle.triangle.every(([, y]) => y < -0.5));
  assert.deepEqual(withoutTriangle.triangle, []);
  const first = withTriangle.waves[0].balls[0];
  const second = withoutTriangle.waves[0].balls[0];
  assert.ok(first.impacts.length > 0);
  assert.equal(second.impacts.length, 0);
  assert.notDeepEqual(first.samples, second.samples);
});
