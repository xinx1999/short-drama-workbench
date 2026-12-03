'use strict';

const base = process.env.BASE || 'http://127.0.0.1:8789';
const project = process.env.PROJECT || '队列测试';
const count = Number(process.env.COUNT || 3);
const cancelAfter = Number(process.env.CANCEL_AFTER || 0);
const secondProject = process.env.SECOND_PROJECT || '';
const retry = Number(process.env.RETRY || 0);
const continueOnError = process.env.CONTINUE === '1';

async function api(path, options = {}) {
  const res = await fetch(base + path, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

function brief(job) {
  if (!job) return '-';
  return job.project + '/' + (job.ep || job.startEp || 'next') + ':' + job.status;
}

async function poll(label, limit = 30) {
  for (let index = 0; index < limit; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    const progress = await api('/api/progress');
    const data = progress.data || {};
    console.log(
      label,
      'running=' + Boolean(data.running),
      'active=' + brief(data.active),
      'queue=' + (data.queue || []).map(brief).join(',') || '-',
      'recent=' + (data.recent || []).slice(0, 4).map(brief).join(',')
    );
    if (cancelAfter && index === cancelAfter) {
      const canceled = await api('/api/cancel', {
        method: 'POST',
        body: JSON.stringify({ batch: true }),
      });
      console.log(label, 'cancel', canceled.status, canceled.data && canceled.data.canceled);
    }
    if (!data.running) return data;
  }
  return null;
}

(async () => {
  const enqueued = await api('/api/episode', {
    method: 'POST',
    body: JSON.stringify({
      project,
      premise: 'A deterministic fake premise for queue smoke testing.',
      style: '悬疑推理',
      epSeconds: 36,
      shotSeconds: 6,
      count,
      mode: 'first',
      retry,
      continueOnError,
    }),
  });
  console.log('enqueue', enqueued.status, JSON.stringify(enqueued.data, null, 2));

  if (secondProject) {
    const second = await api('/api/episode', {
      method: 'POST',
      body: JSON.stringify({
        project: secondProject,
        premise: 'Second fake series.',
        style: '都市现实',
        epSeconds: 36,
        shotSeconds: 6,
        count: 2,
        mode: 'first',
        retry: 0,
      }),
    });
    console.log('enqueue-second', second.status, JSON.stringify(second.data, null, 2));
  }

  const final = await poll('poll');
  console.log('final', JSON.stringify(final && { running: final.running, recent: final.recent }, null, 2));

  for (const name of [project, secondProject].filter(Boolean)) {
    const state = await api('/api/state?project=' + encodeURIComponent(name));
    console.log(
      'state',
      name,
      (state.data && state.data.episodes || []).map((item) => item.id).join(','),
      'incomplete=' + ((state.data && state.data.incomplete) || []).join(',')
    );
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
