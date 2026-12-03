// 本地短剧工作台前端逻辑（零依赖）
'use strict';

const $ = (sel) => document.querySelector(sel);

const state = {
  config: null,
  project: '',
  series: null,
  archive: '',
  episodes: [],
  episodeContent: {},
  episodeLoading: new Set(),
  episodeLoadErrors: {},
  incomplete: [],
  selectedEp: '',
  tab: 'script',
  chat: [],
  jobs: [],
  activeJob: null,
  queuedJobs: [],
  progress: null,
  seenFinishedJobs: new Set(),
  polling: null,
  pollSeq: 0,
  pollFailures: 0,
  pendingProject: '',
  status: 'idle', // idle | running
  starting: false,
  cancelRequested: false,
  lastStatus: '',
  lastStatusText: '',
  loadSeq: 0,
  loadController: null,
  editing: false,
  loadedPremise: '',
  settingsProject: '',
  libraryOpener: null,
  settingsOpener: null,
};

const OUTPUT_FILES = {
  script: '剧本.md',
  image: '图片提示词.md',
  video: '视频提示词.md',
  validation: '校验报告.md',
  archive: '系列档案.md',
};

const OUTPUT_LABELS = {
  script: '剧本',
  image: '图片提示词',
  video: '视频提示词',
  validation: '校验报告',
  archive: '系列档案',
};

const CANONICAL_OUTPUT_LANG = {
  script: 'EN',
  image: 'EN',
  video: 'EN',
  validation: 'ZH',
  archive: 'ZH',
};

const EPISODE_TABS = [
  { id: 'script', label: '剧本' },
  { id: 'image', label: '图片提示词' },
  { id: 'video', label: '视频提示词' },
  { id: 'validation', label: '校验报告' },
];

const EDITABLE_FILES = new Set([
  '剧本.md',
  '图片提示词.md',
  '视频提示词.md',
  '校验报告.md',
]);

let chatSending = false;
let chatRequestId = 0;
let premiseLang = localStorage.getItem('premiseLang') === 'EN' ? 'EN' : 'ZH';
let premisePair = { ZH: '', EN: '' };
let modelConfig = null;
let modelBusy = false;
let editingModelId = null;
let modelLockState = null;
let modalOpener = null;
let characterModalOpener = null;
let editingCharacterId = '';
let outputLang = localStorage.getItem('outputLang') === 'EN' ? 'EN' : 'ZH';
const translationCache = new Map();
const translationErrors = new Map();
const translationPending = new Set();
let outputTranslationController = null;

function modelSettingsLocked() {
  return modelBusy || state.starting;
}

function updateModelSettingsLock() {
  const topbar = $('#topbarModel');
  if (!topbar) return;
  const locked = state.starting;
  topbar.disabled = locked;
  if (locked) {
    topbar.title = '正在提交任务，请稍候';
  } else if (state.config) {
    topbar.title = '当前：' + (state.config.modelLabel || '本地模型') + '，点击切换模型';
  }

  const form = $('#modelForm');
  if (form) {
    form.querySelectorAll('input, select, button').forEach((el) => {
      el.disabled = locked;
    });
  }

  if (modelConfig && modelLockState !== locked) {
    modelLockState = locked;
    renderModels();
  }
  if (locked && !$('#modelModal').hidden) {
    setModelTest('正在提交任务，请稍候…', 'error');
  } else if (!locked && !$('#modelModal').hidden && ($('#modelTest').textContent || '').includes('模型设置已锁定')) {
    setModelTest('');
  }
}

function renderPremiseLang() {
  const button = $('#premiseLang');
  button.textContent = premiseLang;
  button.title = premiseLang === 'ZH' ? '当前：中文输出，点击切换英文' : '当前：英文输出，点击切换中文';
  const text = premisePair[premiseLang];
  if (text) $('#premise').value = text;
}

// ---------- 模型设置 ----------
function modelTypeLabel(type) {
  return type === 'openai-compatible' ? 'OpenAI 兼容 API' : '本地 Ollama';
}

function modelSummary(item) {
  const models = item.models || {};
  return (
    modelTypeLabel(item.type) +
    ' · ' + (item.baseUrl || '-') +
    ' · 模型 ' + (models.story || '-')
  );
}

function renderModels() {
  const list = $('#modelList');
  if (!list) return;
  const locked = modelSettingsLocked();
  list.innerHTML = '';
  const models = (modelConfig && modelConfig.models) || [];
  if (!models.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '还没有模型配置';
    list.appendChild(empty);
    return;
  }
  for (const item of models) {
    const row = document.createElement('div');
    row.className = 'model-item' + (modelConfig.active === item.id ? ' active' : '');

    const info = document.createElement('div');
    info.className = 'model-info';
    const name = document.createElement('strong');
    name.textContent = item.name + (modelConfig.active === item.id ? ' · 当前' : '');
    const detail = document.createElement('small');
    detail.textContent = modelSummary(item);
    detail.title = detail.textContent;
    info.appendChild(name);
    info.appendChild(detail);

    const actions = document.createElement('div');
    actions.className = 'model-actions';
    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.textContent = '使用';
    useBtn.disabled = locked || modelConfig.active === item.id;
    useBtn.addEventListener('click', () => setActiveModel(item.id));
    const testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.textContent = '测试';
    testBtn.disabled = locked;
    testBtn.addEventListener('click', () => testModel(item.id));
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.textContent = '编辑';
    editBtn.disabled = locked;
    editBtn.addEventListener('click', () => editModel(item));
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.textContent = '删除';
    delBtn.disabled = locked || models.length <= 1;
    delBtn.addEventListener('click', () => deleteModel(item.id));
    actions.appendChild(useBtn);
    actions.appendChild(testBtn);
    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    row.appendChild(info);
    row.appendChild(actions);
    list.appendChild(row);
  }
}

function setModelTest(text, kind) {
  const el = $('#modelTest');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'model-test' + (kind ? ' ' + kind : '');
}

async function loadModels() {
  const data = await api('/api/models');
  modelConfig = data;
  renderModels();
}

async function refreshActiveLabel() {
  try {
    state.config = await api('/api/config');
    const label = (state.config.modelLabel || '本地模型') + ' ▾';
    $('#topbarModel').textContent = label;
    $('#topbarModel').title = '当前：' + (state.config.modelLabel || '本地模型') + '，点击切换模型';
  } catch {
    /* 忽略，主流程会提示连接失败 */
  }
}

function openModelModal() {
  const modal = $('#modelModal');
  if (!modal) return;
  modalOpener = document.activeElement;
  modal.hidden = false;
  $('#topbarModel').setAttribute('aria-expanded', 'true');
  updateModelSettingsLock();
  resetModelForm();
  const closeButton = $('#modelClose');
  if (closeButton) closeButton.focus();
  if (modelSettingsLocked()) {
    setModelTest('生成中，模型设置已锁定；完成或取消后可修改。', 'error');
    return;
  }
  if (location.protocol === 'file:') {
    setModelTest('现在是 file:// 打开的，浏览器不允许访问本地服务。请双击「启动工作台.bat」，再访问 http://127.0.0.1:8787', 'error');
    return;
  }
  setModelTest('');
  loadModels().catch((err) => setModelTest('加载模型失败：' + err.message, 'error'));
}

function closeModelModal() {
  const modal = $('#modelModal');
  if (modal) modal.hidden = true;
  $('#topbarModel').setAttribute('aria-expanded', 'false');
  const opener = modalOpener;
  modalOpener = null;
  if (opener && typeof opener.focus === 'function' && !opener.disabled && document.contains(opener)) {
    opener.focus();
  } else if ($('#topbarModel') && !$('#topbarModel').disabled) {
    $('#topbarModel').focus();
  } else {
    $('#projectInput').focus();
  }
}

async function setActiveModel(id) {
  if (modelSettingsLocked()) {
    setModelTest('生成中，模型设置已锁定；完成或取消后可修改。', 'error');
    return;
  }
  modelBusy = true;
  renderModels();
  setModelTest('正在切换模型…');
  try {
    const data = await api('/api/models/active', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    modelConfig = data.config;
    await refreshActiveLabel();
    setModelTest('已切换到：' + (modelConfig.models.find((m) => m.id === id) || {}).name, 'ok');
  } catch (err) {
    setModelTest('切换失败：' + err.message, 'error');
  } finally {
    modelBusy = false;
    renderModels();
  }
}

async function testModel(id) {
  if (modelSettingsLocked()) {
    setModelTest('生成中，模型设置已锁定；完成或取消后可修改。', 'error');
    return;
  }
  modelBusy = true;
  renderModels();
  setModelTest('正在测试，请稍候…');
  try {
    const data = await api('/api/models/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    setModelTest('测试通过：' + (data.reply || 'OK'), 'ok');
  } catch (err) {
    setModelTest('测试失败：' + err.message, 'error');
  } finally {
    modelBusy = false;
    renderModels();
  }
}

async function deleteModel(id) {
  if (modelSettingsLocked() || !confirm('确定删除这个模型配置吗？')) return;
  modelBusy = true;
  renderModels();
  try {
    const data = await api('/api/models', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    modelConfig = data.config;
    if (editingModelId === id) resetModelForm();
    await refreshActiveLabel();
    setModelTest('已删除模型配置', 'ok');
  } catch (err) {
    setModelTest('删除失败：' + err.message, 'error');
  } finally {
    modelBusy = false;
    renderModels();
  }
}

function resetModelForm() {
  editingModelId = null;
  $('#mfName').value = '';
  $('#mfType').value = 'ollama';
  $('#mfBaseUrl').value = '';
  $('#mfApiKey').value = '';
  $('#mfApiKey').placeholder = 'sk-...';
  $('#mfStory').value = '';
  $('#mfZhWeak').value = 'true';
  $('#mfThink').value = 'auto';
  $('#mfAdd').textContent = '添加模型';
  $('#mfCancel').hidden = true;
  $('#modelFormTitle').textContent = '添加模型';
  $('#ollamaModelIds').innerHTML = '';
  $('#ollamaChips').innerHTML = '';
}

function renderOllamaChips(models) {
  const box = $('#ollamaChips');
  if (!box) return;
  box.innerHTML = '';
  const current = $('#mfStory').value.trim();
  for (const name of models || []) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'model-chip' + (name === current ? ' active' : '');
    chip.textContent = name;
    chip.title = '点击填入模型 ID';
    chip.addEventListener('click', () => {
      $('#mfStory').value = name;
      renderOllamaChips(models);
      setModelTest('已选 ' + name + '，填好名称后点「添加模型」', 'ok');
    });
    box.appendChild(chip);
  }
}

async function fetchOllamaModels() {
  const btn = $('#mfFetchOllama');
  if (modelSettingsLocked()) {
    setModelTest('生成中，模型设置已锁定；完成或取消后可修改。', 'error');
    return;
  }
  const base = $('#mfBaseUrl').value.trim() || 'http://127.0.0.1:11434';
  btn.disabled = true;
  btn.textContent = '读取中…';
  try {
    const data = await api('/api/ollama/models?baseUrl=' + encodeURIComponent(base));
    const dl = $('#ollamaModelIds');
    dl.innerHTML = '';
    for (const name of data.models || []) {
      const opt = document.createElement('option');
      opt.value = name;
      dl.appendChild(opt);
    }
    renderOllamaChips(data.models || []);
    setModelTest(
      data.models && data.models.length
        ? '已读取 ' + data.models.length + ' 个本地模型，点下面的标签即可填入'
        : '这个地址下没有已安装的模型',
      data.models && data.models.length ? 'ok' : 'error'
    );
  } catch (err) {
    setModelTest('读取失败：' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '读取本地 Ollama 模型';
    updateModelSettingsLock();
  }
}

function editModel(item) {
  if (modelSettingsLocked()) {
    setModelTest('生成中，模型设置已锁定；完成或取消后可修改。', 'error');
    return;
  }
  editingModelId = item.id;
  $('#mfName').value = item.name || '';
  $('#mfType').value = item.type || 'ollama';
  $('#mfBaseUrl').value = item.baseUrl || '';
  $('#mfApiKey').value = '';
  $('#mfApiKey').placeholder = item.apiKey ? '已保存，留空则不修改' : 'sk-...';
  const models = item.models || {};
  $('#mfStory').value = models.story || '';
  $('#mfZhWeak').value = item.zhWeak ? 'true' : 'false';
  $('#mfThink').value = item.think === false ? 'off' : item.think === true ? 'on' : 'auto';
  $('#mfAdd').textContent = '保存修改';
  $('#mfCancel').hidden = false;
  $('#modelFormTitle').textContent = '编辑模型';
  setModelTest('正在编辑：' + (item.name || item.id) + '（API Key 留空表示不修改）');
}

async function submitModelForm() {
  if (modelSettingsLocked()) {
    setModelTest('生成中，模型设置已锁定；完成或取消后可修改。', 'error');
    return;
  }
  const name = $('#mfName').value.trim();
  const type = $('#mfType').value;
  const baseUrl = $('#mfBaseUrl').value.trim().replace(/\/+$/, '');
  const apiKey = $('#mfApiKey').value.trim();
  const story = $('#mfStory').value.trim();
  const zhWeak = $('#mfZhWeak').value === 'true';
  const thinkValue = $('#mfThink').value;
  const think = thinkValue === 'off' ? false : thinkValue === 'on' ? true : null;
  if (!name) return setModelTest('请先填写名称', 'error');
  if (type === 'openai-compatible' && !baseUrl) return setModelTest('请填写 API 地址', 'error');
  if (!story) return setModelTest('请填写模型 ID', 'error');

  modelBusy = true;
  renderModels();
  setModelTest(editingModelId ? '正在保存修改…' : '正在添加模型…');
  try {
    const fields = {
      name,
      type,
      baseUrl: baseUrl || (type === 'ollama' ? 'http://127.0.0.1:11434' : ''),
      models: { story, image: story, video: story },
      zhWeak,
      think,
    };
    if (!editingModelId) {
      fields.options = { num_ctx: 8192, temperature: 0.7, top_p: 0.9, top_k: 40, repeat_penalty: 1.1 };
    }
    let data;
    if (editingModelId) {
      if (apiKey) fields.apiKey = apiKey;
      data = await api('/api/models', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: editingModelId, ...fields }),
      });
    } else {
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const id = slug ? slug + '-' + Date.now().toString(36) : 'model-' + Date.now().toString(36);
      if (apiKey) fields.apiKey = apiKey;
      data = await api('/api/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, ...fields }),
      });
    }
    modelConfig = data.config;
    const wasEditing = Boolean(editingModelId);
    resetModelForm();
    await refreshActiveLabel();
    setModelTest(
      wasEditing ? '已保存：' + name : '已添加：' + name + '（点“使用”后生效）',
      'ok'
    );
  } catch (err) {
    setModelTest((editingModelId ? '保存失败：' : '添加失败：') + err.message, 'error');
  } finally {
    modelBusy = false;
    renderModels();
  }
}

