const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const ffmpeg = require('fluent-ffmpeg');

const execFileAsync = promisify(execFile);
let probeBinary;

function configureFfmpeg() {
  if (probeBinary) return;
  const windows = process.platform === 'win32';
  const suffix = windows ? '.exe' : '';
  const bundledDirectories = [
    path.join(__dirname, '..', 'resources'),
    path.join(process.resourcesPath || path.join(path.dirname(process.execPath), 'resources'), 'resources')
  ];
  const pathDirectories = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const fallbackDirectories = windows ? [
    ...[process.env.PROGRAMFILES || 'C:\\Program Files', process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA, os.homedir()]
      .filter(Boolean).map(dir => path.join(dir, 'ffmpeg', 'bin')),
    path.join(os.homedir(), 'scoop', 'shims'),
    'C:\\ProgramData\\chocolatey\\bin'
  ] : [];
  const findBinary = (name, envPath, directories) => (envPath && fs.existsSync(envPath) ? envPath
    : directories.map(dir => path.join(dir, `${name}${suffix}`)).find(file => fs.existsSync(file)));
  const directories = [...bundledDirectories, ...pathDirectories, ...fallbackDirectories];
  const binary = findBinary('ffmpeg', process.env.FFMPEG_PATH, directories);
  if (binary) ffmpeg.setFfmpegPath(binary);
  const probe = findBinary('ffprobe', process.env.FFPROBE_PATH, binary ? [path.dirname(binary), ...directories] : directories);
  probeBinary = probe || 'ffprobe';
  if (probe) ffmpeg.setFfprobePath(probe);
}

async function probeMedia(file, signal) {
  configureFfmpeg();
  // The legacy fluent-ffmpeg parser drops the display-matrix rotation.
  const entries = [
    'stream=codec_type,codec_name,width,height,pix_fmt,duration,start_time',
    'stream_disposition=attached_pic',
    'stream_tags=rotate',
    'stream_side_data=side_data_type,rotation',
    'format=duration'
  ].join(':');
  const { stdout } = await execFileAsync(probeBinary, [
    '-v', 'error', '-of', 'json', '-show_entries', entries, '-i', file
  ], { windowsHide: true, timeout: 30000, signal });
  return JSON.parse(stdout);
}

function findVideoStream(data) {
  return data.streams?.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
}

module.exports = { configureFfmpeg, probeMedia, findVideoStream };
