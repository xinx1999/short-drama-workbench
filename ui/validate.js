'use strict';

const fs = require('fs');
const path = require('path');

const USAGE = '用法: node ui\\validate.js <seriesDir> <epDir> <epSeconds> <shotSeconds> <sceneCount>';
const REQUIRED_FILES = ['剧本.md', '图片提示词.md', '视频提示词.md'];
const SCENE_HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]+(EP\d{2,4}-SC\d{2,4})(?=[ \t·:：|—–\-]|$)(.*)$/i;
const ASSET_TOKEN_RE = /\bIMG-[A-Za-z0-9_-]*/gi;
const ASSET_VALID_RE = /^IMG-(?:CHAR|LOC|PROP)-[A-Z0-9-]+$/;
const FORBIDDEN_ASSET_TOKENS = new Set([
  'UPPERCASE',
  'SHORTNAME',
  'PLACEHOLDER',
  'NAME',
  'ID',
  'TEMPLATE',
  'EXAMPLE',
  'CHARACTER',
  'LOCATION',
  'ASSET',
  'YOUR',
  'CONCRETE',
  'TODO',
  'TBD',
  'CHAR',
  'LOC',
  'PROP',
]);
const GENERIC_PLACEHOLDER_RE =
  /\b(?:PLACEHOLDER|SHORTNAME|UPPERCASE_ID|CONCRETE_NAME|YOUR_NAME|YOUR_ID|TODO|TBD|LOREM\s+IPSUM)\b/gi;
const BARE_ANGLE_RE = /<[^<>\r\n]*>/g;
const D_TAG_RE = /<\s*d\s*>[\s\S]*?<\s*\/\s*d\s*>/gi;
const FIELD_RE = {
  integrated:
    /^\s*(?:[-*+]\s*)?(?:\*\*|__)?\s*integrated[\s_-]*multimodal[\s_-]*description\s*(?:\*\*|__)?\s*[:：]\s*(.*)$/i,
  soundscape:
    /^\s*(?:[-*+]\s*)?(?:\*\*|__)?\s*overall[\s_-]*soundscape\s*(?:\*\*|__)?\s*[:：]\s*(.*)$/i,
};
const SHOT_ID_FIELD_RE =
  /^\s*(?:[-*+]\s*)?(?:\*\*)?\s*shot[\s_-]*id\s*(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const SHOT_LABEL_RE = /\[\s*shot\s+(\d+)\s*\]/gi;
const HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)\s*$/;
const META_SPEAKERS = new Set([
  'TITLE',
  'HOOK',
  'STATE',
  'CAST',
  'LOCATION',
  'LOCATIONS',
  'TIME',
  'PROP',
  'PROPS',
  'SCENE',
  'SHOT',
  'INT',
  'EXT',
  'NOTE',
  'SUMMARY',
  'ACTION',
  'TRANSITION',
]);

function formatNumber(value) {
  if (!Number.isFinite(value)) return String(value);
  return String(Number(value.toFixed(3)));
}

function issue(check, file, line, message) {
  return {
    check,
    file: String(file || ''),
    line: Number(line) || 0,
    message: String(message || ''),
  };
}

function addIssue(list, item) {
  const key = item.check + '|' + item.file + '|' + item.line + '|' + item.message;
  if (list.some((existing) => existing.check + '|' + existing.file + '|' + existing.line + '|' + existing.message === key)) {
    return;
  }
  list.push(item);
}

function addError(errors, check, file, line, message) {
  addIssue(errors, issue(check, file, line, message));
}

function addWarning(warnings, check, file, line, message) {
  addIssue(warnings, issue(check, file, line, message));
}

function issueLine(item) {
  if (item.file && item.line) return '[' + item.file + ':' + item.line + '] ' + item.message;
  if (item.file) return '[' + item.file + '] ' + item.message;
  return item.message;
}

function safeCell(value) {
  return String(value == null ? '' : value)
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .slice(0, 160);
}

function readRequiredFile(name, epDir, errors, warnings) {
  const filePath = path.join(epDir, name);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    addError(errors, 'files', name, 0, '文件不存在：' + filePath);
    return { name, path: filePath, exists: false, text: '', lineCount: 0, bytes: 0, bom: false };
  }
  if (!stat.isFile()) {
    addError(errors, 'files', name, 0, '路径不是普通文件：' + filePath);
    return { name, path: filePath, exists: false, text: '', lineCount: 0, bytes: 0, bom: false };
  }
  try {
    const buffer = fs.readFileSync(filePath);
    let text = buffer.toString('utf8');
    let bom = false;
    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1);
      bom = true;
      addWarning(warnings, 'encoding', name, 1, '文件含 UTF-8 BOM，已忽略 BOM 继续校验。');
    }
    if (text.includes('\uFFFD')) {
      addWarning(warnings, 'encoding', name, 0, '文件包含替换字符 U+FFFD，可能不是有效 UTF-8。');
    }
    const normalized = text.replace(/\r\n?/g, '\n');
    return {
      name,
      path: filePath,
      exists: true,
      text: normalized,
      lineCount: normalized.split('\n').length,
      bytes: buffer.length,
      bom,
    };
  } catch (error) {
    addError(errors, 'files', name, 0, '无法读取文件：' + error.message);
    return { name, path: filePath, exists: false, text: '', lineCount: 0, bytes: 0, bom: false };
  }
}

function hasUpperToken(text, token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[^A-Za-z0-9_])' + escaped + '(?=$|[^A-Za-z0-9_])').test(String(text || ''));
}