// ---------- 基础请求 ----------
const API_BASE = location.protocol === 'file:' ? 'http://127.0.0.1:8787' : '';

async function api(path, options) {
  let res;
  try {
    res = await fetch(API_BASE + path, options);
  } catch (error) {
    if (error && error.name === 'AbortError') throw error;
    if (location.protocol === 'file:') {
      throw new Error('请用 http://127.0.0.1:8787 打开工作台，不要直接双击 index.html');
    }
    throw new Error('连不上工作台服务，请双击「启动工作台.bat」后再刷新页面');
  }
  let data = null;
  try {
    data = await res.json();
  } catch (error) {
    if (error && error.name === 'AbortError') throw error;
    data = null;
  }
  if (!res.ok || !data || data.ok === false) {
    const msg = (data && data.error) || '请求失败：HTTP ' + res.status;
    const error = new Error(msg);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

function setStatus(text, kind) {
  const el = $('#progressStatus');
  el.textContent = text;
  el.className = 'badge' + (kind ? ' ' + kind : '');
}

// ---------- 初始化 ----------
async function init() {
  bindEvents();
  if (location.protocol === 'file:') {
    appendProgress('[错误] 请不要直接双击 index.html。\n请双击“启动工作台.bat”，再访问 http://127.0.0.1:8787');
    setStatus('打开方式错误', 'error');
    $('#topbarModel').textContent = '未连接模型 ▾';
    $('#topbarModel').title = '请用 http://127.0.0.1:8787 打开工作台';
    return;
  }
  renderPremiseLang();
  try {
    state.config = await api('/api/config');
    fillSelects();
    const label = (state.config.modelLabel || '本地模型') + ' ▾';
    $('#topbarModel').textContent = label;
    $('#topbarModel').title = '当前：' + (state.config.modelLabel || '本地模型') + '，点击切换模型';
    let prog = null;
    try {
      prog = await api('/api/progress');
      applyProgress(prog);
    } catch {
      /* 进度接口短暂不可用不影响读取系列 */
    }

    const target = state.config.defaultProject || state.config.projects[0] || '';
    if (target) {
      $('#projectInput').value = target;
      await loadState(target);
    } else {
      renderEpisodes();
      renderChat();
      renderOutput();
      updateButtons();
    }
    if (prog && prog.running) {
      state.pendingProject = prog.project || '';
      state.pollFailures = 0;
      startPolling();
    }
  } catch (err) {
    appendProgress('[错误] 初始化失败：' + err.message + '\n请确认工作台服务已启动：双击 启动工作台.bat，然后访问 http://127.0.0.1:8787（不要直接双击 index.html）。');
    setStatus('连接失败', 'error');
  }
}

function fillSelects() {
  renderProjectOptions();

  const styleSelect = $('#styleSelect');
  const previousStyle = styleSelect.value;
  styleSelect.innerHTML = '';
  for (const s of state.config.styles) {
    const opt = document.createElement('option');
    opt.value = s;
    opt.textContent = s;
    styleSelect.appendChild(opt);
  }
  if (previousStyle) styleSelect.value = previousStyle;

  $('#epSeconds').value = state.config.defaults.epSeconds;
  $('#shotSeconds').value = state.config.defaults.shotSeconds;
}

function renderProjectOptions() {
  const seriesList = $('#seriesList');
  if (!seriesList || !state.config) return;
  seriesList.innerHTML = '';
  for (const p of state.config.projects || []) {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = p;
    seriesList.appendChild(opt);
  }
}

function seriesConfig(project) {
  const list = (state.config && state.config.series) || [];
  return list.find((item) => item && item.name === project) || null;
}

function projectRunning(project) {
  return state.jobs.some((job) => job && job.project === project && job.status === 'running');
}

function projectBusy(project) {
  return state.jobs.some(
    (job) => job && job.project === project && (job.status === 'running' || job.status === 'queued')
  );
}

function jobsForProject(project) {
  return state.jobs
    .filter((job) => job && job.project === project)
    .sort((left, right) => (right.createdAt || 0) - (left.createdAt || 0));
}

async function refreshConfigSummary() {
  try {
    state.config = await api('/api/config');
    renderProjectOptions();
    const label = (state.config.modelLabel || '本地模型') + ' ▾';
    $('#topbarModel').textContent = label;
    $('#topbarModel').title = '当前：' + (state.config.modelLabel || '本地模型') + '，点击切换模型';
    updateButtons();
    return state.config;
  } catch {
    return state.config;
  }
}

function invalidateChatRequest() {
  chatRequestId += 1;
  chatSending = false;
  const button = $('#chatSend');
  if (button) button.textContent = '发送';
}

function restoreSeriesControls(series) {
  if (!series) return;
  const styleSelect = $('#styleSelect');
  const style = String(series.style || '').trim();
  if (style) {
    let option = Array.from(styleSelect.options).find((item) => item.value === style);
    if (!option) {
      option = document.createElement('option');
      option.value = style;
      option.textContent = style;
      styleSelect.appendChild(option);
    }
    styleSelect.value = style;
  }

  const epInput = $('#epSeconds');
  const shotInput = $('#shotSeconds');
  const ep = Number(series.epSeconds);
  const shot = Number(series.shotSeconds);
  if (Number.isFinite(ep) && ep > 0) {
    const min = Number(epInput.min) || 12;
    const max = Number(epInput.max) || 60;
    epInput.value = String(Math.max(min, Math.min(max, Math.round(ep))));
  }
  if (Number.isFinite(shot) && shot > 0) {
    const min = Number(shotInput.min) || 3;
    const max = Number(shotInput.max) || 10;
    shotInput.value = String(Math.max(min, Math.min(max, Math.round(shot))));
  }
}

// ---------- 系列状态 ----------
async function loadState(project, opts = {}) {
  if (!project) return;
  const requestSeq = ++state.loadSeq;
  if (state.loadController) state.loadController.abort();
  const controller = new AbortController();
  state.loadController = controller;

  let data;
  try {
    data = await api('/api/state?project=' + encodeURIComponent(project), {
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === 'AbortError') return null;
    throw error;
  } finally {
    if (state.loadSeq === requestSeq && state.loadController === controller) {
      state.loadController = null;
    }
  }
  if (requestSeq !== state.loadSeq) return null;

  const previousProject = state.project;
  if (previousProject && previousProject !== data.project) {
    invalidateChatRequest();
    if (!opts.keepStatus) {
      state.lastStatus = '';
      state.lastStatusText = '';
    }
  }
  if (opts.clearStatus) {
    state.lastStatus = '';
    state.lastStatusText = '';
  }

  state.project = data.project;
  if (opts.refreshContent) {
    const prefix = data.project + '|';
    for (const key of Object.keys(state.episodeContent)) {
      if (key.startsWith(prefix)) delete state.episodeContent[key];
    }
    for (const key of Object.keys(state.episodeLoadErrors)) {
      if (key.startsWith(prefix)) delete state.episodeLoadErrors[key];
    }
  }
  $('#projectInput').value = data.project;
  state.series = data.series;
  state.archive = data.archive || '';
  state.episodes = data.episodes || [];
  state.incomplete = data.incomplete || [];
  state.chat = Array.isArray(data.chat) ? data.chat : [];
  renderChat();

  if (!premisePair.ZH || opts.resetPremise) {
    premisePair = {
      ZH: (data.series && data.series.premise) || '',
      EN: '',
    };
    $('#premise').value = premisePair[premiseLang] || premisePair.ZH;
    state.loadedPremise = $('#premise').value;
  } else {
    state.loadedPremise = '';
  }

  restoreSeriesControls(data.series);
  showDurationHint('');

  const ids = state.episodes.map((e) => e.id);
  const wanted = opts.selectEp || state.selectedEp;
  if (ids.includes(wanted) || state.incomplete.includes(wanted)) {
    state.selectedEp = wanted;
  } else {
    state.selectedEp = ids[ids.length - 1] || '';
  }

  renderEpisodes();
  renderOutput();
  updateButtons();
  if (state.selectedEp) ensureEpisodeContent(state.selectedEp);
  return data;
}

function renderEpisodes() {
  const list = $('#episodeList');
  if (!list) return;
  list.innerHTML = '';
  const count = state.episodes.length + state.incomplete.length;
  const countEl = $('#episodeCount');
  if (countEl) countEl.textContent = count ? count + ' 集' : '';
  const archiveBtn = $('#archiveBtn');
  if (archiveBtn) {
    archiveBtn.classList.toggle('active', state.tab === 'archive');
    archiveBtn.setAttribute('aria-selected', state.tab === 'archive' ? 'true' : 'false');
  }
  if (!state.episodes.length && !state.incomplete.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '还没有出集';
    list.appendChild(empty);
    return;
  }
  for (const ep of state.episodes) {
    const active = ep.id === state.selectedEp;
    const group = document.createElement('article');
    group.className = 'episode-group' + (active ? ' active' : '');
    group.dataset.episode = ep.id;

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'episode-group-head';
    head.setAttribute('aria-expanded', active ? 'true' : 'false');
    head.title = '展开这一集的产物';

    const idSpan = document.createElement('span');
    idSpan.className = 'ep-id';
    idSpan.textContent = ep.id;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'ep-title';
    titleSpan.textContent = ep.title || '未命名';

    const statusSpan = document.createElement('span');
    statusSpan.className = 'ep-status';
    statusSpan.textContent = '已完成';

    head.appendChild(idSpan);
    head.appendChild(titleSpan);
    head.appendChild(statusSpan);
    head.addEventListener('click', () => selectEpisode(ep.id));
    group.appendChild(head);

    if (active) {
      const chips = document.createElement('div');
      chips.className = 'ep-artifacts';
      chips.setAttribute('role', 'tablist');
      chips.setAttribute('aria-label', ep.id + ' 产物类型');
      for (const item of EPISODE_TABS) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ep-artifact' + (state.tab === item.id ? ' active' : '');
        chip.dataset.tab = item.id;
        chip.dataset.episode = ep.id;
        chip.setAttribute('role', 'tab');
        chip.setAttribute('aria-selected', state.tab === item.id ? 'true' : 'false');
        chip.tabIndex = state.tab === item.id ? 0 : -1;
        chip.textContent = item.label;
        chip.addEventListener('click', (event) => {
          event.stopPropagation();
          selectEpisode(ep.id, item.id);
        });
        chips.appendChild(chip);
      }
      group.appendChild(chips);
    }
    list.appendChild(group);
  }
  for (const id of state.incomplete) {
    const active = id === state.selectedEp;
    const group = document.createElement('article');
    group.className = 'episode-group incomplete' + (active ? ' active' : '');
    group.dataset.episode = id;

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'episode-group-head';
    head.setAttribute('aria-expanded', active ? 'true' : 'false');
    head.title = id + ' 尚未生成完整产物，可点「重跑本集」重试';

    const idSpan = document.createElement('span');
    idSpan.className = 'ep-id';
    idSpan.textContent = id;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'ep-title';
    titleSpan.textContent = '尚未完成';

    const statusSpan = document.createElement('span');
    statusSpan.className = 'ep-status error';
    statusSpan.textContent = '未完成';

    head.appendChild(idSpan);
    head.appendChild(titleSpan);
    head.appendChild(statusSpan);
    head.addEventListener('click', () => selectEpisode(id));
    group.appendChild(head);
    list.appendChild(group);
  }
}

function selectEpisode(id, tab = '') {
  if (state.editing) {
    if (!confirm('放弃当前未保存的修改？')) return;
    cancelEditingOutput();
  }
  state.selectedEp = id;
  if (tab) state.tab = tab;
  renderEpisodes();
  renderOutput();
  updateButtons();
  ensureEpisodeContent(id);
}

// ---------- 右栏产物 ----------
function episodeContentKey(project, ep) {
  return String(project || '') + '|' + String(ep || '');
}

function loadedEpisode(ep) {
  return state.episodeContent[episodeContentKey(state.project, ep)] || null;
}

async function ensureEpisodeContent(id, options = {}) {
  if (!state.project || !id) return null;
  const project = state.project;
  const key = episodeContentKey(project, id);
  if (!options.force && state.episodeContent[key]) return state.episodeContent[key];
  if (state.episodeLoading.has(key)) return null;

  state.episodeLoading.add(key);
  delete state.episodeLoadErrors[key];
  if (state.project === project && state.selectedEp === id) renderOutput();
  try {
    const data = await api(
      '/api/episode-content?project=' + encodeURIComponent(project) + '&ep=' + encodeURIComponent(id)
    );
    if (data && data.episode) state.episodeContent[key] = data.episode;
    return data ? data.episode : null;
  } catch (error) {
    state.episodeLoadErrors[key] = error.message || '读取失败';
    if (state.project === project && state.selectedEp === id) {
      appendProgress('[错误] 读取 ' + id + ' 失败：' + (error.message || '未知错误'));
    }
    return null;
  } finally {
    state.episodeLoading.delete(key);
    if (state.project === project && state.selectedEp === id) {
      renderEpisodes();
      renderOutput();
      updateButtons();
    }
  }
}

function rawOutputText() {
  if (state.tab === 'archive') return state.archive || '';
  const ep = loadedEpisode(state.selectedEp);
  if (!ep) return '';
  if (state.tab === 'script') return ep.script || '';
  if (state.tab === 'image') return ep.image || '';
  if (state.tab === 'video') return ep.video || '';
  if (state.tab === 'validation') return ep.validation || '';
  return '';
}

function currentEpisode() {
  return (
    loadedEpisode(state.selectedEp) ||
    state.episodes.find((e) => e.id === state.selectedEp) ||
    null
  );
}

function translationKey() {
  return [
    state.project || '',
    state.tab || '',
    state.tab === 'archive' ? '' : state.selectedEp || '',
    outputLang,
  ].join('|');
}

function canonicalLangForCurrent() {
  return CANONICAL_OUTPUT_LANG[state.tab] || 'EN';
}

function displayOutputText() {
  const raw = rawOutputText();
  if (!raw) return '';
  return canonicalLangForCurrent() === outputLang ? raw : translationCache.get(translationKey()) || '';
}

function outputFileForTab(tab) {
  return OUTPUT_FILES[tab] || '';
}

function canEditCurrentOutput() {
  const file = outputFileForTab(state.tab);
  return Boolean(
    EDITABLE_FILES.has(file) &&
      state.project &&
      state.selectedEp &&
      currentEpisode() &&
      rawOutputText() &&
      canonicalLangForCurrent() === outputLang
  );
}

function updateOutputContext() {
  const context = $('#outputContext');
  const hint = $('#outputLangHint');
  const button = $('#outputLang');
  if (!context || !hint || !button) return;

  if (state.tab === 'archive') {
    context.textContent = '系列档案';
  } else {
    const ep = currentEpisode();
    const summary = state.episodes.find((item) => item.id === state.selectedEp);
    context.textContent = ep
      ? ep.id +
        ((ep.title || (summary && summary.title)) ? ' · ' + (ep.title || summary.title) : '') +
        ' · ' +
        (OUTPUT_LABELS[state.tab] || '')
      : state.incomplete.includes(state.selectedEp)
      ? state.selectedEp + ' · 尚未完成'
      : '选择一集查看产物';
  }

  const key = translationKey();
  const canonical = canonicalLangForCurrent();
  if (translationPending.has(key)) {
    hint.textContent = outputLang === 'ZH' ? '翻译中…' : 'Translating…';
  } else if (translationErrors.has(key)) {
    hint.textContent = '翻译失败';
  } else if (canonical === outputLang) {
    hint.textContent = rawOutputText() ? '原文' : '';
  } else {
    hint.textContent = translationCache.has(key) ? (outputLang === 'ZH' ? '中文' : 'English') : '';
  }
  button.textContent = outputLang;
  button.title = outputLang === 'ZH' ? '当前中文，点击切换英文' : '当前英文，点击切换中文';
}

function updateOutputButtons() {
  const copyBtn = $('#copyBtn');
  const downloadBtn = $('#downloadBtn');
  const editBtn = $('#editBtn');
  const saveBtn = $('#saveBtn');
  const cancelEditBtn = $('#cancelEditBtn');
  if (!copyBtn || !downloadBtn || !editBtn || !saveBtn || !cancelEditBtn) return;

  const busy = projectRunning(state.project) || state.starting;
  const hasText = Boolean(rawOutputText());
  const translationReady =
    canonicalLangForCurrent() === outputLang ||
    translationCache.has(translationKey()) ||
    translationErrors.has(translationKey());
  const canEdit = canEditCurrentOutput();
  copyBtn.disabled = state.editing || !hasText || !translationReady;
  downloadBtn.disabled = state.editing || !hasText || !translationReady;
  editBtn.hidden = state.editing;
  editBtn.disabled = busy || !canEdit;
  editBtn.title = !canEdit && canonicalLangForCurrent() !== outputLang
    ? '切回原文语言后编辑'
    : '编辑当前产物';
  saveBtn.hidden = !state.editing;
  saveBtn.disabled = busy;
  cancelEditBtn.hidden = !state.editing;
  cancelEditBtn.disabled = busy;
  const langBtn = $('#outputLang');
  if (langBtn) langBtn.disabled = state.editing || busy;
}

function scheduleTranslation() {
  const key = translationKey();
  if (!state.project || !rawOutputText() || canonicalLangForCurrent() === outputLang) return;
  if (translationCache.has(key) || translationErrors.has(key) || translationPending.has(key)) return;
  setTimeout(() => {
    if (translationKey() !== key) return;
    loadTranslation(key);
  }, 0);
}

async function loadTranslation(key = translationKey()) {
  if (translationPending.has(key)) return translationCache.get(key) || '';
  const raw = rawOutputText();
  if (!raw || canonicalLangForCurrent() === outputLang) return raw;

  translationPending.add(key);
  translationErrors.delete(key);
  updateOutputContext();
  if (outputTranslationController) outputTranslationController.abort();
  const controller = new AbortController();
  outputTranslationController = controller;
  try {
    const data = await api('/api/translate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        project: state.project,
        ep: state.tab === 'archive' ? '' : state.selectedEp,
        tab: state.tab,
        lang: outputLang,
      }),
    });
    if (translationKey() === key) {
      translationCache.set(key, data.text || '');
      translationErrors.delete(key);
    }
  } catch (error) {
    if (error && error.name === 'AbortError') return '';
    if (translationKey() === key) {
      translationErrors.set(key, error.message || '模型调用失败');
    }
  } finally {
    translationPending.delete(key);
    if (translationKey() === key) {
      outputTranslationController = null;
      renderOutput();
    }
  }
  return translationCache.get(key) || '';
}

