// 共享配置与文件工具：所有模块统一从这里取路径和参数校验。
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERIES_ROOT = process.env.SHORTDRAMA_SERIES_ROOT
  ? path.resolve(process.env.SHORTDRAMA_SERIES_ROOT)
  : path.join(ROOT, '剧集');
const PUBLIC_DIR = path.join(ROOT, 'ui', 'public');
const PIPELINE = process.env.SHORTDRAMA_PIPELINE
  ? path.resolve(process.env.SHORTDRAMA_PIPELINE)
  : path.join(ROOT, 'run_pipeline.ps1');
const PS_EXE = process.env.POWERSHELL_EXE || 'powershell.exe';
const PORT = Number(process.env.PORT || 8787);

const STYLES = ['都市现实', '古装武侠', '悬疑推理', '甜宠言情', '科幻未来', '校园青春', '喜剧搞笑', '惊悚悬疑'];
const DEFAULTS = { epSeconds: 36, shotSeconds: 6 };
const LIMITS = {
  minEpSeconds: 12,
  maxEpSeconds: 60,
  minShotSeconds: 3,
  maxShotSeconds: 10,
  maxScenes: 6,
  maxProjectLength: 80,
  maxBatchEpisodes: 20,
  maxChatMessages: 200,
  lockTtlMs: 2 * 60 * 60 * 1000,
};

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function validateProjectName(name) {
  const s = String(name || '').trim();
  if (!s) return '系列名不能为空';
  if (s.length > LIMITS.maxProjectLength) return '系列名不能超过 ' + LIMITS.maxProjectLength + ' 个字符';
  if (/[\u0000-\u001f\u007f]/.test(s)) return '系列名不能包含控制字符';
  if (/[\\/:*?"<>|]/.test(s)) return '系列名不能包含 \\ / : * ? " < > |';
  if (s === '.' || s === '..') return '系列名不能是 . 或 ..';
  if (s.startsWith('.')) return '系列名不能以 . 开头';
  if (/[. ]$/.test(s)) return '系列名不能以点或空格结尾';
  const base = s.split('.')[0].trim().toUpperCase();
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$)$/.test(base)) {
    return '系列名不能使用 Windows 保留设备名';
  }
  return '';
}

function safeProject(name) {
  return validateProjectName(name) ? '' : String(name).trim();
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readTextSafe(filePath));
  } catch {
    return null;
  }
}

function nowStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function backupFile(filePath, tag) {
  if (!fs.existsSync(filePath)) return '';
  const backup = filePath + '.' + (tag || 'bak') + '-' + nowStamp();
  try {
    fs.copyFileSync(filePath, backup);
    return backup;
  } catch {
    return '';
  }
}

function writeTextAtomic(filePath, text) {
  ensureDir(path.dirname(filePath));
  const tmp = filePath + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, String(text), 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      /* 某些文件系统不支持 fsync，忽略 */
    }
  } finally {
    fs.closeSync(fd);
  }
  if (fs.existsSync(filePath)) backupFile(filePath, 'bak');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.unlinkSync(filePath);
    } catch {
      /* 目标本来就不存在 */
    }
    fs.renameSync(tmp, filePath);
  }
}

function writeJsonAtomic(filePath, value) {
  writeTextAtomic(filePath, JSON.stringify(value, null, 2));
}

function seriesDir(name) {
  return path.join(SERIES_ROOT, String(name || ''));
}

function archivePath(name) {
  return path.join(seriesDir(name), '系列档案.json');
}

