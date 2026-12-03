// 本地短剧工作台前端逻辑（零依赖）
'use strict';

const $ = (sel) => document.querySelector(sel);

const state = {
  config: null,
  project: '',
  series: null,
  archive: '',
  episodes: [],
  incomplete: [],
  selectedEp: '',
  tab: 'script',
  chat: [],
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
};

const OUTPUT_FILES = {
  script: '剧本.md',
  image: '图片提示词.md',
  video: '视频提示词.md',
  validation: '校验报告.md',
  archive: '系列档案.md',
};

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

function modelSettingsLocked() {
  return modelBusy || state.status === 'running' || state.starting;
}

function updateModelSettingsLock() {
  const topbar = $('#topbarModel');
  if (!topbar) return;
  const locked = state.status === 'running' || state.starting;
  topbar.disabled = locked;
  if (locked) {
    topbar.title = '生成中，模型设置已锁定；完成或取消后可修改';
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
    setModelTest('生成中，模型设置已锁定；完成或取消后可修改。', 'error');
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
    ' · 剧本 ' + (models.story || '-') +
    ' / 图 ' + (models.image || '-') +
    ' / 视频 ' + (models.video || '-')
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
  $('#mfImage').value = '';
  $('#mfVideo').value = '';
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
    chip.title = '点击填入剧本模型 ID';
    chip.addEventListener('click', () => {
      $('#mfStory').value = name;
      $('#mfImage').value = '';
      $('#mfVideo').value = '';
      renderOllamaChips(models);
      setModelTest('已选 ' + name + '（图片/视频留空则复用它），填好名称后点「添加模型」', 'ok');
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
  $('#mfImage').value = models.image && models.image !== models.story ? models.image : '';
  $('#mfVideo').value = models.video && models.video !== models.story ? models.video : '';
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
  const image = $('#mfImage').value.trim() || story;
  const video = $('#mfVideo').value.trim() || story;
  const zhWeak = $('#mfZhWeak').value === 'true';
  const thinkValue = $('#mfThink').value;
  const think = thinkValue === 'off' ? false : thinkValue === 'on' ? true : null;
  if (!name) return setModelTest('请先填写名称', 'error');
  if (type === 'openai-compatible' && !baseUrl) return setModelTest('请填写 API 地址', 'error');
  if (!story) return setModelTest('请至少填写剧本模型 ID', 'error');

  modelBusy = true;
  renderModels();
  setModelTest(editingModelId ? '正在保存修改…' : '正在添加模型…');
  try {
    const fields = {
      name,
      type,
      baseUrl: baseUrl || (type === 'ollama' ? 'http://127.0.0.1:11434' : ''),
      models: { story, image, video },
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
    // 页面刷新时如果流水线还在跑，自动接上进度
    try {
      const prog = await api('/api/progress');
      if (prog.running) {
        state.status = 'running';
        state.pendingProject = prog.project || '';
        state.pollFailures = 0;
        setStatus('生成中…', 'running');
        updateButtons();
        startPolling();
      }
    } catch {
      /* 忽略 */
    }
  } catch (err) {
    appendProgress('[错误] 初始化失败：' + err.message + '\n请确认工作台服务已启动：双击 启动工作台.bat，然后访问 http://127.0.0.1:8787（不要直接双击 index.html）。');
    setStatus('连接失败', 'error');
  }
}

function fillSelects() {
  const seriesList = $('#seriesList');
  seriesList.innerHTML = '';
  for (const p of state.config.projects) {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = p;
    seriesList.appendChild(opt);
  }

  const styleSelect = $('#styleSelect');
  styleSelect.innerHTML = '';
  for (const s of state.config.styles) {
    const opt = document.createElement('option');
    opt.value = s;
    opt.textContent = s;
    styleSelect.appendChild(opt);
  }

  $('#epSeconds').value = state.config.defaults.epSeconds;
  $('#shotSeconds').value = state.config.defaults.shotSeconds;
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
  $('#projectInput').value = data.project;
  state.series = data.series;
  state.archive = data.archive || '';
  state.episodes = data.episodes || [];
  state.incomplete = data.incomplete || [];

  if (!opts.keepChat) {
    state.chat = [];
    renderChat();
  }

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
  return data;
}

function renderEpisodes() {
  const list = $('#episodeList');
  list.innerHTML = '';
  if (!state.episodes.length && !state.incomplete.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '还没有出集';
    list.appendChild(empty);
    return;
  }
  const titles = {};
  for (const e of (state.series && state.series.episodes) || []) {
    titles[e.id] = e.title || '';
  }
  for (const ep of state.episodes) {
    const btn = document.createElement('button');
    btn.className = 'ep-item' + (ep.id === state.selectedEp ? ' active' : '');
    btn.type = 'button';

    const idSpan = document.createElement('span');
    idSpan.className = 'ep-id';
    idSpan.textContent = ep.id;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'ep-title';
    titleSpan.textContent = titles[ep.id] || '';

    btn.appendChild(idSpan);
    btn.appendChild(titleSpan);
    btn.addEventListener('click', () => selectEpisode(ep.id));
    list.appendChild(btn);
  }
  for (const id of state.incomplete) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'ep-item incomplete' + (id === state.selectedEp ? ' active' : '');
    item.title = id + ' 尚未生成完整产物，可点「重跑本集」重试';

    const idSpan = document.createElement('span');
    idSpan.className = 'ep-id';
    idSpan.textContent = id;

    const stateSpan = document.createElement('span');
    stateSpan.className = 'ep-state';
    stateSpan.textContent = '未完成';

    item.appendChild(idSpan);
    item.appendChild(stateSpan);
    item.addEventListener('click', () => selectEpisode(id));
    list.appendChild(item);
  }
}

function selectEpisode(id) {
  if (state.editing) {
    if (!confirm('放弃当前未保存的修改？')) return;
    cancelEditingOutput();
  }
  state.selectedEp = id;
  renderEpisodes();
  renderOutput();
  updateButtons();
}

// ---------- 右栏产物 ----------
function currentOutputText() {
  if (state.tab === 'archive') return state.archive || '';
  const ep = state.episodes.find((e) => e.id === state.selectedEp);
  if (!ep) return '';
  if (state.tab === 'script') return ep.script || '';
  if (state.tab === 'image') return ep.image || '';
  if (state.tab === 'video') return ep.video || '';
  if (state.tab === 'validation') return ep.validation || '';
  return '';
}

function currentEpisode() {
  return state.episodes.find((e) => e.id === state.selectedEp) || null;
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
      currentOutputText()
  );
}

function updateOutputButtons() {
  const copyBtn = $('#copyBtn');
  const downloadBtn = $('#downloadBtn');
  const editBtn = $('#editBtn');
  const saveBtn = $('#saveBtn');
  const cancelEditBtn = $('#cancelEditBtn');
  if (!copyBtn || !downloadBtn || !editBtn || !saveBtn || !cancelEditBtn) return;

  const busy = state.status === 'running' || state.starting;
  const hasText = Boolean(currentOutputText());
  copyBtn.disabled = state.editing || !hasText;
  downloadBtn.disabled = state.editing || !hasText;
  editBtn.hidden = state.editing;
  editBtn.disabled = busy || !canEditCurrentOutput();
  saveBtn.hidden = !state.editing;
  saveBtn.disabled = busy;
  cancelEditBtn.hidden = !state.editing;
  cancelEditBtn.disabled = busy;
}

function renderOutput() {
  const pre = $('#output');
  if (state.editing) {
    updateOutputButtons();
    return;
  }
  const text = currentOutputText();
  pre.hidden = false;
  if (!text) {
    const incompleteSelected = state.incomplete.includes(state.selectedEp);
    pre.textContent = incompleteSelected
      ? '这一集尚未生成完整产物，可点左栏「重跑本集」重新生成。'
      : state.tab === 'archive'
      ? '还没有系列档案，先生成一集。'
      : state.tab === 'validation'
      ? '这一集没有校验报告。'
      : '还没有内容，先在左栏生成一集。';
    pre.classList.add('placeholder');
  } else {
    pre.textContent = text;
    pre.classList.remove('placeholder');
  }
  pre.setAttribute('aria-labelledby', 'tab-' + state.tab);
  updateOutputButtons();
}

function beginEditOutput() {
  if (state.editing || !canEditCurrentOutput()) return;
  const editor = $('#outputEditor');
  const pre = $('#output');
  state.editing = true;
  editor.value = currentOutputText();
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
  if (!state.editing || state.status === 'running' || state.starting || $('#saveBtn').disabled) return;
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

function downloadOutput() {
  const text = currentOutputText();
  const file = outputFileForTab(state.tab);
  if (!text || !file) return;
  const name =
    state.tab === 'archive'
      ? state.project + '-' + file
      : state.project + '-' + state.selectedEp + '-' + file;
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
  const running = state.status === 'running';
  const busy = running || state.starting;
  const generationBlocked = busy || state.editing;
  const typed = typedProject();
  const typedExisting = !!(typed && state.config && state.config.projects.includes(typed));
  const hasPremise = $('#premise').value.trim().length > 0;

  let fresh;
  if (typed && !typedExisting) {
    fresh = true; // 输入了新名字，视为新建系列
  } else {
    // 只看有没有出过集：上次生成失败留下的空系列仍然可以出第 1 集
    fresh = state.episodes.length === 0 && state.incomplete.length === 0;
  }

  $('#genFirst').disabled = generationBlocked || !fresh || !hasPremise;
  $('#genNext').disabled =
    generationBlocked || !(state.episodes.length > 0 || state.incomplete.length > 0) || (!hasPremise && !typedExisting);

  for (const selector of [
    '#projectInput',
    '#premise',
    '#styleSelect',
    '#epSeconds',
    '#shotSeconds',
    '#aiPremise',
    '#aiSeries',
    '#premiseLang',
  ]) {
    $(selector).disabled = busy;
  }

  $('#chatSend').disabled = busy || chatSending;
  $('#cancelRun').disabled = !running || state.cancelRequested;
  $('#cancelRun').textContent = state.cancelRequested ? '取消中…' : '取消生成';
  $('#rerunEp').disabled =
    busy || !state.project || !state.selectedEp || state.editing || Boolean(typed && typed !== state.project);
  $('#rerunEp').textContent = state.selectedEp ? '重跑 ' + state.selectedEp : '重跑本集';

  if (running) setStatus(state.cancelRequested ? '正在取消…' : '生成中…', 'running');
  else if (state.starting) setStatus('准备生成…', 'running');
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
  if (state.status === 'running' || state.starting) return;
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

    // 按“有没有出过集”判断，而不是按目录存不存在：生成失败留下的空系列还能接着出第 1 集
    const hasOutput =
      state.project === project && (state.episodes.length > 0 || state.incomplete.length > 0);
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

    state.starting = false;
    state.pendingProject = project;
    state.status = 'running';
    state.cancelRequested = false;
    state.pollFailures = 0;
    setStatus('生成中…', 'running');
    updateButtons();
    const label = startEp ? '提交重跑任务：' + project + ' / ' + startEp : '提交生成任务：' + project;
    $('#progressLog').textContent = label + '\n等待流水线输出…';

    try {
      await api('/api/episode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project,
          premise,
          style: $('#styleSelect').value,
          epSeconds: durations.epSeconds,
          shotSeconds: durations.shotSeconds,
          ...(startEp ? { startEp } : {}),
        }),
      });
      startPolling();
    } catch (err) {
      if (err.status === 409) {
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
    if (state.project) $('#projectInput').value = state.project;
    appendProgress('[错误] ' + err.message);
  } finally {
    state.starting = false;
    updateButtons();
  }
}

async function rerunCurrentEpisode() {
  if (state.status === 'running' || state.starting || state.editing) return;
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
  if (state.status !== 'running' || state.cancelRequested) return;
  state.cancelRequested = true;
  updateButtons();
  appendProgress('[提示] 已请求取消生成…');
  try {
    await api('/api/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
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

async function pollProgress(seq = state.pollSeq) {
  if (seq !== state.pollSeq) return;
  try {
    const data = await api('/api/progress');
    if (seq !== state.pollSeq) return;
    state.pollFailures = 0;
    renderProgressLines(data.lines || []);
    if (!data.running && state.status === 'running') {
      stopPolling();
      state.status = 'idle';
      state.cancelRequested = false;
      const canceled = Boolean(data.canceled);
      const failed = data.resultOk === false;
      if (canceled) {
        state.lastStatus = 'canceled';
        state.lastStatusText = data.message ? '已取消：' + data.message : '已取消';
        setStatus(state.lastStatusText, 'canceled');
        appendProgress('[已取消] ' + (data.message || '生成任务已停止'));
      } else if (failed) {
        state.lastStatus = 'error';
        state.lastStatusText = '生成失败' + (data.message ? '：' + data.message : '');
        setStatus(state.lastStatusText, 'error');
        appendProgress('[错误] ' + (data.message || '流水线没有生成完整结果'));
      } else {
        state.lastStatus = 'done';
        state.lastStatusText = data.ep ? '完成 ' + data.ep : '完成';
        setStatus(state.lastStatusText, 'done');
      }
      updateButtons();

      const project = data.project || state.pendingProject || state.project;
      state.pendingProject = '';
      if (project) {
        if (state.config && !state.config.projects.includes(project)) {
          state.config.projects.push(project);
          const opt = document.createElement('option');
          opt.value = project;
          opt.textContent = project;
          $('#seriesList').appendChild(opt);
        }
        $('#projectInput').value = project;
        try {
          await loadState(project, { selectEp: data.ep, keepChat: true, keepStatus: true });
        } catch (err) {
          appendProgress('[错误] 刷新系列状态失败：' + err.message);
        }
      }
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
  if (!text || chatSending || state.status === 'running' || state.starting) return;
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
    }
  }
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
  const text = currentOutputText();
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

function activateTab(button, focus) {
  if (!button || !button.dataset.tab) return;
  if (state.editing) {
    if (!confirm('放弃当前未保存的修改？')) return;
    cancelEditingOutput();
  }
  state.tab = button.dataset.tab;
  document.querySelectorAll('.tab').forEach((tab) => {
    const active = tab === button;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.tabIndex = active ? 0 : -1;
  });
  if (focus) button.focus();
  renderOutput();
}

function trapModalFocus(event) {
  if (event.key !== 'Tab') return;
  const modal = $('.modal');
  if (!modal || $('#modelModal').hidden) return;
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
  $('#mfFetchOllama').addEventListener('click', fetchOllamaModels);
  $('#mfCancel').addEventListener('click', () => {
    resetModelForm();
    setModelTest('');
  });
  $('#modelModal').addEventListener('keydown', trapModalFocus);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modelModal').hidden) closeModelModal();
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
  $('#aiPremise').addEventListener('click', aiPremise);
  $('#aiSeries').addEventListener('click', aiSeries);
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
  $('#chatSend').addEventListener('click', sendChat);

  $('#chatText').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChat();
    }
  });

  $('#tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    activateTab(btn, false);
  });
  $('#tabs').addEventListener('keydown', (e) => {
    const tabs = Array.from(document.querySelectorAll('.tab'));
    const current = tabs.indexOf(document.activeElement);
    if (current < 0) return;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = tabs[(current + 1) % tabs.length];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      next = tabs[(current - 1 + tabs.length) % tabs.length];
    } else if (e.key === 'Home') next = tabs[0];
    else if (e.key === 'End') next = tabs[tabs.length - 1];
    if (!next) return;
    e.preventDefault();
    activateTab(next, true);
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