function renderOutput() {
  updateOutputContext();
  const pre = $('#output');
  if (state.editing) {
    updateOutputButtons();
    return;
  }
  const raw = rawOutputText();
  const canonical = canonicalLangForCurrent();
  const key = translationKey();
  const translated = translationCache.get(key);
  const error = translationErrors.get(key);
  const contentKey = episodeContentKey(state.project, state.selectedEp);
  const loading = state.episodeLoading.has(contentKey);
  const loadError = state.episodeLoadErrors[contentKey];
  pre.hidden = false;
  if (!raw) {
    const incompleteSelected = state.incomplete.includes(state.selectedEp);
    pre.textContent = loading
      ? '正在读取这一集的产物…'
      : loadError
      ? '读取失败：' + loadError + '\n可点「重跑本集」重新生成。'
      : state.selectedEp && !loadedEpisode(state.selectedEp)
      ? '正在读取这一集的产物…'
      : incompleteSelected
      ? '这一集尚未生成完整产物，可点左栏「重跑本集」重新生成。'
      : state.tab === 'archive'
      ? '还没有系列档案，先生成一集。'
      : state.tab === 'validation'
      ? '这一集没有校验报告。'
      : '还没有内容，先在左栏生成一集。';
    pre.classList.add('placeholder');
  } else if (canonical === outputLang) {
    pre.textContent = raw;
    pre.classList.remove('placeholder');
  } else if (translated) {
    pre.textContent = translated;
    pre.classList.remove('placeholder');
  } else if (error) {
    pre.textContent =
      '[翻译失败] ' +
      error +
      '\n\n[原文]\n' +
      raw;
    pre.classList.remove('placeholder');
  } else {
    pre.textContent = outputLang === 'ZH' ? '正在生成中文版本，请稍候…' : '正在生成英文版本，请稍候…';
    pre.classList.add('placeholder');
    scheduleTranslation();
  }
  pre.setAttribute('aria-labelledby', 'outputContext');
  updateOutputButtons();
}

function beginEditOutput() {
  if (state.editing || !canEditCurrentOutput()) return;
  const editor = $('#outputEditor');
  const pre = $('#output');
  state.editing = true;
  editor.value = rawOutputText();
  pre.hidden = true;
  editor.hidden = false;
  editor.focus();
  updateOutputButtons();
}

