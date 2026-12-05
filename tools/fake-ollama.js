'use strict';

const http = require('http');

const port = Number(process.env.FAKE_OLLAMA_PORT || 11435);

function json(res, code, value) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function showrunnerReply(prompt) {
  const wantsPlan = /整理成制作方案/.test(prompt);
  return [
    '可以，先把方向定成一个能连续拍的悬疑短剧：',
    '',
    '**推荐方向：雾港来信**',
    '海边小城连续收到寄给死者的信，邮差沈砚发现每封信都预告了下一位失踪者。为了找回失踪的妹妹，他必须和法医顾遥一起拆开一季的谎言。',
    '',
    '- 主角：沈砚，28 岁，邮差，执拗、怕水，妹妹三年前失踪。',
    '- 对手：顾遥，32 岁，法医，冷静克制，藏着一封没有寄出的信。',
    '- 核心秘密：所有信都来自同一间早已封闭的邮局分拣室。',
    '- 第一季钩子：第一封信的落款，是沈砚自己的笔迹。',
    '',
    wantsPlan
      ? '方向已经够清楚，可以点「整理成制作方案」。'
      : '如果你认可这个方向，我可以继续把 12 集分集和每集钩子排出来；也可以换成“全城停电后，所有人收到同一条语音”的方向。',
  ].join('\n');
}

function planReply(prompt) {
  const startMatch = prompt.match(/本方案从 EP(\d+) 开始，计划 (\d+) 集/);
  const start = startMatch ? Math.max(1, Number(startMatch[1])) : 1;
  const count = startMatch ? Math.max(3, Math.min(30, Number(startMatch[2]))) : 12;
  const arcs = [];
  for (let index = 0; index < count; index += 1) {
    const episode = start + index;
    arcs.push({
      episode,
      title: index === 0 ? '寄给死者的信' : index === count - 1 ? '最后一封回信' : '第 ' + episode + ' 封信',
      summary:
        index === 0
          ? '沈砚在雨夜分拣到一封寄给三年前死者的信，收件地址却是他已封闭的旧家。'
          : index === count - 1
          ? '沈砚在封闭分拣室找到妹妹留下的最后一封信，顾遥必须选择公开真相还是保住他。'
          : '沈砚和顾遥追查第 ' + episode + ' 封信的投递轨迹，发现每个收件人都隐瞒了同一晚的行踪。',
      hook:
        index === 0
          ? '信的落款为什么是沈砚自己的笔迹？'
          : index === count - 1
          ? '妹妹究竟还在不在城里？'
          : '下一封预告信会在谁家门口出现？',
    });
  }
  return JSON.stringify(
    {
      title: '雾港来信',
      logline: '邮差收到寄给死者的信，每封信都预告下一场失踪。',
      premise:
        '海边小城雾港连续出现寄给死者的信。邮差沈砚在最后一封信里看见妹妹的笔迹，被迫与法医顾遥联手追查。每拆开一封信，他们就离城中被封存的那场事故更近一步，也越来越分不清写信的人究竟想救人还是复仇。',
      synopsis:
        '三年前，雾港旧邮局发生一场火灾，沈砚的妹妹沈宁失踪。三年后，沈砚开始收到寄给死者的信，信里准确预告了下一位失踪者。法医顾遥发现所有信封都来自同一间封闭分拣室。两人沿着投递记录追查，牵出市长、旧邮局站长和当年事故幸存者。最终沈砚发现，信件是妹妹留给他的路线图，而顾遥一直知道最后一部分真相。',
      style: '悬疑推理',
      episodeCount: count,
      epSeconds: 36,
      shotSeconds: 6,
      startingState:
        '雾港连雨，旧邮局已经封闭三年。沈砚仍在送信，妹妹沈宁失踪案没有结案，顾遥刚回到城里任职。',
      visualStyle: '冷蓝雨夜、潮湿街道、旧邮局绿色台灯、手持跟拍和近距离特写。',
      notes: '每集结尾都要有一个可验证的新线索，不要只靠惊吓推进。',
      characters: [
        {
          name: 'SHEN YAN',
          displayName: '沈砚',
          aliases: ['小沈', '邮差'],
          role: '主角 / 邮差',
          gender: 'male',
          age: '28',
          build: '清瘦',
          hair: '黑色短发，额前常被雨打湿',
          wardrobe: '深绿色旧邮差雨衣',
          voice: '低沉，说话很轻',
          notes: '左眉有一道旧疤；怕水；妹妹三年前失踪。',
        },
        {
          name: 'GU YAO',
          displayName: '顾遥',
          aliases: ['顾法医'],
          role: '法医 / 搭档',
          gender: 'female',
          age: '32',
          build: '清瘦挺拔',
          hair: '黑发低马尾',
          wardrobe: '灰色长风衣和深色手套',
          voice: '冷静克制',
          notes: '习惯先记录再下判断；藏着一封没有寄出的信。',
        },
        {
          name: 'MAI KE',
          displayName: '麦可',
          aliases: ['麦站长'],
          role: '旧邮局站长',
          gender: 'male',
          age: '51',
          build: '壮实',
          hair: '灰白寸头',
          wardrobe: '洗旧的蓝色邮政制服',
          voice: '沙哑',
          notes: '火灾后拒绝离开旧邮局；知道分拣室钥匙的下落。',
        },
      ],
      seasonArc: arcs,
    },
    null,
    2
  );
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/api/tags') {
      json(res, 200, { models: [{ name: 'fake-qwen' }] });
      return;
    }
    if (req.method === 'POST' && req.url === '/api/chat') {
      const body = await readBody(req);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const user = messages
        .slice()
        .reverse()
        .find((message) => message && message.role === 'user');
      const prompt = String((user && user.content) || '');
      if (process.env.FAKE_LOG_PROMPT) {
        console.log('PROMPT_LEN=' + prompt.length + (prompt.includes('CHAT_PLAN_TASK') ? ' PLAN' : ' CHAT'));
      }
      const content = prompt.includes('CHAT_PLAN_TASK')
        ? planReply(prompt)
        : prompt.includes('SHOWRUNNER_TASK')
        ? showrunnerReply(prompt)
        : 'TITLE: Fake Episode\n1. A concrete beat changes the situation.\n2. Pressure rises.\n3. The ending turns.\nCAST: FAKE ONE, FAKE TWO\nLOCATIONS: ROOM\nPROPS: PHONE\nHOOK: What happens next?\nSTATE: The situation has changed.';
      json(res, 200, {
        model: body.model || 'fake-qwen',
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      });
      return;
    }
    json(res, 404, { error: 'not found' });
  } catch (error) {
    json(res, 500, { error: error.message });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log('fake-ollama listening on ' + port);
});
