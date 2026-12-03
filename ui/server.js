// 本地短剧工作台服务（零依赖 Node，默认端口 8787）
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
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
    style: j.style || '',
    epSeconds: Number(j.epSeconds) || 0,
    shotSeconds: Number(j.shotSeconds) || 0,
    hooks: Array.isArray(j.hooks) ? j.hooks : [],
    assets: Array.isArray(j.assets) ? j.assets : [],
    episodes: Array.isArray(j.episodes) ? j.episodes : [],
  };
}

function episodeNumber(id) {
  const match = String(id || '').match(/^EP(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function listEpisodes(project) {
  const dir = path.join(SERIES_ROOT, project);
  const eps = [];
  if (!fs.existsSync(dir)) return eps;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory() || !/^EP\d+$/.test(d.name)) continue;
    const epDir = path.join(dir, d.name);
    if (!cfg.isEpisodeComplete(epDir)) continue;
    const manifest = readJsonSafe(path.join(epDir, 'manifest.json')) || {};
    eps.push({
      id: d.name,
      script: readTextSafe(path.join(epDir, '剧本.md')),
      image: readTextSafe(path.join(epDir, '图片提示词.md')),
      video: readTextSafe(path.join(epDir, '视频提示词.md')),
      validation: readTextSafe(path.join(epDir, '校验报告.md')),
      manifest,
    });
  }
  return eps.sort((a, b) => episodeNumber(a.id) - episodeNumber(b.id));
}

function listIncompleteEpisodes(project) {
  const dir = path.join(SERIES_ROOT, project);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^EP\d+$/.test(d.name))
    .filter((d) => !cfg.isEpisodeComplete(path.join(dir, d.name)))
    .map((d) => d.name)
    .sort((a, b) => episodeNumber(a) - episodeNumber(b));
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

function appendRunLine(raw) {
  const clean = String(raw || '').replace(/\r/g, '');
  if (!clean.trim()) return;
  run.lines.push(clean);
  if (run.lines.length > 800) run.lines.splice(0, run.lines.length - 800);
  const match = clean.match(/===== (EP\d+)/);
  if (match) run.ep = match[1];
}

function clearRunTimer() {
  if (run.timer) {
    clearTimeout(run.timer);
    run.timer = null;
  }
}

function cleanupSnapshot() {
  if (run.snapshot) {
    try {
      fs.unlinkSync(run.snapshot);
    } catch {
      /* 忽略清理失败 */
    }
    run.snapshot = '';
  }
}

function finishRun({ ok, exitCode, message, ep, canceled }) {
  if (!run.active && run.ok !== null) return;
  clearRunTimer();
  run.active = false;
  run.ok = Boolean(ok);
  run.exitCode = typeof exitCode === 'number' ? exitCode : null;
  run.message = message || '';
  run.canceled = Boolean(canceled);
  if (ep) run.ep = ep;
  run.child = null;
  cleanupSnapshot();
  appendRunLine(ok ? '[done] 生成完成 ' + (run.ep || '') : '[err] ' + (run.message || '生成失败'));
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

function cancelRun(reason) {
  if (!run.active) return false;
  run.canceled = true;
  run.message = reason || '已取消';
  appendRunLine('[warn] ' + run.message);
  if (run.child) killTree(run.child);
  setTimeout(() => {
    if (run.active) finishRun({ ok: false, exitCode: null, message: run.message || '已取消', canceled: true });
  }, 5000);
  return true;
}

function resetRun(project) {
  clearRunTimer();
  cleanupSnapshot();
  run.active = true;
  run.lines = [];
  run.ep = '';
  run.project = project;
  run.ok = null;
  run.exitCode = null;
  run.message = '';
  run.child = null;
  run.canceled = false;
  run.startedAt = Date.now();
  run.timer = setTimeout(() => {
    if (run.active) cancelRun('生成超过 2 小时，已自动取消');
  }, 2 * 60 * 60 * 1000);
}

function createSnapshot() {
  const file = path.join(os.tmpdir(), 'shortdrama-profile-' + process.pid + '-' + Date.now() + '.json');
  modelAdapter.writeProfileSnapshot(file);
  run.snapshot = file;
  return file;
}

function startEpisode(project, premise, style, epSeconds, shotSeconds, startEp, profileFile) {
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    PIPELINE,
    '-Premise',
    String(premise || ''),
    '-Count',
    '1',
    '-SeriesDir',
    path.join(SERIES_ROOT, project),
    '-EpSeconds',
    String(epSeconds),
    '-ShotSeconds',
    String(shotSeconds),
    '-ModelConfigFile',
    String(profileFile || ''),
  ];
  if (style) args.push('-Style', String(style));
  if (startEp) args.push('-StartEP', String(startEp));

  let child;
  try {
    child = spawn(PS_EXE, args, { cwd: ROOT, windowsHide: true });
  } catch (error) {
    finishRun({ ok: false, exitCode: null, message: '无法启动 PowerShell：' + error.message, canceled: false });
    throw error;
  }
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
    finishRun({ ok: false, exitCode: null, message: '无法启动 PowerShell：' + error.message, canceled: false });
  });
  child.on('close', (code) => {
    if (run.canceled) {
      finishRun({ ok: false, exitCode: code, message: run.message || '已取消', canceled: true });
      return;
    }
    const ep = run.ep || startEp || '';
    finishRun({
      ok: code === 0,
      exitCode: code,
      message: code === 0 ? '' : '流水线退出码 ' + code,
      ep,
      canceled: false,
    });
  });
  return child;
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
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，不能切换模型' });
      const body = await readBody(req);
      try {
        modelAdapter.setActive(String(body.id || ''));
        return sendJson(res, 200, { ok: true, config: modelAdapter.getConfig() });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/models') {
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，不能修改模型' });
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
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，不能修改模型' });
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
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，不能删除模型' });
      const body = await readBody(req);
      try {
        modelAdapter.deleteModel(String(body.id || ''));
        return sendJson(res, 200, { ok: true, config: modelAdapter.getConfig() });
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/models/test') {
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，不能测试模型' });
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
      const projects = listProjects();
      const profile = profileSafe();
      return sendJson(res, 200, {
        ok: true,
        projects,
        defaultProject: projects[0] || '',
        styles: STYLES,
        defaults: DEFAULTS,
        models: currentModels(),
        modelProfile: profile.name,
        modelLabel: profile.label,
        modelConfig: configSafe(),
      });
    }

    if (req.method === 'GET' && p === '/api/state') {
      const project = cfg.safeProject(url.searchParams.get('project'));
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
      const dir = path.join(SERIES_ROOT, project);
      return sendJson(res, 200, {
        ok: true,
        project,
        series: seriesInfo(project),
        archive: readTextSafe(path.join(dir, '系列档案.md')),
        episodes: listEpisodes(project),
        incomplete: listIncompleteEpisodes(project),
      });
    }

    if (req.method === 'GET' && p === '/api/progress') {
      return sendJson(res, 200, {
        ok: true,
        running: run.active,
        ep: run.ep,
        project: run.project,
        resultOk: run.ok,
        exitCode: run.exitCode,
        message: run.message,
        canceled: run.canceled,
        startedAt: run.startedAt,
        lines: run.lines.slice(-250),
      });
    }

    if (req.method === 'POST' && p === '/api/cancel') {
      await readBody(req);
      if (!run.active) return sendJson(res, 200, { ok: true, running: false, canceled: false });
      cancelRun('用户取消');
      return sendJson(res, 200, { ok: true, running: true, canceled: true });
    }

    if (req.method === 'POST' && p === '/api/chat') {
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，请等这一集完成' });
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
      try {
        const reply = await modelAdapter.chat('assistant', prompt, 900);
        return sendJson(res, 200, { ok: true, reply: reply || '(模型没有返回内容，请重试)' });
      } catch (error) {
        return sendJson(res, 502, { ok: false, error: '模型调用失败：' + error.message });
      }
    }

    if (req.method === 'POST' && p === '/api/generate') {
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，请等这一集完成' });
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
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，请等这一集完成' });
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
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，请等这一集完成' });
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

    if (req.method === 'POST' && p === '/api/episode') {
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，请等这一集完成' });
      const body = await readBody(req);
      const checked = validateEpisodeBody(body);
      if (checked.error) return sendJson(res, 400, { ok: false, error: checked.error });
      const info = seriesInfo(checked.project);
      if (!checked.premise && !info.premise) return sendJson(res, 400, { ok: false, error: '请先填写故事梗概' });
      resetRun(checked.project);
      let snapshot;
      try {
        snapshot = createSnapshot();
      } catch (error) {
        finishRun({ ok: false, exitCode: null, message: '无法读取模型配置：' + error.message, canceled: false });
        return sendJson(res, 400, { ok: false, error: error.message });
      }
      try {
        startEpisode(
          checked.project,
          checked.premise || info.premise,
          checked.style,
          checked.epSeconds,
          checked.shotSeconds,
          checked.startEp,
          snapshot
        );
      } catch (error) {
        return sendJson(res, 500, { ok: false, error: error.message });
      }
      return sendJson(res, 200, { ok: true, project: checked.project, startEp: checked.startEp || '' });
    }

    if (req.method === 'PUT' && p === '/api/episode-file') {
      if (run.active) return sendJson(res, 409, { ok: false, error: '正在生成中，不能编辑产物' });
      const body = await readBody(req);
      const project = cfg.safeProject(body.project);
      if (!project) return sendJson(res, 400, { ok: false, error: '缺少合法的 project' });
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

server.listen(PORT, '127.0.0.1', () => {
  console.log('本地短剧工作台：http://127.0.0.1:' + PORT);
  console.log('系列目录：' + SERIES_ROOT);
});

function shutdown() {
  if (run.active) cancelRun('服务退出，已取消生成');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