function readSeriesArchive(name) {
  const value = readJsonSafe(archivePath(name));
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function episodeNumber(id) {
  const match = String(id || '').match(/^EP(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function episodeId(number) {
  return 'EP' + String(Math.max(1, Number(number) || 1)).padStart(3, '0');
}

function listEpisodeDirs(name) {
  const dir = seriesDir(name);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^EP\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => episodeNumber(left) - episodeNumber(right));
}

function seriesUpdatedMs(name) {
  const dir = seriesDir(name);
  let mtime = 0;
  try {
    mtime = fs.statSync(dir).mtimeMs;
  } catch {
    /* 忽略无法读取的目录 */
  }
  const archive = readSeriesArchive(name);
  const updated = Date.parse(String((archive && archive.updatedAt) || ''));
  if (Number.isFinite(updated)) mtime = Math.max(mtime, updated);
  return mtime;
}

function listProjects() {
  if (!fs.existsSync(SERIES_ROOT)) return [];
  return fs
    .readdirSync(SERIES_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => ({ name: d.name, mtime: seriesUpdatedMs(d.name) }))
    .sort((a, b) => b.mtime - a.mtime)
    .map((item) => item.name);
}

function seriesMeta(name) {
  const dir = seriesDir(name);
  const archive = readSeriesArchive(name) || {};
  const all = listEpisodeDirs(name);
  const complete = [];
  const incomplete = [];
  for (const id of all) {
    if (isEpisodeComplete(path.join(dir, id))) complete.push(id);
    else incomplete.push(id);
  }
  const existingIds = new Set(all.map((id) => String(id).toUpperCase()));
  const lastNumber = all.length ? episodeNumber(all[all.length - 1]) : 0;
  const archiveEpisodes = Array.isArray(archive.episodes) ? archive.episodes : [];
  const plannedEpisodes = Array.isArray(archive.plannedEpisodes) ? archive.plannedEpisodes : [];
  const seasonPlan =
    archive.seasonPlan && typeof archive.seasonPlan === 'object' && !Array.isArray(archive.seasonPlan)
      ? archive.seasonPlan
      : {};
  const archivedLast = archiveEpisodes.reduce((max, item) => {
    return Math.max(max, episodeNumber(item && item.id));
  }, 0);
  return {
    name,
    title: String(archive.title || name),
    hasArchive: Boolean(archive.title || archive.premise || archive.style || Array.isArray(archive.episodes)),
    premise: String(archive.premise || ''),
    style: String(archive.style || ''),
    epSeconds: Number(archive.epSeconds) || 0,
    shotSeconds: Number(archive.shotSeconds) || 0,
    updatedAt: String(archive.updatedAt || ''),
    modelProfile: String(archive.modelProfile || ''),
    state: String(archive.state || ''),
    completeCount: complete.length,
    incompleteCount: incomplete.length,
    episodeCount: complete.length + incomplete.length,
    lastEpisode: complete.length ? complete[complete.length - 1] : '',
    nextEpisode: episodeId(Math.max(lastNumber, archivedLast) + 1),
    charactersCount: Array.isArray(archive.characters) ? archive.characters.length : 0,
    assetsCount: Array.isArray(archive.assets) ? archive.assets.length : 0,
    hooksCount: Array.isArray(archive.hooks) ? archive.hooks.length : 0,
    plannedCount: plannedEpisodes.length,
    pendingPlannedCount: plannedEpisodes.filter(
      (item) => item && item.id && !existingIds.has(String(item.id).toUpperCase())
    ).length,
    planEpisodeCount: Number(seasonPlan.episodeCount) || 0,
    planStartEpisode: Number(seasonPlan.startEpisode) || 0,
    logline: String(seasonPlan.logline || ''),
    planAppliedAt: String(seasonPlan.appliedAt || ''),
  };
}

function listSeries() {
  return listProjects().map((name) => seriesMeta(name));
}

function isEpisodeComplete(epDir) {
  if (fs.existsSync(path.join(epDir, '.done'))) return true;
  return (
    fs.existsSync(path.join(epDir, '剧本.md')) &&
    fs.existsSync(path.join(epDir, '图片提示词.md')) &&
    fs.existsSync(path.join(epDir, '视频提示词.md'))
  );
}

function validateDurations(epSeconds, shotSeconds) {
  const ep = clampInt(epSeconds, LIMITS.minEpSeconds, LIMITS.maxEpSeconds, DEFAULTS.epSeconds);
  const shot = clampInt(shotSeconds, LIMITS.minShotSeconds, LIMITS.maxShotSeconds, DEFAULTS.shotSeconds);
  const sceneCount = Math.max(2, Math.min(LIMITS.maxScenes, Math.round(ep / shot)));
  const actualSeconds = sceneCount * shot;
  const tolerance = Math.max(3, Math.round(ep * 0.15));
  if (Math.abs(actualSeconds - ep) > tolerance) {
    return {
      ok: false,
      error:
        '时长不匹配：每集 ' + ep + ' 秒、单镜 ' + shot + ' 秒，按 2~' + LIMITS.maxScenes +
        ' 场会得到 ' + actualSeconds + ' 秒。请调整每集/单镜时长，或把每集控制在 ' +
        (2 * shot) + '~' + (LIMITS.maxScenes * shot) + ' 秒。',
      epSeconds: ep,
      shotSeconds: shot,
      sceneCount,
      actualSeconds,
    };
  }
  return { ok: true, epSeconds: ep, shotSeconds: shot, sceneCount, actualSeconds };
}

function clampDialogueWords(shotSeconds) {
  return Math.max(4, Math.round(Number(shotSeconds || DEFAULTS.shotSeconds) * 2.2));
}

function clipText(text, max) {
  const s = String(text || '');
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.65);
  const tail = max - head;
  return s.slice(0, head) + '\n...\n' + s.slice(-tail);
}

function lockPath(project, kind = 'workbench') {
  return path.join(seriesDir(project), '.lock-' + String(kind || 'workbench'));
}

function readLock(project, kind = 'workbench') {
  const file = lockPath(project, kind);
  const value = readJsonSafe(file);
  if (!value || typeof value !== 'object') return null;
  const startedAt = Number(value.startedAt) || 0;
  return { ...value, file, startedAt, fresh: startedAt > 0 && Date.now() - startedAt < LIMITS.lockTtlMs };
}

function writeLock(project, kind, data) {
  const file = lockPath(project, kind);
  ensureDir(path.dirname(file));
  writeJsonAtomic(file, { ...data, startedAt: Date.now() });
  return file;
}

function clearLock(project, kind = 'workbench', token = '') {
  const file = lockPath(project, kind);
  if (token) {
    const current = readJsonSafe(file);
    if (!current || String(current.token || '') !== String(token)) return false;
  }
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  ROOT,
  SERIES_ROOT,
  PUBLIC_DIR,
  PIPELINE,
  PS_EXE,
  PORT,
  STYLES,
  DEFAULTS,
  LIMITS,
  clampInt,
  validateProjectName,
  safeProject,
  ensureDir,
  readTextSafe,
  readJsonSafe,
  nowStamp,
  backupFile,
  writeTextAtomic,
  writeJsonAtomic,
  seriesDir,
  archivePath,
  readSeriesArchive,
  episodeNumber,
  episodeId,
  listEpisodeDirs,
  seriesUpdatedMs,
  listProjects,
  listSeries,
  seriesMeta,
  isEpisodeComplete,
  validateDurations,
  clampDialogueWords,
  clipText,
  lockPath,
  readLock,
  writeLock,
  clearLock,
};
