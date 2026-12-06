const ffmpeg = require('fluent-ffmpeg');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createAbortError, runFfmpegCommand } = require('./cancellation');
const { buildBannerFilterStrings, buildInterstitialFilterGraph, planInterstitialSegments, resolveDisplayDimensions, hasAlphaPixFmt } = require('./banner-utils');
const { buildCinemaBgFilterGraph } = require('./cinema-bg-utils');
const { addSatisfyingInput, addSatisfyingFilters } = require('./satisfying-render');
const { configureFfmpeg, probeMedia, findVideoStream } = require('./media-info');

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.m4v']);

class MediaProcessor {
  constructor() {
    this.cancelled = false;
    this.tempDir = os.tmpdir();
    this.activeCommands = new Set();
    this.abortController = new AbortController();
    configureFfmpeg();
  }

  cancel() {
    this.cancelled = true;
    this.abortController.abort();
    for (const cmd of this.activeCommands) {
      try { cmd.kill('SIGKILL'); } catch {}
    }
  }

  reset() {
    this.cancelled = false;
    this.abortController = new AbortController();
    this.activeCommands.clear();
  }

  _throwIfCancelled() {
    if (this.cancelled) throw createAbortError();
  }

  _runCommand(cmd) {
    this._throwIfCancelled();
    return runFfmpegCommand(cmd, {
      signal: this.abortController.signal,
      onStart: (activeCmd) => this.activeCommands.add(activeCmd),
      formatError: (e, stdout, stderr) => new Error(e.message + (stderr ? '\nstderr: ' + stderr : ''))
    }).finally(() => {
      this.activeCommands.delete(cmd);
      this._throwIfCancelled();
    });
  }

