// 本地短剧工作台服务（零依赖 Node，默认端口 8787）
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const cfg = require('./config');
const modelAdapter = require('./model-adapter');

const ROOT = cfg.ROOT;
const SERIES_ROOT = cfg.SERIES_ROOT;
const PUBLIC_DIR = cfg.PUBLIC_DIR;
const PIPELINE = cfg.PIPELINE;
const PS_EXE = cfg.PS_EXE;
const PORT = cfg.PORT;
const STYLES = cfg.STYLES;
const DEFAULTS = cfg.DEFAULTS;

const run = {
  active: false,
  lines: [],
  ep: '',
  project: '',
  ok: null,
  exitCode: null,
  message: '',
  child: null,
  canceled: false,
  startedAt: 0,
  timer: null,
  snapshot: '',
};

const jobs = new Map();
let jobOrder = [];
let activeJobId = '';
let lastJobId = '';
let jobSeq = 0;
let queueLoaded = false;

const JOB_LOG_LIMIT = 600;
const JOB_HISTORY_LIMIT = 120;
const QUEUE_DIR = path.join(SERIES_ROOT, '.workbench');
const QUEUE_FILE = path.join(QUEUE_DIR, 'queue.json');

function currentModels() {
  try {
    const active = modelAdapter.getConfig().activeModel;
    return active && active.models ? active.models : { story: '', image: '', video: '' };
  } catch {
    return { story: '', image: '', video: '' };
  }
}

function configSafe() {
  try {
    return modelAdapter.getConfig();
  } catch (error) {
    return { active: '', models: [], activeModel: null, error: error.message };
  }
}

function profileSafe() {
  try {
    return { name: modelAdapter.getProfileName(), label: modelAdapter.getProfileLabel() };
  } catch {
    return { name: '', label: '' };
  }
}

function readTextSafe(filePath) {
  return cfg.readTextSafe(filePath);
}

function readJsonSafe(filePath) {
  return cfg.readJsonSafe(filePath);
}

function listProjects() {
  return cfg.listProjects();
}

function seriesInfo(project) {
  const j = readJsonSafe(path.join(SERIES_ROOT, project, '系列档案.json')) || {};
  return {
    premise: j.premise || '',
    title: j.title || '',
    state: j.state || '',
    initialState: j.initialState || '',
    style: j.style || '',
    epSeconds: Number(j.epSeconds) || 0,
    shotSeconds: Number(j.shotSeconds) || 0,
    modelProfile: String(j.modelProfile || ''),
    updatedAt: String(j.updatedAt || ''),
    episodeCount: Array.isArray(j.episodes) ? j.episodes.length : 0,
    hooks: Array.isArray(j.hooks) ? j.hooks : [],
    characters: Array.isArray(j.characters) ? j.characters : [],
    assets: Array.isArray(j.assets) ? j.assets : [],
    episodes: Array.isArray(j.episodes) ? j.episodes : [],
  };
}

function episodeFileTime(epDir) {
  let newest = 0;
  for (const file of ['剧本.md', '图片提示词.md', '视频提示词.md', '校验报告.md', 'manifest.json', '.done']) {
    try {
      newest = Math.max(newest, fs.statSync(path.join(epDir, file)).mtimeMs);
    } catch {
      /* 文件不存在就跳过 */
    }
  }
  return newest;
}

function episodeSummary(project, id, archiveValue) {
  const epDir = path.join(SERIES_ROOT, project, id);
  const manifest = readJsonSafe(path.join(epDir, 'manifest.json')) || {};
  const archive = archiveValue || readJsonSafe(path.join(SERIES_ROOT, project, '系列档案.json')) || {};
  const archived = (Array.isArray(archive.episodes) ? archive.episodes : []).find(
    (item) => item && String(item.id || '') === id
  ) || {};
  return {
    id,
    title: String(manifest.title || archived.title || ''),
    summary: String(archived.summary || ''),
    duration: Number(manifest.duration) || 0,
    scenes: Number(manifest.scenes) || 0,
    shotSeconds: Number(manifest.shotSeconds) || 0,
    generatedAt: String(manifest.generatedAt || ''),
    modelProfile: String(manifest.modelProfile || ''),
    models: manifest.models && typeof manifest.models === 'object' ? manifest.models : {},
    style: String(manifest.style || ''),
    validation: String(manifest.validation || ''),
    complete: cfg.isEpisodeComplete(epDir),
    mtime: episodeFileTime(epDir),
  };
}

function listEpisodeSummaries(project) {
  const dir = path.join(SERIES_ROOT, project);
  if (!fs.existsSync(dir)) return { episodes: [], incomplete: [] };
  const archive = readJsonSafe(path.join(dir, '系列档案.json')) || {};
  const episodes = [];
  const incomplete = [];
  for (const id of cfg.listEpisodeDirs(project)) {
    const summary = episodeSummary(project, id, archive);
    if (summary.complete) episodes.push(summary);
    else incomplete.push(id);
  }
  return { episodes, incomplete };
}

function readEpisodeContent(project, ep) {
  const epDir = path.join(SERIES_ROOT, project, ep);
  if (!fs.existsSync(epDir)) return null;
  const summary = episodeSummary(project, ep);
  return {
    ...summary,
    script: readTextSafe(path.join(epDir, '剧本.md')),
    image: readTextSafe(path.join(epDir, '图片提示词.md')),
    video: readTextSafe(path.join(epDir, '视频提示词.md')),
    validation: readTextSafe(path.join(epDir, '校验报告.md')),
    manifest: readJsonSafe(path.join(epDir, 'manifest.json')) || {},
  };
}

function modelProfileLabel(profileId) {
  const id = String(profileId || '').trim();
  if (!id) return '';
  try {
    const found = modelAdapter.listProfiles().find((item) => item.key === id);
    return found ? found.label : id;
  } catch {
    return id;
  }
}

function seriesSummary(project) {
  const meta = cfg.seriesMeta(project);
  const jobsForProject = projectJobs(project);
  const active = jobsForProject.find((job) => job.status === 'running') || null;
  const queued = jobsForProject.filter((job) => job.status === 'queued').length;
  const last = jobsForProject
    .filter((job) => job.status !== 'queued')
    .sort((left, right) => (right.finishedAt || 0) - (left.finishedAt || 0))[0] || null;
  return {
    ...meta,
    modelLabel: modelProfileLabel(meta.modelProfile),
    running: Boolean(active),
    queued,
    lastJob: last ? jobSummary(last) : null,
  };
}

function allSeriesSummaries() {
  return cfg.listProjects().map((name) => seriesSummary(name));
}

const OUTPUT_DEFS = {
  script: { file: '剧本.md', canonical: 'EN', other: '剧本.zh.md', label: '剧本' },
  image: { file: '图片提示词.md', canonical: 'EN', other: '图片提示词.zh.md', label: '图片提示词' },
  video: { file: '视频提示词.md', canonical: 'EN', other: '视频提示词.zh.md', label: '视频提示词' },
  validation: { file: '校验报告.md', canonical: 'ZH', other: '校验报告.en.md', label: '校验报告' },
  archive: { file: '系列档案.md', canonical: 'ZH', other: '系列档案.en.md', label: '系列档案' },
};

function outputRequest(project, ep, tab, lang) {
  const def = OUTPUT_DEFS[tab];
  if (!def) return null;
  if (tab !== 'archive' && !/^EP\d+$/.test(ep)) return null;
  const base = tab === 'archive' ? path.join(SERIES_ROOT, project) : path.join(SERIES_ROOT, project, ep);
  return {
    def,
    lang,
    base,
    sourcePath: path.join(base, def.file),
    cachePath: lang === def.canonical ? '' : path.join(base, def.other),
  };
}

