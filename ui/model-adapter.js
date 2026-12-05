// 模型适配层：本地 Ollama 与 OpenAI-compatible API，配置、清洗和重试集中在这里。
'use strict';

const fs = require('fs');
const path = require('path');
const { systemFor } = require('./role-system');
const { writeJsonAtomic, readTextSafe, ensureDir } = require('./config');

const CONFIG_PATH = process.env.SHORTDRAMA_MODEL_CONFIG
  ? path.resolve(process.env.SHORTDRAMA_MODEL_CONFIG)
  : path.join(__dirname, 'models-config.json');
const DEFAULT_OPTIONS = { num_ctx: 8192, temperature: 0.7, top_p: 0.9, top_k: 40, repeat_penalty: 1.1 };
const thinkingBudgets = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripThinking(text) {
  let out = String(text || '');
  out = out.replace(/<\s*(?:think|thinking)\s*>[\s\S]*?<\s*\/\s*(?:think|thinking)\s*>/gi, '');
  out = out.replace(/<\s*(?:think|thinking)\s*>[\s\S]*$/gi, '');
  return out.trim();
}

function defaultConfig() {
  return {
    active: 'local-qwen',
    models: [
      {
        id: 'local-qwen',
        name: 'Qwen3.5 4B（本地）',
        type: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        apiKey: '',
        models: { story: 'qwen3.5:4b', image: 'qwen3.5:4b', video: 'qwen3.5:4b' },
        options: { ...DEFAULT_OPTIONS },
        zhWeak: false,
        think: false,
      },
    ],
  };
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeModel(input) {
  const raw = input || {};
  const id = String(raw.id || '').trim();
  if (!id) throw new Error('模型 ID 不能为空');
  const type = raw.type === 'openai-compatible' ? 'openai-compatible' : 'ollama';
  const baseUrl = String(raw.baseUrl || (type === 'ollama' ? 'http://127.0.0.1:11434' : ''))
    .trim()
    .replace(/\/+$/, '');
  if (!baseUrl) throw new Error('模型地址不能为空');
  if (!isHttpUrl(baseUrl)) throw new Error('模型地址必须是 http:// 或 https://');
  const rawModels = raw.models && typeof raw.models === 'object' ? raw.models : {};
  const story = String(rawModels.story || '').trim();
  if (!story) throw new Error('剧本模型 ID 不能为空');
  const image = String(rawModels.image || story).trim();
  const video = String(rawModels.video || story).trim();
  const think = typeof raw.think === 'boolean' ? raw.think : null;
  return {
    id,
    name: String(raw.name || id).trim() || id,
    type,
    baseUrl,
    apiKey: String(raw.apiKey || '').trim(),
    models: { story, image, video },
    options: { ...DEFAULT_OPTIONS, ...(raw.options && typeof raw.options === 'object' ? raw.options : {}) },
    zhWeak: raw.zhWeak === true,
    think,
  };
}

function validateConfig(parsed) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.models) || !parsed.models.length) {
    throw new Error('模型配置为空或格式不正确');
  }
  const ids = new Set();
  const models = parsed.models.map((item) => {
    const normalized = normalizeModel(item);
    if (ids.has(normalized.id)) throw new Error('模型 ID 重复：' + normalized.id);
    ids.add(normalized.id);
    return normalized;
  });
  let active = String(parsed.active || '').trim();
  if (!ids.has(active)) active = models[0].id;
  return { active, models };
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return defaultConfig();
  const text = readTextSafe(CONFIG_PATH);
  if (!text.trim()) throw new Error('模型配置为空：' + CONFIG_PATH);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error('模型配置 JSON 解析失败：' + error.message + '（文件：' + CONFIG_PATH + '）');
  }
  return validateConfig(parsed);
}

function saveConfig(config) {
  const normalized = validateConfig(config);
  writeJsonAtomic(CONFIG_PATH, normalized);
  return normalized;
}

