// 共享配置与文件工具：所有模块统一从这里取路径和参数校验。
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERIES_ROOT = path.join(ROOT, '剧集');
const PUBLIC_DIR = path.join(ROOT, 'ui', 'public');
const PIPELINE = path.join(ROOT, 'run_pipeline.ps1');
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

function listProjects() {
  if (!fs.existsSync(SERIES_ROOT)) return [];
  return fs
    .readdirSync(SERIES_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => {
      const dir = path.join(SERIES_ROOT, d.name);
      let mtime = 0;
      try {
        mtime = fs.statSync(dir).mtimeMs;
      } catch {
        /* 忽略无法读取的目录 */
      }
      return { name: d.name, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime)
    .map((item) => item.name);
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
  listProjects,
  isEpisodeComplete,
  validateDurations,
  clampDialogueWords,
  clipText,
};
