'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERIES_ROOT = path.join(ROOT, '剧集');
const base = process.env.BASE || 'http://127.0.0.1:8792';
const testName = '接口测试-' + process.pid;
const renamed = testName + '-改名';
const copied = testName + '-副本';

async function api(route, options = {}) {
  const res = await fetch(base + route, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.ok === false) {
    throw new Error((data && data.error) || route + ' HTTP ' + res.status);
  }
  return data;
}

function createArchive(name) {
  const dir = path.join(SERIES_ROOT, name);
  if (path.dirname(dir) !== SERIES_ROOT) throw new Error('测试目录越界');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, '系列档案.json'),
    JSON.stringify(
      {
        version: 1,
        title: name,
        premise: '用于接口冒烟测试的本地系列，不调用模型。',
        style: '悬疑推理',
        state: 'Series start.',
        initialState: 'Series start.',
        epSeconds: 36,
        shotSeconds: 6,
        modelProfile: '',
        updates: [],
        episodes: [],
        hooks: [],
        characters: [],
        assets: [],
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(path.join(dir, '系列档案.md'), '# ' + name + '\n\n接口冒烟测试。\n', 'utf8');
}

function removeTestDir(name) {
  const target = path.join(SERIES_ROOT, name);
  if (path.dirname(target) !== SERIES_ROOT) throw new Error('测试目录越界');
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
}

(async () => {
  const result = {};
  try {
    const config = await api('/api/config');
    result.seriesCount = config.series.length;
    result.hasEpisodeContentInState = Boolean(
      (await api('/api/state?project=' + encodeURIComponent('雨夜最后一单'))).episodes[0].script
    );
    const content = await api(
      '/api/episode-content?project=' + encodeURIComponent('雨夜最后一单') + '&ep=EP001'
    );
    result.episodeContentLength = String(content.episode.script || '').length;
    const exported = await api('/api/export?project=' + encodeURIComponent('雨夜最后一单'));
    result.exportEpisodes = exported.episodes;
    result.exportLength = String(exported.text || '').length;

    createArchive(testName);
    const settings = await api('/api/series/settings', {
      method: 'POST',
      body: JSON.stringify({
        project: testName,
        title: '接口冒烟标题',
        premise: '接口冒烟：验证系列设置、角色导入、复制与删除。',
        style: '都市现实',
        modelProfile: '',
        epSeconds: 30,
        shotSeconds: 6,
      }),
    });
    result.settingsTitle = settings.summary.title;

    const imported = await api('/api/character/import', {
      method: 'POST',
      body: JSON.stringify({
        project: testName,
        sourceProject: '雨夜最后一单',
        ids: [],
      }),
    });
    result.importedCharacters = imported.added.length;

    const renamedResult = await api('/api/series/rename', {
      method: 'POST',
      body: JSON.stringify({ from: testName, to: renamed }),
    });
    result.renamed = renamedResult.project;

    const duplicate = await api('/api/series/duplicate', {
      method: 'POST',
      body: JSON.stringify({ from: renamed, to: copied, includeEpisodes: false }),
    });
    result.duplicated = duplicate.project;
    result.duplicateCharacters = duplicate.summary.charactersCount;

    await api('/api/series/delete', {
      method: 'POST',
      body: JSON.stringify({ project: copied, confirm: copied }),
    });
    await api('/api/series/delete', {
      method: 'POST',
      body: JSON.stringify({ project: renamed, confirm: renamed }),
    });
    result.deleted = true;
    console.log(JSON.stringify(result, null, 2));
  } finally {
    removeTestDir(testName);
    removeTestDir(renamed);
    removeTestDir(copied);
  }
})().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