function fileMtime(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function cachedTranslationIsFresh(sourcePath, cachePath) {
  if (!cachePath) return false;
  const sourceTime = fileMtime(sourcePath);
  const cacheTime = fileMtime(cachePath);
  return sourceTime > 0 && cacheTime >= sourceTime && readTextSafe(cachePath).trim().length > 0;
}

function cleanTranslatedOutput(raw) {
  let text = String(raw || '').replace(/\r\n/g, '\n').trim();
  const fence = text.match(/^```(?:markdown|md|text)?\s*\n([\s\S]*?)\n```$/i);
  if (fence) text = fence[1].trim();
  return text + (text ? '\n' : '');
}

function translationPrompt(tab, lang, text) {
  const label = (OUTPUT_DEFS[tab] && OUTPUT_DEFS[tab].label) || tab;
  const editorial = tab === 'archive' || tab === 'validation';
  if (lang === 'ZH') {
    return (
      '请把下面这份短剧制作产物翻译成自然、准确、适合直接阅读的简体中文。\n' +
      '必须完整保留原文的结构、Markdown 标题层级、场次编号（如 EP001-SC001）、MOTION-* / SHOT-* 等标识符、方括号、标签和所有技术标记。\n' +
      (editorial
        ? '标题、小节名、字段名和说明文字都要翻译成中文；人物姓名保持原文。\n'
        : '只翻译叙事、动作、对白和说明文字；人物姓名、专有名词、英文技术字段保持原样，不要把角色名改成别名或新名字。\n') +
      '不要添加解释、前言、后记或代码围栏，只输出翻译后的完整文档。\n\n' +
      '产物类型：' + label + '\n\n' +
      text
    );
  }
  return (
    'Translate the following short-drama production artifact into clear, natural English.\n' +
    'Preserve the complete structure, Markdown heading levels, scene IDs (such as EP001-SC001), MOTION-* / SHOT-* identifiers, brackets, tags, JSON keys and all technical markers exactly as written.\n' +
    (editorial
      ? 'Translate section headings, field labels and explanatory prose into English. For Chinese character names use standard pinyin (for example, 刘晨 -> Liu Chen); translate nicknames by sound rather than literal meaning (for example, 晨哥 -> Chen Ge).\n'
      : 'Translate prose, action, dialogue and explanatory text. Keep character names, proper nouns and technical field labels unchanged; never rename a character or add a different story.\n') +
    'Do not add explanations, preambles, postambles or code fences. Return only the complete translated document.\n\n' +
    'Artifact type: ' + label + '\n\n' +
    text
  );
}

async function translateOutput(project, ep, tab, lang) {
  const request = outputRequest(project, ep, tab, lang);
  if (!request) throw httpError(400, '产物类型或集数不合法');
  const source = readTextSafe(request.sourcePath);
  if (!source.trim()) throw httpError(404, '这一份产物还不存在');
  if (lang === request.def.canonical) {
    return { text: source, lang, cached: true, file: request.def.file, sourceLang: request.def.canonical };
  }
  if (cachedTranslationIsFresh(request.sourcePath, request.cachePath)) {
    return {
      text: readTextSafe(request.cachePath),
      lang,
      cached: true,
      file: path.basename(request.cachePath),
      sourceLang: request.def.canonical,
    };
  }
  const budget = Math.min(12000, Math.max(1800, Math.ceil(source.length * 1.15)));
  const translated = cleanTranslatedOutput(
    await modelAdapter.chat('assistant', translationPrompt(tab, lang, source), budget, undefined, 300000)
  );
  if (!translated.trim()) throw httpError(502, '模型没有返回翻译内容');
  cfg.writeTextAtomic(request.cachePath, translated);
  return {
    text: translated,
    lang,
    cached: false,
    file: path.basename(request.cachePath),
    sourceLang: request.def.canonical,
  };
}

function characterKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function cleanCharacterField(value, max = 500) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function characterAliases(value) {
  const values = Array.isArray(value) ? value : String(value || '').split(/[,，、;；\n]+/);
  return Array.from(new Set(values.map((item) => cleanCharacterField(item, 80)).filter(Boolean)));
}

function makeCharacterId(archive, name) {
  const used = new Set(
    (Array.isArray(archive.characters) ? archive.characters : [])
      .map((item) => String((item && item.id) || '').trim())
      .filter(Boolean)
  );
  const ascii = String(name || '')
    .normalize('NFKD')
    .replace(/[^\x00-\x7F]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const hash = crypto.createHash('sha1').update(String(name || '')).digest('hex').slice(0, 8).toUpperCase();
  const base = 'CHAR-' + (ascii ? ascii.slice(0, 28).replace(/-+$/g, '') : hash);
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    id = base + '-' + suffix;
    suffix += 1;
  }
  return id;
}

function archiveMarkdown(archive) {
  const lines = [];
  lines.push('# 系列档案：' + String(archive.title || ''));
  lines.push('');
  lines.push('- 梗概：' + String(archive.premise || ''));
  lines.push('- 风格：' + String(archive.style || ''));
  lines.push('- 每集时长：' + String(archive.epSeconds ?? '') + ' 秒');
  lines.push('- 单镜时长：' + String(archive.shotSeconds ?? '') + ' 秒');
  lines.push('- 当前状态：' + String(archive.state || ''));
  const hooks = (Array.isArray(archive.hooks) ? archive.hooks : []).map(String).filter(Boolean);
  lines.push('- 未回收钩子：' + (hooks.length ? hooks.join('；') : '无'));
  lines.push('');
  lines.push('## 角色');
  const characters = (Array.isArray(archive.characters) ? archive.characters : []).filter(
    (item) => item && item.name
  );
  if (!characters.length) {
    lines.push('- 暂无');
  } else {
    for (const character of characters) {
      const bits = [];
      if (character.gender) bits.push('性别：' + String(character.gender));
      if (character.age) bits.push('年龄：' + String(character.age));
      if (character.build) bits.push('体型：' + String(character.build));
      if (character.hair) bits.push('发型：' + String(character.hair));
      if (character.wardrobe) bits.push('默认造型：' + String(character.wardrobe));
      if (character.voice) bits.push('音色：' + String(character.voice));
      if (character.assetId) bits.push('形象锚点：`' + String(character.assetId) + '`');
      const aliases = (Array.isArray(character.aliases) ? character.aliases : []).map(String).filter(Boolean);
      if (aliases.length) bits.push('别名：' + aliases.join('、'));
      lines.push('- **' + String(character.name) + '**（' + String(character.id || '') + '）');
      if (bits.length) lines.push('  - ' + bits.join('；'));
    }
  }
  lines.push('');
  lines.push('## 资产');
  const assets = (Array.isArray(archive.assets) ? archive.assets : []).filter((item) => item && item.id);
  if (!assets.length) {
    lines.push('- 暂无');
  } else {
    for (const asset of assets) {
      lines.push(
        '- `' +
          String(asset.id) +
          '`（' +
          String(asset.kind || '') +
          '，' +
          String(asset.cn || '') +
          '）：' +
          String(asset.facts || '')
      );
    }
  }
  lines.push('');
  lines.push('## 剧集');
  const episodes = (Array.isArray(archive.episodes) ? archive.episodes : [])
    .filter(Boolean)
    .slice()
    .sort((left, right) => episodeNumber(left.id) - episodeNumber(right.id));
  if (!episodes.length) {
    lines.push('- 暂无');
  } else {
    for (const episode of episodes) {
      lines.push(
        '- ' +
          String(episode.id || '') +
          ' ' +
          String(episode.title || '') +
          '：' +
          String(episode.summary || '')
      );
      lines.push('  - 结尾状态：' + String(episode.stateAfter || ''));
      lines.push('  - 钩子：' + String(episode.hook || ''));
    }
  }
  return lines.join('\n') + '\n';
}

function saveSeriesArchive(project, archive) {
  const dir = path.join(SERIES_ROOT, project);
  archive.updatedAt = new Date().toISOString();
  cfg.writeJsonAtomic(path.join(dir, '系列档案.json'), archive);
  cfg.writeTextAtomic(path.join(dir, '系列档案.md'), archiveMarkdown(archive));
}

function updateCharacter(project, body) {
  const archivePath = path.join(SERIES_ROOT, project, '系列档案.json');
  if (!fs.existsSync(archivePath)) throw httpError(404, '这个系列还没有系列档案，请先生成第 1 集');
  const archive = readJsonSafe(archivePath);
  if (!archive || typeof archive !== 'object') throw httpError(500, '系列档案格式不正确');
  if (!Array.isArray(archive.characters)) archive.characters = [];

  const name = cleanCharacterField(body.name, 80);
  if (!name) throw httpError(400, '请填写角色姓名');
  const id = cleanCharacterField(body.id, 80);
  const aliases = characterAliases(body.aliases);
  const fields = {
    name,
    aliases,
    role: cleanCharacterField(body.role, 120),
    gender: cleanCharacterField(body.gender, 40),
    age: cleanCharacterField(body.age, 40),
    build: cleanCharacterField(body.build, 120),
    hair: cleanCharacterField(body.hair, 160),
    wardrobe: cleanCharacterField(body.wardrobe, 300),
    voice: cleanCharacterField(body.voice, 120),
    notes: cleanCharacterField(body.notes, 800),
  };

  let character = null;
  if (id) {
    character = archive.characters.find((item) => item && String(item.id || '') === id) || null;
    if (!character) throw httpError(404, '找不到要编辑的角色');
  }

  const duplicate = archive.characters.find((item) => {
    if (!item || item === character) return false;
    return characterKey(item.name) === characterKey(name) || (Array.isArray(item.aliases) && item.aliases.some((alias) => characterKey(alias) === characterKey(name)));
  });
  if (duplicate) throw httpError(409, '角色「' + name + '」已经存在，请直接编辑它');

  if (character) {
    Object.assign(character, fields);
  } else {
    character = {
      id: makeCharacterId(archive, name),
      ...fields,
      assetId: '',
      firstEp: '',
      lastEp: '',
    };
    archive.characters.push(character);
  }
  saveSeriesArchive(project, archive);
  return { character, series: seriesInfo(project), archive: readTextSafe(path.join(SERIES_ROOT, project, '系列档案.md')) };
}

function cleanTextValue(value, max) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, max);
}