  _buildAssFilterArgs(subtitlePath, subtitleOptions) {
    // FFmpeg first parses the graph and then the ASS filter's options.
    const escapePath = file => file.replace(/\\/g, '/')
      .replace(/[':\\]/g, '\\$&')
      .replace(/[\[\],;'\\]/g, '\\$&');
    const fontsDir = subtitleOptions.fontsDir;
    return 'ass=' + escapePath(subtitlePath) + (fontsDir ? ':fontsdir=' + escapePath(fontsDir) : '');
  }

  _applyBannerPause(cmd, filters, banner, baseLabel, bannerIndex, audioIndex, duration) {
    const plan = banner?.interstitial && planInterstitialSegments(duration, banner.interstitial.intervalSec, banner.interstitial.durationSec);
    if (!plan?.totalWindowSec) return { baseLabel, audioMap: audioIndex + ':a:0', duration };
    const windowCount = plan.segments.filter(segment => segment.type === 'window').length;
    for (let i = 0; i < windowCount; i++) cmd.input(banner.path);
    const graph = buildInterstitialFilterGraph({
      baseLabel,
      bannerIndexBase: bannerIndex,
      audioInputIndex: audioIndex,
      bannerHasAudio: banner.bannerHasAudio,
      layout: banner.layout,
      opacity: banner.opacity,
      chromaKey: banner.chromaKey,
      segments: plan.segments
    });
    filters.push(...graph.filters);
    return { baseLabel: graph.videoLabel, audioMap: '[' + graph.audioLabel + ']', duration: duration + plan.totalWindowSec };
  }

  _finishVideo(cmd, filters, { subtitlePath, subtitleOptions, banner, baseLabel, bannerIndex, audioMap, duration, output, onProgress }) {
    if (subtitlePath) {
      filters.push('[' + baseLabel + ']' + this._buildAssFilterArgs(subtitlePath, subtitleOptions) + '[vsub]');
      baseLabel = 'vsub';
    }
    if (banner?.path && !banner.interstitial) {
      cmd.input(banner.path);
      if (!banner.isImage) cmd.inputOptions(['-stream_loop', '-1']);
      filters.push(...buildBannerFilterStrings(bannerIndex, banner.layout, baseLabel, 'vout', banner.opacity, banner.chromaKey));
      baseLabel = 'vout';
    }
    return cmd.complexFilter(filters)
      .outputOptions([
        '-t', String(duration),
        '-c:v', 'libx264', '-preset', 'fast', '-crf', '23',
        '-c:a', 'aac', '-b:a', '192k',
        '-map', '[' + baseLabel + ']', '-map', audioMap,
        '-shortest',
        '-movflags', '+faststart'
      ])
      .output(output)
      .on('progress', onProgress);
  }

  extractAudio(videoPath, onProgress) {
    const out = path.join(this.tempDir, `ss_audio_${Date.now()}.wav`);
    onProgress?.({ step: 'Extracting Audio', percent: 5, stagePercent: 0, message: 'Separating audio track…' });

    const cmd = ffmpeg(videoPath)
        .noVideo().audioCodec('pcm_s16le').audioChannels(2).audioFrequency(44100).format('wav').output(out)
        .on('progress', i => {
          if (!this.cancelled) {
            onProgress?.({ step: 'Extracting Audio', percent: 5 + Math.min(i.percent || 0, 100) * 0.15, stagePercent: Math.min(i.percent || 0, 100), message: `${Math.round(i.percent || 0)}%` });
          }
        });

    return this._runCommand(cmd).then(() => out).catch((err) => {
      try { fs.unlinkSync(out); } catch {}
      throw err;
    });
  }

  async getBackgroundVideos(folder) {
    const videos = [];
    const pending = [folder];
    while (pending.length) {
      this._throwIfCancelled();
      const directory = pending.pop();
      let entries;
      try {
        entries = await fs.promises.readdir(directory, { withFileTypes: true });
      } catch (err) {
        if (directory === folder) throw err;
        console.warn(`[ShotShorts] Cannot read background directory "${directory}": ${err.message}`);
        continue;
      }

      for (const entry of entries) {
        const filePath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          pending.push(filePath);
        } else if (entry.isFile() && VIDEO_EXTS.has(path.extname(entry.name).toLowerCase())) {
          videos.push(filePath);
        }
      }
    }
    console.log(`[ShotShorts] Found ${videos.length} background video(s) in "${folder}" (including subfolders).`);
    return videos;
  }

  /**
   * Randomly pick background videos until `targetDurationSec` is covered
   * (shared by stories backgrounds and the cinema parallel-ADHD layer).
   * The shuffled `bgContext.unused` queue is refilled from the usable pool
   * when it runs dry, so short folders repeat clips without ever playing
   * the same clip twice in a row. Durations are probed once and cached in
   * `bgContext.durations`. Throws when not a single usable video exists.
   */
  async selectBackgroundVideos(bgContext, targetDurationSec) {
    const maxSafetyDur = Math.max(0, Number(targetDurationSec) || 0);
    const selected = [];
    let totalDur = 0;

    while (totalDur < maxSafetyDur) {
      this._throwIfCancelled();
      if (bgContext.unused.length === 0) {
        const usableBackgrounds = bgContext.all.filter(bg => bgContext.durations[bg] !== 0);
        if (usableBackgrounds.length === 0) break;
        for (let i = usableBackgrounds.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [usableBackgrounds[i], usableBackgrounds[j]] = [usableBackgrounds[j], usableBackgrounds[i]];
        }
        if (usableBackgrounds.length > 1 && usableBackgrounds.at(-1) === bgContext.last) {
          const last = usableBackgrounds.pop();
          usableBackgrounds.unshift(last);
        }
        bgContext.unused = usableBackgrounds;
      }
      const bg = bgContext.unused.pop();
      try {
        let d = bgContext.durations[bg];
        if (d === undefined) {
          d = await this.getVideoDuration(bg, true);
          bgContext.durations[bg] = Number.isFinite(d) && d > 0 ? d : 0;
        }
        if (Number.isFinite(d) && d > 0) {
          selected.push(bg);
          bgContext.last = bg;
          totalDur += d;
        } else {
          console.warn(`[ShotShorts] Skipping background with invalid duration: ${bg}`);
        }
      } catch (err) {
        this._throwIfCancelled();
        bgContext.durations[bg] = 0;
        console.warn(`[ShotShorts] Skipping unreadable background "${bg}": ${err.message}`);
      }
    }

    this._throwIfCancelled();

    if (selected.length === 0) {
      throw new Error('No usable background videos found');
    }
    return { files: selected, totalDur };
  }

  async getVideoDuration(file, requireVideo = false) {
    const data = await probeMedia(file, this.abortController.signal);
    if (requireVideo) {
      const stream = findVideoStream(data);
      if (!stream) return 0;
      if (Number(stream.duration) > 0) return Number(stream.duration);
    }
    return Number(data.format?.duration) || 0;
  }

  async getMediaDimensions(file) {
    const data = await probeMedia(file, this.abortController.signal);
    const stream = findVideoStream(data);
    const dims = resolveDisplayDimensions(stream);
    if (!dims.width || !dims.height) throw new Error('No readable video stream');
    const audio = data.streams.find(s => s.codec_type === 'audio');
    const durationRaw = Number(stream.duration) || Number(data.format?.duration);
    const durationSec = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null;
    const audioDuration = Number(audio?.duration);
    const audioEndSec = Number.isFinite(audioDuration) && audioDuration > 0
      ? audioDuration + (Number(audio?.start_time) || 0) : null;
    return { ...dims, pixFmt: stream.pix_fmt || '', codecName: stream.codec_name || '', hasAudio: !!audio, durationSec, audioEndSec };
  }

  /**
   * Re-encode a banner video once into a clean, loop-friendly temp file:
   * rotation baked in, constant 30fps, even dimensions, audio stripped.
   * This makes every decodable container/codec play reliably as a looping
   * banner (edit lists, VFR, HDR, odd sizes, exotic timebases). GIFs are
   * skipped (they loop fine as-is) and failures fall back to the original.
   */
  async normalizeBannerVideo(srcPath, mediaInfo, onProgress) {
    const pixFmt = String((mediaInfo && mediaInfo.pixFmt) || '').toLowerCase();
    const width = Math.max(2, Number(mediaInfo && mediaInfo.width) || 0);

    // Cap huge sources at 1080px wide and force even dimensions (required
    // by yuv420p / vp9 encoders). Height keeps the aspect via -2.
    let evenW = Math.min(width, 1080);
    if (evenW % 2 !== 0) evenW -= 1;
    if (evenW < 2) evenW = 2;

    const hasAlpha = hasAlphaPixFmt(pixFmt);
    const out = path.join(this.tempDir, `ss_banner_norm_${Date.now()}.${hasAlpha ? 'webm' : 'mp4'}`);
    onProgress?.('Normalizing banner video for reliable playback…');

    const codecOptions = hasAlpha
      ? ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-deadline', 'realtime', '-cpu-used', '8', '-crf', '30', '-b:v', '0', '-auto-alt-ref', '0']
      : ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '20'];

    const cmd = ffmpeg(srcPath)
      .outputOptions([
        '-vf', `scale=${evenW}:-2:flags=lanczos,fps=30,setsar=1,format=${hasAlpha ? 'yuva420p' : 'yuv420p'}`,
        ...codecOptions,
        '-an',
        '-t', '60'
      ])
      .output(out);

    try {
      await this._runCommand(cmd);
      if ((await fs.promises.stat(out)).size < 1000) throw new Error('normalized banner is empty');
      return out;
    } catch (error) {
      await fs.promises.unlink(out).catch(() => {});
      throw error;
    }
  }

  /**
   * @param {string|null} subtitlePath  Optional path to the generated ASS subtitle file.
   * @param {object|null} bannerOptions  Optional banner overlay: { path, isImage, layout: {x,y,width,height} }.
   */
  async assembleVideo(segment, audioPath, bgContext, outputDir, onProgress, subtitlePath = null, subtitleOptions = {}, bannerOptions = null, satisfying = null) {
    this._throwIfCancelled();

    console.log(`[ShotShorts] assembleVideo called, subtitlePath: ${subtitlePath || 'null'}, banner: ${bannerOptions?.path || 'null'}`);

    const duration = segment.end - segment.start;
    const safeTitle = this._sanitizeFileName(segment.title || `Story ${segment.index}`);
    const outputTitle = segment.partIndex ? `Part ${segment.partIndex} - ${safeTitle}` : safeTitle;
    const outFile = this._getAvailableOutputPath(outputDir, outputTitle);
    const pId = segment.partIndex ? `${segment.index}_p${segment.partIndex}` : segment.index;
    const segAudio = path.join(this.tempDir, `ss_seg_${pId}_${Date.now()}.wav`);

    let selection;
    try {
      // Cut segment audio
      await this._runCommand(
        ffmpeg(audioPath).setStartTime(segment.start).setDuration(duration)
          .audioCodec('pcm_s16le').audioChannels(2).audioFrequency(44100).format('wav')
          .output(segAudio)
      );
      this._throwIfCancelled();

      // Add 5s safety margin to prevent freezing before audio ends.
      selection = await this.selectBackgroundVideos(bgContext, duration + 5);
    } catch (err) {
      try { fs.unlinkSync(segAudio); } catch {}
      throw err;
    }
    const { files: selected, totalDur } = selection;
    const { width: bgWidth, height: bgHeight } = satisfying?.mode === 'split'
      ? satisfying.base : { width: 1080, height: 1920 };
    const backgroundScale = `scale=${bgWidth}:${bgHeight}:force_original_aspect_ratio=increase,crop=${bgWidth}:${bgHeight},setsar=1,fps=30,format=yuv420p`;

    const msgTitle = segment.partIndex ? `"${segment.title}" (Part ${segment.partIndex})` : `"${segment.title}"`;
    onProgress?.({ step: `Rendering Story ${segment.index}`, percent: 0, message: `${msgTitle} (${Math.round(duration)}s)` });

    const progressHandler = i => {
      let p = i.percent || 0;
      if (i.timemark) {
        const parts = i.timemark.split(':');
        if (parts.length === 3) {
          const currentSeconds = parseFloat(parts[0]) * 3600 + parseFloat(parts[1]) * 60 + parseFloat(parts[2]);
          if (duration > 0) p = (currentSeconds / duration) * 100;
        }
      }
      onProgress?.({
        step: `Rendering Story ${segment.index}`,
        percent: Math.min(p, 100),
        message: `${msgTitle} — ${Math.min(Math.round(p), 100)}%`
      });
    };

    const render = (backgrounds, loop) => {
      const filters = [];
      const cmd = ffmpeg();
      backgrounds.forEach((background, index) => {
        cmd.input(background);
        if (loop) cmd.inputOptions(['-stream_loop', '-1']);
        filters.push('[' + index + ':v]setpts=PTS-STARTPTS,' + backgroundScale + '[v' + index + ']');
      });
      let baseLabel = 'v0';
      if (backgrounds.length > 1) {
        const inputs = backgrounds.map((_, index) => '[v' + index + ']').join('');
        filters.push(inputs + 'concat=n=' + backgrounds.length + ':v=1:a=0[vconcat]');
        baseLabel = 'vconcat';
      }

      const audioIndex = backgrounds.length;
      const layerIndex = audioIndex + 1;
      const bannerIndex = layerIndex + Number(Boolean(satisfying));
      cmd.input(segAudio);
      if (satisfying) {
        addSatisfyingInput(cmd, satisfying);
        baseLabel = addSatisfyingFilters(filters, { layer: satisfying, inputIndex: layerIndex, baseLabel, duration });
      }
      const timeline = this._applyBannerPause(cmd, filters, bannerOptions, baseLabel, bannerIndex, audioIndex, duration);
      return this._runCommand(this._finishVideo(cmd, filters, {
        ...timeline, subtitlePath, subtitleOptions, banner: bannerOptions, bannerIndex,
        output: outFile, onProgress: progressHandler
      }));
    };

    try {
      if (totalDur < duration) {
        await render([selected[0]], true);
      } else {
        try {
          await render(selected, false);
        } catch (error) {
          this._throwIfCancelled();
          if (selected.length === 1) throw error;
          onProgress?.({ step: 'Rendering Story ' + segment.index, percent: 0, message: 'Background chain failed, trying one looping video…' });
          await render([selected[0]], true);
        }
      }
    } catch (error) {
      try { fs.unlinkSync(outFile); } catch {}
      throw error;
    } finally {
      try { fs.unlinkSync(segAudio); } catch {}
    }

    return outFile;
  }

  /**
   * Cinema mode render: the movie's own frames become the 1080x1920 clip.
   * fillMode: 'crop' (center crop) or 'blur' (movie centered over a blurred
   * zoomed backdrop).
   *
   * With options.cinemaBg the render becomes a parallel composite: canvas
   * base → ADHD folder clips crop-filled into their rectangle (muted,
   * chained) → movie excerpt crop/blur-filled into its own rectangle →
   * subtitles → banner. Only the movie audio is ever mapped.
   */
  async assembleCinemaClip(segment, sourceVideoPath, outputDir, options, onProgress, subtitlePath = null, subtitleOptions = {}, bannerOptions = null) {
    this._throwIfCancelled();

    const fillMode = options?.fillMode === 'blur' ? 'blur' : 'crop';
    const satisfying = options?.satisfying;
    // Parallel ADHD layer (cinema+bg mode): { files, totalDur, canvasFill,
    // layerOrder, clipLayout, bgLayout } — see cinema-bg-utils.
    const cinemaBg = options?.cinemaBg && Array.isArray(options.cinemaBg.files) && options.cinemaBg.files.length
      ? options.cinemaBg
      : null;
    const duration = segment.end - segment.start;
    const safeTitle = this._sanitizeFileName(segment.title || `Scene ${segment.index}`);
    const outputTitle = segment.partIndex ? `Part ${segment.partIndex} - ${safeTitle}` : safeTitle;
    const outFile = this._getAvailableOutputPath(outputDir, outputTitle);
    const pId = segment.partIndex ? `${segment.index}_p${segment.partIndex}` : segment.index;
    const segAudio = path.join(this.tempDir, `ss_cinema_audio_${pId}_${Date.now()}.wav`);

    const msgTitle = segment.partIndex ? `"${segment.title}" (Part ${segment.partIndex})` : `"${segment.title}"`;
    onProgress?.({ step: `Rendering Scene ${segment.index}`, percent: 0, message: `${msgTitle} (${Math.round(duration)}s)` });

    try {
      const sourceHasAudio = options?.hasAudio !== false && !(options?.audioEndSec != null && segment.start >= options.audioEndSec);
      const audioInput = sourceHasAudio
        ? ffmpeg(sourceVideoPath).setStartTime(segment.start).noVideo().audioFilters('apad')
        : ffmpeg().complexFilter('anullsrc=r=44100:cl=stereo[silent]', 'silent');
      await this._runCommand(
        audioInput.setDuration(duration)
          .audioCodec('pcm_s16le').audioChannels(2).audioFrequency(44100).format('wav')
          .output(segAudio)
      );
      this._throwIfCancelled();
    } catch (err) {
      try { fs.unlinkSync(segAudio); } catch {}
      throw err;
    }

    const progressHandler = i => {
      let p = i.percent || 0;
      if (i.timemark) {
        const parts = i.timemark.split(':');
        if (parts.length === 3) {
          const currentSeconds = parseFloat(parts[0]) * 3600 + parseFloat(parts[1]) * 60 + parseFloat(parts[2]);
          if (duration > 0) p = (currentSeconds / duration) * 100;
        }
      }
      onProgress?.({
        step: `Rendering Scene ${segment.index}`,
        percent: Math.min(p, 100),
        message: `${msgTitle} — ${Math.min(Math.round(p), 100)}%`
      });
    };

    // The movie and its audio lead the inputs, followed by any additional layers.
    const buildRenderCommand = (bgFiles, bgLoop) => {
      const bgCount = bgFiles ? bgFiles.length : 0;
      // Input seeking (-ss before -i) is accurate when re-encoding and much
      // faster than decoding from the beginning.
      const cmd = ffmpeg(sourceVideoPath)
        .inputOptions(['-ss', String(Math.max(0, segment.start))]);
      cmd.input(segAudio);
      if (bgFiles) {
        // inputOptions() applies to the most recently added input, so the
        // loop flag must be attached per file (loop mode uses a single file,
        // but keep it correct for any count).
        bgFiles.forEach((file) => {
          cmd.input(file);
          if (bgLoop) cmd.inputOptions(['-stream_loop', '-1']);
        });
      }
      const layerIndex = 2 + bgCount;
      if (satisfying) addSatisfyingInput(cmd, satisfying);

      const filterStrings = [];
      let baseLabel;

      if (bgFiles) {
        const graph = buildCinemaBgFilterGraph({
          fillMode,
          canvasFill: cinemaBg.canvasFill,
          layerOrder: cinemaBg.layerOrder,
          clipLayout: cinemaBg.clipLayout,
          bgLayout: cinemaBg.bgLayout,
          bgCount,
          bgIndexBase: 2,
          movieIndex: 0,
          durationSec: duration
        });
        filterStrings.push(...graph.filters);
        baseLabel = graph.baseLabel;
      } else if (satisfying?.mode === 'split') {
        filterStrings.push('[0:v]setpts=PTS-STARTPTS,fps=30,setsar=1[mvsource]');
        baseLabel = 'mvsource';
      } else if (fillMode === 'blur') {
        filterStrings.push(
          '[0:v]setpts=PTS-STARTPTS,split=2[mvbg][mvfg];' +
          '[mvbg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=30,eq=brightness=-0.06[mvbgb];' +
          '[mvfg]scale=1080:1920:force_original_aspect_ratio=decrease[mvfgs];' +
          '[mvbgb][mvfgs]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p[mvscaled]'
        );
        baseLabel = 'mvscaled';
      } else {
        filterStrings.push(
          '[0:v]setpts=PTS-STARTPTS,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30,format=yuv420p[mvscaled]'
        );
        baseLabel = 'mvscaled';
      }

      if (satisfying) {
        baseLabel = addSatisfyingFilters(filterStrings, {
          layer: satisfying, inputIndex: layerIndex, baseLabel, fillMode, duration
        });
      }

      const bannerIndex = layerIndex + Number(Boolean(satisfying));
      const timeline = this._applyBannerPause(cmd, filterStrings, bannerOptions, baseLabel, bannerIndex, 1, duration);
      return this._finishVideo(cmd, filterStrings, {
        ...timeline, subtitlePath, subtitleOptions, banner: bannerOptions, bannerIndex,
        output: outFile, onProgress: progressHandler
      });
    };

    try {
      if (cinemaBg) {
        // Chain random folder clips (stories-style selection) to cover the
        // scene; when the folder holds less footage than the scene, loop a
        // single clip instead of freezing the last frame.
        let bgFiles = cinemaBg.files;
        let bgLoop = false;
        const totalBgDur = Number(cinemaBg.totalDur) || 0;
        if (!(totalBgDur >= duration)) {
          bgFiles = [bgFiles[0]];
          bgLoop = true;
        }
        try {
          await this._runCommand(buildRenderCommand(bgFiles, bgLoop));
        } catch (err) {
          this._throwIfCancelled();
          // One of the chained ADHD clips failed to decode — retry once with
          // a single looping clip (mirrors the stories-mode loop fallback).
          onProgress?.({ step: `Rendering Scene ${segment.index}`, percent: 0, message: `${msgTitle} — ADHD chain failed (${err.message}). Retrying with a single looping clip…` });
          await this._runCommand(buildRenderCommand([cinemaBg.files[0]], true));
        }
      } else {
        await this._runCommand(buildRenderCommand(null, false));
      }
    } catch (err) {
      try { fs.unlinkSync(outFile); } catch {}
      throw err;
    } finally {
      try { fs.unlinkSync(segAudio); } catch {}
    }

    return outFile;
  }

  _getAvailableOutputPath(outputDir, title) {
    const stem = this._sanitizeFileName(title);
    let counter = 1;
    let candidate;
    do {
      const suffix = counter === 1 ? '' : ` (${counter})`;
      // Reserve space for the extension and collision suffix before truncating.
      const base = this._sanitizeFileName(stem.slice(0, 180 - 4 - suffix.length));
      candidate = path.join(outputDir, `${base}${suffix}.mp4`);
      counter++;
    } while (fs.existsSync(candidate));
    return candidate;
  }

  _sanitizeFileName(name) {
    const base = String(name || 'output')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '');

    const normalized = base || 'output';
    const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
    const safe = reserved.test(normalized) ? `_${normalized}` : normalized;
    return safe.slice(0, 180);
  }
}

module.exports = { MediaProcessor };