function getConfig() {
  const config = loadConfig();
  const model = config.models.find((item) => item.id === config.active) || config.models[0];
  return {
    active: config.active,
    models: config.models.map((item) => ({ ...item, apiKey: item.apiKey ? '••••••' : '' })),
    activeModel: model ? { ...model, apiKey: model.apiKey ? '••••••' : '' } : null,
  };
}

function activeConfig() {
  const config = loadConfig();
  const model = config.models.find((item) => item.id === config.active) || config.models[0];
  if (!model) throw new Error('没有配置任何模型');
  return model;
}

function getRawActiveConfig() {
  return JSON.parse(JSON.stringify(activeConfig()));
}

function getRawConfigById(id) {
  const wanted = String(id || '').trim();
  if (!wanted) return getRawActiveConfig();
  const config = loadConfig();
  const model = config.models.find((item) => item.id === wanted);
  if (!model) throw new Error('模型配置不存在：' + wanted);
  return JSON.parse(JSON.stringify(model));
}

function writeProfileSnapshot(filePath, profileId = '') {
  ensureDir(path.dirname(filePath));
  writeJsonAtomic(filePath, getRawConfigById(profileId));
  return filePath;
}

function profile() {
  return activeConfig();
}

function setActive(id) {
  const config = loadConfig();
  if (!config.models.some((item) => item.id === id)) throw new Error('模型配置不存在：' + id);
  config.active = id;
  saveConfig(config);
}

function addModel(modelConfig) {
  const config = loadConfig();
  const normalized = normalizeModel(modelConfig);
  if (config.models.some((item) => item.id === normalized.id)) throw new Error('模型 ID 已存在');
  config.models.push(normalized);
  saveConfig(config);
}

function updateModel(id, patch) {
  const config = loadConfig();
  const index = config.models.findIndex((item) => item.id === id);
  if (index < 0) throw new Error('模型配置不存在：' + id);
  const safePatch = { ...patch };
  if (safePatch.apiKey === '••••••') delete safePatch.apiKey;
  if (safePatch.apiKey === undefined) delete safePatch.apiKey;
  const merged = { ...config.models[index], ...safePatch, id };
  if (safePatch.options === undefined) merged.options = config.models[index].options;
  config.models[index] = normalizeModel(merged);
  saveConfig(config);
}

function deleteModel(id) {
  const config = loadConfig();
  if (config.models.length <= 1) throw new Error('至少保留一个模型配置');
  config.models = config.models.filter((item) => item.id !== id);
  if (config.active === id) config.active = config.models[0].id;
  saveConfig(config);
}

function getProfileName() {
  return activeConfig().id;
}

function getProfileLabel() {
  return activeConfig().name || getProfileName();
}

function listProfiles() {
  return loadConfig().models.map((item) => ({ key: item.id, label: item.name }));
}

function endpointFor(type, baseUrl) {
  if (type === 'ollama') return /\/api\/chat$/.test(baseUrl) ? baseUrl : baseUrl + '/api/chat';
  return /\/chat\/completions$/.test(baseUrl) ? baseUrl : baseUrl + '/chat/completions';
}