function uniqueAssetId(archive, base) {
  const used = new Set(
    (Array.isArray(archive.assets) ? archive.assets : [])
      .map((item) => String((item && item.id) || '').trim())
      .filter(Boolean)
  );
  const cleanBase = String(base || 'IMG-ASSET').trim() || 'IMG-ASSET';
  let id = cleanBase;
  let suffix = 2;
  while (used.has(id)) {
    id = cleanBase + '-' + suffix;
    suffix += 1;
  }
  return id;
}

function updateSeriesSettings(project, body) {
  const archivePath = path.join(SERIES_ROOT, project, '系列档案.json');
  if (!fs.existsSync(archivePath)) throw httpError(404, '这个系列还没有系列档案，请先生成第 1 集');
  const archive = readJsonSafe(archivePath);
  if (!archive || typeof archive !== 'object') throw httpError(500, '系列档案格式不正确');
  const durations = cfg.validateDurations(
    body.epSeconds === undefined ? archive.epSeconds : body.epSeconds,
    body.shotSeconds === undefined ? archive.shotSeconds : body.shotSeconds
  );
  if (!durations.ok) throw httpError(400, durations.error);
  const premise = cleanTextValue(body.premise === undefined ? archive.premise : body.premise, 4000);
  if (!premise) throw httpError(400, '故事梗概不能为空');
  const profileId = cleanTextValue(body.modelProfile === undefined ? archive.modelProfile : body.modelProfile, 120);
  if (profileId) {
    const exists = modelAdapter.listProfiles().some((item) => item.key === profileId);
    if (!exists) throw httpError(400, '模型配置不存在：' + profileId);
  }
  archive.title = cleanTextValue(body.title === undefined ? archive.title : body.title, 120) || project;
  archive.premise = premise;
  archive.style = cleanTextValue(body.style === undefined ? archive.style : body.style, 200) || String(archive.style || '');
  archive.epSeconds = durations.epSeconds;
  archive.shotSeconds = durations.shotSeconds;
  archive.modelProfile = profileId;
  saveSeriesArchive(project, archive);
  return {
    project,
    series: seriesInfo(project),
    summary: seriesSummary(project),
    archive: readTextSafe(path.join(SERIES_ROOT, project, '系列档案.md')),
  };
}

function exportSeries(project, tabs) {
  const info = seriesInfo(project);
  const { episodes } = listEpisodeSummaries(project);
  if (!episodes.length) throw httpError(400, '这个系列还没有完整集，暂时不能导出');
  const allowed = new Set(['script', 'image', 'video', 'validation']);
  const wanted = new Set((Array.isArray(tabs) ? tabs : []).filter((tab) => allowed.has(tab)));
  if (!wanted.size) {
    for (const tab of allowed) wanted.add(tab);
  }
  const labels = {
    script: '剧本',
    image: '图片提示词',
    video: '视频提示词',
    validation: '校验报告',
  };
  const lines = [];
  lines.push('# ' + (info.title || project) + ' · 整季导出');
  lines.push('');
  lines.push('- 系列目录：`' + project + '`');
  lines.push('- 梗概：' + info.premise);
  lines.push('- 风格：' + info.style);
  lines.push('- 每集时长：' + info.epSeconds + ' 秒 / 单镜 ' + info.shotSeconds + ' 秒');
  lines.push('- 完整集数：' + episodes.length);
  lines.push('');
  for (const episode of episodes) {
    const content = readEpisodeContent(project, episode.id);
    if (!content) continue;
    lines.push('## ' + episode.id + (episode.title ? ' · ' + episode.title : ''));
    lines.push('');
    for (const tab of ['script', 'image', 'video', 'validation']) {
      if (!wanted.has(tab)) continue;
      const text = String(content[tab] || '').trim();
      if (!text) continue;
      lines.push('### ' + labels[tab]);
      lines.push('');
      lines.push(text);
      lines.push('');
    }
  }
  return {
    filename: (info.title || project) + '-整季.md',
    text: lines.join('\n'),
    episodes: episodes.length,
  };
}

function renameSeries(from, to) {
  const fromDir = cfg.seriesDir(from);
  const toDir = cfg.seriesDir(to);
  if (!fs.existsSync(fromDir)) throw httpError(404, '要重命名的系列不存在');
  if (fs.existsSync(toDir)) throw httpError(409, '目标系列名已存在');
  fs.renameSync(fromDir, toDir);
  const archive = readJsonSafe(path.join(toDir, '系列档案.json'));
  if (archive && typeof archive === 'object') {
    if (!archive.title || String(archive.title) === from) {
      archive.title = to;
      saveSeriesArchive(to, archive);
    }
  }
  return { project: to, summary: seriesSummary(to) };
}

function copyDirectory(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to);
    else fs.copyFileSync(from, to);
  }
}

function duplicateSeries(from, to, options = {}) {
  const fromDir = cfg.seriesDir(from);
  const toDir = cfg.seriesDir(to);
  if (!fs.existsSync(fromDir)) throw httpError(404, '要复制的系列不存在');
  if (fs.existsSync(toDir)) throw httpError(409, '目标系列名已存在');
  const sourceArchive = readJsonSafe(path.join(fromDir, '系列档案.json'));
  if (!sourceArchive || typeof sourceArchive !== 'object') {
    throw httpError(400, '源系列没有可复制的系列档案');
  }
  const includeEpisodes = Boolean(options.includeEpisodes);
  cfg.ensureDir(toDir);
  const clone = JSON.parse(JSON.stringify(sourceArchive));
  clone.title = to;
  clone.updatedAt = new Date().toISOString();
  if (!includeEpisodes) {
    clone.episodes = [];
    clone.hooks = [];
    clone.state = clone.initialState || 'Series start.';
  }
  if (includeEpisodes) {
    for (const id of cfg.listEpisodeDirs(from)) {
      copyDirectory(path.join(fromDir, id), path.join(toDir, id));
    }
  }
  saveSeriesArchive(to, clone);
  return { project: to, summary: seriesSummary(to) };
}

function deleteSeries(project) {
  const dir = cfg.seriesDir(project);
  if (!fs.existsSync(dir)) throw httpError(404, '系列不存在');
  const backupRoot = path.join(SERIES_ROOT, '.backup');
  cfg.ensureDir(backupRoot);
  const target = path.join(backupRoot, project + '-' + cfg.nowStamp());
  fs.renameSync(dir, target);
  return { project, backup: target };
}

function importCharacters(project, sourceProject, ids) {
  if (project === sourceProject) throw httpError(400, '不能从当前系列导入');
  const targetPath = path.join(SERIES_ROOT, project, '系列档案.json');
  const sourcePath = path.join(SERIES_ROOT, sourceProject, '系列档案.json');
  if (!fs.existsSync(targetPath)) throw httpError(404, '当前系列还没有系列档案');
  if (!fs.existsSync(sourcePath)) throw httpError(404, '来源系列没有系列档案');
  const target = readJsonSafe(targetPath);
  const source = readJsonSafe(sourcePath);
  if (!target || !source) throw httpError(500, '系列档案格式不正确');
  if (!Array.isArray(target.characters)) target.characters = [];
  if (!Array.isArray(target.assets)) target.assets = [];
  const wanted = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null;
  const added = [];
  for (const character of Array.isArray(source.characters) ? source.characters : []) {
    if (!character || !character.name) continue;
    if (wanted && !wanted.has(String(character.id || ''))) continue;
    const duplicate = target.characters.some((item) => {
      if (!item) return false;
      if (characterKey(item.name) === characterKey(character.name)) return true;
      const aliases = Array.isArray(item.aliases) ? item.aliases : [];
      return aliases.some((alias) => characterKey(alias) === characterKey(character.name));
    });
    if (duplicate) continue;
    const clone = JSON.parse(JSON.stringify(character));
    clone.id = makeCharacterId(target, clone.name);
    clone.firstEp = '';
    clone.lastEp = '';
    clone.assetId = '';
    const sourceAsset = (Array.isArray(source.assets) ? source.assets : []).find(
      (asset) => asset && String(asset.id || '') === String(character.assetId || '')
    );
    if (sourceAsset) {
      const assetClone = JSON.parse(JSON.stringify(sourceAsset));
      assetClone.id = uniqueAssetId(target, sourceAsset.id);
      assetClone.firstEp = '';
      assetClone.lastEp = '';
      target.assets.push(assetClone);
      clone.assetId = assetClone.id;
    }
    target.characters.push(clone);
    added.push(clone.name);
  }
  if (!added.length) throw httpError(409, '没有可导入的新角色（可能已经存在）');
  saveSeriesArchive(project, target);
  return {
    added,
    series: seriesInfo(project),
    archive: readTextSafe(path.join(SERIES_ROOT, project, '系列档案.md')),
  };
}