function cancelEditingOutput() {
  if (!state.editing) return;
  const editor = $('#outputEditor');
  state.editing = false;
  editor.hidden = true;
  editor.value = '';
  renderOutput();
}

async function saveOutput() {
  if (!state.editing || projectRunning(state.project) || state.starting || $('#saveBtn').disabled) return;
  const editor = $('#outputEditor');
  const file = outputFileForTab(state.tab);
  const ep = currentEpisode();
  if (!state.project || !ep || !file || !EDITABLE_FILES.has(file)) {
    appendProgress('[错误] 当前产物不支持保存');
    return;
  }

  const saveBtn = $('#saveBtn');
  saveBtn.disabled = true;
  saveBtn.textContent = '保存中…';
  try {
    await api('/api/episode-file', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: state.project,
        ep: ep.id,
        file,
        text: editor.value,
      }),
    });
    ep[state.tab] = editor.value;
    const prefix = [state.project || '', state.tab, state.tab === 'archive' ? '' : state.selectedEp, ''].join('|');
    for (const key of Array.from(translationCache.keys())) {
      if (key.startsWith(prefix)) translationCache.delete(key);
    }
    for (const key of Array.from(translationErrors.keys())) {
      if (key.startsWith(prefix)) translationErrors.delete(key);
    }
    state.editing = false;
    editor.hidden = true;
    renderOutput();
    appendProgress('[已保存] ' + ep.id + ' / ' + file);
  } catch (err) {
    appendProgress('[错误] 保存失败：' + err.message);
  } finally {
    saveBtn.textContent = '保存';
    updateOutputButtons();
  }
}

async function downloadOutput() {
  let text = displayOutputText();
  if (!text && rawOutputText() && canonicalLangForCurrent() !== outputLang) {
    text = await loadTranslation();
  }
  const file = outputFileForTab(state.tab);
  if (!text || !file) return;
  const suffix = canonicalLangForCurrent() === outputLang ? '' : '.' + outputLang.toLowerCase();
  const name =
    state.tab === 'archive'
      ? state.project + '-' + file.replace(/\.md$/i, suffix + '.md')
      : state.project + '-' + state.selectedEp + '-' + file.replace(/\.md$/i, suffix + '.md');
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- 按钮状态 ----------
function typedProject() {
  return $('#projectInput').value.trim();
}

// 输入了全新的系列名：清空右栏，避免把上一个系列的数据显示成新系列
function resetToNewSeries() {
  const box = $('#premise');
  if (state.loadedPremise && box.value.trim() === state.loadedPremise.trim()) {
    // 梗概还是上一个系列带进来的、用户没改过，就不跟着带到新系列
    box.value = '';
    premisePair = { ZH: '', EN: '' };
  }
  state.loadedPremise = '';
  state.project = '';
  state.series = null;
  state.archive = '';
  state.episodes = [];
  state.incomplete = [];
  state.selectedEp = '';
  state.tab = 'script';
  state.pendingProject = '';
  state.lastStatus = '';
  state.lastStatusText = '';
  state.cancelRequested = false;
  invalidateChatRequest();
  state.chat = [];
  renderChat();
  renderEpisodes();
  renderOutput();
  updateButtons();
}

function updateButtons() {
  const typed = typedProject();
  const typedExisting = !!(typed && state.config && state.config.projects.includes(typed));
  const targetProject = typed || state.project;
  const targetRunning = projectRunning(targetProject);
  const targetBusy = projectBusy(targetProject);
  const currentBusy = projectBusy(state.project);
  const generationBlocked = state.starting || state.editing || targetBusy;
  const hasPremise = $('#premise').value.trim().length > 0;

  let fresh;
  let hasAnyEpisode;
  const meta = seriesConfig(typed);
  if (typed && typed !== state.project) {
    fresh = true; // 输入了新名字，视为新建系列
    hasAnyEpisode = false;
    if (typedExisting && meta) {
      fresh = !(meta.episodeCount > 0);
      hasAnyEpisode = meta.episodeCount > 0;
    }
  } else {
    // 只看有没有出过集：上次生成失败留下的空系列仍然可以出第 1 集
    fresh = state.episodes.length === 0 && state.incomplete.length === 0;
    hasAnyEpisode = state.episodes.length > 0 || state.incomplete.length > 0;
  }

  $('#genFirst').disabled = generationBlocked || !fresh || !hasPremise;
  $('#genNext').disabled =
    generationBlocked || !hasAnyEpisode || (!hasPremise && !typedExisting);

  for (const selector of [
    '#premise',
    '#styleSelect',
    '#epSeconds',
    '#shotSeconds',
    '#aiPremise',
    '#aiSeries',
    '#premiseLang',
  ]) {
    $(selector).disabled = state.starting || state.editing || targetBusy;
  }
  $('#projectInput').disabled = state.starting;
  $('#batchCount').disabled = generationBlocked;
  $('#batchRetry').disabled = generationBlocked;
  $('#batchContinue').disabled = generationBlocked;
  $('#openSeriesLibrary').disabled = state.starting || state.editing;

  $('#chatSend').disabled = state.starting || targetRunning || chatSending;
  const newCharacterBtn = $('#newCharacter');
  if (newCharacterBtn) newCharacterBtn.disabled = state.starting || targetBusy || !state.project;
  const cancellable = jobsForProject(state.project).filter(
    (job) => job.status === 'running' || job.status === 'queued'
  );
  $('#cancelRun').disabled = !cancellable.length || state.cancelRequested;
  $('#cancelRun').textContent = state.cancelRequested ? '取消中…' : '取消生成';
  $('#rerunEp').disabled =
    currentBusy ||
    state.starting ||
    !state.project ||
    !state.selectedEp ||
    state.editing ||
    Boolean(typed && typed !== state.project);
  $('#rerunEp').textContent = state.selectedEp ? '重跑 ' + state.selectedEp : '重跑本集';
  const exportBtn = $('#exportSeries');
  if (exportBtn) {
    const counts = state.project
      ? state.episodes.length
      : meta && meta.completeCount
      ? meta.completeCount
      : 0;
    exportBtn.disabled = !state.project || !counts || currentBusy || state.editing;
    exportBtn.title = counts
      ? '导出整部剧的全部剧本和提示词（' + counts + ' 个完整集）'
      : '有完整剧集后才能整季导出';
  }

  if (state.cancelRequested) setStatus('正在取消…', 'running');
  else if (state.starting) setStatus('准备生成…', 'running');
  else if (state.activeJob) {
    const active = state.activeJob;
    const suffix = active.ep ? ' ' + active.ep : '';
    setStatus(
      active.project === state.project ? '生成中' + suffix : '后台生成中 · ' + active.project,
      'running'
    );
  } else if (state.queuedJobs.length) setStatus('排队 ' + state.queuedJobs.length + ' 集', 'running');
  else if (state.lastStatus === 'done') setStatus(state.lastStatusText || '完成', 'done');
  else if (state.lastStatus === 'error') setStatus(state.lastStatusText || '生成失败', 'error');
  else if (state.lastStatus === 'canceled') setStatus(state.lastStatusText || '已取消', 'canceled');
  else setStatus('空闲', '');

  updateModelSettingsLock();
  updateOutputButtons();
}

// ---------- 生成一集 ----------
function showDurationHint(text, kind) {
  const hint = $('#durationHint');
  const epInput = $('#epSeconds');
  const shotInput = $('#shotSeconds');
  if (!hint) return;
  hint.textContent = text || '';
  hint.className = 'duration-hint' + (kind ? ' ' + kind : '');
  hint.hidden = !text;
  if (text && kind === 'error') {
    epInput.setAttribute('aria-invalid', 'true');
    shotInput.setAttribute('aria-invalid', 'true');
  } else {
    epInput.removeAttribute('aria-invalid');
    shotInput.removeAttribute('aria-invalid');
  }
}

function normalizeDurations() {
  const epInput = $('#epSeconds');
  const shotInput = $('#shotSeconds');
  const epMin = Number(epInput.min) || 12;
  const epMax = Number(epInput.max) || 60;
  const shotMin = Number(shotInput.min) || 3;
  const shotMax = Number(shotInput.max) || 10;
  const epRaw = epInput.value.trim();
  const shotRaw = shotInput.value.trim();
  if (!epRaw || !shotRaw || !Number.isFinite(Number(epRaw)) || !Number.isFinite(Number(shotRaw))) {
    showDurationHint('请输入有效的每集时长和单镜时长。', 'error');
    epInput.focus();
    return null;
  }

  let ep = Math.round(Number(epRaw));
  let shot = Math.round(Number(shotRaw));
  let adjusted = false;
  if (ep < epMin || ep > epMax) {
    ep = Math.max(epMin, Math.min(epMax, ep));
    adjusted = true;
  }
  if (shot < shotMin || shot > shotMax) {
    shot = Math.max(shotMin, Math.min(shotMax, shot));
    adjusted = true;
  }
  epInput.value = String(ep);
  shotInput.value = String(shot);

  const sceneCount = Math.max(2, Math.min(6, Math.round(ep / shot)));
  const actualSeconds = sceneCount * shot;
  const tolerance = Math.max(3, Math.round(ep * 0.15));
  if (Math.abs(actualSeconds - ep) > tolerance) {
    showDurationHint(
      '时长不匹配：每集 ' +
        ep +
        ' 秒、单镜 ' +
        shot +
        ' 秒，按 2~6 场会得到 ' +
        actualSeconds +
        ' 秒。请把每集控制在 ' +
        2 * shot +
        '~' +
        6 * shot +
        ' 秒。',
      'error'
    );
    epInput.focus();
    return null;
  }

  if (adjusted) {
    showDurationHint(
      '已按允许范围调整：每集 ' + ep + ' 秒（' + epMin + '~' + epMax + '），单镜 ' + shot + ' 秒（' + shotMin + '~' + shotMax + '）。',
      'info'
    );
  } else {
    showDurationHint('');
  }
  return { epSeconds: ep, shotSeconds: shot };
}

function attachToRunningTask(project) {
  state.starting = false;
  state.status = 'running';
  state.pendingProject = project || state.pendingProject;
  state.cancelRequested = false;
  state.pollFailures = 0;
  appendProgress('[提示] 已有生成任务正在运行，已附着进度。');
  updateButtons();
  startPolling();
}

async function startGeneration(mode, options = {}) {
  if (state.starting) return;
  if (state.editing && !confirm('放弃当前未保存的修改？')) return;
  if (state.editing) cancelEditingOutput();
  let project = String(options.project || typedProject() || state.project || '').trim();
  const startEp = String(options.startEp || '').trim();
  if (!project) {
    appendProgress('[错误] 请先选择或新建一个系列');
    return;
  }
  if (/[\\/:*?"<>|]/.test(project)) {
    appendProgress('[错误] 系列名不能包含 \\ / : * ? " < > |');
    return;
  }

  const dirExists = Boolean(state.config && state.config.projects.includes(project));

  state.starting = true;
  state.lastStatus = '';
  state.lastStatusText = '';
  state.cancelRequested = false;
  showDurationHint('');
  updateButtons();
  try {
    if (dirExists && state.project !== project) {
      $('#projectInput').value = project;
      premisePair = { ZH: '', EN: '' };
      setStatus('正在读取系列…', 'running');
      appendProgress('[提示] 正在读取已有系列「' + project + '」…');
      const loaded = await loadState(project, { resetPremise: true, clearStatus: true });
      if (!loaded || state.project !== project) return;
      project = typedProject() || project;
    }
    if (typedProject() && typedProject() !== project) {
      appendProgress('[提示] 系列输入已变化，本次生成已取消。');
      return;
    }

    const meta = seriesConfig(project);
    // 按“有没有出过集”判断，而不是按目录存不存在：生成失败留下的空系列还能接着出第 1 集
    const hasOutput =
      state.project === project
        ? state.episodes.length > 0 || state.incomplete.length > 0
        : Boolean(meta && meta.episodeCount > 0);
    if (!startEp && mode === 'first' && hasOutput) {
      appendProgress('[错误] 「' + project + '」已经出过集，请用“生成下一集”。');
      return;
    }
    if (!startEp && mode === 'next' && !hasOutput) {
      appendProgress('[错误] 这个系列还没有出集，请先“生成第 1 集”。');
      return;
    }

    const premise = $('#premise').value.trim();
    if (!premise) {
      state.lastStatus = 'error';
      state.lastStatusText = '缺少故事梗概';
      appendProgress('[错误] 请先填写故事梗概');
      return;
    }
    const durations = normalizeDurations();
    if (!durations) {
      state.lastStatus = 'error';
      state.lastStatusText = '时长不匹配';
      return;
    }

    const countInput = Number($('#batchCount').value);
    const maxCount = Number($('#batchCount').max) || 20;
    const count = startEp
      ? 1
      : Math.max(1, Math.min(maxCount, Number.isFinite(countInput) ? Math.round(countInput) : 1));
    if (!startEp) $('#batchCount').value = String(count);
    const retry = !startEp && $('#batchRetry').checked ? 1 : 0;
    const continueOnError = !startEp && $('#batchContinue').checked;

    state.pendingProject = project;
    state.cancelRequested = false;
    state.pollFailures = 0;
    setStatus('生成中…', 'running');
    updateButtons();
    const label = startEp ? '提交重跑任务：' + project + ' / ' + startEp : '提交生成任务：' + project;
    $('#progressLog').textContent =
      label +
      (count > 1 ? '\n连续排队 ' + count + ' 集' + (retry ? '，失败自动重试一次' : '') : '') +
      '\n等待流水线输出…';

    try {
      const result = await api('/api/episode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project,
          premise,
          style: $('#styleSelect').value,
          epSeconds: durations.epSeconds,
          shotSeconds: durations.shotSeconds,
          mode: startEp ? 'rerun' : mode,
          count,
          retry,
          continueOnError,
          ...(startEp ? { startEp } : {}),
        }),
      });
      const queued = Array.isArray(result.jobs) ? result.jobs.length : count;
      appendProgress(
        '[已排队] ' + project + ' · ' + queued + ' 集' +
          (repoSafeBatchId(result.batchId) ? ' · 批次 ' + result.batchId : '')
      );
      state.starting = false;
      updateButtons();
      startPolling();
    } catch (err) {
      if (err.status === 409) {
        appendProgress('[提示] ' + err.message);
        attachToRunningTask(project);
        return;
      }
      throw err;
    }
  } catch (err) {
    state.starting = false;
    state.status = 'idle';
    state.lastStatus = 'error';
    state.lastStatusText = '提交失败';
    state.pendingProject = '';
    appendProgress('[错误] ' + err.message);
  } finally {
    state.starting = false;
    updateButtons();
  }
}