function errorBody(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s ? '：' + s.slice(0, 400) : '';
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

function isRetryableError(error) {
  if (!error) return false;
  if (error.retryable) return true;
  const name = String(error.name || '');
  const message = String(error.message || '');
  return (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket hang up|network/i.test(message)
  );
}

function modelForRole(current, role) {
  const key = role === 'assetlist' ? 'image' : role;
  return (current.models && current.models[key]) || (current.models && current.models.story) || '';
}

async function chat(role, prompt, numPredict, profileConfig, timeoutMs = 300000) {
  const current = profileConfig || activeConfig();
  const model = modelForRole(current, role);
  if (!model) throw new Error('没有可用的模型 ID');
  const system = systemFor(role);
  const messages = system
    ? [{ role: 'system', content: system }, { role: 'user', content: prompt }]
    : [{ role: 'user', content: prompt }];
  const options = { ...(current.options || {}), num_predict: numPredict || 800 };
  const type = current.type === 'openai-compatible' ? 'openai-compatible' : 'ollama';
  const baseUrl = String(current.baseUrl || (type === 'ollama' ? 'http://127.0.0.1:11434' : '')).replace(/\/+$/, '');
  if (!isHttpUrl(baseUrl)) throw new Error('模型地址不合法：' + baseUrl);
  const endpoint = endpointFor(type, baseUrl);
  const wanted = numPredict || 800;
  const known = thinkingBudgets.get(model) || 0;
  let budget = Math.max(wanted, known);
  let lastError = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      if (type === 'ollama') {
        const payload = {
          model,
          messages,
          stream: false,
          keep_alive: current.keepAlive || '30m',
          options: { ...(current.options || {}), num_predict: budget },
        };
        if (typeof current.think === 'boolean') payload.think = current.think;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          const error = new Error('Ollama 返回 HTTP ' + res.status + errorBody(body) + '（模型 ' + model + '）');
          error.retryable = isRetryableStatus(res.status);
          throw error;
        }
        const data = await res.json();
        const message = (data && data.message) || {};
        const text = stripThinking(message.content);
        const thinking = stripThinking(message.thinking || '');
        if (text) {
          if (data.done_reason === 'length' && text.length < 120 && attempt < 3) {
            budget = Math.min(Math.max(budget * 2, 800), 8192);
            continue;
          }
          if (budget > wanted) thinkingBudgets.set(model, budget);
          return text;
        }
        if ((thinking || message.content) && attempt < 3) {
          budget = Math.min(Math.max(budget * 3, 1200), 8192);
          continue;
        }
        if (attempt < 3) {
          await sleep(400 * attempt);
          continue;
        }
        throw new Error(
          '模型只输出思考内容或空内容（' + model + '），请换非思考模型，或在配置 options 里调大 num_predict'
        );
      }

      const headers = { 'content-type': 'application/json; charset=utf-8' };
      if (current.apiKey) headers.authorization = 'Bearer ' + current.apiKey;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          temperature: options.temperature ?? 0.7,
          top_p: options.top_p ?? 0.9,
          max_tokens: budget,
          stream: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const error = new Error('API 返回 HTTP ' + res.status + errorBody(body) + '（模型 ' + model + '）');
        error.retryable = isRetryableStatus(res.status);
        throw error;
      }
      const data = await res.json();
      const choice = data && data.choices && data.choices[0];
      const text = stripThinking(choice && choice.message && choice.message.content);
      if (text) {
        if (choice.finish_reason === 'length' && text.length < 120 && attempt < 3) {
          budget = Math.min(Math.max(budget * 2, 800), 8192);
          continue;
        }
        return text;
      }
      if (attempt < 3) {
        await sleep(400 * attempt);
        continue;
      }
      throw new Error('API 返回空内容（模型 ' + model + '）');
    } catch (error) {
      lastError = error;
      if (attempt < 3 && isRetryableError(error)) {
        await sleep(600 * attempt);
        continue;
      }
      throw error;
    }
  }
  throw lastError || new Error('模型调用失败');
}

async function testModel(id, role = 'assistant') {
  const config = loadConfig();
  const model = config.models.find((item) => item.id === id);
  if (!model) throw new Error('模型配置不存在：' + id);
  const reply = await chat(role, 'Reply with exactly: OK', 20, model, 120000);
  if (!reply.trim()) throw new Error('模型返回空内容');
  return { ok: true, reply };
}

const STYLE_NOTE_ZH = (style) => (style ? '\n风格：' + style + '。' : '');
const STYLE_NOTE_EN = (style) => (style ? ' Preferred style: ' + style + '.' : '');

const ZH_SEEDS = [
  '外卖员雨夜最后一单，发现收件人已死三天。',
  '急诊护士在病历上看到自己的死亡记录。',
  '出租车司机接到乘客，后视镜里却空无一人。',
  '拍卖师敲下最后一槌，买家发现自己卖掉了明天。',
  '外卖骑手送到顶层，门后传来三年前的求救声。',
];