function chatHistoryPath(project) {
  return path.join(SERIES_ROOT, project, '聊天记录.json');
}

function readChatHistory(project) {
  const value = readJsonSafe(chatHistoryPath(project));
  const list = Array.isArray(value) ? value : value && Array.isArray(value.messages) ? value.messages : [];
  return list
    .filter((item) => item && ['user', 'assistant', 'system'].includes(item.role) && item.content)
    .slice(-cfg.LIMITS.maxChatMessages)
    .map((item) => ({ role: item.role, content: String(item.content).slice(0, 8000) }));
}

function writeChatHistory(project, messages) {
  const list = (Array.isArray(messages) ? messages : [])
    .filter((item) => item && ['user', 'assistant', 'system'].includes(item.role) && item.content)
    .slice(-cfg.LIMITS.maxChatMessages)
    .map((item) => ({ role: item.role, content: String(item.content).slice(0, 8000) }));
  cfg.writeJsonAtomic(chatHistoryPath(project), {
    version: 1,
    updatedAt: new Date().toISOString(),
    messages: list,
  });
  return list;
}

function episodeNumber(id) {
  const match = String(id || '').match(/^EP(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function sendJson(res, code, obj) {
  if (res.headersSent) return;
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
  });
  res.end(JSON.stringify(obj));
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const method = String(req.method || '').toUpperCase();
    const hasBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (hasBody && !contentType.includes('application/json')) {
      reject(httpError(415, '请求必须使用 application/json'));
      return;
    }
    let data = '';
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      data += chunk;
      if (data.length > 1e6) {
        tooLarge = true;
        reject(httpError(413, '请求体过大'));
      }
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(httpError(400, 'JSON 格式不正确'));
      }
    });
    req.on('error', (error) => reject(httpError(400, error.message)));
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveStatic(res, rel) {
  const cleanRel = rel === '/' ? 'index.html' : rel.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, cleanRel);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin',
      'content-security-policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    res.end(data);
  });
}

function allowedHosts() {
  return new Set([
    '127.0.0.1:' + PORT,
    'localhost:' + PORT,
    '[::1]:' + PORT,
    '127.0.0.1',
    'localhost',
    '[::1]',
  ]);
}

function validateRequest(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (host && !allowedHosts().has(host)) return 'Host 不合法';
  const origin = String(req.headers.origin || '');
  if (origin) {
    const allowed = ['http://127.0.0.1:' + PORT, 'http://localhost:' + PORT, 'http://[::1]:' + PORT];
    if (!allowed.includes(origin)) return 'Origin 不合法';
  }
  const site = String(req.headers['sec-fetch-site'] || '');
  if (site === 'cross-site') return '不允许跨站请求';
  return '';
}

function buildChatPrompt(project, premise, style, messages) {
  const info = seriesInfo(project);
  const profile = profileSafe();
  const parts = [];
  parts.push('You are the story consultant for a short-drama series.');
  parts.push('Premise: ' + (premise || info.premise || '(not decided yet)'));
  if (style) parts.push('Style: ' + style);
  if (info.title) parts.push('Series title: ' + info.title);
  if (info.state) parts.push('Current story state: ' + info.state);
  if (info.hooks.length) parts.push('Open hooks: ' + info.hooks.slice(-5).join('; '));
  if (info.assets.length) {
    parts.push(
      'Locked visual assets: ' +
        info.assets
          .slice(-20)
          .map((asset) => asset.id + '=' + asset.facts)
          .join(' | ')
    );
  }
  if (info.episodes.length) {
    parts.push(
      'Recent episodes: ' +
        info.episodes
          .slice(-8)
          .map((episode) => episode.id + ' ' + (episode.title || '') + ': ' + (episode.summary || ''))
          .join(' | ')
    );
  }
  parts.push('');
  parts.push('Conversation:');
  const recent = (messages || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
    .slice(-10);
  for (const m of recent) parts.push(m.role + ': ' + String(m.content).slice(0, 400));
  parts.push('');
  parts.push(
    'Reply to the last user message in 1-3 short paragraphs. ' +
      (profile.label ? '' : '') +
      'Never restart the story; keep characters and facts consistent with the series state. If the user asks for plot ideas, propose concrete next-episode directions.'
  );
  return parts.join('\n');
}

function allJobs() {
  return Array.from(jobs.values());
}

function activeJob() {
  return activeJobId ? jobs.get(activeJobId) || null : null;
}

function queuedJobs() {
  return jobOrder.map((id) => jobs.get(id)).filter((job) => job && job.status === 'queued');
}

function jobSummary(job) {
  if (!job) return null;
  return {
    id: job.id,
    batchId: job.batchId || '',
    batchIndex: Number(job.batchIndex) || 1,
    batchSize: Number(job.batchSize) || 1,
    project: job.project,
    mode: job.mode || '',
    ep: job.ep || '',
    startEp: job.startEp || '',
    status: job.status,
    ok: job.ok,
    message: job.message || '',
    canceled: Boolean(job.canceled),
    attempt: Number(job.attempt) || 0,
    maxRetries: Number(job.maxRetries) || 0,
    createdAt: Number(job.createdAt) || 0,
    startedAt: Number(job.startedAt) || 0,
    finishedAt: Number(job.finishedAt) || 0,
  };
}

function projectJobs(project) {
  return allJobs().filter((job) => job.project === project);
}

function projectHasQueuedOrRunning(project) {
  return projectJobs(project).some((job) => job.status === 'queued' || job.status === 'running');
}

function episodeIsRunning(project, ep) {
  return projectJobs(project).some(
    (job) =>
      job.status === 'running' &&
      (!ep || !job.ep || job.ep === ep || job.startEp === ep)
  );
}

function appendRunLine(raw) {
  const clean = String(raw || '').replace(/\r/g, '');
  if (!clean.trim()) return;
  const job = activeJob();
  const target = job ? job.lines : run.lines;
  target.push(clean);
  if (target.length > JOB_LOG_LIMIT) target.splice(0, target.length - JOB_LOG_LIMIT);
  const match = clean.match(/===== (EP\d+)/);
  if (match) {
    if (job) job.ep = match[1];
    run.ep = match[1];
  }
}

function syncRun(job) {
  if (!job) {
    run.active = false;
    return;
  }
  run.active = job.status === 'running';
  run.lines = job.lines;
  run.ep = job.ep || '';
  run.project = job.project || '';
  run.ok = job.ok;
  run.exitCode = job.exitCode;
  run.message = job.message || '';
  run.child = job.child || null;
  run.canceled = Boolean(job.canceled);
  run.startedAt = Number(job.startedAt) || 0;
  run.timer = job.timer || null;
  run.snapshot = job.snapshot || '';
}

function clearJobTimer(job) {
  if (!job || !job.timer) return;
  clearTimeout(job.timer);
  job.timer = null;
  if (job.id === activeJobId) run.timer = null;
}

function cleanupJobSnapshot(job) {
  if (!job || !job.snapshot) return;
  try {
    fs.unlinkSync(job.snapshot);
  } catch {
    /* 忽略清理失败 */
  }
  job.snapshot = '';
  if (job.id === activeJobId) run.snapshot = '';
}

function jobToPersist(job) {
  return {
    id: job.id,
    batchId: job.batchId || '',
    batchIndex: Number(job.batchIndex) || 1,
    batchSize: Number(job.batchSize) || 1,
    continueOnError: Boolean(job.continueOnError),
    maxRetries: Number(job.maxRetries) || 0,
    attempt: Number(job.attempt) || 0,
    project: job.project,
    mode: job.mode || '',
    startEp: job.startEp || '',
    premise: job.premise || '',
    style: job.style || '',
    epSeconds: Number(job.epSeconds) || 0,
    shotSeconds: Number(job.shotSeconds) || 0,
    status: job.status,
    ok: job.ok,
    exitCode: job.exitCode,
    message: job.message || '',
    ep: job.ep || '',
    canceled: Boolean(job.canceled),
    createdAt: Number(job.createdAt) || 0,
    startedAt: Number(job.startedAt) || 0,
    finishedAt: Number(job.finishedAt) || 0,
    modelProfile: job.modelProfile || '',
    lines: Array.isArray(job.lines) ? job.lines.slice(-200) : [],
  };
}

function persistQueue() {
  try {
    cfg.ensureDir(QUEUE_DIR);
    const ordered = allJobs().sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0));
    const keep = ordered.slice(-JOB_HISTORY_LIMIT);
    cfg.writeJsonAtomic(QUEUE_FILE, {
      version: 1,
      savedAt: new Date().toISOString(),
      jobs: keep.map(jobToPersist),
    });
  } catch {
    /* 队列持久化失败不应影响生成 */
  }
}

