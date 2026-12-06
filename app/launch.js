const cp = require('child_process');

const env = { ...process.env };
// Remove the global environment variable that forces Electron to run as plain Node
delete env.ELECTRON_RUN_AS_NODE;

const child = cp.spawn(require('electron'), ['.', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
  windowsHide: false
});

child.once('error', error => {
  console.error('[ShotShorts] Failed to launch Electron:', error.message);
  process.exitCode = 1;
});

child.once('exit', code => {
  process.exitCode = code ?? 1;
});