const EN_SEEDS = [
  'A night-shift courier takes one final delivery on a rainy night, only to find the recipient has been dead for three days.',
  'An ER nurse opens a patient file and finds her own death recorded in it, dated tomorrow.',
  'A taxi driver picks up a passenger who is invisible in the rearview mirror.',
  'An auctioneer sells tomorrow at the final hammer, and the buyer immediately vanishes.',
];

function cleanZh(text) {
  return String(text || '')
    .replace(/^(梗概|故事梗概|题目|标题|翻译|润色|Logline|Premise)\s*[:：]\s*/i, '')
    .replace(/^["'「」]+|["'「」]+$/g, '')
    .split('\n')
    .map((line) => line.trim())
    .map((line) => {
      const parts = line.split(/\s+/).filter(Boolean);
      if (parts.length >= 2 && parts[0].length < parts[1].length) return parts.slice(1).join(' ');
      return line;
    })
    .filter((line) => line && !/^(##|#|\[|[A-Z][A-Z ]+:|\(END|故事名称|标题|题目|\d+\s*[.、：:])/.test(line))
    .join(' ')
    .trim();
}

function validZhPremise(text) {
  return (
    text &&
    text.length >= 30 &&
    text.length <= 120 &&
    !/[《》]/.test(text) &&
    !/(外送员|外食员|外食工作|餐菜|过去三天时间|离世三天以来|所带来的惊险|deadly|delivery address belongs|失奏)/i.test(text) &&
    !/(取代皇帝|末日城市|谋杀案.{0,3}案)/.test(text) &&
    !/^(好的|可以|当然|没问题|我来|以下是|这是一个)/.test(text) &&
    /[。！？]/.test(text) &&
    (text.match(/[。！？]/g) || []).length <= 4 &&
    /[\u4e00-\u9fa5]/.test(text)
  );
}

function cleanEn(text) {
  return String(text || '')
    .replace(/^(Translation|Premise|Logline)\s*:\s*/i, '')
    .replace(/^["']+|["']+$/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^(##|#|\[|\(END|TITLE:|\d+\.|Setup|Escalation|Twist|Resolution)\s*[:：]/i.test(line))
    .filter((line) => !/^[A-Z][A-Z_ ]+\s*[(:]/.test(line))
    .join(' ')
    .trim();
}

function validEnPremise(text) {
  return (
    text &&
    text.length >= 40 &&
    (text.match(/[A-Za-z]/g) || []).length >= text.replace(/\s/g, '').length * 0.6 &&
    !/[\[\]<>]|INT\.|EXT\.|\([a-z]+\)|[A-Z][A-Z_ ]+\s*[(:]/.test(text) &&
    (text.match(/[.!?]/g) || []).length <= 4
  );
}

function zhLooksGood(text, strict) {
  if (!text) return false;
  if (strict) return validZhPremise(text);
  return (
    text.length >= 20 &&
    /[\u4e00-\u9fa5]/.test(text) &&
    !/^(好的|可以|当然|没问题|我来|以下是|这是一个|抱歉)/.test(text)
  );
}

function enLooksGood(text, strict) {
  if (!text) return false;
  if (strict) return validEnPremise(text);
  return (
    text.length >= 30 &&
    (text.match(/[A-Za-z]/g) || []).length >= text.replace(/\s/g, '').length * 0.5 &&
    !/[\[\]<>]|INT\.|EXT\./.test(text)
  );
}

async function resolvePremise({ current = '', style = '' } = {}) {
  current = String(current || '').trim();
  style = String(style || '').trim();
  const strict = Boolean(profile().zhWeak);
  const warnings = [];

  const zhPrompt = current
    ? '请把下面的短剧灵感扩写一个吸引人的中文短剧梗概。要求：2-3句话，60-120字；保留原文的人物和冲突，补充关键细节和悬念；只输出中文，不要英文，不要标题，不要解释。' +
      STYLE_NOTE_ZH(style) + '\n\n灵感：' + current
    : '请创作一个吸引人的中文短剧梗概。要求：2-3句话，60-120字；包含主角、冲突和悬念；只输出中文，不要英文，不要标题，不要解释。' +
      STYLE_NOTE_ZH(style);

  let premiseZh = cleanZh(await chat('assistant', zhPrompt, 450));
  if (!zhLooksGood(premiseZh, strict)) premiseZh = cleanZh(await chat('assistant', zhPrompt, 450));
  if (!zhLooksGood(premiseZh, strict)) {
    premiseZh = current || ZH_SEEDS[Math.floor(Math.random() * ZH_SEEDS.length)];
    warnings.push(current ? '中文梗概扩写未通过校验，已保留你输入的原文。' : '中文梗概生成未通过校验，已使用示例梗概。');
  }

  const enPrompt =
    'Translate the following Chinese short-drama synopsis into vivid English narration of 2-3 sentences (40-120 words). Keep the same characters, facts and hook; never invent a different story. Output plain English prose only: no screenplay format, no character names in caps, no parentheses, no colon dialogue, no scene headings.\n\n' +
    premiseZh;
  let premiseEn = cleanEn(await chat('assistant', enPrompt, 450));
  if (!enLooksGood(premiseEn, strict)) premiseEn = cleanEn(await chat('assistant', enPrompt, 450));
  if (!enLooksGood(premiseEn, strict)) {
    premiseEn = strict ? EN_SEEDS[Math.floor(Math.random() * EN_SEEDS.length)] : premiseZh;
    warnings.push('英文翻译未通过校验，已回退到可用的中文/示例文本。');
  }

  return { zh: premiseZh, en: premiseEn, warnings };
}

async function resolveSeriesName({ premise = '', style = '', current = '' } = {}) {
  premise = String(premise || '').trim();
  style = String(style || '').trim();
  current = String(current || '').trim();
  const seeds = ['雨夜最后一单', '病历上的死亡', '后视镜的乘客', '明天的买主', '顶层求救声'];
  const clean = (raw) =>
    String(raw || '')
      .replace(/^(系列名|剧名|名称|名字|系列名称)\s*[:：]\s*/, '')
      .replace(/[《》「」"'\s]/g, '')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => /[\u4e00-\u9fa5]/.test(line)) || '';
  const valid = (text) => text.length >= 4 && text.length <= 8 && /^[\u4e00-\u9fa5]+$/.test(text);
  const prompt =
    '请给短剧起一个中文系列名。要求：4-8个字；必须从故事梗概里挑出关键名词，不能用梗概里没出现的题材词；像短剧剧名，有悬念感；纯中文，不要标点，不要书名号，不要解释，只输出名字。' +
    STYLE_NOTE_ZH(style) +
    (premise ? '\n故事梗概：' + premise : '') +
    (current ? '\n参考名字：' + current + '（必须保留原文里的关键名词，只做润色，不要改成别的词）' : '') +
    '\n\n系列名：';

  let result = clean(await chat('assistant', prompt, 120));
  if (!valid(result)) result = clean(await chat('assistant', prompt, 120));
  const warnings = [];
  if (!valid(result)) {
    const chars = (current || premise).replace(/[，。！？、,\s]/g, '');
    const fragment = chars.slice(0, 6);
    result = valid(fragment) ? fragment : seeds[Math.floor(Math.random() * seeds.length)];
    warnings.push('系列名生成未通过校验，已使用回退名称。');
  }
  return { name: result, warnings };
}

module.exports = {
  chat,
  resolvePremise,
  resolveSeriesName,
  getConfig,
  getRawActiveConfig,
  getRawConfigById,
  writeProfileSnapshot,
  setActive,
  addModel,
  updateModel,
  deleteModel,
  testModel,
  getProfileName,
  getProfileLabel,
  listProfiles,
  profile,
  activeConfig,
  validateConfig,
  loadConfig,
};
