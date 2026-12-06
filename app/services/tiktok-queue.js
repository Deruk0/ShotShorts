const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const { normalizeHashtagPreset, composeCaption, captionText } = require('./tiktok-captions');

const PRIVACY = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];
const accountName = value => typeof value === 'string' && /^[a-zA-Z0-9_.]{2,64}$/.test(value);
const defaults = () => ({ firstAt: '', intervalMinutes: 60, title: '{name}', privacy: '', comment: false,
  reuse: false, aigc: false, account: '', autoUpload: false, hashtagPresetId: '' });

function normalizeSettings(input) {
  if (typeof input?.title !== 'string' || input.title.length > 2200) throw new Error('invalid_caption');
  if (input.privacy && !PRIVACY.includes(input.privacy)) throw new Error('privacy_level_option_mismatch');
  return { title: input.title, privacy: input.privacy || '', comment: input.comment === true,
    reuse: input.reuse === true, aigc: input.aigc === true };
}

function dateValue(value, optional = false) {
  if (optional && !value) return '';
  if (typeof value !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error('invalid_schedule_time');
  return new Date(value).toISOString();
}

function createQueueStorage(file) {
  return {
    async read() {
      try { return JSON.parse(await fs.readFile(file, 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') return null; throw new Error('queue_unreadable'); }
    },
    async write(value) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
      await fs.rename(`${file}.tmp`, file);
    }
  };
}

// The queue stores plans, not publication receipts. A remote schedule is never
// marked confirmed until a Studio adapter returns a verified receipt.
function createTikTokQueue({ storage, upload, notify = () => {}, now = Date.now }) {
  let state;
  let serial = Promise.resolve();
  let worker;
  let controller;
  let kickRequested = false;
  let stopped = false;
  let recoverWrite;
  function validateSchedule(scheduledAt) {
    const time = Date.parse(scheduledAt);
    if (!Number.isFinite(time) || time < now() + 15 * 60000) throw new Error('studio_schedule_too_soon');
    if (time % (5 * 60000)) throw new Error('schedule_requires_five_minutes');
  }
  function validateItem(item) {
    if (!accountName(item.account)) throw new Error('studio_account_required');
    if (!item.settings.privacy) throw new Error('privacy_level_option_mismatch');
    validateSchedule(item.scheduledAt);
  }
  const deliveryFor = (item, account = item.account) => (item.deliveries || []).find(entry => entry.account.toLowerCase() === String(account || '').toLowerCase());
  function rememberDelivery(item, receipt) {
    item.deliveries ||= [];
    if (!deliveryFor(item)) item.deliveries.push({ account: item.account, scheduledAt: item.scheduledAt,
      settings: structuredClone(item.settings), receipt: structuredClone(receipt || { confirmed: true }), confirmedAt: new Date(now()).toISOString() });
  }
  function removeItem(next, item) {
    if (item.deliveries.length || item.status === 'needs_attention') {
      next.completedUploads.push({ filePath: item.filePath, scheduledAt: item.scheduledAt,
        account: item.account, deliveries: item.deliveries });
    }
    next.items = next.items.filter(entry => entry.id !== item.id);
  }
  const scheduleTimes = item => [item.scheduledAt, ...(item.deliveries || []).map(delivery => delivery.scheduledAt)];
  const validDeliveries = value => value == null || (Array.isArray(value) && value.every(entry => entry && accountName(entry.account)));
  function notifyChanged() { try { notify(); } catch {} }
  async function commit(next) {
    await storage.write(next);
    state = next;
    notifyChanged();
  }
  const transact = (fn, save = true) => {
    const operation = serial.then(async () => {
      if (!state) {
        const saved = await storage.read();
        const loaded = saved ?? { version: 1, template: defaults(), items: [], paused: false };
        if (loaded.version !== 1 || !Array.isArray(loaded.items)) throw new Error('queue_unreadable');
        loaded.template = { ...defaults(), ...loaded.template };
        loaded.captionPresets ||= []; loaded.hashtagPresets ||= [];
        loaded.autoRemoveUploaded = loaded.autoRemoveUploaded === true;
        loaded.completedUploads ||= [];
        if (!Array.isArray(loaded.completedUploads) || loaded.completedUploads.some(item =>
          !item || typeof item.filePath !== 'string' || !validDeliveries(item.deliveries))) throw new Error('queue_unreadable');
        if (!Array.isArray(loaded.captionPresets) || !Array.isArray(loaded.hashtagPresets)) throw new Error('queue_unreadable');
        let interrupted = false;
        for (const item of loaded.items) {
          if (!item || typeof item !== 'object') throw new Error('queue_unreadable');
          if (!validDeliveries(item.deliveries)) throw new Error('queue_unreadable');
          item.deliveries ||= [];
          // Old queues kept only the last successful account on the card.
          if (item.status === 'scheduled' && accountName(item.account)) rememberDelivery(item, item.receipt);
          if (['uploading', 'ready'].includes(item.status)) { item.status = 'needs_attention'; item.error = 'studio_interrupted_check_status'; interrupted = true; }
        }
        if (interrupted) { loaded.paused = true; await storage.write(loaded); }
        state = loaded;
      }
      if (recoverWrite) {
        const next = structuredClone(state);
        recoverWrite(next);
        next.paused = true;
        await commit(next);
        recoverWrite = null;
      }
      // Work on a copy: failed validation/storage must not partially mutate plans.
      const next = save ? structuredClone(state) : state;
      const result = await fn(next);
      if (save && result !== null) await commit(next);
      return result === undefined ? structuredClone(state) : result;
    });
    serial = operation.catch(() => {});
    return operation;
  };
  function start() {
    if (stopped) return;
    if (worker) { kickRequested = true; return; }
    let settle;
    worker = (async () => {
      while (!stopped) {
        settle = null;
        const item = await transact((next) => {
          if (next.paused || next.items.some((i) => i.status === 'needs_attention')) return null;
          const candidate = next.items.find((i) => i.status === 'ready');
          if (!candidate) return null;
          candidate.status = 'uploading';
          delete candidate.accountCheck;
          return structuredClone(candidate);
        });
        if (!item) return;
        controller = new AbortController();
        try {
          if (stopped) throw new Error('operation_cancelled');
          validateItem(item);
          const receipt = await upload(item, controller.signal);
          if (receipt?.confirmed !== true) throw new Error('studio_submission_needs_review');
          settle = (next) => {
            const current = next.items.find((i) => i.id === item.id);
            current.status = 'scheduled'; current.receipt = receipt;
            rememberDelivery(current, receipt);
            if (next.autoRemoveUploaded) removeItem(next, current);
          };
        } catch (error) {
          settle = (next) => {
            const current = next.items.find((i) => i.id === item.id);
            current.status = 'needs_attention';
            const message = error?.message;
            current.error = typeof message === 'string' && /^[a-z_]{1,100}$/.test(message) ? message : 'studio_needs_attention';
            const check = error?.accountCheck;
            if (current.error === 'studio_account_mismatch' && check &&
              accountName(check.expected) && (check.actual === '' || accountName(check.actual)) &&
              ['before_upload', 'before_submit'].includes(check.phase)) {
              current.accountCheck = { expected: check.expected, actual: check.actual, phase: check.phase };
            }
            next.paused = true;
          };
        } finally { controller = null; }
        await transact(settle);
      }
    })().catch(() => {
      // Keep the result of an already attempted upload until storage recovers.
      // A claim that failed to save must also leave the queue paused.
      recoverWrite = settle || (() => {});
      notifyChanged();
    }).finally(() => {
      worker = null;
      if (kickRequested) { kickRequested = false; start(); }
    });
  }
  function hashtagPreset(next, id) {
    if (!id) return undefined;
    const preset = next.hashtagPresets.find(entry => entry.id === id);
    if (!preset) throw new Error('hashtag_preset_not_found');
    return preset;
  }
  function presetName(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 80) throw new Error('invalid_preset_name');
    return value.trim();
  }
  function savePreset(list, input, fields) {
    const existing = input.id ? list.findIndex(entry => entry.id === input.id) : -1;
    if (input.id && existing < 0) throw new Error('preset_not_found');
    const name = presetName(input.name);
    if (list.some((entry, index) => index !== existing && entry.name.toLowerCase() === name.toLowerCase())) throw new Error('preset_name_exists');
    const preset = { id: input.id || randomUUID(), name, ...fields };
    if (existing < 0) list.push(preset); else list[existing] = preset;
  }
  return {
    get() { return transact(() => undefined, false); },
    preferences(input) { return transact(next => {
      if (typeof input?.autoRemoveUploaded !== 'boolean') throw new Error('invalid_queue_preferences');
      next.autoRemoveUploaded = input.autoRemoveUploaded;
    }); },
    previewCaption(input) { return transact(next => composeCaption({
      title: input?.title, fileName: input?.fileName, number: input?.number,
      hashtagPreset: hashtagPreset(next, input?.hashtagPresetId)
    }), false); },
    saveCaptionPreset(input) { return transact(next => {
      hashtagPreset(next, input?.hashtagPresetId);
      savePreset(next.captionPresets, input, { title: captionText(input.title), hashtagPresetId: input.hashtagPresetId || '' });
    }); },
    saveHashtagPreset(input) { return transact(next => {
      savePreset(next.hashtagPresets, input, normalizeHashtagPreset(input));
    }); },
    removeCaptionPreset(id) { return transact(next => { next.captionPresets = next.captionPresets.filter(entry => entry.id !== id); }); },
    removeHashtagPreset(id) { return transact(next => {
      next.hashtagPresets = next.hashtagPresets.filter(entry => entry.id !== id);
      if (next.template.hashtagPresetId === id) next.template.hashtagPresetId = '';
      for (const preset of next.captionPresets) if (preset.hashtagPresetId === id) preset.hashtagPresetId = '';
    }); },
    template(input) { return transact((next) => {
      const interval = Number(input?.intervalMinutes);
      if (!Number.isInteger(interval) || interval < 5 || interval > 10080 || interval % 5) throw new Error('invalid_schedule_interval');
      const account = String(input.account || '').trim().replace(/^@/, '');
      if (account && !accountName(account)) throw new Error('studio_account_required');
      hashtagPreset(next, input.hashtagPresetId);
      const template = { ...normalizeSettings(input), hashtagPresetId: input.hashtagPresetId || '', account, autoUpload: input.autoUpload === true,
        firstAt: dateValue(input.firstAt, true), intervalMinutes: interval };
      if (template.autoUpload) validateItem({ account, settings: template, scheduledAt: template.firstAt });
      if (input.applySchedule === true) {
        validateSchedule(template.firstAt);
        const drafts = next.items.filter(item => item.status === 'draft');
        if (!drafts.length) throw new Error('queue_no_drafts');
        const occupied = new Set([...next.items.filter(item => item.status !== 'draft'), ...next.completedUploads]
          .flatMap(scheduleTimes).map(Date.parse).filter(Number.isFinite));
        let time = Date.parse(template.firstAt);
        for (const item of drafts) {
          while (occupied.has(time)) time += interval * 60000;
          item.scheduledAt = new Date(time).toISOString();
          if (['studio_schedule_too_soon', 'schedule_requires_five_minutes', 'invalid_schedule_time', 'schedule_time_in_past'].includes(item.error)) delete item.error;
          time += interval * 60000;
        }
      }
      next.template = template;
    }); },
    addGenerated(files) { return transact((next) => {
      if (!Array.isArray(files) || files.some((file) => typeof file !== 'string' || !path.isAbsolute(file))) throw new Error('invalid_video_file');
      const knownItems = [...next.items, ...next.completedUploads];
      const existing = new Set(knownItems.map((item) => path.resolve(item.filePath).toLowerCase()));
      let nextTime = next.template.firstAt ? Date.parse(next.template.firstAt) : null;
      if (nextTime !== null) {
        for (const value of knownItems.flatMap(scheduleTimes)) {
          const time = Date.parse(value);
          if (Number.isFinite(time)) nextTime = Math.max(nextTime, time + next.template.intervalMinutes * 60000);
        }
      }
      for (const filePath of files) {
        const key = path.resolve(filePath).toLowerCase();
        if (existing.has(key)) continue;
        existing.add(key);
        const name = path.basename(filePath, path.extname(filePath));
        const title = composeCaption({ title: next.template.title, fileName: filePath, number: next.items.length + next.completedUploads.length + 1,
          hashtagPreset: hashtagPreset(next, next.template.hashtagPresetId) });
        const item = { id: randomUUID(), filePath, name, settings: normalizeSettings({ ...next.template, title }), account: next.template.account || '',
          scheduledAt: nextTime === null ? '' : new Date(nextTime).toISOString(), status: 'draft', deliveries: [], createdAt: new Date(now()).toISOString() };
        if (next.template.autoUpload) {
          try { validateItem(item); item.status = 'ready'; }
          catch (error) { item.error = error.message; }
        }
        next.items.push(item);
        if (nextTime !== null) nextTime += next.template.intervalMinutes * 60000;
      }
    }).then((result) => { if (result.template.autoUpload) start(); return result; }); },
    update(input) { return transact((next) => {
      const item = next.items.find((entry) => entry.id === input?.id);
      if (!item || !['draft', 'scheduled'].includes(item.status)) throw new Error('queue_item_not_editable');
      const settings = normalizeSettings(input.settings);
      const scheduledAt = dateValue(input.scheduledAt, true);
      const account = String(input.account || '').trim().replace(/^@/, '');
      if (account && !accountName(account)) throw new Error('studio_account_required');
      const delivered = deliveryFor(item, account);
      if (!delivered && scheduledAt && Date.parse(scheduledAt) <= now()) throw new Error('schedule_time_in_past');
      item.settings = settings; item.scheduledAt = scheduledAt;
      item.account = account;
      item.status = delivered ? 'scheduled' : 'draft';
      if (delivered) item.receipt = structuredClone(delivered.receipt);
      else delete item.receipt;
      delete item.error;
      delete item.accountCheck;
    }); },
    remove(id) { return transact((next) => {
      const item = next.items.find((entry) => entry.id === id);
      if (!item || !['draft', 'ready', 'scheduled', 'needs_attention'].includes(item.status)) throw new Error('queue_item_not_editable');
      removeItem(next, item);
    }); },
    send(input) { return transact((next) => {
      if (input?.consent !== true || !Array.isArray(input.ids) || !input.ids.length) throw new Error('consent_required');
      const items = input.ids.map((id) => next.items.find((item) => item.id === id));
      if (items.some((item) => !item || item.status !== 'draft')) throw new Error('queue_item_not_editable');
      if (items.some(item => deliveryFor(item))) throw new Error('queue_account_already_uploaded');
      items.forEach(validateItem);
      items.forEach((item) => { item.status = 'ready'; delete item.error; delete item.accountCheck; });
      next.paused = next.items.some(item => item.status === 'needs_attention');
    }).then((result) => { start(); return result; }); },
    pause() {
      controller?.abort();
      return transact((next) => { next.paused = true; controller?.abort(); });
    },
    resume() { return transact((next) => { next.paused = next.items.some(item => item.status === 'needs_attention'); })
      .then((result) => { start(); return result; }); },
    reconcile(input) { return transact((next) => {
      const item = next.items.find((i) => i.id === input?.id);
      if (item?.status !== 'needs_attention' || !['scheduled', 'draft'].includes(input.status)) throw new Error('queue_item_not_editable');
      if (input.status === 'scheduled' && accountName(item.account)) rememberDelivery(item, item.receipt);
      item.status = input.status; item.reconciledAt = new Date(now()).toISOString(); delete item.error; delete item.accountCheck;
    }); },
    async idle() { await worker; },
    shutdown() { stopped = true; controller?.abort(); }
  };
}

module.exports = { createTikTokQueue, createQueueStorage, normalizeSettings };
