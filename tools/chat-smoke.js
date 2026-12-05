'use strict';

const base = process.env.BASE || 'http://127.0.0.1:8795';
const project = '聊天方案测试-' + Date.now();

async function request(path, options = {}) {
  const res = await fetch(base + path, options);
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.ok === false) {
    throw new Error((data && data.error) || 'HTTP ' + res.status);
  }
  return data;
}

function post(path, body) {
  return request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const messages = [
    {
      role: 'user',
      content: '我想做一部 12 集的都市悬疑短剧，要有海边小城、旧邮局和寄给死者的信。',
    },
  ];
  const chat = await post('/api/chat', {
    project: '',
    premise: '',
    style: '悬疑推理',
    messages,
  });
  assert(chat.reply.includes('雾港来信'), '聊天回复没有形成具体方向');
  const history = await request('/api/chat-history');
  assert(history.messages.length >= 2, '草稿聊天没有落盘');

  const planData = await post('/api/chat/plan', {
    project: '',
    premise: '',
    style: '悬疑推理',
    messages: history.messages,
  });
  assert(planData.plan && planData.plan.title === '雾港来信', '方案剧名不正确');
  assert(planData.plan.seasonArc.length === 12, '分集计划数量不正确');
  assert(planData.plan.characters.length >= 3, '方案角色数量不正确');
  assert(planData.plan.seasonArc[0].id === 'EP001', '方案集数编号不正确');
  assert(planData.plan.characters[0].name === 'SHEN YAN', '角色对白名没有保留英文名');
  assert(planData.plan.characters[0].displayName === '沈砚', '角色中文名丢失');

  const applied = await post('/api/chat/apply', {
    project,
    plan: planData.plan,
    messages: history.messages,
  });
  assert(applied.created === true, '新系列没有创建');
  assert(applied.series.premise.includes('海边小城雾港'), '系列梗概没有写入');
  assert(applied.series.characters.length >= 3, '角色没有写入系列档案');
  assert(applied.series.plannedEpisodes.length === 12, '分集计划没有写入系列档案');
  assert(applied.series.seasonPlan.logline.includes('寄给死者'), '创作方案没有写入系列档案');
  assert(applied.archive.includes('## 分集计划'), '系列档案 Markdown 没有分集计划');

  const state = await request('/api/state?project=' + encodeURIComponent(project));
  assert(state.project === project, '读取新建系列失败');
  assert(state.chat.length >= 2, '应用方案后聊天记录没有迁移');
  const config = await request('/api/config');
  const summary = (config.series || []).find((item) => item.name === project);
  assert(summary && Number(summary.plannedCount) === 12, '系列摘要没有显示分集计划');

  console.log(
    JSON.stringify(
      {
        ok: true,
        project,
        episodes: planData.plan.seasonArc.length,
        characters: planData.plan.characters.length,
        chatMessages: state.chat.length,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