function repoSafeBatchId(value) {
  return String(value || '').trim().slice(0, 40);
}

async function rerunCurrentEpisode() {
  if (projectBusy(state.project) || state.starting || state.editing) return;
  const episode = currentEpisode();
  const incomplete = state.incomplete.includes(state.selectedEp);
  if (!state.project || (!episode && !incomplete)) {
    appendProgress('[错误] 请先选择一集');
    return;
  }
  await startGeneration('next', {
    project: state.project,
    startEp: state.selectedEp,
  });
}

async function cancelGeneration() {
  if (state.cancelRequested) return;
  const target = jobsForProject(state.project).find((job) => job.status === 'running') ||
    jobsForProject(state.project).find((job) => job.status === 'queued');
  if (!target) return;
  state.cancelRequested = true;
  updateButtons();
  appendProgress('[提示] 已请求取消 ' + target.project + (target.ep ? ' / ' + target.ep : '') + '…');
  try {
    await api('/api/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId: target.id, batch: true }),
    });
    if (!state.polling) startPolling();
  } catch (err) {
    state.cancelRequested = false;
    appendProgress('[错误] 取消失败：' + err.message);
    updateButtons();
  }
}

// ---------- 进度轮询 ----------
function startPolling() {
  stopPolling();
  state.pollFailures = 0;
  const seq = state.pollSeq;
  state.polling = setInterval(() => pollProgress(seq), 1800);
  pollProgress(seq);
}

function stopPolling() {
  if (state.polling) {
    clearInterval(state.polling);
    state.polling = null;
  }
  state.pollSeq += 1;
}

function jobStatusLabel(job) {
  if (!job) return '';
  if (job.status === 'running') return job.attempt ? '重试中' : '运行中';
  if (job.status === 'queued') return '排队中';
  if (job.status === 'done') return '已完成';
  if (job.status === 'canceled') return '已取消';
  return '失败';
}

function jobEpisodeLabel(job) {
  if (!job) return '';
  return job.ep || job.startEp || (job.mode === 'first' ? '第 1 集' : '下一集');
}

async function cancelSpecificJob(jobId) {
  if (!jobId || state.cancelRequested) return;
  state.cancelRequested = true;
  updateButtons();
  try {
    await api('/api/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId, batch: false }),
    });
    if (!state.polling) startPolling();
  } catch (error) {
    appendProgress('[错误] 取消失败：' + error.message);
  } finally {
    state.cancelRequested = false;
    updateButtons();
  }
}

function renderJobQueue(data) {
  const box = $('#jobQueue');
  const countEl = $('#queueCount');
  if (!box || !countEl) return;
  const active = data && data.active ? [data.active] : [];
  const queued = data && Array.isArray(data.queue) ? data.queue : [];
  const recent = data && Array.isArray(data.recent) ? data.recent.slice(0, 4) : [];
  const total = active.length + queued.length;
  countEl.textContent = total ? '运行 ' + active.length + ' · 排队 ' + queued.length : '';

  const rows = active.concat(queued, recent);
  box.innerHTML = '';
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '暂无排队任务';
    box.appendChild(empty);
    return;
  }
  for (const job of rows) {
    const row = document.createElement('div');
    row.className = 'job-item ' + String(job.status || '');
    const main = document.createElement('div');
    main.className = 'job-main';
    const title = document.createElement('strong');
    title.textContent = job.project + ' · ' + jobEpisodeLabel(job);
    const detail = document.createElement('small');
    const batch = Number(job.batchSize) > 1 ? '第 ' + job.batchIndex + '/' + job.batchSize + ' 集' : '';
    const retry = job.attempt ? '重试 ' + job.attempt + '/' + job.maxRetries : '';
    detail.textContent = [jobStatusLabel(job), batch, retry, job.message || ''].filter(Boolean).join(' · ');
    if (job.message) detail.title = job.message;
    main.appendChild(title);
    main.appendChild(detail);
    row.appendChild(main);

    if (job.status === 'running' || job.status === 'queued') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'job-cancel';
      button.textContent = job.status === 'running' ? '取消本集' : '移出队列';
      button.addEventListener('click', () => cancelSpecificJob(job.id));
      row.appendChild(button);
    }
    box.appendChild(row);
  }
}

function finishedJobList(data) {
  const list = data && Array.isArray(data.jobs) ? data.jobs : [];
  return list
    .filter((job) => job && job.finishedAt && ['done', 'error', 'canceled'].includes(job.status))
    .sort((left, right) => (right.finishedAt || 0) - (left.finishedAt || 0));
}

function refreshSeriesAfterJob(project, ep) {
  refreshConfigSummary().catch(() => {});
  if (!project || (project !== state.project && project !== typedProject())) return;
  loadState(project, {
    selectEp: ep || state.selectedEp,
    keepStatus: true,
    refreshContent: true,
  }).catch((error) => appendProgress('[错误] 刷新系列状态失败：' + error.message));
}

function applyProgress(data) {
  if (!data) return;
  const previous = state.progress || {};
  const wasRunning = Boolean(previous.running);
  state.progress = data;
  state.jobs = Array.isArray(data.jobs) ? data.jobs : [];
  state.activeJob = data.active || null;
  state.queuedJobs = Array.isArray(data.queue) ? data.queue : [];
  state.status = data.running ? 'running' : 'idle';

  const finished = finishedJobList(data);
  const unseen = [];
  for (const job of finished) {
    if (!state.seenFinishedJobs.has(job.id)) {
      state.seenFinishedJobs.add(job.id);
      unseen.push(job);
    }
  }
  renderJobQueue(data);

  if (wasRunning && unseen.length) {
    const projects = new Set(unseen.map((job) => job.project));
    const visible = state.project && projects.has(state.project)
      ? state.project
      : typedProject() && projects.has(typedProject())
      ? typedProject()
      : '';
    if (visible) {
      const first = unseen.find((job) => job.project === visible) || unseen[0];
      refreshSeriesAfterJob(visible, first.ep);
    }
  }

  if (wasRunning && !data.running) {
    const last = finished[0];
    state.cancelRequested = false;
    if (last) {
      if (last.status === 'done') {
        state.lastStatus = 'done';
        state.lastStatusText = '完成 ' + last.project + (last.ep ? ' ' + last.ep : '');
      } else if (last.status === 'canceled') {
        state.lastStatus = 'canceled';
        state.lastStatusText = '已取消' + (last.message ? '：' + last.message : '');
      } else {
        state.lastStatus = 'error';
        state.lastStatusText = '生成失败' + (last.message ? '：' + last.message : '');
      }
    } else {
      state.lastStatus = 'done';
      state.lastStatusText = '队列已完成';
    }
  }
  updateButtons();
}

async function pollProgress(seq = state.pollSeq) {
  if (seq !== state.pollSeq) return;
  try {
    const data = await api('/api/progress');
    if (seq !== state.pollSeq) return;
    state.pollFailures = 0;
    renderProgressLines(data.lines || []);
    applyProgress(data);
    if (!data.running) {
      stopPolling();
      state.pendingProject = '';
      updateButtons();
    }
  } catch (err) {
    if (seq !== state.pollSeq) return;
    state.pollFailures += 1;
    appendProgress('[轮询错误] ' + err.message);
    if (state.pollFailures >= 3) {
      stopPolling();
      state.status = 'idle';
      state.cancelRequested = false;
      state.lastStatus = 'error';
      state.lastStatusText = '进度连接失败，已停止轮询';
      setStatus(state.lastStatusText, 'error');
      appendProgress('[错误] 连续 3 次读取进度失败，已停止轮询；可重新操作或刷新页面。');
      updateButtons();
    }
  }
}

function renderProgressLines(lines) {
  const log = $('#progressLog');
  const nearBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
  log.textContent = lines.length ? lines.join('\n') : '等待流水线输出…';
  if (nearBottom) log.scrollTop = log.scrollHeight;
}

function appendProgress(line) {
  const log = $('#progressLog');
  const text = log.textContent;
  log.textContent = (text && text !== '等待操作…' ? text + '\n' : '') + line;
  log.scrollTop = log.scrollHeight;
}

// ---------- 聊剧情 ----------
function renderChat() {
  const box = $('#chatMessages');
  box.innerHTML = '';
  if (!state.chat.length) {
    const empty = document.createElement('div');
    empty.className = 'chat-empty';
    empty.textContent = '先聊聊你想写的故事：人物、冲突、每集想留下的钩子。';
    box.appendChild(empty);
    return;
  }
  for (const m of state.chat) {
    const row = document.createElement('div');
    row.className = 'msg ' + (m.role === 'system' ? 'system' : m.role);
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = m.content;
    row.appendChild(bubble);
    box.appendChild(row);
  }
  box.scrollTop = box.scrollHeight;
}

