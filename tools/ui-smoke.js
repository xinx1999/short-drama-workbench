'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const base = process.env.BASE || 'http://127.0.0.1:8792';
const screenshotDir = process.env.SCREENSHOT_DIR || '';
const edge =
  process.env.EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const port = Number(process.env.CDP_PORT || 9333);
const profile = path.join(os.tmpdir(), 'shortdrama-ui-smoke-' + process.pid);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDebugUrl() {
  for (let index = 0; index < 50; index += 1) {
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/json/list');
      const list = await res.json();
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* Edge 还在启动 */
    }
    await sleep(150);
  }
  throw new Error('无法连接无头 Edge');
}

async function main() {
  if (!fs.existsSync(edge)) throw new Error('找不到 Edge：' + edge);
  fs.mkdirSync(profile, { recursive: true });
  const browser = spawn(
    edge,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=' + port,
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true }
  );

  let socket;
  try {
    const wsUrl = await waitForDebugUrl();
    socket = new WebSocket(wsUrl);
    const pending = new Map();
    const events = [];
    let nextId = 0;
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && pending.has(message.id)) {
        const item = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) item.reject(new Error(message.error.message));
        else item.resolve(message.result);
      } else if (message.method) {
        events.push(message);
      }
    });

    function send(method, params = {}) {
      const id = ++nextId;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          reject(new Error('CDP 超时：' + method));
        }, 20000);
      });
    }

    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.text || '页面脚本执行失败');
      }
      return result.result ? result.result.value : undefined;
    }

    async function waitFor(expression, label, timeout = 8000) {
      const started = Date.now();
      while (Date.now() - started < timeout) {
        if (await evaluate(expression)) return;
        await sleep(150);
      }
      const detail = await evaluate(`JSON.stringify({
        project: document.querySelector('#projectInput') && document.querySelector('#projectInput').value,
        selected: document.querySelector('.episode-group.active') && document.querySelector('.episode-group.active').dataset.episode,
        output: (document.querySelector('#output') && document.querySelector('#output').textContent || '').slice(0, 120),
        progress: document.querySelector('#progressStatus') && document.querySelector('#progressStatus').textContent,
        log: (document.querySelector('#progressLog') && document.querySelector('#progressLog').textContent || '').slice(-300)
      })`).catch(() => '{}');
      const exceptions = events
        .filter((event) => event.method === 'Runtime.exceptionThrown')
        .map((event) => event.params.exceptionDetails.text)
        .slice(-3);
      throw new Error('等待超时：' + label + '\n' + detail + (exceptions.length ? '\n异常：' + exceptions.join(' | ') : ''));
    }

    async function screenshot(name) {
      if (!screenshotDir) return;
      fs.mkdirSync(screenshotDir, { recursive: true });
      const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(screenshotDir, name), Buffer.from(shot.data, 'base64'));
    }

    await send('Runtime.enable');
    await send('Log.enable');
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 960,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send('Page.navigate', { url: base + '/' });
    await waitFor("document.readyState === 'complete'", '页面加载');
    await waitFor("document.querySelector('#progressStatus').textContent !== '空闲' || document.querySelector('#episodeList').children.length > 0", '应用初始化');

    const results = {};
    results.title = await evaluate('document.title');
    results.initialSeries = await evaluate('document.querySelector("#projectInput").value');
    results.episodeGroups = await evaluate('document.querySelectorAll("#episodeList .episode-group").length');
    results.queueRows = await evaluate('document.querySelectorAll("#jobQueue .job-item").length');

    await evaluate(`(() => {
      const input = document.querySelector('#projectInput');
      input.value = '顶层求救声';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor("document.querySelector('#episodeCount').textContent.includes('28')", '读取系列');
    results.loadedSeries = await evaluate('document.querySelector("#projectInput").value');
    results.loadedEpisodes = await evaluate('document.querySelectorAll("#episodeList .episode-group").length');
    results.firstEpisode = await evaluate(`(() => {
      const group = document.querySelector('#episodeList .episode-group');
      if (!group) return null;
      const head = group.querySelector('.episode-group-head');
      const title = group.querySelector('.ep-title');
      const rect = head.getBoundingClientRect();
      return {
        text: group.textContent.trim().slice(0, 80),
        height: rect.height,
        display: getComputedStyle(head).display,
        color: getComputedStyle(title).color,
        fontSize: getComputedStyle(title).fontSize
      };
    })()`);
    results.episodeRects = await evaluate(`Array.from(document.querySelectorAll('#episodeList .episode-group')).slice(0, 5).map((group) => {
      const head = group.querySelector('.episode-group-head').getBoundingClientRect();
      return { top: head.top, height: head.height, scrollY: group.closest('.episode-list').scrollTop };
    })`);

    await evaluate(`(() => {
      const group = document.querySelector('#episodeList .episode-group .episode-group-head');
      if (group) group.click();
      return true;
    })()`);
    await waitFor(
      "document.querySelector('#output').textContent.length > 40 || document.querySelector('#outputLangHint').textContent.includes('翻译失败')",
      '按需加载剧集正文'
    );
    await evaluate(`(() => {
      const button = document.querySelector('#outputLang');
      if (button && button.textContent.trim() === 'ZH') button.click();
      return true;
    })()`);
    await waitFor("document.querySelector('#output').textContent.length > 20", '按需加载剧集正文');
    results.outputLength = await evaluate('document.querySelector("#output").textContent.length');
    await screenshot('main.png');

    await evaluate('document.querySelector("#openSeriesLibrary").click()');
    await waitFor("!document.querySelector('#seriesModal').hidden && document.querySelectorAll('.series-card').length > 0", '打开系列库');
    results.seriesCards = await evaluate('document.querySelectorAll(".series-card").length');
    results.seriesSearchValue = await evaluate(`(() => {
      const input = document.querySelector('#seriesSearch');
      input.value = '雨夜';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return document.querySelectorAll('.series-card').length;
    })()`);
    results.seriesSearchReset = await evaluate(`(() => {
      const input = document.querySelector('#seriesSearch');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return document.querySelectorAll('.series-card').length;
    })()`);
    await screenshot('series-library.png');

    await evaluate(`(() => {
      const card = Array.from(document.querySelectorAll('.series-card')).find((item) =>
        item.textContent.includes('顶层求救声')
      );
      const button = Array.from(card.querySelectorAll('button')).find((item) => item.textContent === '设置');
      button.click();
      return true;
    })()`);
    await waitFor("!document.querySelector('#seriesSettingsModal').hidden", '打开系列设置');
    results.settingsTitle = await evaluate('document.querySelector("#seriesSettingsTitle").textContent');
    results.settingsPremiseLength = await evaluate('document.querySelector("#ssPremise").value.length');
    await screenshot('series-settings.png');
    await evaluate('document.querySelector("#seriesSettingsClose").click()');
    await evaluate('document.querySelector("#seriesClose").click()');

    await evaluate('document.querySelector("#newCharacter").click()');
    await waitFor("!document.querySelector('#characterModal').hidden", '打开角色面板');
    results.characterRows = await evaluate('document.querySelectorAll("#characterList .character-item").length');
    await evaluate('document.querySelector("#characterImportToggle").click()');
    await waitFor("!document.querySelector('#characterImportPanel').hidden", '打开角色导入');
    results.importSources = await evaluate('document.querySelectorAll("#characterImportSeries option").length');
    await evaluate(`(() => {
      const select = document.querySelector('#characterImportSeries');
      select.value = '雨夜最后一单';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor("document.querySelectorAll('#characterImportList input[type=checkbox]').length > 0", '读取可导入角色');
    results.importCharacters = await evaluate('document.querySelectorAll("#characterImportList input[type=checkbox]").length');
    await evaluate('document.querySelector("#characterImportCancel").click()');
    await evaluate('document.querySelector("#characterClose").click()');

    const exceptions = events.filter((event) => event.method === 'Runtime.exceptionThrown');
    const errors = events.filter(
      (event) =>
        event.method === 'Log.entryAdded' &&
        event.params &&
        event.params.entry &&
        event.params.entry.level === 'error'
    );
    results.exceptions = exceptions.map((event) => event.params.exceptionDetails.text);
    results.consoleErrors = errors.map((event) => event.params.entry.text);
    console.log(JSON.stringify(results, null, 2));
    if (results.exceptions.length || results.consoleErrors.length) process.exitCode = 1;
  } finally {
    if (socket) socket.close();
    browser.kill();
    await sleep(200);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* Edge 可能还占着临时目录 */
    }
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
