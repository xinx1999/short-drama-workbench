'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const base = process.env.BASE || 'http://127.0.0.1:8795';
const edge =
  process.env.EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const port = Number(process.env.CDP_PORT || 9335);
const profile = path.join(os.tmpdir(), 'shortdrama-chat-ui-' + process.pid);
const screenshotDir = process.env.SCREENSHOT_DIR || '';
const testProject = 'UI聊天测试-' + Date.now();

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

    async function waitFor(expression, label, timeout = 20000) {
      const started = Date.now();
      while (Date.now() - started < timeout) {
        if (await evaluate(expression)) return;
        await sleep(180);
      }
      const detail = await evaluate(`JSON.stringify({
        project: document.querySelector('#projectInput') && document.querySelector('#projectInput').value,
        modal: document.querySelector('#planModal') && !document.querySelector('#planModal').hidden,
        planTitle: document.querySelector('#planTitle') && document.querySelector('#planTitle').value,
        chat: document.querySelectorAll('#chatMessages .msg').length,
        log: (document.querySelector('#progressLog') && document.querySelector('#progressLog').textContent || '').slice(-500)
      })`).catch(() => '{}');
      throw new Error('等待超时：' + label + '\n' + detail);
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
    await waitFor("document.querySelector('#progressStatus') && document.querySelector('#chatPlan')", '应用初始化');

    await evaluate(`(() => {
      const input = document.querySelector('#projectInput');
      input.value = '';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(300);
    const beforeChat = await evaluate(`({
      project: document.querySelector('#projectInput').value,
      messages: document.querySelectorAll('#chatMessages .msg').length
    })`);
    if (beforeChat.project || beforeChat.messages) {
      throw new Error('没有进入无系列草稿状态：' + JSON.stringify(beforeChat));
    }
    await evaluate(`(() => {
      const input = document.querySelector('#chatText');
      input.value = '我想做一部 12 集的都市悬疑短剧，要有海边小城、旧邮局和寄给死者的信。';
      document.querySelector('#chatSend').click();
      return true;
    })()`);
    await waitFor("document.querySelectorAll('#chatMessages .msg.assistant').length >= 1", '聊天回复');
    await waitFor("!document.querySelector('#chatPlan').disabled", '方案按钮可用');
    await evaluate("document.querySelector('#chatPlan').click()");
    await waitFor("!document.querySelector('#planModal').hidden", '制作方案弹窗');
    const planState = await evaluate(`({
      title: document.querySelector('#planTitle').value,
      characters: document.querySelectorAll('#planCharacters .plan-character').length,
      episodes: document.querySelectorAll('#planArc .plan-episode').length,
      stat: document.querySelector('#planEpisodeCount').textContent,
      questions: document.querySelectorAll('#chatMessages .msg.assistant').length
    })`);
    if (planState.title !== '雾港来信') throw new Error('方案标题不正确：' + planState.title);
    if (planState.characters < 3) throw new Error('方案角色没有显示');
    if (planState.episodes !== 12) throw new Error('方案分集数量不正确：' + planState.episodes);
    await screenshot('chat-plan.png');

    await evaluate(`(() => {
      document.querySelector('#planProject').value = ${JSON.stringify(testProject)};
      document.querySelector('#planApply').click();
      return true;
    })()`);
    await waitFor("document.querySelector('#planModal').hidden", '应用方案');
    await waitFor(
      `document.querySelector('#projectInput').value === ${JSON.stringify(testProject)}`,
      '打开新系列'
    );
    await evaluate("document.querySelector('#archiveBtn').click()");
    await waitFor("document.querySelector('#output').textContent.includes('分集计划')", '系列档案写入方案');
    const applied = await evaluate(`({
      project: document.querySelector('#projectInput').value,
      archiveHasPlan: document.querySelector('#output').textContent.includes('分集计划'),
      seriesMeta: (document.querySelector('#chatPlanHint') && document.querySelector('#chatPlanHint').textContent) || ''
    })`);
    await screenshot('chat-plan-applied.png');

    const errors = events
      .filter((event) => event.method === 'Runtime.exceptionThrown')
      .map((event) => event.params.exceptionDetails.text)
      .slice(-5);
    const consoleErrors = events
      .filter(
        (event) =>
          event.method === 'Runtime.consoleAPICalled' &&
          event.params.type === 'error'
      )
      .map((event) => event.params.args.map((arg) => arg.value || arg.description).join(' '))
      .slice(-5);
    if (errors.length) throw new Error('页面异常：' + errors.join(' | '));
    if (consoleErrors.length) throw new Error('控制台错误：' + consoleErrors.join(' | '));

    console.log(JSON.stringify({ ok: true, project: applied.project, planState, errors, consoleErrors }, null, 2));
  } finally {
    if (socket) socket.close();
    browser.kill();
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* 忽略 Edge 临时目录清理失败 */
    }
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
