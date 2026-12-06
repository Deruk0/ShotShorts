const fs = require('node:fs/promises');
const path = require('path');
async function runCleanup(workspaceDirectory) {
  if (!workspaceDirectory) return;
  let entries;
  try {
    entries = await fs.readdir(workspaceDirectory, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[ShotShorts] Job cleanup failed:', error.message);
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^job-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    try { await fs.rm(path.join(workspaceDirectory, entry.name), { recursive: true, force: true, maxRetries: 2 }); } catch (error) {
      console.warn('[ShotShorts] Job cleanup failed:', error.message);
    }
  }
}

module.exports = { runCleanup };