async function sendChat() {
  const input = $('#chatText');
  const text = input.value.trim();
  if (!text || chatSending || state.starting || projectRunning(state.project)) return;
  const project = typedProject() || state.project;
  if (!project) {
    appendProgress('[错误] 请先选择或新建一个系列');
    return;
  }
  const requestId = ++chatRequestId;

  state.chat.push({ role: 'user', content: text });
  input.value = '';
  renderChat();

  chatSending = true;
  $('#chatSend').disabled = true;
  $('#chatSend').textContent = '思考中…';

  try {
    const data = await api('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project,
        premise: $('#premise').value.trim(),
        style: $('#styleSelect').value,
        messages: state.chat.filter((m) => m.role === 'user' || m.role === 'assistant'),
      }),
    });
    if (requestId !== chatRequestId || (typedProject() || state.project) !== project) return;
    state.chat.push({ role: 'assistant', content: data.reply });
  } catch (err) {
    if (requestId !== chatRequestId || (typedProject() || state.project) !== project) return;
    state.chat.push({ role: 'system', content: '[错误] ' + err.message });
  } finally {
    if (requestId === chatRequestId) {
      chatSending = false;
      $('#chatSend').textContent = '发送';
      updateButtons();
      renderChat();
      syncChatHistory(project).catch(() => {});
    }
  }
}

async function syncChatHistory(project) {
  if (!project) return;
  const messages = state.chat.filter((item) => item && item.role && item.content);
  await api('/api/chat-history', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project, messages }),
  });
}

async function aiPremise() {
  const field = $('#premise');
  const button = $('#aiPremise');
  const current = field.value.trim();
  button.disabled = true;
  button.textContent = '生成中…';
  try {
    const data = await api('/api/premise', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        premise: current,
        style: $('#styleSelect').value,
      }),
    });
    premisePair = { ZH: data.premiseZh || data.premise, EN: data.premiseEn || data.premise };
    field.value = premisePair[premiseLang];
    updateButtons();
    field.focus();
    await aiSeriesIfEmpty();
  } catch (err) {
    appendProgress('[错误] AI 梗概失败：' + err.message);
  } finally {
    button.textContent = '✦ AI';
    updateButtons();
  }
}

async function aiSeries() {
  const field = $('#projectInput');
  const button = $('#aiSeries');
  const current = field.value.trim();
  button.disabled = true;
  button.textContent = '生成中…';
  try {
    const data = await api('/api/series-name', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        premise: $('#premise').value.trim(),
        style: $('#styleSelect').value,
        current,
      }),
    });
    field.value = data.name;
    field.focus();
    updateButtons();
  } catch (err) {
    appendProgress('[错误] AI 系列名失败：' + err.message);
  } finally {
    button.textContent = '✦ AI';
    updateButtons();
  }
}

async function aiSeriesIfEmpty() {
  const field = $('#projectInput');
  if (field.value.trim()) return;
  const button = $('#aiSeries');
  button.disabled = true;
  button.textContent = '生成中…';
  try {
    const data = await api('/api/series-name', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        premise: $('#premise').value.trim(),
        style: $('#styleSelect').value,
        current: '',
      }),
    });
    field.value = data.name;
    updateButtons();
  } catch (err) {
    appendProgress('[错误] AI 系列名失败：' + err.message);
  } finally {
    button.textContent = '✦ AI';
    updateButtons();
  }
}

// ---------- 复制 ----------
async function copyOutput() {
  let text = displayOutputText();
  if (!text && rawOutputText() && canonicalLangForCurrent() !== outputLang) {
    text = await loadTranslation();
  }
  if (!text) return;
  const btn = $('#copyBtn');
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    btn.textContent = '已复制';
  } catch {
    btn.textContent = '复制失败';
  }
  setTimeout(() => {
    btn.textContent = '复制';
  }, 1200);
}

function toggleOutputLanguage() {
  if (state.editing || projectRunning(state.project) || state.starting) return;
  outputLang = outputLang === 'ZH' ? 'EN' : 'ZH';
  localStorage.setItem('outputLang', outputLang);
  translationErrors.delete(translationKey());
  renderEpisodes();
  renderOutput();
}

function activateArchive() {
  if (state.editing && !confirm('放弃当前未保存的修改？')) return;
  if (state.editing) cancelEditingOutput();
  state.tab = 'archive';
  renderEpisodes();
  renderOutput();
  updateButtons();
}

function setCharacterError(text, kind) {
  const el = $('#characterError');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'form-hint' + (kind ? ' ' + kind : '');
}

function resetCharacterForm() {
  editingCharacterId = '';
  $('#cfName').value = '';
  $('#cfAliases').value = '';
  $('#cfRole').value = '';
  $('#cfGender').value = '';
  $('#cfAge').value = '';
  $('#cfBuild').value = '';
  $('#cfHair').value = '';
  $('#cfWardrobe').value = '';
  $('#cfVoice').value = '';
  $('#cfNotes').value = '';
  $('#characterFormTitle').textContent = '新建角色';
  $('#cfSubmit').textContent = '保存角色';
  $('#cfCancel').textContent = '清空';
  setCharacterError('');
}

function editCharacter(character) {
  if (!character) return;
  editingCharacterId = String(character.id || '');
  $('#cfName').value = character.name || '';
  $('#cfAliases').value = (Array.isArray(character.aliases) ? character.aliases : []).join('，');
  $('#cfRole').value = character.role || '';
  $('#cfGender').value = character.gender || '';
  $('#cfAge').value = character.age || '';
  $('#cfBuild').value = character.build || '';
  $('#cfHair').value = character.hair || '';
  $('#cfWardrobe').value = character.wardrobe || '';
  $('#cfVoice').value = character.voice || '';
  $('#cfNotes').value = character.notes || '';
  $('#characterFormTitle').textContent = '编辑角色';
  $('#cfSubmit').textContent = '保存修改';
  $('#cfCancel').textContent = '取消编辑';
  setCharacterError('正在编辑：' + (character.name || character.id));
  $('#cfName').focus();
}

function renderCharacterList() {
  const list = $('#characterList');
  if (!list) return;
  list.innerHTML = '';
  const characters = (state.series && Array.isArray(state.series.characters) && state.series.characters) || [];
  if (!characters.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '还没有角色，填写下面信息创建第一个。';
    list.appendChild(empty);
    return;
  }
  for (const character of characters) {
    const row = document.createElement('div');
    row.className = 'character-item';
    const info = document.createElement('div');
    info.className = 'character-info';
    const name = document.createElement('strong');
    name.textContent = character.name + (character.role ? ' · ' + character.role : '');
    const detail = document.createElement('small');
    detail.textContent =
      [character.id, character.gender, character.age].filter(Boolean).join(' · ') || '未填写详细信息';
    info.appendChild(name);
    info.appendChild(detail);
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'copy';
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => editCharacter(character));
    row.appendChild(info);
    row.appendChild(editBtn);
    list.appendChild(row);
  }
}

function openCharacterModal(character = null) {
  if (!state.project) {
    appendProgress('[错误] 请先选择或新建一个系列，再添加角色');
    return;
  }
  const modal = $('#characterModal');
  if (!modal) return;
  characterModalOpener = document.activeElement;
  modal.hidden = false;
  $('#characterModalTitle').textContent = character ? '编辑角色' : '新建角色';
  setCharacterImportOpen(false);
  renderCharacterList();
  if (character) editCharacter(character);
  else resetCharacterForm();
  $('#characterClose').focus();
}

function closeCharacterModal() {
  const modal = $('#characterModal');
  if (!modal) return;
  modal.hidden = true;
  setCharacterImportOpen(false);
  const opener = characterModalOpener;
  characterModalOpener = null;
  if (opener && typeof opener.focus === 'function' && document.contains(opener) && !opener.disabled) {
    opener.focus();
  } else if ($('#newCharacter') && !$('#newCharacter').disabled) {
    $('#newCharacter').focus();
  }
}