function checkHeadingPlaceholders(rest, sceneId, line, errors) {
  let text = String(rest || '').trim().replace(/^[\s·:：|—–\-]+/, '');
  if (!text) return;
  const prefixRe =
    /^(?:INT\.?\s*[\/\-]\s*EXT\.?|INT\.?|EXT\.?|I\s*\/\s*E\.?)(?=$|[\s·:：|—–\-,.])/i;
  let content = text;
  const prefix = text.match(prefixRe);
  if (prefix) {
    content = text.slice(prefix[0].length).replace(/^[\s·:：|—–\-]+/, '');
  }
  if (hasUpperToken(content, 'LOCATION') || hasUpperToken(content, 'TIME')) {
    addError(errors, 'placeholders', '剧本.md', line, '场 ' + sceneId + ' 标题仍含 LOCATION/TIME 占位词：' + text);
  }
  if (hasUpperToken(content, 'INT') || hasUpperToken(content, 'EXT')) {
    addError(errors, 'placeholders', '剧本.md', line, '场 ' + sceneId + ' 标题在 INT/EXT 前缀之外仍含 INT/EXT 占位词：' + text);
  }
  const segments = content.split(/\s*[·|—–]\s*|\s+-\s+/).map((part) => part.trim()).filter(Boolean);
  for (const segment of segments) {
    const plain = segment.replace(/[*_`]/g, '').trim();
    if (/^(LOCATION|TIME)$/i.test(plain)) {
      addError(errors, 'placeholders', '剧本.md', line, '场 ' + sceneId + ' 标题含占位段：' + plain);
    }
    if (/^(INT|EXT)$/i.test(plain)) {
      addError(errors, 'placeholders', '剧本.md', line, '场 ' + sceneId + ' 标题在非前缀位置含占位段：' + plain);
    }
  }
}

function isDialogueSpeaker(raw) {
  const speaker = String(raw || '').trim();
  if (!speaker || speaker.length > 40) return false;
  if (META_SPEAKERS.has(speaker.toUpperCase())) return false;
  if (/^[A-Z][A-Z0-9 .'’_-]*$/.test(speaker)) return true;
  if (/^[A-Z][A-Za-z.'’_-]*(?:\s+[A-Z][A-Za-z.'’_-]*){0,3}$/.test(speaker)) return true;
  if (/^[\u3400-\u9fff]{1,12}$/.test(speaker)) return true;
  return false;
}

function parseDialogueLine(line) {
  const raw = String(line || '').trim();
  if (!raw || raw.startsWith('[') || HEADING_RE.test(raw)) return null;
  let text = raw.replace(/^>\s*/, '').replace(/^[-*+]\s+/, '');
  text = text.replace(/^\*\*|\*\*$/g, '').replace(/^__|__$/g, '');
  const asciiColon = text.indexOf(':');
  const cjkColon = text.indexOf('：');
  let colon = -1;
  if (asciiColon >= 0 && cjkColon >= 0) colon = Math.min(asciiColon, cjkColon);
  else colon = Math.max(asciiColon, cjkColon);
  if (colon < 1) return null;
  let head = text.slice(0, colon).trim();
  let value = text.slice(colon + 1).trim();
  if (!head || !value) return null;
  head = head.replace(/^\*\*|\*\*$/g, '').replace(/^__|__$/g, '').trim();
  head = head.replace(/\s*[（(][^（）()]*[）)]\s*$/, '').trim();
  if (!isDialogueSpeaker(head)) return null;
  value = value.replace(/^[（(][^（）()]*[）)]\s*/, '').trim();
  value = value.replace(/^\[[^\]]*\]\s*/, '').trim();
  if (!value) return null;
  return { speaker: head, value };
}

function countWords(text) {
  const normalized = String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[`*_~]/g, ' ');
  const ascii = normalized.match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g) || [];
  const cjk = normalized.match(/[\u3400-\u9fff]/g) || [];
  return ascii.length + cjk.length;
}

