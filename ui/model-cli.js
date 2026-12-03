// 命令行模型入口：argv = [role, numPredict, promptFile?]，输出模型文本。
// run_pipeline.ps1 通过 SHORTDRAMA_MODEL_CONFIG 固定本次任务的模型快照。
'use strict';

const fs = require('fs');
const adapter = require('./model-adapter');

const role = ['story', 'image', 'video', 'assistant', 'assetlist'].includes(process.argv[2])
  ? process.argv[2]
  : 'story';
const numPredict = Number(process.argv[3]) || 800;
const promptFile = process.argv[4];

function loadProfileSnapshot() {
  const snapshotPath = process.env.SHORTDRAMA_MODEL_CONFIG;
  if (!snapshotPath) return null;
  const text = fs.readFileSync(snapshotPath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(text);
  if (!parsed || !parsed.models || !parsed.models.story) {
    throw new Error('模型快照格式不正确：' + snapshotPath);
  }
  return parsed;
}

async function run(prompt) {
  try {
    const profile = loadProfileSnapshot();
    const text = await adapter.chat(role, prompt.trim(), numPredict, profile || undefined);
    if (!text || !text.trim()) throw new Error('模型返回空内容');
    process.stdout.write(text);
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    const cause = err && err.cause && err.cause.message ? '\n原因：' + err.cause.message : '';
    process.stderr.write(message + cause);
    process.exitCode = 1;
  }
}

if (promptFile) {
  try {
    run(fs.readFileSync(promptFile, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    process.stderr.write(String(err && err.message ? err.message : err));
    process.exitCode = 1;
  }
} else {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    input += chunk;
  });
  process.stdin.on('end', () => run(input));
}