async function submitCharacterForm() {
  if (!state.project) {
    setCharacterError('请先选择或新建一个系列', 'error');
    return;
  }
  const name = $('#cfName').value.trim();
  if (!name) {
    setCharacterError('请填写角色姓名', 'error');
    $('#cfName').focus();
    return;
  }
  const submit = $('#cfSubmit');
  submit.disabled = true;
  submit.textContent = '保存中…';
  setCharacterError('');
  try {
    const payload = {
      project: state.project,
      name,
      aliases: $('#cfAliases').value,
      role: $('#cfRole').value,
      gender: $('#cfGender').value,
      age: $('#cfAge').value,
      build: $('#cfBuild').value,
      hair: $('#cfHair').value,
      wardrobe: $('#cfWardrobe').value,
      voice: $('#cfVoice').value,
      notes: $('#cfNotes').value,
    };
    if (editingCharacterId) payload.id = editingCharacterId;
    const data = await api('/api/character', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state.series = data.series;
    state.archive = data.archive || state.archive;
    renderEpisodes();
    renderOutput();
    updateButtons();
    appendProgress('[已保存角色] ' + name);
    closeCharacterModal();
  } catch (error) {
    setCharacterError(error.message || '保存角色失败', 'error');
  } finally {
    submit.disabled = false;
    submit.textContent = editingCharacterId ? '保存修改' : '保存角色';
  }
}

function trapModalFocus(event) {
  if (event.key !== 'Tab') return;
  const open = Array.from(document.querySelectorAll('.modal-backdrop:not([hidden])')).pop();
  if (!open) return;
  const modal = open.querySelector('.modal');
  if (!modal) return;
  const focusable = Array.from(
    modal.querySelectorAll(
      'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.getClientRects().length > 0);
  if (!focusable.length) {
    event.preventDefault();
    modal.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

// ---------- 系列库与系列设置 ----------
function formatTime(value) {
  const date = new Date(value || 0);
  if (!value || Number.isNaN(date.getTime())) return '未知时间';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function setSeriesLibraryOpen(open) {
  const modal = $('#seriesModal');
  if (!modal) return;
  modal.hidden = !open;
  const opener = $('#openSeriesLibrary');
  if (opener) opener.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function openSeriesLibrary() {
  const modal = $('#seriesModal');
  if (!modal) return;
  state.libraryOpener = document.activeElement;
  setSeriesLibraryOpen(true);
  $('#seriesSearch').value = '';
  renderSeriesLibrary((state.config && state.config.series) || []);
  $('#seriesSearch').focus();
  loadSeriesLibrary().catch((error) => {
    const box = $('#seriesCards');
    box.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '读取系列库失败：' + error.message;
    box.appendChild(empty);
  });
}

function closeSeriesLibrary() {
  setSeriesLibraryOpen(false);
  const opener = state.libraryOpener;
  state.libraryOpener = null;
  if (opener && document.contains(opener) && !opener.disabled) opener.focus();
  else if ($('#openSeriesLibrary') && !$('#openSeriesLibrary').disabled) $('#openSeriesLibrary').focus();
}

async function loadSeriesLibrary() {
  const data = await api('/api/series');
  const series = Array.isArray(data.series) ? data.series : [];
  if (state.config) {
    state.config.series = series;
    state.config.projects = series.map((item) => item.name);
    state.config.modelProfiles = Array.isArray(data.profiles) ? data.profiles : state.config.modelProfiles;
    state.config.limits = data.limits || state.config.limits;
    renderProjectOptions();
  }
  renderSeriesLibrary(series);
  updateButtons();
  return series;
}

function seriesMatchesQuery(item, query) {
  if (!query) return true;
  return [item.name, item.title, item.premise, item.style, item.modelLabel]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
    .includes(query.toLowerCase());
}

function makeButton(label, className, onClick, options = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  if (options.title) button.title = options.title;
  if (options.disabled) button.disabled = true;
  button.addEventListener('click', onClick);
  return button;
}

function renderSeriesLibrary(series) {
  const box = $('#seriesCards');
  if (!box) return;
  const query = ($('#seriesSearch') && $('#seriesSearch').value.trim()) || '';
  const list = (Array.isArray(series) ? series : []).filter((item) => seriesMatchesQuery(item, query));
  box.innerHTML = '';
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'series-empty';
    empty.textContent = query ? '没有匹配的系列。' : '还没有系列，点「新建系列」开始。';
    box.appendChild(empty);
    return;
  }
  for (const item of list) {
    const card = document.createElement('article');
    card.className = 'series-card' + (item.name === state.project ? ' current' : '');

    const head = document.createElement('div');
    head.className = 'series-card-head';
    const heading = document.createElement('div');
    const title = document.createElement('h3');
    title.textContent = item.title || item.name;
    const directory = document.createElement('small');
    directory.textContent = '目录：' + item.name;
    heading.appendChild(title);
    heading.appendChild(directory);
    const status = document.createElement('span');
    status.className = 'series-state-badge' + (item.running || item.queued ? ' running' : '');
    status.textContent = item.running
      ? '生成中'
      : item.queued
      ? '排队 ' + item.queued
      : item.name === state.project
      ? '当前系列'
      : '待命';
    head.appendChild(heading);
    head.appendChild(status);
    card.appendChild(head);

    const premise = document.createElement('p');
    premise.className = 'series-premise';
    premise.textContent = item.premise || '还没有故事梗概';
    card.appendChild(premise);

    const facts = document.createElement('div');
    facts.className = 'series-facts';
    const factList = [
      ['完整集', String(item.completeCount || 0)],
      ['未完成', String(item.incompleteCount || 0)],
      ['下一集', item.nextEpisode || '-'],
      ['风格', item.style || '未设置'],
      ['模型', item.modelProfile ? item.modelLabel || item.modelProfile : '跟随全局'],
      ['角色', String(item.charactersCount || 0)],
      ['更新', formatTime(item.updatedAt)],
    ];
    for (const [label, value] of factList) {
      const fact = document.createElement('span');
      const name = document.createElement('small');
      name.textContent = label;
      const content = document.createElement('strong');
      content.textContent = value;
      fact.appendChild(name);
      fact.appendChild(content);
      facts.appendChild(fact);
    }
    card.appendChild(facts);

    const recent = document.createElement('p');
    recent.className = 'series-recent';
    if (item.lastJob) {
      recent.textContent =
        '最近任务：' +
        jobStatusLabel(item.lastJob) +
        ' · ' +
        jobEpisodeLabel(item.lastJob) +
        (item.lastJob.message ? ' · ' + item.lastJob.message : '');
    } else {
      recent.textContent = '还没有生成任务';
    }
    card.appendChild(recent);

    const locked = Boolean(item.running || item.queued);
    const actions = document.createElement('div');
    actions.className = 'series-card-actions';
    actions.appendChild(
      makeButton('打开', 'copy primary', () => openSeriesFromLibrary(item.name), {
        title: '打开这个系列',
      })
    );
    actions.appendChild(
      makeButton('设置', 'copy', () => openSeriesSettings(item.name), {
        disabled: locked,
        title: locked ? '有任务时不能修改系列设置' : '编辑梗概、风格、时长和模型',
      })
    );
    actions.appendChild(
      makeButton('整季导出', 'copy', () => downloadSeriesExport(item.name), {
        disabled: !item.completeCount || Boolean(item.running),
        title: !item.completeCount ? '还没有完整剧集' : '导出全部剧集与提示词',
      })
    );
    actions.appendChild(
      makeButton('重命名', 'ghost', () => renameSeriesFromLibrary(item), {
        disabled: locked,
      })
    );
    actions.appendChild(
      makeButton('复制', 'ghost', () => duplicateSeriesFromLibrary(item), {
        disabled: locked,
      })
    );
    actions.appendChild(
      makeButton('删除', 'ghost danger', () => deleteSeriesFromLibrary(item), {
        disabled: locked,
      })
    );
    card.appendChild(actions);
    box.appendChild(card);
  }
}

async function openSeriesFromLibrary(project) {
  if (!project) return;
  if (state.editing && !confirm('放弃当前未保存的修改？')) return;
  if (state.editing) cancelEditingOutput();
  closeSeriesLibrary();
  invalidateChatRequest();
  state.selectedEp = '';
  state.lastStatus = '';
  state.lastStatusText = '';
  state.cancelRequested = false;
  premisePair = { ZH: '', EN: '' };
  $('#projectInput').value = project;
  try {
    await loadState(project, { resetPremise: true, clearStatus: true });
  } catch (error) {
    appendProgress('[错误] 打开系列失败：' + error.message);
  }
}

function promptSeriesName(message, initial) {
  const value = prompt(message, initial || '');
  if (value === null) return '';
  const name = value.trim();
  if (!name) {
    alert('系列名不能为空');
    return '';
  }
  if (/[\\/:*?"<>|]/.test(name)) {
    alert('系列名不能包含 \\ / : * ? " < > |');
    return '';
  }
  const exists = ((state.config && state.config.projects) || []).includes(name);
  if (exists) {
    alert('系列「' + name + '」已经存在');
    return '';
  }
  return name;
}

async function renameSeriesFromLibrary(item) {
  const to = promptSeriesName('给「' + item.name + '」输入新名字：', item.name + '-新');
  if (!to) return;
  try {
    const data = await api('/api/series/rename', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: item.name, to }),
    });
    appendProgress('[已重命名] ' + item.name + ' → ' + data.project);
    if (state.project === item.name) {
      state.project = data.project;
      $('#projectInput').value = data.project;
    }
    await loadSeriesLibrary();
    await refreshConfigSummary();
    if (state.project === data.project) {
      await loadState(data.project, { keepStatus: true });
    }
  } catch (error) {
    alert('重命名失败：' + error.message);
  }
}

async function duplicateSeriesFromLibrary(item) {
  const to = promptSeriesName('复制「' + item.name + '」为：', item.name + '-副本');
  if (!to) return;
  const includeEpisodes = confirm('是否连同已生成的剧集一起复制？\n确定：复制剧集和产物\n取消：只复制角色、设定与梗概');
  try {
    await api('/api/series/duplicate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: item.name, to, includeEpisodes }),
    });
    appendProgress('[已复制] ' + item.name + ' → ' + to);
    await loadSeriesLibrary();
    await refreshConfigSummary();
  } catch (error) {
    alert('复制失败：' + error.message);
  }
}

async function deleteSeriesFromLibrary(item) {
  if (!confirm('删除「' + item.name + '」？\n目录会移到 剧集\\.backup，可在文件系统里找回。')) return;
  const typed = prompt('请输入完整系列名确认删除：', '');
  if (typed === null) return;
  try {
    await api('/api/series/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: item.name, confirm: typed.trim() }),
    });
    appendProgress('[已删除] ' + item.name + '（已移入 .backup）');
    if (state.project === item.name) {
      resetToNewSeries();
      $('#projectInput').value = '';
      premisePair = { ZH: '', EN: '' };
      $('#premise').value = '';
    }
    await loadSeriesLibrary();
    await refreshConfigSummary();
  } catch (error) {
    alert('删除失败：' + error.message);
  }
}

async function downloadSeriesExport(project) {
  const button = state.project === project ? $('#exportSeries') : null;
  if (button) {
    button.disabled = true;
    button.textContent = '导出中…';
  }
  try {
    const data = await api('/api/export?project=' + encodeURIComponent(project));
    downloadTextFile(data.filename || project + '-整季.md', data.text || '');
    appendProgress('[已导出] ' + project + ' · ' + data.episodes + ' 集');
  } catch (error) {
    appendProgress('[错误] 整季导出失败：' + error.message);
    alert('整季导出失败：' + error.message);
  } finally {
    if (button) button.textContent = '整季导出';
    updateButtons();
  }
}

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fillStyleSelect(select, selected) {
  select.innerHTML = '';
  const values = Array.from(new Set([...(state.config.styles || []), selected].filter(Boolean)));
  for (const style of values) {
    const option = document.createElement('option');
    option.value = style;
    option.textContent = style;
    select.appendChild(option);
  }
  if (selected) select.value = selected;
}

async function openSeriesSettings(project) {
  const item = seriesConfig(project) || (await loadSeriesLibrary()).find((entry) => entry.name === project);
  if (!item) {
    alert('找不到这个系列');
    return;
  }
  const modal = $('#seriesSettingsModal');
  if (!modal) return;
  state.settingsProject = project;
  state.settingsOpener = document.activeElement;
  $('#seriesSettingsTitle').textContent = '系列设置 · ' + (item.title || item.name);
  $('#ssTitle').value = item.title || item.name;
  $('#ssPremise').value = item.premise || '';
  fillStyleSelect($('#ssStyle'), item.style || '');
  $('#ssEpSeconds').value = item.epSeconds || (state.config.defaults && state.config.defaults.epSeconds) || 36;
  $('#ssShotSeconds').value = item.shotSeconds || (state.config.defaults && state.config.defaults.shotSeconds) || 6;
  const profileSelect = $('#ssModelProfile');
  profileSelect.innerHTML = '';
  const follow = document.createElement('option');
  follow.value = '';
  follow.textContent = '跟随全局模型';
  profileSelect.appendChild(follow);
  for (const profile of state.config.modelProfiles || []) {
    const option = document.createElement('option');
    option.value = profile.key;
    option.textContent = profile.label || profile.key;
    profileSelect.appendChild(option);
  }
  profileSelect.value = item.modelProfile || '';
  const hint = $('#seriesSettingsHint');
  hint.textContent = item.modelProfile && !profileSelect.value
    ? '原模型配置已不存在，保存时将回退为跟随全局模型。'
    : '';
  hint.className = 'form-hint';
  modal.hidden = false;
  $('#ssTitle').focus();
}

function closeSeriesSettings() {
  const modal = $('#seriesSettingsModal');
  if (modal) modal.hidden = true;
  state.settingsProject = '';
  const opener = state.settingsOpener;
  state.settingsOpener = null;
  if (opener && document.contains(opener) && !opener.disabled) opener.focus();
}

async function saveSeriesSettings(event) {
  if (event) event.preventDefault();
  const project = state.settingsProject;
  if (!project) return;
  const title = $('#ssTitle').value.trim();
  const premise = $('#ssPremise').value.trim();
  if (!premise) {
    const hint = $('#seriesSettingsHint');
    hint.textContent = '故事梗概不能为空。';
    hint.className = 'form-hint error';
    $('#ssPremise').focus();
    return;
  }
  const epSeconds = Number($('#ssEpSeconds').value);
  const shotSeconds = Number($('#ssShotSeconds').value);
  const durations = validateDurationValues(epSeconds, shotSeconds);
  if (!durations) return;
  const button = $('#seriesSettingsSave');
  button.disabled = true;
  button.textContent = '保存中…';
  try {
    const data = await api('/api/series/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project,
        title,
        premise,
        style: $('#ssStyle').value,
        modelProfile: $('#ssModelProfile').value,
        epSeconds: durations.epSeconds,
        shotSeconds: durations.shotSeconds,
      }),
    });
    if (state.config) {
      const series = state.config.series || [];
      const index = series.findIndex((item) => item.name === project);
      if (index >= 0 && data.summary) series[index] = data.summary;
      else if (data.summary) series.push(data.summary);
      state.config.series = series;
    }
    if (state.project === project) {
      state.series = data.series;
      state.archive = data.archive;
      premisePair = { ZH: data.series.premise || '', EN: '' };
      $('#premise').value = premisePair[premiseLang] || premisePair.ZH;
      state.loadedPremise = $('#premise').value;
      restoreSeriesControls(data.series);
      renderEpisodes();
      renderOutput();
    }
    await refreshConfigSummary();
    closeSeriesSettings();
    if (!$('#seriesModal').hidden) await loadSeriesLibrary();
    appendProgress('[已保存设置] ' + project);
  } catch (error) {
    const hint = $('#seriesSettingsHint');
    hint.textContent = error.message;
    hint.className = 'form-hint error';
  } finally {
    button.disabled = false;
    button.textContent = '保存设置';
    updateButtons();
  }
}

