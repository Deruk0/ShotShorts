const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MediaProcessor } = require('../app/services/media-processor');
const { writeSceneMetaFile } = require('../app/services/cinema-scene-detector');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const { isAbortError } = require('../app/services/cancellation');
const { WhisperService } = require('../app/services/whisper-service');
const { analyzeMovieEnergy } = require('../app/services/cinema-scene-detector');

test('processor cancellation kills a command that has not spawned yet', async () => {
  const processor = new MediaProcessor();
  const cmd = new EventEmitter();
  let spawned = false;
  let killed = false;
  cmd.run = () => {};
  cmd.kill = () => { if (spawned) killed = true; };
  const result = processor._runCommand(cmd);
  processor.cancel();
  spawned = true;
  cmd.emit('start');
  assert.equal(killed, true);
  const rejection = assert.rejects(result, isAbortError);
  cmd.emit('error', new Error('killed'));
  await rejection;
  processor.reset();
  const next = new EventEmitter();
  next.run = () => next.emit('end');
  await processor._runCommand(next);
});

test('failed rendering removes incomplete output for stories and cinema', async t => {
  for (const mode of ['stories', 'cinema']) {
    const { processor, outputDir } = setup(t);
    processor.selectBackgroundVideos = async () => ({ files: ['background.mp4'], totalDur: 10 });
    processor._runCommand = async cmd => {
      const output = cmd._outputs[0].target;
      fs.writeFileSync(output, Buffer.alloc(3000));
      if (path.extname(output) === '.mp4') throw new Error('Render failed');
    };
    const segment = { index: 1, title: 'Clip', start: 0, end: 1 };
    await assert.rejects(mode === 'stories'
      ? processor.assembleVideo(segment, 'audio.wav', {}, outputDir)
      : processor.assembleCinemaClip(segment, 'source.mp4', outputDir, {}), /Render failed/);
    assert.deepEqual(fs.readdirSync(outputDir), []);
  }
});

test('background fallback reuses the extracted audio and removes it after rendering', async t => {
  const { processor, outputDir } = setup(t);
  processor.selectBackgroundVideos = async () => ({ files: ['background.mp4', 'damaged.mp4'], totalDur: 10 });
  const audioFiles = [];
  const renderInputs = [];
  processor._runCommand = async cmd => {
    const output = cmd._outputs[0].target;
    fs.writeFileSync(output, 'partial');
    if (path.extname(output) === '.mp4') {
      renderInputs.push(cmd._inputs.map(input => input.source));
      if (renderInputs.length === 1) throw new Error('Render failed');
    } else {
      audioFiles.push(output);
    }
  };
  await processor.assembleVideo(
    { index: 1, title: 'Clip', start: 0, end: 1 }, 'audio.wav', {}, outputDir
  );
  assert.equal(audioFiles.length, 1);
  assert.deepEqual(renderInputs, [['background.mp4', 'damaged.mp4', audioFiles[0]], ['background.mp4', audioFiles[0]]]);
  assert.equal(fs.existsSync(audioFiles[0]), false);
});

function setup(t) {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shotshorts-render-test-'));
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  const processor = new MediaProcessor();
  processor._runCommand = async (cmd) => {
    fs.writeFileSync(cmd._outputs[0].target, 'rendered');
  };
  return { processor, outputDir };
}

test('cinema clips with repeated titles preserve earlier output and metadata', async (t) => {
  const { processor, outputDir } = setup(t);
  const segment = { index: 1, title: 'Same title', start: 0, end: 1 };
  const first = await processor.assembleCinemaClip(segment, 'source.mp4', outputDir, {});
  fs.writeFileSync(first, 'first clip');
  const firstMeta = writeSceneMetaFile(first, { ...segment, hook: 'First hook' });
  const second = await processor.assembleCinemaClip({ ...segment, index: 2 }, 'source.mp4', outputDir, {});
  const secondMeta = writeSceneMetaFile(second, { ...segment, hook: 'Second hook' });
  assert.notEqual(first, second);
  assert.equal(fs.readFileSync(first, 'utf8'), 'first clip');
  assert.equal(fs.readFileSync(second, 'utf8'), 'rendered');
  assert.notEqual(firstMeta, secondMeta);
  assert.match(fs.readFileSync(firstMeta, 'utf8'), /First hook/);
  assert.match(fs.readFileSync(secondMeta, 'utf8'), /Second hook/);
});