function pidLooksAlive(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 0) return false;
  try {
    process.kill(value, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

function cleanStaleLocks() {
  for (const project of cfg.listProjects()) {
    for (const kind of ['workbench', 'pipeline']) {
      const lock = cfg.readLock(project, kind);
      if (!lock) continue;
      const stale = !lock.fresh || !pidLooksAlive(lock.pid);
      if (!stale) continue;
      cfg.clearLock(project, kind);
    }
  }
}

function loadQueue() {
  if (queueLoaded) return;
  queueLoaded = true;
  const parsed = readJsonSafe(QUEUE_FILE);
  const list = parsed && Array.isArray(parsed.jobs) ? parsed.jobs : [];
  for (const raw of list) {
    if (!raw || !raw.id || !raw.project) continue;
    const job = {
      ...raw,
      lines: Array.isArray(raw.lines) ? raw.lines.slice(-JOB_LOG_LIMIT) : [],
      child: null,
      timer: null,
      snapshot: '',
      lockToken: '',
    };
    if (job.status === 'running') {
      job.status = 'error';
      job.ok = false;
      job.message = '服务重启，任务中断';
      job.finishedAt = Date.now();
    }
    jobs.set(job.id, job);
  }
  jobOrder = allJobs()
    .filter((job) => job.status === 'queued')
    .sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0))
    .map((job) => job.id);
  cleanStaleLocks();
  persistQueue();
  if (jobOrder.length) setTimeout(() => pumpQueue(), 600);
}

function createJob(params) {
  const id = 'job-' + Date.now().toString(36) + '-' + (++jobSeq).toString(36);
  const job = {
    id,
    batchId: params.batchId || '',
    batchIndex: Number(params.batchIndex) || 1,
    batchSize: Number(params.batchSize) || 1,
    continueOnError: Boolean(params.continueOnError),
    maxRetries: Math.max(0, Math.min(3, Number(params.maxRetries) || 0)),
    attempt: 0,
    project: params.project,
    mode: params.mode || 'next',
    startEp: params.startEp || '',
    premise: params.premise || '',
    style: params.style || '',
    epSeconds: Number(params.epSeconds) || 0,
    shotSeconds: Number(params.shotSeconds) || 0,
    status: 'queued',
    ok: null,
    exitCode: null,
    message: '',
    ep: params.startEp || '',
    canceled: false,
    createdAt: Date.now(),
    startedAt: 0,
    finishedAt: 0,
    lines: [],
    child: null,
    timer: null,
    snapshot: '',
    lockToken: '',
    modelProfile: '',
  };
  jobs.set(id, job);
  jobOrder.push(id);
  persistQueue();
  return job;
}

function enqueueEpisodes(checked, options = {}) {
  const count = Math.max(1, Math.min(cfg.LIMITS.maxBatchEpisodes, Number(options.count) || 1));
  const retry = Math.max(0, Math.min(3, Number(options.retry) || 0));
  const continueOnError = Boolean(options.continueOnError);
  const batchId = 'batch-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  const created = [];
  for (let index = 0; index < count; index += 1) {
    created.push(
      createJob({
        project: checked.project,
        mode: checked.mode || (checked.startEp ? 'rerun' : 'next'),
        startEp: index === 0 ? checked.startEp || '' : '',
        premise: checked.premise,
        style: checked.style,
        epSeconds: checked.epSeconds,
        shotSeconds: checked.shotSeconds,
        batchId,
        batchIndex: index + 1,
        batchSize: count,
        maxRetries: retry,
        continueOnError,
      })
    );
  }
  pumpQueue();
  return { batchId, jobs: created.map(jobSummary) };
}

function killTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      /* 忽略 */
    }
  }
}

function cancelBatch(batchId, reason, exceptJobId = '') {
  if (!batchId) return;
  for (const job of jobs.values()) {
    if (job.batchId !== batchId || job.id === exceptJobId) continue;
    if (job.status !== 'queued') continue;
    job.status = 'canceled';
    job.ok = false;
    job.canceled = true;
    job.message = reason || '批量已取消';
    job.finishedAt = Date.now();
  }
  jobOrder = jobOrder.filter((id) => {
    const job = jobs.get(id);
    return job && job.status === 'queued';
  });
  persistQueue();
}

function finishJob(job, { ok, exitCode, message, canceled }) {
  if (!job || (job.status !== 'running' && job.status !== 'queued')) return;
  clearJobTimer(job);
  job.status = canceled ? 'canceled' : ok ? 'done' : 'error';
  job.ok = Boolean(ok);
  job.exitCode = typeof exitCode === 'number' ? exitCode : null;
  job.message = message || '';
  job.canceled = Boolean(canceled);
  job.finishedAt = Date.now();
  job.child = null;
  cleanupJobSnapshot(job);
  cfg.clearLock(job.project, 'workbench', job.lockToken);
  job.lockToken = '';
  if (activeJobId === job.id) activeJobId = '';
  lastJobId = job.id;
  syncRun(job);
  run.active = false;
  appendRunLine(ok ? '[done] 生成完成 ' + (job.ep || '') : '[err] ' + (job.message || '生成失败'));
  persistQueue();

  if (!ok && !canceled && job.status === 'error' && job.attempt < job.maxRetries) {
    job.attempt += 1;
    job.startEp = job.ep || job.startEp || '';
    job.status = 'queued';
    job.ok = null;
    job.exitCode = null;
    job.message = '';
    job.canceled = false;
    job.startedAt = 0;
    job.finishedAt = 0;
    job.lines.push('[retry] 第 ' + job.attempt + ' 次重试 ' + job.project + ' / ' + (job.ep || job.startEp || '下一集'));
    jobOrder.unshift(job.id);
    persistQueue();
    setTimeout(() => pumpQueue(), 600);
    return;
  }
  if (!ok && !canceled && !job.continueOnError) {
    cancelBatch(job.batchId, '前序任务失败，批量已停止', job.id);
  }
  setTimeout(() => pumpQueue(), 350);
}

function failJob(job, message, canceled = false) {
  if (!job) return;
  finishJob(job, { ok: false, exitCode: null, message, canceled });
}

function cancelJob(jobId, reason, cancelWholeBatch = false) {
  let job = jobId ? jobs.get(jobId) : activeJob();
  if (!job && cancelWholeBatch) job = queuedJobs()[0] || null;
  if (!job) return false;
  if (job.status === 'queued') {
    job.status = 'canceled';
    job.ok = false;
    job.canceled = true;
    job.message = reason || '已取消';
    job.finishedAt = Date.now();
    jobOrder = jobOrder.filter((id) => id !== job.id);
    persistQueue();
    if (cancelWholeBatch) cancelBatch(job.batchId, reason, job.id);
    return true;
  }
  if (job.status !== 'running') return false;
  job.canceled = true;
  job.message = reason || '已取消';
  appendRunLine('[warn] ' + job.message);
  if (job.child) killTree(job.child);
  syncRun(job);
  if (cancelWholeBatch) cancelBatch(job.batchId, '批量已取消', job.id);
  setTimeout(() => {
    if (job.status === 'running') {
      finishJob(job, { ok: false, exitCode: null, message: job.message || '已取消', canceled: true });
    }
  }, 5000);
  return true;
}

function createSnapshot(project) {
  const info = seriesInfo(project);
  const profileId = String(info.modelProfile || '').trim();
  const file = path.join(os.tmpdir(), 'shortdrama-profile-' + process.pid + '-' + Date.now() + '.json');
  try {
    modelAdapter.writeProfileSnapshot(file, profileId);
  } catch (error) {
    if (!profileId) throw error;
    appendRunLine('[warn] 系列模型「' + profileId + '」不可用，回退到全局模型：' + error.message);
    modelAdapter.writeProfileSnapshot(file);
    return { file, profileId: '' };
  }
  return { file, profileId };
}