function splitSentences(text) {
  const value = String(text || '').trim();
  if (!value) return [];
  return value
    .replace(/([.!?。！？]+)(["'”’」』】）)]*)(?=\s|$)/g, '$1$2\n')
    .split(/\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseScenes(script, sceneCount, errors, warnings) {
  const lines = String(script || '').split('\n');
  const scenes = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(SCENE_HEADING_RE);
    if (!match) continue;
    const hash = match[1];
    const rawId = match[2];
    const id = rawId.toUpperCase();
    if (hash !== '##') {
      addError(errors, 'script', '剧本.md', index + 1, '场标题必须使用二级标题 ##，实际为 ' + hash);
    }
    if (rawId !== id) {
      addWarning(warnings, 'script', '剧本.md', index + 1, '场标题 ID 建议使用大写：' + rawId);
    }
    scenes.push({
      id,
      rawId,
      line: index + 1,
      start: index,
      rest: match[3] || '',
      heading: lines[index],
      body: [],
      bodyText: '',
      dialogueWords: 0,
      maxSentence: 0,
      dialogueLines: 0,
    });
  }

  if (!scenes.length) {
    addError(errors, 'script', '剧本.md', 0, '未找到 ## EPxxx-SCxxx 场标题。');
    return scenes;
  }

  for (let index = 0; index < scenes.length; index += 1) {
    const scene = scenes[index];
    const nextLine = index + 1 < scenes.length ? scenes[index + 1].start : lines.length;
    const bodyLines = [];
    for (let lineIndex = scene.start + 1; lineIndex < nextLine; lineIndex += 1) {
      bodyLines.push({ text: lines[lineIndex], line: lineIndex + 1 });
    }
    scene.body = bodyLines;
    scene.bodyText = bodyLines.map((item) => item.text).join('\n');
    if (!scene.bodyText.replace(/\s+/g, '')) {
      addError(errors, 'script', '剧本.md', scene.line, '场 ' + scene.id + ' 内容为空。');
    }
    checkHeadingPlaceholders(scene.rest, scene.id, scene.line, errors);
  }

  const byId = new Map();
  for (const scene of scenes) {
    if (!byId.has(scene.id)) byId.set(scene.id, []);
    byId.get(scene.id).push(scene);
  }
  for (const [id, group] of byId) {
    if (group.length > 1) {
      addError(
        errors,
        'script',
        '剧本.md',
        group[0].line,
        '场标题重复：' + id + '（出现于第 ' + group.map((item) => item.line).join('、') + ' 行）'
      );
    }
  }
  const uniqueCount = byId.size;
  if (uniqueCount < 2 || uniqueCount > 6) {
    addError(errors, 'script', '剧本.md', 0, '唯一场标题数量必须在 2-6 之间，实际为 ' + uniqueCount + '。');
  }
  if (uniqueCount !== sceneCount) {
    addError(
      errors,
      'script',
      '剧本.md',
      0,
      '唯一场标题数量 ' + uniqueCount + ' 与 sceneCount=' + sceneCount + ' 不一致。'
    );
  }
  return scenes;
}

function scanScriptPlaceholders(script, scenes, errors) {
  const lines = String(script || '').split('\n');
  const sceneLines = new Set(scenes.map((scene) => scene.line));
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    if (sceneLines.has(lineNumber)) continue;
    const line = lines[index];
    if (!line.trim()) continue;
    if (parseDialogueLine(line)) continue;
    if (hasUpperToken(line, 'LOCATION') || hasUpperToken(line, 'TIME')) {
      addError(errors, 'placeholders', '剧本.md', lineNumber, '剧本正文含 LOCATION/TIME 占位词：' + line.trim());
    }
    if (hasUpperToken(line, 'INT') || hasUpperToken(line, 'EXT')) {
      addError(errors, 'placeholders', '剧本.md', lineNumber, '剧本正文含 INT/EXT 占位词：' + line.trim());
    }
  }
}

function collectDialogue(scenes, shotSeconds, sceneCount, errors) {
  const budgetPerShot = shotSeconds * 2.2;
  const totalBudget = sceneCount * budgetPerShot;
  let totalWords = 0;
  let maxSentence = 0;
  for (const scene of scenes) {
    let words = 0;
    let sceneMax = 0;
    let dialogueLines = 0;
    for (const bodyLine of scene.body) {
      const dialogue = parseDialogueLine(bodyLine.text);
      if (!dialogue) continue;
      const lineWords = countWords(dialogue.value);
      if (!lineWords) continue;
      dialogueLines += 1;
      words += lineWords;
      for (const sentence of splitSentences(dialogue.value)) {
        const sentenceWords = countWords(sentence);
        if (sentenceWords > sceneMax) sceneMax = sentenceWords;
        if (sentenceWords > 35) {
          addError(
            errors,
            'dialogue',
            '剧本.md',
            bodyLine.line,
            '场 ' + scene.id + ' 单句 ' + sentenceWords + ' 词，超过 35 词上限：' + sentence
          );
        }
      }
    }
    scene.dialogueWords = words;
    scene.maxSentence = sceneMax;
    scene.dialogueLines = dialogueLines;
    totalWords += words;
    if (sceneMax > maxSentence) maxSentence = sceneMax;
    if (words > budgetPerShot + 1e-9) {
      addError(
        errors,
        'dialogue',
        '剧本.md',
        scene.line,
        '场 ' + scene.id + ' 对白 ' + words + ' 词，超过单镜预算 ' + formatNumber(budgetPerShot) + ' 词。'
      );
    }
  }
  if (totalWords > totalBudget + 1e-9) {
    addError(
      errors,
      'dialogue',
      '剧本.md',
      0,
      '全片对白 ' + totalWords + ' 词，超过总预算 ' + formatNumber(totalBudget) + ' 词。'
    );
  }
  return {
    budgetPerShot,
    totalBudget,
    totalWords,
    maxSentence,
  };
}

function isAssetDefinitionLine(line, rawId, headingMatch, inAssetSection) {
  const clean = String(line || '').replace(/\*\*|__|`/g, '').trim();
  const upper = clean.toUpperCase();
  const id = rawId.toUpperCase();
  const index = upper.indexOf(id);
  if (index < 0) return false;
  if (headingMatch) return true;
  const body = clean.replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '').trim();
  const bodyUpper = body.toUpperCase();
  const bodyIndex = bodyUpper.indexOf(id);
  if (bodyIndex === 0) {
    const tail = body.slice(rawId.length).trim();
    if (!tail) return true;
    if (/^[:：|=\-–—·（(]/.test(tail)) return true;
  }
  return inAssetSection;
}

function scanAssets(files, errors, warnings) {
  const occurrences = [];
  for (const file of files) {
    if (!file.exists || !file.text) continue;
    const lines = file.text.split('\n');
    let assetSectionLevel = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const heading = line.match(HEADING_RE);
      let headingMatch = null;
      if (heading) {
        const level = heading[1].length;
        const headingText = heading[2];
        headingMatch = heading;
        if (/资产|ASSET/i.test(headingText)) {
          assetSectionLevel = level;
        } else if (/关键帧|KEYFRAME|分镜|STORYBOARD|SCENE/i.test(headingText)) {
          assetSectionLevel = 0;
        } else if (assetSectionLevel && level <= assetSectionLevel) {
          assetSectionLevel = 0;
        }
      }
      const inAssetSection = assetSectionLevel > 0;
      ASSET_TOKEN_RE.lastIndex = 0;
      let match;
      while ((match = ASSET_TOKEN_RE.exec(line))) {
        const raw = match[0];
        const id = raw.toUpperCase();
        const definition = isAssetDefinitionLine(line, raw, headingMatch, inAssetSection);
        occurrences.push({
          file: file.name,
          line: index + 1,
          raw,
          id,
          definition,
        });
        if (raw !== id) {
          addError(errors, 'assets', file.name, index + 1, '资产 ID 必须使用大写：' + raw);
        }
        if (!ASSET_VALID_RE.test(id)) {
          addError(
            errors,
            'assets',
            file.name,
            index + 1,
            '资产 ID 格式不合法：' + raw + '（应为 IMG-(CHAR|LOC|PROP)-[A-Z0-9-]+）'
          );
        }
        const parts = id.split(/[-_]+/).slice(2);
        const forbidden = parts.filter((part) => FORBIDDEN_ASSET_TOKENS.has(part));
        if (forbidden.length) {
          addError(
            errors,
            'assets',
            file.name,
            index + 1,
            '资产 ID 含模板词 ' + Array.from(new Set(forbidden)).join('/') + '：' + raw
          );
        }
      }
    }
  }

  const byId = new Map();
  for (const occurrence of occurrences) {
    if (!byId.has(occurrence.id)) byId.set(occurrence.id, []);
    byId.get(occurrence.id).push(occurrence);
  }
  for (const [id, group] of byId) {
    const definitions = group.filter((item) => item.definition);
    if (definitions.length > 1) {
      addError(
        errors,
        'assets',
        definitions[0].file,
        definitions[0].line,
        '资产 ID 重复定义：' + id + '（第 ' +
          definitions.map((item) => item.file + ':' + item.line).join('、') +
          ' 行）'
      );
    } else if (!definitions.length && group.length > 1) {
      addWarning(
        warnings,
        'assets',
        group[0].file,
        group[0].line,
        '资产 ID 多次出现但未识别到明确资产定义：' + id
      );
    }
  }

  return Array.from(byId.entries())
    .map(([id, group]) => ({
      id,
      occurrences: group.length,
      definitions: group.filter((item) => item.definition).length,
      files: Array.from(new Set(group.map((item) => item.file))),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function scanBarePlaceholders(file, errors, warnings) {
  if (!file.exists || !file.text) return;
  const opens = file.text.match(/<\s*d\s*>/gi) || [];
  const closes = file.text.match(/<\s*\/\s*d\s*>/gi) || [];
  if (opens.length !== closes.length) {
    addError(errors, 'placeholders', file.name, 0, '<d> 标签数量不匹配：开始 ' + opens.length + ' 个，结束 ' + closes.length + ' 个。');
  }
  if (/<\s*d\s*>\s*<\s*\/\s*d\s*>/i.test(file.text)) {
    addWarning(warnings, 'placeholders', file.name, 0, '存在空的 <d></d> 标签。');
  }
  const stripped = file.text.replace(D_TAG_RE, (match) => match.replace(/[^\n]/g, ' '));
  const lines = stripped.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    BARE_ANGLE_RE.lastIndex = 0;
    let match;
    while ((match = BARE_ANGLE_RE.exec(lines[index]))) {
      const token = match[0].slice(0, 80);
      addError(
        errors,
        'placeholders',
        file.name,
        index + 1,
        '发现裸占位符 ' + token + '；仅允许成对的 <d>...</d>。'
      );
    }
  }
}

function scanGenericPlaceholders(file, errors) {
  if (!file.exists || !file.text) return;
  const lines = file.text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    GENERIC_PLACEHOLDER_RE.lastIndex = 0;
    let match;
    while ((match = GENERIC_PLACEHOLDER_RE.exec(lines[index]))) {
      addError(
        errors,
        'placeholders',
        file.name,
        index + 1,
        '发现模板占位词：' + match[0]
      );
    }
  }
}

function headingInfo(line) {
  const match = String(line || '').match(HEADING_RE);
  if (!match) return null;
  return { level: match[1].length, text: match[2].trim() };
}

function extractSceneIdFromHeading(text) {
  const match = String(text || '').match(
    /^\s*(?:[-*+]\s*)?(?:第?\s*\d+[.、)]\s*)?(?:场景|SCENE)?\s*[:：]?\s*(EP\d{2,4}-SC\d{2,4})\b/i
  );
  return match ? match[1].toUpperCase() : '';
}

function isShotHeading(text) {
  return (
    /(?:MOTION|SHOT)\s*[-_ ]?\s*(?:(?:EP\d{2,4}-SC\d{2,4})[-_ ]*)?\d+/i.test(text) ||
    /(?:MOTION|SHOT)\s*[-_ ]?EP\d{2,4}-SC\d{2,4}/i.test(text) ||
    /(?:镜头|分镜)\s*\d+/.test(text)
  );
}

function extractShotIds(text) {
  const ids = [];
  let match;
  const fullRe = /(EP\d{2,4}-SC\d{2,4})[-_ ]*(MOTION|SHOT)[-_ ]?(\d+)/gi;
  while ((match = fullRe.exec(text))) {
    ids.push(match[1].toUpperCase() + '-' + match[2].toUpperCase() + '-' + Number(match[3]));
  }
  const numberedRe = /(MOTION|SHOT)\s*[-_ ]?\s*(\d+)/gi;
  while ((match = numberedRe.exec(text))) {
    ids.push(match[1].toUpperCase() + '-' + Number(match[2]));
  }
  const sceneOnlyRe = /(MOTION|SHOT)\s*[-_ ]?(EP\d{2,4}-SC\d{2,4})/gi;
  while ((match = sceneOnlyRe.exec(text))) {
    ids.push(match[1].toUpperCase() + '-' + match[2].toUpperCase());
  }
  const cjkRe = /(镜头|分镜)\s*(\d+)/g;
  while ((match = cjkRe.exec(text))) {
    ids.push(match[1] + '-' + Number(match[2]));
  }
  return Array.from(new Set(ids));
}

function normalizeShotId(raw) {
  let value = String(raw || '').trim().replace(/\*\*|__|`/g, '');
  if (!value) return '';
  let match = value.match(/(EP\d{2,4}-SC\d{2,4})[-_ ]*(MOTION|SHOT)[-_ ]?(\d+)/i);
  if (match) return match[1].toUpperCase() + '-' + match[2].toUpperCase() + '-' + Number(match[3]);
  match = value.match(/(MOTION|SHOT)\s*[-_ ]?\s*(\d+)/i);
  if (match) return match[1].toUpperCase() + '-' + Number(match[2]);
  match = value.match(/(MOTION|SHOT)\s*[-_ ]?(EP\d{2,4}-SC\d{2,4})/i);
  if (match) return match[1].toUpperCase() + '-' + match[2].toUpperCase();
  match = value.match(/(镜头|分镜)\s*(\d+)/);
  if (match) return match[1] + '-' + Number(match[2]);
  return value.replace(/\s+/g, ' ').toUpperCase();
}

function matchFieldLine(line) {
  for (const key of ['integrated', 'soundscape']) {
    const match = String(line || '').match(FIELD_RE[key]);
    if (match) return { key, value: match[1] };
  }
  return null;
}

function isEffectivelyEmpty(value) {
  return !String(value || '').replace(/[\s*_`~>#-]/g, '').length;
}

function parseBlockFields(blockLines, blockStartLine, errors, warnings, blockLabel) {
  const fields = { integrated: [], soundscape: [] };
  for (let index = 0; index < blockLines.length; index += 1) {
    const field = matchFieldLine(blockLines[index]);
    if (!field) continue;
    const parts = [field.value];
    let cursor = index + 1;
    while (cursor < blockLines.length) {
      if (matchFieldLine(blockLines[cursor])) break;
      if (HEADING_RE.test(blockLines[cursor])) break;
      parts.push(blockLines[cursor]);
      cursor += 1;
    }
    const value = parts.join('\n').trim();
    fields[field.key].push({
      line: blockStartLine + index,
      value,
    });
  }

  for (const key of ['integrated', 'soundscape']) {
    const label = key === 'integrated' ? 'integrated_multimodal_description:' : 'overall_soundscape:';
    if (!fields[key].length) {
      addError(errors, 'video', '视频提示词.md', blockStartLine, blockLabel + ' 缺少 ' + label + ' 字段。');
    } else if (fields[key].length > 1) {
      addError(errors, 'video', '视频提示词.md', fields[key][1].line, blockLabel + ' 的 ' + label + ' 字段重复。');
    }
    for (const field of fields[key]) {
      if (isEffectivelyEmpty(field.value)) {
        addError(errors, 'video', '视频提示词.md', field.line, blockLabel + ' 的 ' + label + ' 内容为空。');
      }
    }
  }
  return fields;
}

function extractShotLabels(value) {
  const labels = [];
  SHOT_LABEL_RE.lastIndex = 0;
  let match;
  while ((match = SHOT_LABEL_RE.exec(String(value || '')))) {
    labels.push(Number(match[1]));
  }
  return labels;
}

function makeBlocks(lines, starts) {
  return starts.map((start, index) => {
    const end = index + 1 < starts.length ? starts[index + 1].line : lines.length;
    return {
      startLine: start.line + 1,
      endLine: end,
      lines: lines.slice(start.line, end),
      primaryHeading: start.text || '',
      sceneId: start.sceneId || '',
    };
  });
}

function parseVideo(video, scriptScenes, sceneCount, errors, warnings) {
  const lines = String(video || '').split('\n');
  const sceneStarts = [];
  const shotStarts = [];
  for (let index = 0; index < lines.length; index += 1) {
    const heading = headingInfo(lines[index]);
    if (!heading) continue;
    const sceneId = extractSceneIdFromHeading(heading.text);
    if (sceneId) {
      sceneStarts.push({ line: index, text: heading.text, sceneId });
    } else if (isShotHeading(heading.text)) {
      shotStarts.push({ line: index, text: heading.text, sceneId: '' });
    }
  }

  let blocks = [];
  let mode = '';
  if (sceneStarts.length) {
    mode = 'scene';
    blocks = makeBlocks(lines, sceneStarts);
  } else if (shotStarts.length) {
    mode = 'shot';
    blocks = makeBlocks(lines, shotStarts);
  } else {
    const starts = [];
    for (let index = 0; index < lines.length; index += 1) {
      const field = matchFieldLine(lines[index]);
      if (field && field.key === 'integrated') {
        starts.push({ line: index, text: '', sceneId: '' });
      }
    }
    if (starts.length) {
      mode = 'field';
      blocks = makeBlocks(lines, starts);
      addWarning(
        warnings,
        'video',
        '视频提示词.md',
        starts[0].line + 1,
        '未找到场标题或 MOTION/SHOT 标题，已按 integrated_multimodal_description 字段顺序识别视频块。'
      );
    }
  }

  if (!blocks.length) {
    addError(
      errors,
      'video',
      '视频提示词.md',
      0,
      '未找到视频块（需要场标题、MOTION/SHOT 标题，或 integrated_multimodal_description: 字段）。'
    );
    return { mode, blocks: [], shotIds: [] };
  }

  if (blocks.length !== sceneCount) {
    addError(
      errors,
      'video',
      '视频提示词.md',
      blocks[0].startLine,
      '视频块数量 ' + blocks.length + ' 与 sceneCount=' + sceneCount + ' 不一致。'
    );
  }
  if (scriptScenes.length && blocks.length !== scriptScenes.length) {
    addError(
      errors,
      'video',
      '视频提示词.md',
      blocks[0].startLine,
      '视频块数量 ' + blocks.length + ' 与剧本场数 ' + scriptScenes.length + ' 不一致。'
    );
  }

  const sceneGroups = new Map();
  for (const block of blocks) {
    if (block.sceneId) {
      if (!sceneGroups.has(block.sceneId)) sceneGroups.set(block.sceneId, []);
      sceneGroups.get(block.sceneId).push(block);
    }
  }
  for (const [sceneId, group] of sceneGroups) {
    if (group.length > 1) {
      addError(
        errors,
        'video',
        '视频提示词.md',
        group[0].startLine,
        '同一场出现多个视频块：' + sceneId + '（起始行 ' + group.map((item) => item.startLine).join('、') + '）'
      );
    }
  }

  const scriptIds = new Set(scriptScenes.map((scene) => scene.id));
  if (mode === 'scene') {
    const videoIds = new Set(sceneGroups.keys());
    for (const sceneId of videoIds) {
      if (scriptIds.size && !scriptIds.has(sceneId)) {
        addError(errors, 'video', '视频提示词.md', sceneGroups.get(sceneId)[0].startLine, '视频块引用了剧本中不存在的场：' + sceneId);
      }
    }
    for (const sceneId of scriptIds) {
      if (!videoIds.has(sceneId)) {
        addError(errors, 'video', '视频提示词.md', 0, '视频块缺少剧本场：' + sceneId);
      }
    }
  } else {
    const videoTextIds = new Set();
    const idRe = /\bEP\d{2,4}-SC\d{2,4}\b/gi;
    let match;
    while ((match = idRe.exec(String(video || '')))) {
      videoTextIds.add(match[0].toUpperCase());
    }
    if (videoTextIds.size) {
      for (const sceneId of videoTextIds) {
        if (scriptIds.size && !scriptIds.has(sceneId)) {
          addError(errors, 'video', '视频提示词.md', 0, '视频提示词引用了剧本中不存在的场：' + sceneId);
        }
      }
      for (const sceneId of scriptIds) {
        if (!videoTextIds.has(sceneId)) {
          addError(errors, 'video', '视频提示词.md', 0, '视频提示词缺少剧本场：' + sceneId);
        }
      }
    } else {
      addWarning(warnings, 'video', '视频提示词.md', 0, '视频块未标注场 ID，按出现顺序对应剧本场次。');
    }
  }

  const shotIds = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const label = '视频块 #' + (index + 1);
    const headingShotIds = [];
    const shotIdFields = [];
    for (const line of block.lines) {
      const heading = headingInfo(line);
      if (heading) {
        for (const id of extractShotIds(heading.text)) headingShotIds.push(id);
      }
      const field = line.match(SHOT_ID_FIELD_RE);
      if (field) shotIdFields.push({ value: field[1].trim(), line: block.startLine + block.lines.indexOf(line) });
    }
    const uniqueHeadingIds = Array.from(new Set(headingShotIds));
    if (uniqueHeadingIds.length > 1) {
      addError(
        errors,
        'video',
        '视频提示词.md',
        block.startLine,
        label + ' 内出现多个 shot 标题：' + uniqueHeadingIds.join('、') + '；每场应只有一个 shot。'
      );
    }
    if (shotIdFields.length > 1) {
      addError(errors, 'video', '视频提示词.md', block.startLine, label + ' 的 shot ID 字段重复。');
    }
    let shotId = uniqueHeadingIds[0] || '';
    if (shotIdFields.length) {
      const fieldId = normalizeShotId(shotIdFields[0].value);
      if (shotId && fieldId && shotId !== fieldId) {
        addWarning(
          warnings,
          'video',
          '视频提示词.md',
          shotIdFields[0].line,
          label + ' 的标题 shot ID 与 shot_id 字段不一致：' + shotId + ' / ' + fieldId
        );
      }
      if (!shotId) shotId = fieldId;
    }
    if (!shotId) {
      const textScene = String(block.lines.join('\n')).match(/\bEP\d{2,4}-SC\d{2,4}\b/i);
      if (block.sceneId) shotId = block.sceneId;
      else if (textScene) shotId = textScene[0].toUpperCase();
      else {
        shotId = 'BLOCK-' + (index + 1);
        addWarning(
          warnings,
          'video',
          '视频提示词.md',
          block.startLine,
          label + ' 未找到明确 shot ID，已按块序号记为 ' + shotId + '。'
        );
      }
    }
    block.shotId = normalizeShotId(shotId);
    const fields = parseBlockFields(block.lines, block.startLine, errors, warnings, label);
    const integrated = fields.integrated[0] ? fields.integrated[0].value : '';
    const soundscape = fields.soundscape[0] ? fields.soundscape[0].value : '';
    const labels = extractShotLabels(integrated);
    if (!labels.length) {
      addError(errors, 'video', '视频提示词.md', block.startLine, label + ' 的 integrated_multimodal_description 缺少 [Shot 1]。');
    } else {
      if (labels[0] !== 1) {
        addError(
          errors,
          'video',
          '视频提示词.md',
          block.startLine,
          label + ' 的首个 [Shot N] 必须从 1 开始，实际为 [Shot ' + labels[0] + ']。'
        );
      }
      if (!labels.includes(1)) {
        addError(errors, 'video', '视频提示词.md', block.startLine, label + ' 未包含 [Shot 1]。');
      }
      if (labels.some((value) => value < 1)) {
        addError(errors, 'video', '视频提示词.md', block.startLine, label + ' 含非法 [Shot N] 序号。');
      }
      if (labels.length > 1) {
        addWarning(
          warnings,
          'video',
          '视频提示词.md',
          block.startLine,
          label + ' 含多个 [Shot N] 标签，请确认它仍是一个独立 MOTION 片段。'
        );
      }
    }
    shotIds.push({ id: block.shotId, line: block.startLine });
    block.fields = {
      integrated: Boolean(fields.integrated.length),
      soundscape: Boolean(fields.soundscape.length),
      shot1: labels.includes(1),
    };
    block.integrated = integrated;
    block.soundscape = soundscape;
  }

  const shotGroups = new Map();
  for (const shot of shotIds) {
    if (!shotGroups.has(shot.id)) shotGroups.set(shot.id, []);
    shotGroups.get(shot.id).push(shot);
  }
  for (const [id, group] of shotGroups) {
    if (group.length > 1) {
      addError(
        errors,
        'video',
        '视频提示词.md',
        group[0].line,
        'shot ID 重复：' + id + '（起始行 ' + group.map((item) => item.line).join('、') + '）'
      );
    }
  }

  return { mode, blocks, shotIds };
}

function checkImageCoverage(image, scenes, warnings) {
  if (!image || !image.exists || !image.text || !scenes.length) return;
  const present = new Set();
  const re = /\bEP\d{2,4}-SC\d{2,4}\b/gi;
  let match;
  while ((match = re.exec(image.text))) present.add(match[0].toUpperCase());
  const missing = scenes.map((scene) => scene.id).filter((id) => !present.has(id));
  if (!missing.length) return;
  if (missing.length === scenes.length) {
    addWarning(warnings, 'image', image.name, 0, '图片提示词未显式包含任何剧本场 ID，无法核对关键帧覆盖。');
  } else {
    addWarning(warnings, 'image', image.name, 0, '图片提示词未显式包含场 ID：' + missing.join('、'));
  }
}

function checkPaths(seriesDir, epDir, errors, warnings) {
  let seriesOk = false;
  try {
    const stat = fs.statSync(seriesDir);
    if (!stat.isDirectory()) {
      addError(errors, 'paths', '系列目录', 0, '系列目录不是文件夹：' + seriesDir);
    } else {
      seriesOk = true;
    }
  } catch {
    addError(errors, 'paths', '系列目录', 0, '系列目录不存在：' + seriesDir);
  }

  try {
    const stat = fs.statSync(epDir);
    if (!stat.isDirectory()) {
      addError(errors, 'paths', '剧集目录', 0, '剧集目录不是文件夹：' + epDir);
    }
  } catch {
    try {
      fs.mkdirSync(epDir, { recursive: true });
      addError(errors, 'paths', '剧集目录', 0, '剧集目录原本不存在，已创建用于写入校验报告：' + epDir);
    } catch (error) {
      addError(errors, 'paths', '剧集目录', 0, '剧集目录不存在且无法创建：' + epDir + '（' + error.message + '）');
    }
  }

  if (seriesOk) {
    const relative = path.relative(seriesDir, epDir);
    const inside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    if (!inside) {
      addWarning(warnings, 'paths', '剧集目录', 0, '剧集目录不在系列目录下：' + epDir);
    }
  }
}

function validateAll(args) {
  const errors = [];
  const warnings = [];
  const seriesDir = path.resolve(args.seriesDir);
  const epDir = path.resolve(args.epDir);
  checkPaths(seriesDir, epDir, errors, warnings);

  const files = REQUIRED_FILES.map((name) => readRequiredFile(name, epDir, errors, warnings));
  const byName = Object.fromEntries(files.map((file) => [file.name, file]));
  for (const file of files) {
    if (file.exists && !file.text.trim()) {
      addError(errors, 'files', file.name, 0, '文件内容为空。');
    }
  }

  const actualSeconds = args.sceneCount * args.shotSeconds;
  const durationDiff = Math.abs(actualSeconds - args.epSeconds);
  const durationTolerance = Math.max(3, args.epSeconds * 0.15);
  const durationOk = durationDiff <= durationTolerance + 1e-9;
  if (!durationOk) {
    addError(
      errors,
      'duration',
      '参数',
      0,
      '时长不匹配：sceneCount × shotSeconds = ' +
        formatNumber(actualSeconds) +
        ' 秒，与 epSeconds=' +
        formatNumber(args.epSeconds) +
        ' 秒相差 ' +
        formatNumber(durationDiff) +
        ' 秒，超过允许误差 ' +
        formatNumber(durationTolerance) +
        ' 秒。'
    );
  }
  if (args.sceneCount < 2 || args.sceneCount > 6) {
    addError(errors, 'script', '参数', 0, 'sceneCount 必须在 2-6 之间，实际为 ' + args.sceneCount + '。');
  }

  const script = byName['剧本.md'];
  const image = byName['图片提示词.md'];
  const video = byName['视频提示词.md'];
  const scenes = script.text ? parseScenes(script.text, args.sceneCount, errors, warnings) : [];
  if (script.text) scanScriptPlaceholders(script.text, scenes, errors);
  const dialogue = collectDialogue(scenes, args.shotSeconds, args.sceneCount, errors);

  for (const file of files) {
    scanBarePlaceholders(file, errors, warnings);
    scanGenericPlaceholders(file, errors);
  }
  const assets = scanAssets(files, errors, warnings);
  checkImageCoverage(image, scenes, warnings);
  const videoInfo = video.text ? parseVideo(video.text, scenes, args.sceneCount, errors, warnings) : { mode: '', blocks: [], shotIds: [] };

  return {
    seriesDir,
    epDir,
    reportPath: path.join(epDir, '校验报告.md'),
    args,
    errors,
    warnings,
    files,
    scenes,
    dialogue,
    duration: {
      actualSeconds,
      diff: durationDiff,
      tolerance: durationTolerance,
      ok: durationOk,
    },
    assets,
    video: videoInfo,
  };
}

function statusFor(check, errors, warnings) {
  const errorCount = errors.filter((item) => item.check === check).length;
  const warningCount = warnings.filter((item) => item.check === check).length;
  if (errorCount) return '未通过';
  if (warningCount) return '警告';
  return '通过';
}

function buildReport(result) {
  const lines = [];
  const conclusion = result.errors.length
    ? '未通过'
    : result.warnings.length
      ? '通过（有警告）'
      : '通过';
  lines.push('# 产物校验报告');
  lines.push('');
  lines.push('- 系列目录：`' + result.seriesDir + '`');
  lines.push('- 剧集目录：`' + result.epDir + '`');
  lines.push('- 生成时间：' + new Date().toLocaleString('zh-CN', { hour12: false }));
  lines.push(
    '- 参数：epSeconds=`' +
      formatNumber(result.args.epSeconds) +
      '`，shotSeconds=`' +
      formatNumber(result.args.shotSeconds) +
      '`，sceneCount=`' +
      result.args.sceneCount +
      '`'
  );
  lines.push('- 结论：' + conclusion);
  lines.push('- 致命错误：' + result.errors.length);
  lines.push('- 警告：' + result.warnings.length);
  lines.push('- 输出编码：UTF-8 无 BOM');
  lines.push('');
  lines.push('## 检查摘要');
  lines.push('');
  lines.push('| 检查项 | 结果 | 致命错误 | 警告 |');
  lines.push('| --- | --- | ---: | ---: |');
  const checks = [
    ['paths', '目录与参数'],
    ['files', '主文件'],
    ['encoding', '编码'],
    ['script', '剧本场次'],
    ['placeholders', '占位符'],
    ['assets', '资产 ID'],
    ['video', '视频块'],
    ['dialogue', '对白预算'],
    ['duration', '时长'],
    ['image', '图片提示词'],
  ];
  for (const [check, label] of checks) {
    const errorCount = result.errors.filter((item) => item.check === check).length;
    const warningCount = result.warnings.filter((item) => item.check === check).length;
    lines.push(
      '| ' +
        label +
        ' | ' +
        statusFor(check, result.errors, result.warnings) +
        ' | ' +
        errorCount +
        ' | ' +
        warningCount +
        ' |'
    );
  }
  lines.push('');
  lines.push('## 致命错误');
  lines.push('');
  if (!result.errors.length) {
    lines.push('- 无');
  } else {
    result.errors.forEach((item, index) => {
      lines.push(index + 1 + '. ' + issueLine(item));
    });
  }
  lines.push('');
  lines.push('## 警告');
  lines.push('');
  if (!result.warnings.length) {
    lines.push('- 无');
  } else {
    result.warnings.forEach((item, index) => {
      lines.push(index + 1 + '. ' + issueLine(item));
    });
  }
  lines.push('');
  lines.push('## 时长');
  lines.push('');
  lines.push('- 目标：`' + formatNumber(result.args.epSeconds) + '` 秒');
  lines.push(
    '- 场次 × 单镜：`' +
      result.args.sceneCount +
      ' × ' +
      formatNumber(result.args.shotSeconds) +
      ' = ' +
      formatNumber(result.duration.actualSeconds) +
      '` 秒'
  );
  lines.push(
    '- 差值：`' +
      formatNumber(result.duration.diff) +
      '` 秒；允许误差：`' +
      formatNumber(result.duration.tolerance) +
      '` 秒（max(3, epSeconds × 15%)）'
  );
  lines.push('- 结果：' + (result.duration.ok ? '通过' : '未通过'));
  lines.push('');
  lines.push('## 对白预算');
  lines.push('');
  lines.push(
    '- 单镜预算：`' +
      formatNumber(result.args.shotSeconds) +
      ' × 2.2 = ' +
      formatNumber(result.dialogue.budgetPerShot) +
      '` 词'
  );
  lines.push(
    '- 全片预算：`' +
      result.args.sceneCount +
      ' × ' +
      formatNumber(result.dialogue.budgetPerShot) +
      ' = ' +
      formatNumber(result.dialogue.totalBudget) +
      '` 词'
  );
  lines.push(
    '- 实测对白：`' +
      result.dialogue.totalWords +
      '` 词；最长单句：`' +
      result.dialogue.maxSentence +
      '` 词（单句上限 35 词）'
  );
  lines.push('- 计数方法：英文按词元、中文按汉字计；句子按 `. ! ? 。！？` 切分。');
  lines.push('');
  lines.push('## 场次');
  lines.push('');
  if (!result.scenes.length) {
    lines.push('- 未能解析场标题。');
  } else {
    lines.push('| 场 ID | 标题行 | 对白行数 | 对白词数 | 最长单句 |');
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const scene of result.scenes) {
      lines.push(
        '| ' +
          safeCell(scene.id) +
          ' | ' +
          scene.line +
          ' | ' +
          scene.dialogueLines +
          ' | ' +
          scene.dialogueWords +
          ' | ' +
          scene.maxSentence +
          ' |'
      );
    }
  }
  lines.push('');
  lines.push('## 视频块');
  lines.push('');
  if (!result.video.blocks.length) {
    lines.push('- 未能解析视频块。');
  } else {
    lines.push('| # | 起始行 | 场 ID | Shot ID | integrated | overall | [Shot 1] |');
    lines.push('| ---: | ---: | --- | --- | --- | --- | --- |');
    result.video.blocks.forEach((block, index) => {
      lines.push(
        '| ' +
          (index + 1) +
          ' | ' +
          block.startLine +
          ' | ' +
          safeCell(block.sceneId || '-') +
          ' | ' +
          safeCell(block.shotId || '-') +
          ' | ' +
          (block.fields && block.fields.integrated ? '有' : '缺') +
          ' | ' +
          (block.fields && block.fields.soundscape ? '有' : '缺') +
          ' | ' +
          (block.fields && block.fields.shot1 ? '有' : '缺') +
          ' |'
      );
    });
  }
  lines.push('');
  lines.push('## 资产 ID');
  lines.push('');
  if (!result.assets.length) {
    lines.push('- 未发现资产 ID。');
  } else {
    lines.push('| 资产 ID | 出现次数 | 定义次数 | 文件 |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const asset of result.assets) {
      lines.push(
        '| ' +
          safeCell(asset.id) +
          ' | ' +
          asset.occurrences +
          ' | ' +
          asset.definitions +
          ' | ' +
          safeCell(asset.files.join('、')) +
          ' |'
      );
    }
  }
  lines.push('');
  lines.push('## 规则说明');
  lines.push('');
  lines.push('- 剧本必须存在 2-6 个唯一 `## EPxxx-SCxxx` 场标题，且数量等于 CLI 的 `sceneCount`。');
  lines.push('- 剧本标题中的 `INT` / `EXT` / `INT/EXT` 前缀合法；`LOCATION`、`TIME` 以及正文中的 `INT` / `EXT` 占位词视为致命错误。');
  lines.push('- 资产 ID 仅允许 `IMG-(CHAR|LOC|PROP)-[A-Z0-9-]+`，禁止 `UPPERCASE`、`SHORTNAME`、`PLACEHOLDER`、`NAME`、`ID` 等模板词；重复定义视为致命错误。');
  lines.push('- 每个视频块必须有 `integrated_multimodal_description:` 和 `overall_soundscape:`，且描述中至少包含 `[Shot 1]`。');
  lines.push('- 仅允许成对的 `<d>...</d>`；其他 `<...>` 视为裸占位符。');
  lines.push('- 报告本身按 UTF-8 无 BOM 写入。');
  lines.push('');
  return lines.join('\n');
}

function parseArgs(argv) {
  if (argv.length !== 5) {
    return { error: '需要 5 个参数，实际收到 ' + argv.length + ' 个。' };
  }
  const [seriesDir, epDir, epRaw, shotRaw, countRaw] = argv;
  if (!seriesDir || !seriesDir.trim() || !epDir || !epDir.trim()) {
    return { error: 'seriesDir 和 epDir 不能为空。' };
  }
  if (seriesDir.includes('\u0000') || epDir.includes('\u0000')) {
    return { error: '路径不能包含 NUL 字符。' };
  }
  const epSeconds = Number(epRaw);
  const shotSeconds = Number(shotRaw);
  const sceneCount = Number(countRaw);
  if (!Number.isFinite(epSeconds) || epSeconds <= 0) {
    return { error: 'epSeconds 必须是大于 0 的有限数字。' };
  }
  if (!Number.isFinite(shotSeconds) || shotSeconds <= 0) {
    return { error: 'shotSeconds 必须是大于 0 的有限数字。' };
  }
  if (!Number.isInteger(sceneCount) || sceneCount <= 0) {
    return { error: 'sceneCount 必须是大于 0 的整数。' };
  }
  return { seriesDir, epDir, epSeconds, shotSeconds, sceneCount };
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error('参数错误：' + parsed.error);
    console.error(USAGE);
    process.exit(2);
  }

  const result = validateAll(parsed);
  let reportError = '';
  try {
    fs.mkdirSync(path.dirname(result.reportPath), { recursive: true });
    fs.writeFileSync(result.reportPath, buildReport(result), 'utf8');
  } catch (error) {
    reportError = error.message;
  }

  const conclusion = result.errors.length
    ? '未通过'
    : result.warnings.length
      ? '通过（有警告）'
      : '通过';
  console.log(
    '校验' +
      conclusion +
      '：' +
      result.errors.length +
      ' 个致命错误，' +
      result.warnings.length +
      ' 个警告；报告：' +
      result.reportPath
  );
  if (result.errors.length) {
    console.error('首个致命错误：' + issueLine(result.errors[0]));
  }
  if (reportError) {
    console.error('校验报告写入失败：' + reportError);
  }
  process.exitCode = result.errors.length || reportError ? 1 : 0;
}

if (require.main === module) {
  main();
}

module.exports = {
  parseArgs,
  validateAll,
  buildReport,
  parseScenes,
  parseVideo,
  parseDialogueLine,
  countWords,
  scanAssets,
};