test('long cinema titles retain the mp4 extension, including split parts', async (t) => {
  const { processor, outputDir } = setup(t);
  for (const partIndex of [undefined, 1]) {
    const output = await processor.assembleCinemaClip(
      { index: 1, title: 'x'.repeat(200), partIndex, start: 0, end: 1 },
      'source.mp4', outputDir, {}
    );
    assert.equal(path.extname(output), '.mp4');
    assert.ok(path.basename(output).length <= 180);
  }
});

test('failed cinema audio extraction removes its partial temporary file', async (t) => {
  const { processor, outputDir } = setup(t);
  let audioFile;
  processor._runCommand = async (cmd) => {
    audioFile = cmd._outputs[0].target;
    fs.writeFileSync(audioFile, 'partial audio');
    throw new Error('Audio extraction failed');
  };
  t.after(() => { if (audioFile && fs.existsSync(audioFile)) fs.unlinkSync(audioFile); });
  await assert.rejects(
    processor.assembleCinemaClip({ index: 1, title: 'Scene', start: 0, end: 1 }, 'source.mp4', outputDir, {}),
    /Audio extraction failed/
  );
  assert.equal(fs.existsSync(audioFile), false);
});

test('stories keep long filenames valid and avoid overwriting existing clips', async (t) => {
  const { processor, outputDir } = setup(t);
  processor.selectBackgroundVideos = async () => ({ files: ['background.mp4'], totalDur: 10 });
  const segment = { index: 1, title: 'x'.repeat(200), partIndex: 1, start: 0, end: 1 };
  const first = await processor.assembleVideo(segment, 'source.wav', {}, outputDir);
  fs.writeFileSync(first, 'earlier story');
  const second = await processor.assembleVideo(segment, 'source.wav', {}, outputDir);
  assert.equal(path.extname(first), '.mp4');
  assert.equal(path.extname(second), '.mp4');
  assert.ok(path.basename(second).length <= 180);
  assert.notEqual(first, second);
  assert.equal(fs.readFileSync(first, 'utf8'), 'earlier story');
});

test('stories remove temporary audio when extraction or background selection fails', async (t) => {
  for (const failedStage of ['audio', 'background']) {
    const { processor, outputDir } = setup(t);
    let audioFile;
    processor._runCommand = async (cmd) => {
      audioFile = cmd._outputs[0].target;
      fs.writeFileSync(audioFile, 'partial audio');
      if (failedStage === 'audio') throw new Error('Preparation failed');
    };
    processor.selectBackgroundVideos = async () => { throw new Error('Preparation failed'); };
    t.after(() => { if (audioFile && fs.existsSync(audioFile)) fs.unlinkSync(audioFile); });
    await assert.rejects(
      processor.assembleVideo({ index: 1, title: 'Story', start: 0, end: 1 }, 'source.wav', {}, outputDir),
      /Preparation failed/
    );
    assert.equal(fs.existsSync(audioFile), false);
  }
});

test('source extraction removes partial audio after failure', async (t) => {
  const { processor } = setup(t);
  let audioFile;
  processor._runCommand = async (cmd) => {
    audioFile = cmd._outputs[0].target;
    fs.writeFileSync(audioFile, 'partial audio');
    throw new Error('FFmpeg failed');
  };
  t.after(() => { if (audioFile && fs.existsSync(audioFile)) fs.unlinkSync(audioFile); });
  await assert.rejects(processor.extractAudio('source.mp4'), /FFmpeg failed/);
  assert.equal(fs.existsSync(audioFile), false);
});

const ffmpeg = path.resolve(__dirname, '../app/resources/ffmpeg.exe');
const ffprobe = path.resolve(__dirname, '../app/resources/ffprobe.exe');

test('real FFprobe preserves display rotation on portrait video', {
  skip: !fs.existsSync(ffmpeg) || !fs.existsSync(ffprobe)
}, async t => {
  const { processor, outputDir } = setup(t);
  const source = path.join(outputDir, 'landscape.mp4');
  const portrait = path.join(outputDir, 'portrait.mp4');
  const create = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=96x48:d=1',
    '-c:v', 'libx264', source], { timeout: 30000 });
  assert.equal(create.status, 0, create.stderr?.toString());
  const rotate = spawnSync(ffmpeg, ['-v', 'error', '-display_rotation', '90', '-i', source, '-c', 'copy', portrait],
    { timeout: 30000 });
  assert.equal(rotate.status, 0, rotate.stderr?.toString());
  const info = await processor.getMediaDimensions(portrait);
  assert.equal(info.width, 48);
  assert.equal(info.height, 96);
  assert.equal(info.durationSec, 1);
});