function pumpQueue() {
  if (activeJobId) return;
  if (!queueLoaded) loadQueue();
  let job = null;
  while (jobOrder.length) {
    const id = jobOrder.shift();
    const candidate = jobs.get(id);
    if (candidate && candidate.status === 'queued') {
      job = candidate;
      break;
    }
  }
  if (!job) {
    persistQueue();
    return;
  }

  activeJobId = job.id;
  job.status = 'running';
  job.startedAt = Date.now();
  job.finishedAt = 0;
  job.ok = null;
  job.exitCode = null;
  job.message = '';
  job.canceled = false;
  job.lines = job.lines || [];
  if (!job.ep && job.startEp) job.ep = job.startEp;
  job.timer = setTimeout(() => {
    if (job.status === 'running') cancelJob(job.id, '生成超过 2 小时，已自动取消', true);
  }, 2 * 60 * 60 * 1000);
  syncRun(job);
  appendRunLine(
    '[job] 开始 ' +
      job.project +
      (job.startEp ? ' / ' + job.startEp : ' / 下一集') +
      (job.batchSize > 1 ? '（' + job.batchIndex + '/' + job.batchSize + '）' : '')
  );

  const pipelineLock = cfg.readLock(job.project, 'pipeline');
  if (pipelineLock && pipelineLock.fresh) {
    const waiting = Number(job.lockWait) || 0;
    if (waiting < 120) {
      job.lockWait = waiting + 1;
      clearJobTimer(job);
      activeJobId = '';
      job.status = 'queued';
      job.startedAt = 0;
      job.message = '命令行正在生成这个系列，队列等待中';
      job.lines.push('[wait] 命令行正在生成这个系列，5 秒后重试');
      jobOrder.unshift(job.id);
      syncRun(job);
      persistQueue();
      setTimeout(() => pumpQueue(), 5000);
      return;
    }
    failJob(job, '命令行正在生成这个系列，等待超时');
    return;
  }

  let snapshot;
  try {
    snapshot = createSnapshot(job.project);
  } catch (error) {
    failJob(job, '无法读取模型配置：' + error.message);
    return;
  }
  job.snapshot = snapshot.file;
  job.modelProfile = snapshot.profileId;
  run.snapshot = snapshot.file;
  job.lockToken = crypto.randomBytes(8).toString('hex');
  try {
    cfg.writeLock(job.project, 'workbench', {
      token: job.lockToken,
      jobId: job.id,
      project: job.project,
      pid: process.pid,
      modelProfile: job.modelProfile,
    });
  } catch (error) {
    failJob(job, '无法写入系列锁：' + error.message);
    return;
  }
  try {
    startEpisode(job);
  } catch (error) {
    failJob(job, '无法启动 PowerShell：' + error.message);
  }
}

function startEpisode(job) {
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    PIPELINE,
    '-Premise',
    String(job.premise || ''),
    '-Count',
    '1',
    '-SeriesDir',
    path.join(SERIES_ROOT, job.project),
    '-EpSeconds',
    String(job.epSeconds),
    '-ShotSeconds',
    String(job.shotSeconds),
    '-ModelConfigFile',
    String(job.snapshot || ''),
    '-FromWorkbench',
  ];
  if (job.style) args.push('-Style', String(job.style));
  if (job.startEp) args.push('-StartEP', String(job.startEp));
  if (job.modelProfile) args.push('-ModelProfile', String(job.modelProfile));

  const child = spawn(PS_EXE, args, { cwd: ROOT, windowsHide: true });
  job.child = child;
  run.child = child;
  child.stdout.on('data', (buf) => buf.toString('utf8').split('\n').forEach(appendRunLine));
  child.stderr.on('data', (buf) =>
    buf
      .toString('utf8')
      .split('\n')
      // 流水线把提示和警告也写在 stderr，只有真正没有级别标记的行才标成错误
      .forEach((raw) => {
        const line = raw.trim();
        if (!line) return;
        appendRunLine(/^\[(warn|info|hint|note)\]/.test(line) ? line : '[err] ' + line);
      })
  );
  child.on('error', (error) => {
    appendRunLine('[err] 无法启动 PowerShell：' + error.message);
    finishJob(job, { ok: false, exitCode: null, message: '无法启动 PowerShell：' + error.message, canceled: false });
  });
  child.on('close', (code) => {
    if (job.status !== 'running') return;
    if (job.canceled) {
      finishJob(job, { ok: false, exitCode: code, message: job.message || '已取消', canceled: true });
      return;
    }
    finishJob(job, {
      ok: code === 0,
      exitCode: code,
      message: code === 0 ? '' : '流水线退出码 ' + code,
      canceled: false,
    });
  });
  return child;
}

function progressPayload() {
  const active = activeJob();
  const last = lastJobId ? jobs.get(lastJobId) : null;
  const view = active || last || null;
  return {
    ok: true,
    running: Boolean(active) || queuedJobs().length > 0,
    jobId: active ? active.id : '',
    batchId: active ? active.batchId : '',
    ep: view ? view.ep : '',
    project: view ? view.project : '',
    resultOk: view ? view.ok : null,
    exitCode: view ? view.exitCode : null,
    message: view ? view.message : '',
    canceled: view ? view.canceled : false,
    startedAt: view ? view.startedAt : 0,
    lines: view && Array.isArray(view.lines) ? view.lines.slice(-250) : [],
    active: active ? jobSummary(active) : null,
    queue: queuedJobs().map(jobSummary),
    recent: allJobs()
      .filter((job) => job.status !== 'queued' && job.id !== activeJobId)
      .sort((left, right) => (right.finishedAt || 0) - (left.finishedAt || 0))
      .slice(0, 12)
      .map(jobSummary),
    jobs: allJobs()
      .sort((left, right) => (right.createdAt || 0) - (left.createdAt || 0))
      .slice(0, 30)
      .map(jobSummary),
  };
}

function validateEpisodeBody(body) {
  const projectError = cfg.validateProjectName(body.project);
  if (projectError) return { error: projectError };
  const project = String(body.project).trim();
  const premise = String(body.premise || '').trim();
  const style = String(body.style || '').trim();
  if (/[\u0000-\u001f\u007f]/.test(premise) || /[\u0000-\u001f\u007f]/.test(style)) {
    return { error: '梗概或风格包含控制字符' };
  }
  if (premise.length > 4000) return { error: '梗概过长' };
  if (style.length > 200) return { error: '风格名过长' };
  const durations = cfg.validateDurations(body.epSeconds, body.shotSeconds);
  if (!durations.ok) return { error: durations.error };
  let startEp = '';
  if (body.startEp !== undefined && String(body.startEp).trim()) {
    const raw = String(body.startEp).trim();
    if (!/^(?:EP)?\d{1,4}$/i.test(raw)) return { error: 'StartEP 必须是 EP001 或 1 这样的编号' };
    const num = Number(raw.replace(/^EP/i, ''));
    if (!Number.isInteger(num) || num < 1 || num > 9999) return { error: 'StartEP 超出范围' };
    startEp = 'EP' + String(num).padStart(3, '0');
  }
  return { project, premise, style, startEp, ...durations };
}

