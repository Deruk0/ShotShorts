(function (root) {
  'use strict';

  const TAU = Math.PI * 2;
  const EPSILON = 1e-8;
  const SIMULATION_HZ = 60;
  const MAX_BALL_SPEED = 3.2;

  function point(angle, radius) {
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }

  function angleBetween(a, b, period = TAU) {
    const delta = a - b;
    return delta - period * Math.round(delta / period);
  }

  function rayCircle(body, x, y, radius, inside) {
    const dx = body.x - x;
    const dy = body.y - y;
    const speed2 = body.vx ** 2 + body.vy ** 2;
    if (speed2 <= EPSILON * EPSILON) return Infinity;
    const dot = dx * body.vx + dy * body.vy;
    const offset = dx * dx + dy * dy - radius * radius;
    const discriminant = dot * dot - speed2 * offset;
    if (discriminant < 0 || (!inside && dot >= 0)) return Infinity;
    const time = ((inside ? 1 : -1) * Math.sqrt(discriminant) - dot) / speed2;
    return Math.max(0, time);
  }

  function launch(x, y, angle, speed) {
    const [vx, vy] = point(angle, speed);
    return { x, y, vx, vy };
  }

  function move(body, seconds) {
    body.x += body.vx * seconds;
    body.y += body.vy * seconds;
  }

  function reflect(body, normalX, normalY) {
    const component = body.vx * normalX + body.vy * normalY;
    body.vx -= 2 * component * normalX;
    body.vy -= 2 * component * normalY;
  }

  function randomStream(seed) {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  function scatterBounce(body, nx, ny, degrees, random) {
    if (!degrees) return;
    const speed = Math.hypot(body.vx, body.vy);
    const angle = Math.atan2(nx * body.vy - ny * body.vx, nx * body.vx + ny * body.vy);
    const limit = Math.PI / 2 - 0.045;
    const spread = (random() * 2 - 1) * degrees * Math.PI / 180;
    const output = Math.max(-limit, Math.min(limit, angle + spread));
    const [normal, tangent] = point(output, speed);
    body.vx = nx * normal - ny * tangent;
    body.vy = ny * normal + nx * tangent;
  }

  function wallBounce(body, radius, radialSpeed = 0) {
    const angle = Math.atan2(body.y, body.x);
    const [nx, ny] = point(angle, 1);
    reflect(body, nx, ny);
    body.vx += 2 * radialSpeed * nx;
    body.vy += 2 * radialSpeed * ny;
    body.x = nx * (radius - EPSILON);
    body.y = ny * (radius - EPSILON);
    return angle;
  }

  function travelTime(elapsed, speed, rate) {
    if (!rate || speed >= MAX_BALL_SPEED) return elapsed;
    const untilCap = Math.log(MAX_BALL_SPEED / speed) / rate;
    return Math.expm1(rate * Math.min(elapsed, untilCap)) / rate
      + Math.max(0, elapsed - untilCap) * MAX_BALL_SPEED / speed;
  }

  function elapsedTime(travel, speed, rate) {
    if (!rate || speed >= MAX_BALL_SPEED) return travel;
    const untilCap = Math.log(MAX_BALL_SPEED / speed) / rate;
    const travelToCap = Math.expm1(rate * untilCap) / rate;
    return travel <= travelToCap ? Math.log1p(travel * rate) / rate
      : untilCap + (travel - travelToCap) * speed / MAX_BALL_SPEED;
  }

  function appendFlight(legs, body, start, travel, rate = 0) {
    const speed = Math.hypot(body.vx, body.vy);
    const duration = elapsedTime(travel, speed, rate);
    const end = start + duration;
    legs.push({ ...body, start, end, rate, speed });
    move(body, travel);
    if (rate && speed < MAX_BALL_SPEED) {
      const gain = Math.exp(Math.min(duration * rate, Math.log(MAX_BALL_SPEED / speed)));
      body.vx *= gain;
      body.vy *= gain;
    }
    return end;
  }

  function positionAt(legs, time) {
    let low = 0;
    let high = legs.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (legs[middle].end < time) low = middle + 1;
      else high = middle;
    }
    const leg = legs[low];
    const elapsed = Math.max(0, Math.min(time, leg.end) - leg.start);
    const travel = travelTime(elapsed, leg.speed, leg.rate);
    return [leg.x + leg.vx * travel, leg.y + leg.vy * travel];
  }

  function ballRadiusAt(run, time) {
    return Math.min(run.ballLimit, run.ball * Math.exp(run.growth * time));
  }

  function ballSize(effect, ball, ballLimit = ball * 2) {
    return { ball, ballLimit, growth: effect.ballGrowth / 100 || 0 };
  }

  function marbleContact(body, marble, radius, size, time, rate) {
    const ball = ballRadiusAt(size, time);
    if (!size.growth || ball >= size.ballLimit) {
      return rayCircle(body, marble.x, marble.y, radius + ball, false);
    }

    const dx = body.x - marble.x;
    const dy = body.y - marble.y;
    if (Math.hypot(dx, dy) <= radius + ball) return 0;
    const speed = Math.hypot(body.vx, body.vy);
    const closest = Math.max(0, -(dx * body.vx + dy * body.vy) / speed ** 2);
    const touches = travel => Math.hypot(dx + body.vx * travel, dy + body.vy * travel)
      <= radius + ballRadiusAt(size, time + elapsedTime(travel, speed, rate));
    if (!touches(closest)) return Infinity;

    let before = 0;
    let after = closest;
    for (let step = 0; step < 26; step++) {
      const middle = (before + after) / 2;
      if (touches(middle)) after = middle;
      else before = middle;
    }
    return after;
  }

  function rotationClock(turn, time) {
    return turn.clock + (time - turn.time) * turn.direction;
  }

  function ringRotationAt(run, time) {
    let low = 0;
    let high = run.turns.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (run.turns[middle].time <= time) low = middle;
      else high = middle - 1;
    }
    return rotationClock(run.turns[low], time);
  }

  function circleWallContact(body, run, time, wall, acceleration) {
    const radius = ballRadiusAt(run, time);
    const estimate = rayCircle(body, 0, 0, wall - radius, true);
    if (!run.growth || radius >= run.ballLimit) return estimate;

    const speed = Math.hypot(body.vx, body.vy);
    let inside = 0;
    let outside = estimate;
    // Measure against the radius at impact, including the growth during flight.
    for (let step = 0; step < 26; step++) {
      const travel = (inside + outside) / 2;
      const ball = ballRadiusAt(run, time + elapsedTime(travel, speed, acceleration));
      const distance = Math.hypot(body.x + body.vx * travel, body.y + body.vy * travel);
      if (distance + ball < wall) inside = travel;
      else outside = travel;
    }
    return outside;
  }

  function ringRun(effect) {
    const count = effect.count;
    const period = effect.type === 'doubleRings' ? Math.PI : TAU;
    const gap = effect.gap * Math.PI / 180;
    const defaultSpacing = 0.63 / Math.max(1, count - 1);
    const spacing = defaultSpacing * (count > 1 ? effect.ringSpacing : 1);
    const outerSpan = spacing * (count - 1);
    const innerRadius = Math.max(0.17, Math.min(0.25, 0.93 - outerSpan));
    const gapSine = Math.sin(gap / 2);
    const defaultStroke = Math.min(0.033, defaultSpacing * 0.56, gapSine * 0.24 * 0.42);
    // At the mouth of a ring, the ball and the rounded tip of the stroke
    // must fit at the same time. Leave clearance at the smallest ring.
    const gapCapacity = innerRadius * gapSine / (1 + gapSine);
    const stroke = Math.min(defaultStroke * effect.ringThickness, spacing * 0.9, gapCapacity * 1.58);
    const openingWidth = gapSine * (innerRadius - 0.01);
    const ballCapacity = gapCapacity * 0.97 - stroke / 2;
    const ball = Math.min(0.022, Math.max(0.0045, spacing * 0.35), openingWidth * 0.5, ballCapacity);
    const phase = -Math.PI / 2 - Math.PI / 24;
    const rings = Array.from({ length: count }, (_, i) => ({
      radius: innerRadius + spacing * i,
      phase,
      spin: (0.48 + (effect.type === 'staggered' ? 0.07 : 0.045) * i / (1 + i / 24)) * effect.ringRotation,
      cleared: Infinity
    }));
    const launchScale = innerRadius / 0.25;
    const body = launch(-0.027 * launchScale, 0.096 * launchScale, effect.launchAngle * Math.PI / 180, 0.91);
    const rate = effect.acceleration / 100;
    const random = randomStream(effect.seed);
    const legs = [];
    const contacts = [];
    const turns = [{ time: 0, clock: 0, direction: 1 }];
    const run = {
      rings, legs, contacts, turns, ball, gap, period, stroke,
      viewScale: Math.min(1, 0.96 / (innerRadius + outerSpan + stroke / 2)),
      growth: (effect.ballGrowth || 0) / 100,
      ballLimit: Math.min(ball * 2, openingWidth * 0.70, ballCapacity)
    };
    const timeLimit = Math.max(7200, count * 90);
    let time = 0;
    for (const [index, ring] of rings.entries()) {
      const wall = ring.radius - stroke / 2;
      while (time < timeLimit) {
        const dt = circleWallContact(body, run, time, wall, rate);
        time = appendFlight(legs, body, time, dt, rate);
        const radius = ballRadiusAt(run, time);
        const boundary = wall - radius;
        const angle = Math.atan2(body.y, body.x);
        const turn = turns.at(-1);
        const clock = rotationClock(turn, time);
        const edge = angleBetween(angle, ring.phase + ring.spin * clock, period);
        const clearance = Math.asin(Math.min(0.85, (radius + stroke / 2) / boundary));
        if (Math.abs(edge) < gap / 2 - clearance) {
          ring.cleared = time;
          contacts.push({ t: time, x: body.x, y: body.y, ring: index, broke: true });
          if (effect.reverseOnBreak) turns.push({ time, clock, direction: -turn.direction });
          break;
        }
        wallBounce(body, boundary, radius < run.ballLimit ? -run.growth * radius : 0);
        // The spinning surface transfers a small amount of momentum at impact.
        const tx = -Math.sin(angle);
        const ty = Math.cos(angle);
        const drag = (turn.direction * ring.spin * boundary - body.vx * tx - body.vy * ty) * 0.027;
        const speed = Math.hypot(body.vx, body.vy);
        body.vx += tx * drag;
        body.vy += ty * drag;
        const ratio = speed / Math.hypot(body.vx, body.vy);
        body.vx *= ratio;
        body.vy *= ratio;
        scatterBounce(body, -ty, tx, effect.bounceSpread, random);
        contacts.push({ t: time, x: body.x, y: body.y, ring: index, broke: false });
      }
      if (!Number.isFinite(ring.cleared)) break;
    }
    const complete = Number.isFinite(rings.at(-1).cleared);
    return {
      ...run,
      end: complete ? appendFlight(legs, body, time, 0.62) : time, complete
    };
  }

  function marbles(count) {
    const columns = Math.max(8, count);
    const step = 1.75 / columns;
    const radius = step * 0.43;
    const balls = [];
    for (let row = -columns; row <= columns; row++) {
      for (let column = -columns; column <= columns; column++) {
        const x = (column + (row & 1) * 0.5) * step;
        const y = row * step * Math.sqrt(3) / 2;
        const radial = Math.hypot(x, y);
        if (radial > 0.91 - radius || radial < 0.18) continue;
        balls.push({ x, y, hue: 24 * Math.floor((radial - 0.14) * 11), popped: Infinity });
      }
    }
    return { balls, radius };
  }

  function mosaicRun(effect) {
    const { balls, radius } = marbles(effect.count);
    const ballRadius = Math.min(0.032, radius * 1.05);
    const size = ballSize(effect, ballRadius);
    const boundary = 0.935;
    const body = launch(0, 0.038, effect.launchAngle * Math.PI / 180, 1.16);
    const rate = effect.acceleration / 100;
    const random = randomStream(effect.seed);
    const legs = [];
    const pops = [];
    const remaining = new Set(balls);
    let time = 0;
    while (remaining.size && time < 3600) {
      let next = null;
      let duration = circleWallContact(body, size, time, boundary, rate);
      for (const marble of remaining) {
        const hit = marbleContact(body, marble, radius, size, time, rate);
        if (hit < duration) {
          duration = hit;
          next = marble;
        }
      }
      time = appendFlight(legs, body, time, duration, rate);
      if (next) {
        next.popped = time;
        pops.push(next);
        remaining.delete(next);
        if (effect.mosaicCollision === 'bounce') {
          const dx = body.x - next.x;
          const dy = body.y - next.y;
          const distance = Math.hypot(dx, dy);
          if (distance > EPSILON && body.vx * dx + body.vy * dy < 0) {
            reflect(body, dx / distance, dy / distance);
            scatterBounce(body, dx / distance, dy / distance, effect.bounceSpread, random);
          }
        }
      } else {
        // The circular rail has shallow facets. They keep repeated wall hits
        // from trapping the ball in the same chord without steering to a target.
        const angle = Math.atan2(body.y, body.x);
        const wall = boundary - ballRadiusAt(size, time);
        const facet = Math.round(angle * 73 / TAU) * TAU / 73;
        const [nx, ny] = point(facet, 1);
        if (body.vx * nx + body.vy * ny > 0.09) reflect(body, nx, ny);
        else wallBounce(body, wall);
        scatterBounce(body, -Math.cos(angle), -Math.sin(angle), effect.bounceSpread, random);
        body.x *= 1 - EPSILON;
        body.y *= 1 - EPSILON;
      }
    }
    const final = time + 0.65;
    while (time < final) {
      const hit = circleWallContact(body, size, time, boundary, 0);
      time = appendFlight(legs, body, time, Math.min(hit, final - time));
      if (time < final) {
        const angle = wallBounce(body, boundary - ballRadiusAt(size, time));
        scatterBounce(body, -Math.cos(angle), -Math.sin(angle), effect.bounceSpread, random);
      }
    }
    return { balls, radius, ballRadius, size, legs, pops, complete: !remaining.size, end: final };
  }

  function crossed(ax, ay, bx, by, cx, cy, dx, dy) {
    const ux = bx - ax;
    const uy = by - ay;
    const vx = dx - cx;
    const vy = dy - cy;
    const cross = ux * vy - uy * vx;
    if (Math.abs(cross) < EPSILON) return false;
    const a = ((cx - ax) * vy - (cy - ay) * vx) / cross;
    const b = ((cx - ax) * uy - (cy - ay) * ux) / cross;
    return a >= 0 && a <= 1 && b >= 0 && b <= 1;
  }

  function nearLine(px, py, ax, ay, bx, by, radius) {
    const dx = bx - ax;
    const dy = by - ay;
    const length2 = dx * dx + dy * dy;
    if (length2 < 0.006) return false;
    const u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
    return (px - ax - dx * u) ** 2 + (py - ay - dy * u) ** 2 < radius * radius;
  }

  function addThreads(player, angle, time) {
    const divisions = 54;
    const step = TAU / divisions;
    const previous = player.lastContact;
    const distance = previous === null ? 0 : angleBetween(angle, previous);
    const n = Math.max(1, Math.ceil(Math.abs(distance) / step));
    for (let i = 0; i <= n; i++) {
      const theta = previous === null ? angle : previous + distance * i / n;
      const slot = ((Math.round(theta / step) % divisions) + divisions) % divisions;
      if (player.used.has(slot)) continue;
      player.used.add(slot);
      const [x, y] = point(theta, 0.91);
      const thread = { x, y, born: time + 0.32 * i / n, cut: Infinity };
      player.threads.push(thread);
      player.intact.push(thread);
    }
    player.lastContact = angle;
  }

  function threadRun(effect) {
    const radius = 0.024;
    const size = ballSize(effect, radius);
    const boundary = 0.91;
    const players = Array.from({ length: effect.count }, (_, id) => {
      const phase = effect.launchAngle * Math.PI / 180 + id * TAU / effect.count;
      const [x, y] = point(phase, 0.82 + Math.sin(id * 1.44 + effect.seed * 0.23) * 0.016);
      return {
        ...launch(x, y, phase + 1.53 + Math.sin(id * 1.83 + effect.seed * 0.79) * 0.06, 0.48 + id * 0.044),
        lastContact: null, used: new Set(), threads: [], intact: [], frames: [x, y], lost: Infinity,
        random: randomStream(effect.seed + id * 65537)
      };
    });
    const maximum = 480 * SIMULATION_HZ;
    const dt = 1 / SIMULATION_HZ;
    let end = maximum * dt;
    let winner = -1;
    for (let index = 1; index <= maximum; index++) {
      const time = index * dt;
      const contactRadius = ballRadiusAt(size, time);
      const wall = boundary - contactRadius;
      const alive = players.filter(player => player.lost === Infinity);
      for (const player of alive) {
        player.previousX = player.x;
        player.previousY = player.y;
        const speed = Math.hypot(player.vx, player.vy);
        const gain = Math.min(MAX_BALL_SPEED, speed * Math.exp(effect.acceleration / 100 * dt)) / speed;
        player.vx *= gain;
        player.vy *= gain;
        const hit = rayCircle(player, 0, 0, wall, true) < dt
          ? circleWallContact(player, size, time - dt, boundary, 0) : Infinity;
        move(player, Math.min(hit, dt));
        if (hit < dt) {
          const angle = wallBounce(player, boundary - ballRadiusAt(size, time - dt + hit));
          scatterBounce(player, -Math.cos(angle), -Math.sin(angle), effect.bounceSpread, player.random);
          if (alive.length > 1) addThreads(player, angle, time - dt + hit);
          move(player, dt - hit);
        }
        if (index % 2 === 0) player.frames.push(player.x, player.y);
      }
      if (alive.length === 1) continue;
      const cuts = [];
      for (const owner of alive) {
        for (const thread of owner.intact) {
          if (thread.born > time) continue;
          for (const rival of alive) {
            if (rival === owner) continue;
            if (nearLine(rival.x, rival.y, owner.x, owner.y, thread.x, thread.y, contactRadius)
              || crossed(rival.previousX, rival.previousY, rival.x, rival.y, owner.x, owner.y, thread.x, thread.y)) {
              cuts.push({ owner, rival, thread });
            }
          }
        }
      }
      let survivors = alive.length;
      for (const { owner, rival, thread } of cuts) {
        if (thread.cut !== Infinity || owner.lost !== Infinity || rival.lost !== Infinity) continue;
        thread.cut = time;
        thread.breakAt = [rival.x, rival.y];
        owner.intact = owner.intact.filter(item => item !== thread);
        if (!owner.intact.length) {
          owner.lost = time;
          survivors--;
        }
      }
      if (survivors === 1) {
        winner = players.findIndex(player => player.lost === Infinity);
        end = time + 0.85;
        // Keep the winning ball in motion for the final beat.
        for (let frame = index + 1; frame <= Math.ceil(end * SIMULATION_HZ); frame++) {
          const player = players[winner];
          const start = (frame - 1) * dt;
          const hit = circleWallContact(player, size, start, boundary, 0);
          move(player, Math.min(hit, dt));
          if (hit < dt) {
            const angle = wallBounce(player, boundary - ballRadiusAt(size, start + hit));
            scatterBounce(player, -Math.cos(angle), -Math.sin(angle), effect.bounceSpread, player.random);
            move(player, dt - hit);
          }
          if (frame % 2 === 0) player.frames.push(player.x, player.y);
        }
        break;
      }
    }
    return { players, radius, size, winner, end, frameRate: SIMULATION_HZ / 2 };
  }

  function chordRun(effect) {
    const radius = 0.865;
    const size = ballSize(effect, 0.022);
    const boundary = radius + size.ball;
    const phase = effect.launchAngle * Math.PI / 180;
    const [x, y] = point(phase, radius);
    const [nextX, nextY] = point(phase + 2.75, radius);
    const body = launch(x, y, Math.atan2(nextY - y, nextX - x), Math.hypot(nextX - x, nextY - y) * 1.18);
    const random = randomStream(effect.seed);
    const legs = [];
    const contacts = [{ t: 0, x, y }];
    const end = effect.seconds * effect.speed;
    const rate = effect.acceleration / 100;
    let time = 0;
    while (time < end) {
      time = appendFlight(legs, body, time, circleWallContact(body, size, time, boundary, rate), rate);
      const angle = wallBounce(body, boundary - ballRadiusAt(size, time));
      scatterBounce(body, -Math.cos(angle), -Math.sin(angle), effect.bounceSpread, random);
      contacts.push({ t: time, x: body.x, y: body.y });
    }
    return { legs, contacts, end, size };
  }

  const CUP_CENTER = { x: -0.045, y: 0.02 };
  const OUTER_CUP_RADIUS = 0.655;
  const TRIANGLE = [[-0.105, -0.765], [0.105, -0.765], [0, -0.575]];
  const RAMP_RELEASE = 4.20;
  const RAMP_BALL_RADIUS = 0.026;
  const RAMP_GRAVITY = 2.75;
  const FLIGHT_STEP = 1 / 120;
  const FLIGHT_SAMPLE_RATE = 30;
  const FLIGHT_LIMIT = 40;
  const GRID_SIZE = 0.14;

  function rampPoint(angle, inset = 0) {
    const radius = 0.925 + angle / TAU * (OUTER_CUP_RADIUS - 0.925) - inset;
    const [x, y] = point(angle, radius);
    return [CUP_CENTER.x + x, CUP_CENTER.y + y];
  }

  function rampFlight(entrySpeed, size, from = 0, age = 0) {
    const samples = [];
    let time = 0;
    let previous = rampPoint(from, ballRadiusAt(size, age));
    for (let i = 0; i <= 96; i++) {
      const [x, y] = rampPoint(from + (RAMP_RELEASE - from) * i / 96, ballRadiusAt(size, age + time));
      const speed = Math.sqrt(Math.max(0.13, entrySpeed ** 2 + 2 * RAMP_GRAVITY * 0.46 * (y - CUP_CENTER.y)));
      const previousSpeed = samples.at(-1)?.speed || speed;
      time += 2 * Math.hypot(x - previous[0], y - previous[1]) / (speed + previousSpeed);
      samples.push({ x, y, time, speed });
      previous = [x, y];
    }
    return samples;
  }

  function release(ramp) {
    const exit = ramp.at(-1);
    const before = ramp.at(-2);
    const angle = Math.atan2(exit.y - before.y, exit.x - before.x);
    return launch(exit.x, exit.y, angle, exit.speed);
  }

  function railPosition(samples, time) {
    const i = Math.max(1, samples.findIndex(sample => sample.time >= time));
    const a = samples[i - 1];
    const b = samples[i];
    const fraction = Math.max(0, (time - a.time) / (b.time - a.time));
    return [a.x + (b.x - a.x) * fraction, a.y + (b.y - a.y) * fraction];
  }

  function addSurface(grid, points, kind, maxRadius) {
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i - 1];
      const [endX, endY] = points[i];
      const length = Math.hypot(endX - x, endY - y);
      const dx = (endX - x) / length;
      const dy = (endY - y) / length;
      const segment = { x, y, endX, endY, dx, dy, length, kind };
      const pad = maxRadius + 0.045;
      for (let col = Math.floor((Math.min(x, endX) - pad) / GRID_SIZE); col <= Math.floor((Math.max(x, endX) + pad) / GRID_SIZE); col++) {
        for (let row = Math.floor((Math.min(y, endY) - pad) / GRID_SIZE); row <= Math.floor((Math.max(y, endY) + pad) / GRID_SIZE); row++) {
          const key = col * 100 + row;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(segment);
        }
      }
    }
  }

  function segmentImpact(body, segment, limit, radius) {
    const { x, y, endX, endY, dx, dy, length } = segment;
    const across = (body.x - x) * -dy + (body.y - y) * dx;
    const speed = body.vx * -dy + body.vy * dx;
    const side = Math.sign(across) || 1;
    let best = null;
    if (speed * side < -EPSILON) {
      const travel = Math.max(0, (radius - across * side) / (speed * side));
      const along = (body.x + body.vx * travel - x) * dx + (body.y + body.vy * travel - y) * dy;
      if (travel <= limit && along >= 0 && along <= length) {
        best = { time: travel, nx: -dy * side, ny: dx * side, kind: segment.kind };
      }
    }
    // The ends of a rail can also be hit around their outside edge.
    for (const [px, py, direction] of [[x, y, -1], [endX, endY, 1]]) {
      const time = rayCircle(body, px, py, radius, false);
      if (time > (best?.time ?? limit)) continue;
      const hitX = body.x + body.vx * time - px;
      const hitY = body.y + body.vy * time - py;
      if ((hitX * dx + hitY * dy) * direction < -EPSILON) continue;
      const length = Math.hypot(hitX, hitY);
      if (length > EPSILON) best = { time, nx: hitX / length, ny: hitY / length, kind: segment.kind };
    }
    return best;
  }

  function flightImpact(body, grid, cups, limit, radius) {
    let best = null;
    for (const [bin, cup] of cups.entries()) {
      const time = rayCircle(body, cup.x, cup.y, cup.targetRadius + radius, false);
      if (time <= (best?.time ?? limit)) best = { time, bin };
    }
    const key = Math.floor(body.x / GRID_SIZE) * 100 + Math.floor(body.y / GRID_SIZE);
    for (const segment of grid.get(key) || []) {
      const hit = segmentImpact(body, segment, best?.time ?? limit, radius);
      if (hit && (!best || hit.time < best.time)) best = hit;
    }
    return best;
  }

  function runFlight(body, grid, cups, spread, random, size, launchTime) {
    const samples = [body.x, body.y];
    const impacts = [];
    let rail = null;
    let time = 0;
    for (let step = 1; step <= FLIGHT_LIMIT / FLIGHT_STEP; step++) {
      const frameTime = step * FLIGHT_STEP;
      if (rail) {
        const elapsed = frameTime - rail.start;
        if (elapsed < rail.samples.at(-1).time) {
          [body.x, body.y] = railPosition(rail.samples, elapsed);
          time = frameTime;
          if (step % 4 === 0) samples.push(body.x, body.y);
          continue;
        }
        body = release(rail.samples);
        time = rail.start + rail.samples.at(-1).time;
        rail = null;
      }

      body.vy += RAMP_GRAVITY * (frameTime - time);
      for (let impact = 0; impact < 4 && time < frameTime - EPSILON; impact++) {
        const hit = flightImpact(body, grid, cups, frameTime - time, ballRadiusAt(size, launchTime + time));
        if (!hit) {
          move(body, frameTime - time);
          break;
        }
        move(body, hit.time);
        time += hit.time;
        if (hit.bin !== undefined) {
          return { bin: hit.bin, flight: time, landing: [body.x, body.y], samples: Float32Array.from(samples), impacts };
        }
        if (hit.kind === 'ramp' && body.y > 0.67) {
          const angle = Math.atan2(body.y - CUP_CENTER.y, body.x - CUP_CENTER.x);
          rail = { start: time, samples: rampFlight(1.34 + random() * 0.38, size, angle, launchTime + time) };
          break;
        }
        const bounce = body.vx * hit.nx + body.vy * hit.ny;
        const elasticity = hit.kind === 'triangle' ? 0.85 : 0.48;
        body.vx -= (1 + elasticity) * Math.min(0, bounce) * hit.nx;
        body.vy -= (1 + elasticity) * Math.min(0, bounce) * hit.ny;
        if (Math.abs(bounce) > 0.16) {
          scatterBounce(body, hit.nx, hit.ny, spread, random);
          if (hit.kind === 'triangle') impacts.push({ time, x: body.x, y: body.y });
        }
        body.x += hit.nx * 0.00005;
        body.y += hit.ny * 0.00005;
      }

      time = frameTime;
      if (step % 4 === 0) samples.push(body.x, body.y);
    }
    return { bin: -1, flight: time, landing: [body.x, body.y], samples: Float32Array.from(samples), impacts };
  }

  function multiplierRun(effect) {
    const levelSpacing = 0.47 / Math.max(1, effect.levels - 1);
    const size = ballSize(effect, RAMP_BALL_RADIUS, Math.min(0.044, levelSpacing * 0.46));
    const ramp = Array.from({ length: 155 }, (_, i) => rampPoint(TAU * i / 154));
    const targetRadius = Math.max(0.023, Math.min(0.046, 0.172 / effect.levels));
    const cups = Array.from({ length: effect.levels }, (_, i) => {
      const radius = OUTER_CUP_RADIUS - i * 0.47 / Math.max(1, effect.levels - 1);
      return {
        radius, x: CUP_CENTER.x, y: CUP_CENTER.y + radius - targetRadius - 0.012,
        targetRadius, multiplier: effect.levelMultipliers[i]
      };
    });
    const grid = new Map();
    const triangle = effect.showTriangle ? TRIANGLE : [];
    const maxRadius = size.growth ? size.ballLimit : size.ball;
    addSurface(grid, ramp, 'ramp', maxRadius);
    if (triangle.length) addSurface(grid, [...triangle, triangle[0]], 'triangle', maxRadius);
    for (const cup of cups) {
      const rail = Array.from({ length: 41 }, (_, i) => {
        const [x, y] = point(i * Math.PI / 40, cup.radius);
        return [CUP_CENTER.x + x, CUP_CENTER.y + y];
      });
      addSurface(grid, rail, 'cup', maxRadius);
    }

    const waves = [];
    let start = 0;
    let count = 1;
    for (let wave = 0; wave < effect.count; wave++) {
      const balls = Array.from({ length: count }, (_, i) => {
        const variation = Math.sin(effect.seed * 12.9898 + i * 7.319 + wave * 52.22);
        const ramp = rampFlight(1.48 + variation * 0.29 * effect.launchSpread / 100, size);
        const exit = ramp.at(-1);
        const delay = Math.min(0.22, 2.8 / count) * i;
        const random = randomStream(effect.seed + wave * 4099 + i * 9176);
        const result = runFlight(release(ramp), grid, cups, effect.bounceSpread, random, size, exit.time);
        return { ramp, exit, delay, ...result,
          lands: result.bin >= 0 ? delay + exit.time + result.flight : Infinity };
      });
      const elapsed = Math.max(...balls.map(ball => ball.delay + ball.exit.time + ball.flight)) + 0.29;
      const total = balls.reduce((sum, ball) => sum + (cups[ball.bin]?.multiplier || 0), 0);
      waves.push({ start, end: start + elapsed, count, balls, total });
      if (balls.some(ball => ball.bin < 0)) break;
      count = Math.min(total, effect.waveLimit);
      start += elapsed;
    }
    return { waves, end: waves.at(-1).end + 0.45, center: CUP_CENTER, cups, ramp, triangle, ballRadius: size.ball, size };
  }

  function rampBallAt(ball, time) {
    const elapsed = time - ball.exit.time;
    if (elapsed < 0) return railPosition(ball.ramp, time);
    if (elapsed >= ball.flight) return ball.landing;
    const samples = ball.samples;
    const tick = Math.min(samples.length / 2 - 1, Math.floor(elapsed * FLIGHT_SAMPLE_RATE));
    const index = tick * 2;
    const next = index + 2 < samples.length ? [samples[index + 2], samples[index + 3]] : ball.landing;
    const end = Math.min(ball.flight, (tick + 1) / FLIGHT_SAMPLE_RATE);
    const fraction = Math.max(0, (elapsed - tick / FLIGHT_SAMPLE_RATE) / (end - tick / FLIGHT_SAMPLE_RATE));
    return [samples[index] + (next[0] - samples[index]) * fraction, samples[index + 1] + (next[1] - samples[index + 1]) * fraction];
  }

  const api = { ringRun, ballRadiusAt, ringBallRadius: ballRadiusAt, ringRotationAt, mosaicRun, threadRun, chordRun, multiplierRun, rampBallAt, positionAt, travelTime };
  if (typeof module !== 'undefined') module.exports = api;
  else root.SatisfyingPhysics = api;
})(globalThis);