function validateDurationValues(epSeconds, shotSeconds) {
  const epInput = $('#epSeconds');
  const shotInput = $('#shotSeconds');
  const epMin = Number(epInput.min) || 12;
  const epMax = Number(epInput.max) || 60;
  const shotMin = Number(shotInput.min) || 3;
  const shotMax = Number(shotInput.max) || 10;
  const hint = $('#seriesSettingsHint');
  if (!Number.isFinite(epSeconds) || !Number.isFinite(shotSeconds)) {
    hint.textContent = '请输入有效的每集时长和单镜时长。';
    hint.className = 'form-hint error';
    return null;
  }
  const ep = Math.max(epMin, Math.min(epMax, Math.round(epSeconds)));
  const shot = Math.max(shotMin, Math.min(shotMax, Math.round(shotSeconds)));
  const sceneCount = Math.max(2, Math.min(6, Math.round(ep / shot)));
  const actual = sceneCount * shot;
  const tolerance = Math.max(3, Math.round(ep * 0.15));
  if (Math.abs(actual - ep) > tolerance) {
    hint.textContent = '时长不匹配：按 2~6 场会得到 ' + actual + ' 秒。请调整每集或单镜时长。';
    hint.className = 'form-hint error';
    return null;
  }
  $('#ssEpSeconds').value = String(ep);
  $('#ssShotSeconds').value = String(shot);
  hint.textContent = '';
  hint.className = 'form-hint';
  return { epSeconds: ep, shotSeconds: shot };
}

// ---------- 角色导入 ----------
function setCharacterImportOpen(open) {
  const panel = $('#characterImportPanel');
  if (!panel) return;
  panel.hidden = !open;
  if (!open) {
    $('#characterImportList').innerHTML = '';
    setCharacterError('');
  }
}

async function openCharacterImport() {
  if (!state.project) {
    setCharacterError('请先选择或新建一个系列', 'error');
    return;
  }
  const select = $('#characterImportSeries');
  select.innerHTML = '';
  const sources = ((state.config && state.config.projects) || []).filter((name) => name !== state.project);
  if (!sources.length) {
    setCharacterError('没有其他系列可导入角色', 'error');
    setCharacterImportOpen(false);
    return;
  }
  for (const name of sources) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    select.appendChild(option);
  }
  setCharacterImportOpen(true);
  $('#characterImportList').innerHTML = '<div class="empty">读取来源系列角色中…</div>';
  await loadImportCharacters();
}

async function loadImportCharacters() {
  const source = $('#characterImportSeries').value;
  const list = $('#characterImportList');
  if (!source || !list) return;
  list.innerHTML = '<div class="empty">读取中…</div>';
  try {
    const data = await api('/api/state?project=' + encodeURIComponent(source));
    const characters = (data.series && Array.isArray(data.series.characters) && data.series.characters) || [];
    list.innerHTML = '';
    if (!characters.length) {
      list.innerHTML = '<div class="empty">这个系列还没有角色。</div>';
      return;
    }
    const currentNames = new Set(
      ((state.series && state.series.characters) || []).map((item) => String(item.name || '').trim())
    );
    for (const character of characters) {
      const label = document.createElement('label');
      label.className = 'character-import-item';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = character.id || character.name;
      checkbox.dataset.name = character.name || '';
      const duplicate = currentNames.has(String(character.name || '').trim());
      checkbox.disabled = duplicate;
      const text = document.createElement('span');
      text.textContent = character.name + (character.role ? ' · ' + character.role : '') + (duplicate ? '（已存在）' : '');
      label.appendChild(checkbox);
      label.appendChild(text);
      list.appendChild(label);
    }
  } catch (error) {
    list.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '读取失败：' + error.message;
    list.appendChild(empty);
  }
}

async function submitCharacterImport() {
  const sourceProject = $('#characterImportSeries').value;
  const ids = Array.from($('#characterImportList').querySelectorAll('input[type="checkbox"]:checked')).map(
    (input) => input.value
  );
  if (!sourceProject || !ids.length) {
    setCharacterError('请至少选择一个角色', 'error');
    return;
  }
  const button = $('#characterImportSubmit');
  button.disabled = true;
  button.textContent = '导入中…';
  try {
    const data = await api('/api/character/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: state.project, sourceProject, ids }),
    });
    state.series = data.series;
    state.archive = data.archive || state.archive;
    renderCharacterList();
    renderEpisodes();
    renderOutput();
    appendProgress('[已导入角色] ' + (data.added || []).join('、') + '（来自 ' + sourceProject + '）');
    setCharacterImportOpen(false);
    await refreshConfigSummary();
  } catch (error) {
    setCharacterError(error.message, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '导入选中角色';
  }
}

// ---------- 事件 ----------
function bindEvents() {
  $('#topbarModel').addEventListener('click', openModelModal);
  $('#modelClose').addEventListener('click', closeModelModal);
  $('#modelModal').addEventListener('click', (e) => {
    if (e.target === $('#modelModal')) closeModelModal();
  });
  $('#modelForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitModelForm();
  });
  $('#openSeriesLibrary').addEventListener('click', openSeriesLibrary);
  $('#seriesClose').addEventListener('click', closeSeriesLibrary);
  $('#seriesModal').addEventListener('click', (e) => {
    if (e.target === $('#seriesModal')) closeSeriesLibrary();
  });
  $('#seriesSearch').addEventListener('input', () => {
    renderSeriesLibrary((state.config && state.config.series) || []);
  });
  $('#seriesRefresh').addEventListener('click', () => {
    loadSeriesLibrary().catch((error) => appendProgress('[错误] 刷新系列库失败：' + error.message));
  });
  $('#seriesNew').addEventListener('click', () => {
    closeSeriesLibrary();
    resetToNewSeries();
    $('#projectInput').value = '';
    $('#premise').value = '';
    premisePair = { ZH: '', EN: '' };
    state.loadedPremise = '';
    updateButtons();
    $('#projectInput').focus();
  });
  $('#seriesSettingsClose').addEventListener('click', closeSeriesSettings);
  $('#seriesSettingsCancel').addEventListener('click', closeSeriesSettings);
  $('#seriesSettingsModal').addEventListener('click', (e) => {
    if (e.target === $('#seriesSettingsModal')) closeSeriesSettings();
  });
  $('#seriesSettingsForm').addEventListener('submit', saveSeriesSettings);
  $('#ssEpSeconds').addEventListener('change', () => {
    validateDurationValues(Number($('#ssEpSeconds').value), Number($('#ssShotSeconds').value));
  });
  $('#ssShotSeconds').addEventListener('change', () => {
    validateDurationValues(Number($('#ssEpSeconds').value), Number($('#ssShotSeconds').value));
  });
  $('#characterClose').addEventListener('click', closeCharacterModal);
  $('#characterModal').addEventListener('click', (e) => {
    if (e.target === $('#characterModal')) closeCharacterModal();
  });
  $('#characterForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitCharacterForm();
  });
  $('#cfCancel').addEventListener('click', resetCharacterForm);
  $('#characterImportToggle').addEventListener('click', () => {
    const panel = $('#characterImportPanel');
    if (panel && !panel.hidden) {
      setCharacterImportOpen(false);
    } else {
      openCharacterImport().catch((error) => setCharacterError(error.message, 'error'));
    }
  });
  $('#characterImportSeries').addEventListener('change', () => {
    loadImportCharacters().catch((error) => setCharacterError(error.message, 'error'));
  });
  $('#characterImportCancel').addEventListener('click', () => setCharacterImportOpen(false));
  $('#characterImportSubmit').addEventListener('click', submitCharacterImport);
  $('#mfFetchOllama').addEventListener('click', fetchOllamaModels);
  $('#mfCancel').addEventListener('click', () => {
    resetModelForm();
    setModelTest('');
  });
  $('#modelModal').addEventListener('keydown', trapModalFocus);
  $('#characterModal').addEventListener('keydown', trapModalFocus);
  $('#seriesModal').addEventListener('keydown', trapModalFocus);
  $('#seriesSettingsModal').addEventListener('keydown', trapModalFocus);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#seriesSettingsModal').hidden) closeSeriesSettings();
    else if (e.key === 'Escape' && !$('#seriesModal').hidden) closeSeriesLibrary();
    else if (e.key === 'Escape' && !$('#modelModal').hidden) closeModelModal();
    else if (e.key === 'Escape' && !$('#characterModal').hidden) closeCharacterModal();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.editing) {
      e.preventDefault();
      saveOutput();
    }
  });

  $('#projectInput').addEventListener('input', updateButtons);
  $('#projectInput').addEventListener('change', async (e) => {
    const project = e.target.value.trim();
    if (!project) {
      e.target.value = state.project || '';
      updateButtons();
      return;
    }
    if (state.editing) {
      if (!confirm('放弃当前未保存的修改？')) {
        e.target.value = state.project || '';
        updateButtons();
        return;
      }
      cancelEditingOutput();
    }
    const existing = Boolean(state.config && state.config.projects.includes(project));
    if (!existing) {
      resetToNewSeries();
      return;
    }
    if (project === state.project) {
      updateButtons();
      return;
    }
    invalidateChatRequest();
    state.lastStatus = '';
    state.lastStatusText = '';
    state.cancelRequested = false;
    state.selectedEp = '';
    premisePair = { ZH: '', EN: '' };
    updateButtons();
    try {
      await loadState(project, { resetPremise: true, clearStatus: true });
    } catch (err) {
      e.target.value = state.project || '';
      appendProgress('[错误] 加载系列失败：' + err.message);
    }
  });
  $('#genFirst').addEventListener('click', () => startGeneration('first'));
  $('#genNext').addEventListener('click', () => startGeneration('next'));
  $('#rerunEp').addEventListener('click', rerunCurrentEpisode);
  $('#cancelRun').addEventListener('click', cancelGeneration);
  $('#exportSeries').addEventListener('click', () => {
    if (state.project) downloadSeriesExport(state.project);
  });
  $('#aiPremise').addEventListener('click', aiPremise);
  $('#aiSeries').addEventListener('click', aiSeries);
  $('#newCharacter').addEventListener('click', () => openCharacterModal());
  $('#archiveBtn').addEventListener('click', activateArchive);
  $('#outputLang').addEventListener('click', toggleOutputLanguage);
  $('#premiseLang').addEventListener('click', () => {
    premiseLang = premiseLang === 'ZH' ? 'EN' : 'ZH';
    localStorage.setItem('premiseLang', premiseLang);
    renderPremiseLang();
  });
  $('#premise').addEventListener('input', () => {
    premisePair[premiseLang] = $('#premise').value;
    updateButtons();
  });
  for (const selector of ['#epSeconds', '#shotSeconds']) {
    $(selector).addEventListener('change', () => {
      if (state.status !== 'running' && !state.starting) normalizeDurations();
    });
  }
  for (const selector of ['#batchCount', '#batchRetry', '#batchContinue']) {
    $(selector).addEventListener('change', updateButtons);
  }
  $('#chatSend').addEventListener('click', sendChat);

  $('#chatText').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChat();
    }
  });

  $('#episodeList').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowDown' && e.key !== 'ArrowLeft' && e.key !== 'ArrowUp') {
      return;
    }
    const focus = document.activeElement;
    if (!focus || !focus.classList || !focus.classList.contains('ep-artifact')) return;
    e.preventDefault();
    const group = focus.closest('.episode-group');
    if (!group) return;
    const tabs = Array.from(group.querySelectorAll('.ep-artifact'));
    const index = tabs.indexOf(focus);
    if (index < 0) return;
    const direction = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
    const next = tabs[(index + direction + tabs.length) % tabs.length];
    if (!next) return;
    const nextEpisode = next.dataset.episode || state.selectedEp;
    const nextTab = next.dataset.tab || state.tab;
    selectEpisode(nextEpisode, nextTab);
    setTimeout(() => {
      const active = document.querySelector(
        '.episode-group[data-episode="' +
          CSS.escape(nextEpisode) +
          '"] .ep-artifact[data-tab="' +
          CSS.escape(nextTab) +
          '"]'
      );
      if (active) active.focus();
    }, 0);
  });

  $('#copyBtn').addEventListener('click', copyOutput);
  $('#downloadBtn').addEventListener('click', downloadOutput);
  $('#editBtn').addEventListener('click', beginEditOutput);
  $('#saveBtn').addEventListener('click', saveOutput);
  $('#cancelEditBtn').addEventListener('click', cancelEditingOutput);
  $('#outputEditor').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancelEditingOutput();
    }
  });
}

init();