const server = http.createServer(async (req, res) => {
  const requestError = validateRequest(req);
  if (requestError) return sendJson(res, 403, { ok: false, error: requestError });

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return sendJson(res, 400, { ok: false, error: 'URL 不合法' });
  }
  const p = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'cache-control': 'no-store' });
    return res.end();
  }

  try {
    if (req.method === 'GET' && p === '/api/models') {
      try {
        return sendJson(res, 200, { ok: true, ...modelAdapter.getConfig() });
      } catch (error) {
        return sendJson(res, 500, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/models/active') {
      const body = await readBody(req);
      try {
        modelAdapter.setActive(String(body.id || ''));
        return sendJson(res, 200, { ok: true, config: modelAdapter.getConfig() });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/models') {
      const body = await readBody(req);
      try {
        const allowed = ['id', 'name', 'type', 'baseUrl', 'apiKey', 'models', 'options', 'zhWeak', 'think'];
        const clean = {};
        for (const key of allowed) {
          if (Object.prototype.hasOwnProperty.call(body, key)) clean[key] = body[key];
        }
        if (clean.id !== undefined) clean.id = String(clean.id).trim();
        if (clean.name !== undefined) clean.name = String(clean.name).trim();
        if (clean.type !== undefined) clean.type = String(clean.type).trim();
        if (clean.baseUrl !== undefined) clean.baseUrl = String(clean.baseUrl).trim().replace(/\/+$/, '');
        if (clean.apiKey !== undefined) clean.apiKey = String(clean.apiKey).trim();
        modelAdapter.addModel(clean);
        return sendJson(res, 200, { ok: true, config: modelAdapter.getConfig() });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
    }

    if (req.method === 'PUT' && p === '/api/models') {
      const body = await readBody(req);
      try {
        const { id, ...rest } = body;
        const allowed = ['name', 'type', 'baseUrl', 'apiKey', 'models', 'options', 'zhWeak', 'think'];
        const patch = {};
        for (const key of allowed) {
          if (Object.prototype.hasOwnProperty.call(rest, key)) patch[key] = rest[key];
        }
        if (patch.baseUrl !== undefined) patch.baseUrl = String(patch.baseUrl).trim().replace(/\/+$/, '');
        if (patch.apiKey !== undefined) patch.apiKey = String(patch.apiKey).trim();
        modelAdapter.updateModel(String(id || ''), patch);
        return sendJson(res, 200, { ok: true, config: modelAdapter.getConfig() });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
    }

    if (req.method === 'DELETE' && p === '/api/models') {
      const body = await readBody(req);
      try {
        modelAdapter.deleteModel(String(body.id || ''));
        return sendJson(res, 200, { ok: true, config: modelAdapter.getConfig() });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/models/test') {
      const body = await readBody(req);
      try {
        const result = await modelAdapter.testModel(String(body.id || ''), String(body.role || 'assistant'));
        return sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        return sendJson(res, 502, { ok: false, error: error.message });
      }
    }

    if (req.method === 'GET' && p === '/api/ollama/models') {
      const rawBase = String(url.searchParams.get('baseUrl') || '').trim().replace(/\/+$/, '');
      let base = rawBase;
      if (!base) {
        try {
          base = String(modelAdapter.profile().baseUrl || 'http://127.0.0.1:11434');
        } catch {
          base = 'http://127.0.0.1:11434';
        }
      }
      let parsed;
      try {
        parsed = new URL(base);
      } catch {
        return sendJson(res, 400, { ok: false, error: '地址不合法' });
      }
      const localHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
      if (!localHosts.has(parsed.hostname) || !['http:', 'https:'].includes(parsed.protocol)) {
        return sendJson(res, 400, { ok: false, error: '只允许读取本机 Ollama 地址' });
      }
      const endpoint = /\/api\/tags$/.test(base) ? base : base + '/api/tags';
      try {
        const upstream = await fetch(endpoint, { signal: AbortSignal.timeout(10000), redirect: 'error' });
        if (!upstream.ok) {
          const body = await upstream.text().catch(() => '');
          return sendJson(res, 502, {
            ok: false,
            error: 'Ollama 返回 HTTP ' + upstream.status + (body ? '：' + body.slice(0, 200) : ''),
          });
        }
        const data = await upstream.json();
        const models = Array.isArray(data.models) ? data.models.map((m) => m.name).filter(Boolean) : [];
        return sendJson(res, 200, { ok: true, models });
      } catch (error) {
        return sendJson(res, 502, { ok: false, error: '无法连接 Ollama：' + error.message });
      }
    }

    if (req.method === 'GET' && p === '/api/config') {
      const series = allSeriesSummaries();
      const projects = series.map((item) => item.name);
      const profile = profileSafe();
      return sendJson(res, 200, {
        ok: true,
        projects,
        series,
        defaultProject: projects[0] || '',
        styles: STYLES,
        defaults: DEFAULTS,
        models: currentModels(),
        modelProfile: profile.name,
        modelLabel: profile.label,
        modelConfig: configSafe(),
        modelProfiles: (() => {
          try {
            return modelAdapter.listProfiles();
          } catch {
            return [];
          }
        })(),
        limits: cfg.LIMITS,
      });
    }

    if (req.method === 'GET' && p === '/api/state') {
      const project = cfg.safeProject(url.searchParams.get('project'));
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      const dir = path.join(SERIES_ROOT, project);
      const info = seriesInfo(project);
      const summary = listEpisodeSummaries(project);
      return sendJson(res, 200, {
        ok: true,
        project,
        series: {
          ...info,
          episodes: info.episodes.slice(-30),
        },
        archive: readTextSafe(path.join(dir, '系列档案.md')),
        episodes: summary.episodes,
        incomplete: summary.incomplete,
        chat: readChatHistory(project),
        jobs: projectJobs(project)
          .sort((left, right) => (right.createdAt || 0) - (left.createdAt || 0))
          .slice(0, 30)
          .map(jobSummary),
      });
    }

    if (req.method === 'GET' && p === '/api/series') {
      return sendJson(res, 200, {
        ok: true,
        series: allSeriesSummaries(),
        profiles: (() => {
          try {
            return modelAdapter.listProfiles();
          } catch {
            return [];
          }
        })(),
        limits: cfg.LIMITS,
      });
    }

    if (req.method === 'GET' && p === '/api/episode-content') {
      const project = cfg.safeProject(url.searchParams.get('project'));
      const ep = String(url.searchParams.get('ep') || '').trim();
      if (!project || !/^EP\d+$/.test(ep)) {
        return sendJson(res, 400, { ok: false, error: '参数不合法' });
      }
      const content = readEpisodeContent(project, ep);
      if (!content) return sendJson(res, 404, { ok: false, error: '这一集不存在' });
      return sendJson(res, 200, { ok: true, episode: content });
    }

    if (req.method === 'GET' && p === '/api/export') {
      const project = cfg.safeProject(url.searchParams.get('project'));
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      const tabs = String(url.searchParams.get('tabs') || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      return sendJson(res, 200, { ok: true, ...exportSeries(project, tabs) });
    }

    if (req.method === 'GET' && p === '/api/chat-history') {
      const project = cfg.safeProject(url.searchParams.get('project'));
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      return sendJson(res, 200, { ok: true, messages: readChatHistory(project) });
    }

    if (req.method === 'PUT' && p === '/api/chat-history') {
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      if (!fs.existsSync(cfg.seriesDir(project))) {
        return sendJson(res, 404, { ok: false, error: '这个系列还不存在' });
      }
      const messages = writeChatHistory(project, body.messages);
      return sendJson(res, 200, { ok: true, messages });
    }

    if (req.method === 'POST' && p === '/api/series/settings') {
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      if (projectHasQueuedOrRunning(project)) {
        return sendJson(res, 409, { ok: false, error: '这个系列还有任务在排队或运行，暂时不能改设置' });
      }
      return sendJson(res, 200, { ok: true, ...updateSeriesSettings(project, body) });
    }

    if (req.method === 'POST' && p === '/api/series/rename') {
      const body = await readBody(req);
      const from = cfg.safeProject(body.from);
      const to = cfg.safeProject(body.to);
      if (!from || !to) return sendJson(res, 400, { ok: false, error: '系列名不合法' });
      if (from === to) return sendJson(res, 400, { ok: false, error: '新名字和原名相同' });
      if (projectHasQueuedOrRunning(from)) {
        return sendJson(res, 409, { ok: false, error: '这个系列还有任务在排队或运行，暂时不能重命名' });
      }
      return sendJson(res, 200, { ok: true, ...renameSeries(from, to) });
    }

    if (req.method === 'POST' && p === '/api/series/duplicate') {
      const body = await readBody(req);
      const from = cfg.safeProject(body.from);
      const to = cfg.safeProject(body.to);
      if (!from || !to) return sendJson(res, 400, { ok: false, error: '系列名不合法' });
      if (from === to) return sendJson(res, 400, { ok: false, error: '新名字和原名相同' });
      if (projectHasQueuedOrRunning(from)) {
        return sendJson(res, 409, { ok: false, error: '这个系列还有任务在排队或运行，暂时不能复制' });
      }
      return sendJson(res, 200, {
        ok: true,
        ...duplicateSeries(from, to, { includeEpisodes: Boolean(body.includeEpisodes) }),
      });
    }

    if (req.method === 'POST' && p === '/api/series/delete') {
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      if (String(body.confirm || '').trim() !== project) {
        return sendJson(res, 400, { ok: false, error: '请输入完整系列名确认删除' });
      }
      if (projectHasQueuedOrRunning(project)) {
        return sendJson(res, 409, { ok: false, error: '这个系列还有任务在排队或运行，暂时不能删除' });
      }
      return sendJson(res, 200, { ok: true, ...deleteSeries(project) });
    }

    if (req.method === 'POST' && p === '/api/character/import') {
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      const sourceProject = cfg.safeProject(body.sourceProject);
      if (!project || !sourceProject) return sendJson(res, 400, { ok: false, error: '系列名不合法' });
      if (projectHasQueuedOrRunning(project) || projectHasQueuedOrRunning(sourceProject)) {
        return sendJson(res, 409, { ok: false, error: '涉及的系列还有任务在排队或生成，暂时不能导入角色' });
      }
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      return sendJson(res, 200, {
        ok: true,
        ...importCharacters(project, sourceProject, ids),
      });
    }

    if (req.method === 'GET' && p === '/api/progress') {
      return sendJson(res, 200, progressPayload());
    }

    if (req.method === 'POST' && p === '/api/cancel') {
      const body = await readBody(req);
      const jobId = String(body.jobId || '').trim();
      const cancelWholeBatch = Boolean(body.batch);
      const canceled = cancelJob(jobId, '用户取消', cancelWholeBatch);
      return sendJson(res, 200, {
        ...progressPayload(),
        ok: true,
        running: Boolean(activeJob()),
        canceled,
      });
    }

    if (req.method === 'POST' && p === '/api/chat') {
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      if (String(body.project || '').trim() && !project) {
        return sendJson(res, 400, { ok: false, error: '项目名不合法' });
      }
      const premise = String(body.premise || '');
      const style = String(body.style || '');
      const messages = Array.isArray(body.messages) ? body.messages : [];
      if (!messages.length) return sendJson(res, 400, { ok: false, error: '消息为空' });
      const prompt = buildChatPrompt(project, premise, style, messages);
      let profileConfig;
      if (project) {
        const info = seriesInfo(project);
        if (info.modelProfile) {
          try {
            profileConfig = modelAdapter.getRawConfigById(info.modelProfile);
          } catch {
            /* 系列模型不可用时回退到全局模型 */
          }
        }
      }
      try {
        const reply = await modelAdapter.chat('assistant', prompt, 900, profileConfig);
        if (project) {
          try {
            writeChatHistory(project, [...messages, { role: 'assistant', content: reply || '' }]);
          } catch {
            /* 聊天记录落盘失败不影响回复 */
          }
        }
        return sendJson(res, 200, { ok: true, reply: reply || '(模型没有返回内容，请重试)' });
      } catch (error) {
        return sendJson(res, 502, { ok: false, error: '模型调用失败：' + error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/generate') {
      const body = await readBody(req);
      const role = ['story', 'image', 'video', 'assetlist'].includes(body.role) ? body.role : 'story';
      const prompt = String(body.prompt || '').trim();
      if (!prompt) return sendJson(res, 400, { ok: false, error: 'prompt 为空' });
      try {
        const text = await modelAdapter.chat(role, prompt, Number(body.numPredict) || 800);
        return sendJson(res, 200, { ok: true, text });
      } catch (error) {
        return sendJson(res, 502, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/premise') {
      const body = await readBody(req);
      try {
        const pair = await modelAdapter.resolvePremise({
          current: String(body.premise || ''),
          style: String(body.style || ''),
        });
        return sendJson(res, 200, {
          ok: true,
          premise: pair.zh,
          premiseZh: pair.zh,
          premiseEn: pair.en,
          warnings: pair.warnings || [],
        });
      } catch (error) {
        return sendJson(res, 502, { ok: false, error: '模型调用失败：' + error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/series-name') {
      const body = await readBody(req);
      try {
        const result = await modelAdapter.resolveSeriesName({
          premise: String(body.premise || ''),
          style: String(body.style || ''),
          current: String(body.current || ''),
        });
        return sendJson(res, 200, { ok: true, name: result.name, warnings: result.warnings || [] });
      } catch (error) {
        return sendJson(res, 502, { ok: false, error: '模型调用失败：' + error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/character') {
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      if (projectHasQueuedOrRunning(project)) {
        return sendJson(res, 409, { ok: false, error: '这个系列还有任务在排队或生成，暂时不能修改角色' });
      }
      try {
        const result = updateCharacter(project, body);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        const status = Number(error.status) || 400;
        return sendJson(res, status, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/translate') {
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      const tab = String(body.tab || '').trim();
      const ep = String(body.ep || '').trim();
      const lang = String(body.lang || '').toUpperCase() === 'EN' ? 'EN' : 'ZH';
      if (!OUTPUT_DEFS[tab]) return sendJson(res, 400, { ok: false, error: '产物类型不合法' });
      if (tab !== 'archive' && !/^EP\d+$/.test(ep)) {
        return sendJson(res, 400, { ok: false, error: '请选择要翻译的集数' });
      }
      if (episodeIsRunning(project, ep)) {
        return sendJson(res, 409, { ok: false, error: '这一集正在生成中，完成后再翻译' });
      }
      try {
        const result = await translateOutput(project, ep, tab, lang);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        const status = Number(error.status) || 502;
        return sendJson(res, status, {
          ok: false,
          error: '翻译失败：' + (error.message || '模型调用失败'),
        });
      }
    }

    if (req.method === 'POST' && p === '/api/episode') {
      const body = await readBody(req);
      const checked = validateEpisodeBody(body);
      if (checked.error) return sendJson(res, 400, { ok: false, error: checked.error });
      const info = seriesInfo(checked.project);
      if (!checked.premise && !info.premise) return sendJson(res, 400, { ok: false, error: '请先填写故事梗概' });
      if (projectHasQueuedOrRunning(checked.project)) {
        const running = projectJobs(checked.project).find((job) => job.status === 'running');
        return sendJson(res, 409, {
          ok: false,
          error: '这个系列已经有生成任务' + (running ? '正在运行' : '在排队') + '，请等它完成',
          project: checked.project,
          runningProject: running ? running.project : '',
          active: running ? jobSummary(running) : null,
          queue: queuedJobs().map(jobSummary),
        });
      }
      const count = Math.max(1, Math.min(cfg.LIMITS.maxBatchEpisodes, Number(body.count) || 1));
      const retry = Math.max(0, Math.min(3, Number(body.retry) || 0));
      const result = enqueueEpisodes(
        {
          ...checked,
          premise: checked.premise || info.premise,
          mode: String(body.mode || (checked.startEp ? 'rerun' : 'next')),
        },
        {
          count,
          retry,
          continueOnError: Boolean(body.continueOnError),
        }
      );
      return sendJson(res, 200, {
        ok: true,
        project: checked.project,
        startEp: checked.startEp || '',
        count,
        batchId: result.batchId,
        jobs: result.jobs,
        queue: queuedJobs().map(jobSummary),
      });
    }

    if (req.method === 'PUT' && p === '/api/episode-file') {
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      if (projectHasQueuedOrRunning(project)) {
        return sendJson(res, 409, { ok: false, error: '这个系列还有任务在排队或生成，暂时不能编辑产物' });
      }
      const ep = String(body.ep || '').trim();
      if (!/^EP\d+$/.test(ep)) return sendJson(res, 400, { ok: false, error: 'EP 编号不合法' });
      const allowed = ['剧本.md', '图片提示词.md', '视频提示词.md', '校验报告.md'];
      const file = String(body.file || '');
      if (!allowed.includes(file)) return sendJson(res, 400, { ok: false, error: '不允许编辑这个文件' });
      const text = String(body.text || '');
      if (text.length > 2e6) return sendJson(res, 413, { ok: false, error: '内容过大' });
      const dir = path.join(SERIES_ROOT, project, ep);
      if (!fs.existsSync(dir)) return sendJson(res, 404, { ok: false, error: '这一集不存在' });
      const target = path.join(dir, file);
      cfg.backupFile(target, 'edit');
      cfg.writeTextAtomic(target, text);
      return sendJson(res, 200, { ok: true, project, ep, file });
    }

    if (req.method === 'GET' && p === '/api/file') {
      const project = cfg.safeProject(url.searchParams.get('project'));
      const ep = String(url.searchParams.get('ep') || '');
      const file = String(url.searchParams.get('file') || '');
      const allowed = ['剧本.md', '图片提示词.md', '视频提示词.md', '校验报告.md', '系列档案.md'];
      if (!project || !allowed.includes(file) || (ep && !/^EP\d+$/.test(ep))) {
        return sendJson(res, 400, { ok: false, error: '参数不合法' });
      }
      const target = ep
        ? path.join(SERIES_ROOT, project, ep, file)
        : path.join(SERIES_ROOT, project, file);
      const text = readTextSafe(target);
      if (!text) return sendJson(res, 404, { ok: false, error: '文件不存在' });
      return sendJson(res, 200, { ok: true, text, file });
    }

    if (req.method === 'GET') {
      const rel = decodeURIComponent(p);
      return serveStatic(res, rel);
    }

    return sendJson(res, 404, { ok: false, error: 'not found' });
  } catch (error) {
    const status = Number(error.status) || 500;
    return sendJson(res, status, { ok: false, error: error.message || '服务器错误' });
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error('端口 ' + PORT + ' 已被占用。请关闭已有工作台，或设置 PORT 环境变量后重试。');
  } else {
    console.error('服务启动失败：' + error.message);
  }
  process.exitCode = 1;
});

loadQueue();

server.listen(PORT, '127.0.0.1', () => {
  console.log('本地短剧工作台：http://127.0.0.1:' + PORT);
  console.log('系列目录：' + SERIES_ROOT);
});

function shutdown() {
  const job = activeJob();
  if (job) cancelJob(job.id, '服务退出，已取消生成', true);
  persistQueue();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