test('Stories and Cinema render full banner pauses and handle ASS paths with FFmpeg separators', {
  skip: !fs.existsSync(ffmpeg) || !fs.existsSync(ffprobe), timeout: 90000
}, async t => {
  const { outputDir } = setup(t);
  const render = path.join(outputDir, "sub's [test];, files");
  fs.mkdirSync(render);
  const processor = new MediaProcessor();
  processor.tempDir = render;
  const source = path.join(render, 'source.mp4');
  const banner = path.join(render, 'banner.mp4');
  const subtitles = path.join(render, 'subtitle.ass');
  const run = (binary, args) => {
    const result = spawnSync(binary, ['-v', 'error', ...args], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
  };
  const makeVideo = (name, color, frequency, duration) => run(ffmpeg, ['-f', 'lavfi', '-i', `color=${color}:s=144x256:r=30:d=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${duration}`, '-c:v', 'libx264', '-c:a', 'aac', '-shortest', name]);
  makeVideo(source, 'blue', 440, 2.2);
  makeVideo(banner, 'red', 880, 0.6);
  const interstitial = { intervalSec: 1, durationSec: 0.6 };
  fs.writeFileSync(subtitles, new WhisperService().toASS([{ start: 0, end: 2, text: 'Subtitles' }], 'Classic', 0,
    { fontFamily: 'Arial', interstitial, clipDuration: 2.2 }));
  const bannerOptions = { path: banner, layout: { x: 10, y: 10, width: 144, height: 256 }, bannerHasAudio: true, interstitial };
  const segment = { index: 1, start: 0, end: 2.2 };
  const backgrounds = { all: [source], unused: [], durations: Object.create(null) };
  for (const output of [
    await processor.assembleVideo(segment, source, backgrounds, outputDir, null, subtitles, { fontsDir: render }, bannerOptions),
    await processor.assembleCinemaClip(segment, source, outputDir, {}, null, subtitles, { fontsDir: render }, bannerOptions)
  ]) {
    const info = JSON.parse(run(ffprobe, ['-show_entries', 'format=duration:stream=codec_type', '-of', 'json', output]));
    assert.deepEqual(info.streams.map(stream => stream.codec_type), ['video', 'audio']);
    assert.ok(Math.abs(Number(info.format.duration) - 3.4) < 0.12, info.format.duration);
  }
});

test('Cinema finds cuts in silent footage and renders scenes after the audio track ends', {
  skip: !fs.existsSync(ffmpeg) || !fs.existsSync(ffprobe), timeout: 90000
}, async t => {
  const { outputDir } = setup(t);
  const processor = new MediaProcessor();
  processor.tempDir = outputDir;
  const silent = path.join(outputDir, 'silent.mp4');
  const shorterAudio = path.join(outputDir, 'shorter-audio.mp4');
  const run = (binary, args) => {
    const result = spawnSync(binary, ['-v', 'error', ...args], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
  };
  run(ffmpeg, ['-f', 'lavfi', '-i', 'color=blue:s=144x256:r=30:d=6', '-vf',
    "drawbox=color=yellow:width=iw:height=ih:t=fill:enable='gte(t,3)'", '-c:v', 'libx264', silent]);
  run(ffmpeg, ['-i', silent, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-map', '0:v', '-map', '1:a',
    '-c:v', 'copy', '-c:a', 'aac', shorterAudio]);
  const energy = await analyzeMovieEnergy(silent, null, null, false);
  assert.deepEqual(energy.loudnessIntervals, []);
  assert.ok(energy.sceneCuts.some(cut => Math.abs(cut.time - 3) < 0.25));

  for (const [source, start] of [[silent, 3], [shorterAudio, 0], [shorterAudio, 3]]) {
    const { hasAudio, audioEndSec, durationSec } = await processor.getMediaDimensions(source);
    assert.equal(hasAudio, source === shorterAudio);
    assert.equal(durationSec, 6);
    if (hasAudio) assert.ok(audioEndSec < 1.2);
    const out = await processor.assembleCinemaClip({ index: 1, start, end: start + 1.2 }, source, outputDir, { hasAudio, audioEndSec });
    const info = JSON.parse(run(ffprobe, ['-show_entries', 'stream=codec_type,duration', '-of', 'json', out]));
    assert.deepEqual(info.streams.map(stream => stream.codec_type), ['video', 'audio']);
    for (const stream of info.streams) assert.ok(Math.abs(Number(stream.duration) - 1.2) < 0.08, stream.duration);
  }
});
