/**
 * dsh-session-handoff-lite 单测。
 *
 * 覆盖三条主线：
 *   1. **零副作用的前置校验** —— 不合格时一个会话都不建；
 *   2. **格式写死** —— 正文由代码拼装，须知文案逐字固定；
 *   3. **只建同级会话 + 投递一次** —— 没有 send、没有回程、没有寻址。
 *
 * 运行：node --test test/*.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runHandoff } from '../lib/index.js';
import { validateHandoffArgs, buildHandoffText, HANDOFF_PREAMBLE } from '../lib/format.js';
import { describeWorkspaces, findWorkspaceForPath } from '../lib/workspace.js';

const CWD = join(tmpdir(), 'dsh-session-handoff-lite-test');

/** 合法的最小参数集。 */
const GOOD = {
  background: '把 DSH 插件卸载方案写完并交给外部评审，已经写完并等待结论。',
  findings: ['方案文档已落盘 docs/UNPLUG-BUS-PLAN.md', '两份外部评审意见已读'],
  next: ['按评审意见修订方案', '改完后再执行卸载'],
};

/**
 * 造一个假的插件上下文。
 *
 * @param {object} [opts] - 覆盖点。
 * @returns {object} ctx。
 */
function makeCtx(opts = {}) {
  const calls = { create: [], prompt: [], rename: [] };
  const ctx = {
    calls,
    get: (name) => (name === 'workspaceRegistry' ? opts.registry : undefined),
    tools: { register: () => {} },
    sessionController: {
      create: async (request) => {
        calls.create.push(request);
        if (opts.createThrows) throw new Error(opts.createThrows);
        return { sessionId: 'sess-new-1', agentPreset: 'standard' };
      },
      prompt: async (request) => {
        calls.prompt.push(request);
        if (opts.promptThrows) throw new Error(opts.promptThrows);
        return {};
      },
      rename: async (request) => {
        calls.rename.push(request);
        if (opts.renameThrows) throw new Error(opts.renameThrows);
        return { title: request.title };
      },
    },
  };
  return ctx;
}

/** 假的工具执行上下文。 */
const EXEC = { agent: { id: 'agent-1', session: { id: 'sess-1', header: { cwd: CWD } } } };

// ── 1. 前置校验：零副作用 ────────────────────────────────────────────

test('缺 background ⇒ 报错且不建任何会话', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, { findings: ['x'], next: ['y'] }, EXEC);
  assert.match(result.error, /background-required/);
  assert.equal(ctx.calls.create.length, 0);
  assert.equal(ctx.calls.prompt.length, 0);
  assert.equal(result.ok, false);
});

test('background 太短 ⇒ 报错且零副作用', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, { ...GOOD, background: '太短' }, EXEC);
  assert.match(result.error, /background-too-short/);
  assert.equal(ctx.calls.create.length, 0);
});

test('findings 为空 ⇒ 报错且零副作用', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, { ...GOOD, findings: [] }, EXEC);
  assert.match(result.error, /findings-required/);
  assert.equal(ctx.calls.create.length, 0);
});

test('next 为空 ⇒ 报错且零副作用', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, { ...GOOD, next: [] }, EXEC);
  assert.match(result.error, /next-required/);
  assert.equal(ctx.calls.create.length, 0);
});

test('findings 含非字符串 ⇒ 报错且零副作用', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, { ...GOOD, findings: ['ok', 42] }, EXEC);
  assert.match(result.error, /findings-invalid/);
  assert.equal(ctx.calls.create.length, 0);
});

test('title 超长 ⇒ 报错且零副作用', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, { ...GOOD, title: 'x'.repeat(200) }, EXEC);
  assert.match(result.error, /title-too-long/);
  assert.equal(ctx.calls.create.length, 0);
});

// ── 2. 格式写死 ─────────────────────────────────────────────────────

test('交接须知是固定文案，逐字一致', () => {
  assert.equal(
    HANDOFF_PREAMBLE,
    '【交接须知】以上为交接背景，你只需了解，静待用户指令，不得采取任何动作。',
  );
});

test('正文按固定模板拼装：须知在前 + 五个段落 + 列表', () => {
  const checked = validateHandoffArgs({ ...GOOD, files: ['a.ts'], constraints: ['别重启'] });
  assert.equal(checked.ok, true);
  const text = buildHandoffText(checked.value);
  assert.ok(text.startsWith(HANDOFF_PREAMBLE));
  assert.match(text, /## 交接背景/);
  assert.match(text, /## 已知结论/);
  assert.match(text, /## 接下来要做/);
  assert.match(text, /## 关键文件/);
  assert.match(text, /## 约束/);
  assert.match(text, /- 别重启/);
  assert.ok(text.indexOf('## 交接背景') < text.indexOf('## 已知结论'));
});

test('可选段落缺省时不出现（不留空标题）', () => {
  const checked = validateHandoffArgs(GOOD);
  const text = buildHandoffText(checked.value);
  assert.doesNotMatch(text, /## 关键文件/);
  assert.doesNotMatch(text, /## 约束/);
});

// ── 3. 建同级会话 + 投递一次 ─────────────────────────────────────────

test('dryRun ⇒ 不建会话也不投递，但能预览正文', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, { ...GOOD, dryRun: true }, EXEC);
  assert.equal(ctx.calls.create.length, 0);
  assert.equal(ctx.calls.prompt.length, 0);
  assert.ok(result.promptPreview.includes(HANDOFF_PREAMBLE));
});

test('成功路径：建同级会话 + 投递一次，返回 sessionId', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, GOOD, EXEC);
  assert.equal(result.ok, true);
  assert.equal(result.prompted, true);
  assert.equal(result.sessionId, 'sess-new-1');
  assert.equal(ctx.calls.create.length, 1);
  assert.equal(ctx.calls.prompt.length, 1);
});

test('建会话用的是 sessionController.create（不是子进程/子智能体）', async () => {
  const ctx = makeCtx();
  await runHandoff(ctx, GOOD, EXEC);
  assert.deepEqual(Object.keys(ctx.calls.create[0]).sort(), ['cwd']);
  assert.equal(ctx.calls.create[0].cwd, CWD);
});

test('当前目录命中已登记工作区 ⇒ 传 workspaceId 归组', async () => {
  const registry = {
    list: () => [{ id: 'ws-1', title: '工作区', path: CWD }],
  };
  const ctx = makeCtx({ registry });
  const result = await runHandoff(ctx, GOOD, EXEC);
  assert.deepEqual(ctx.calls.create[0], { workspaceId: 'ws-1' });
  assert.equal(result.workspaceApplied, 'ws-1');
  assert.equal(result.workspaceHow, 'auto-cwd');
});

test('没命中工作区 ⇒ 退回只传 cwd，并给归组提示', async () => {
  const registry = { list: () => [{ id: 'ws-2', title: '别的', path: '/tmp/elsewhere' }] };
  const ctx = makeCtx({ registry });
  const result = await runHandoff(ctx, GOOD, EXEC);
  assert.equal(ctx.calls.create[0].cwd, CWD);
  assert.match(result.workspaceHint, /未分组/);
});

test('投递正文就是拼装出来的那份（含须知）', async () => {
  const ctx = makeCtx();
  await runHandoff(ctx, GOOD, EXEC);
  const request = ctx.calls.prompt[0];
  assert.equal(request.sessionId, 'sess-new-1');
  assert.equal(request.mode, 'queue');
  assert.ok(request.content[0].text.startsWith(HANDOFF_PREAMBLE));
  assert.match(request.requestId, /^session-handoff-lite:/);
});

test('只有一次投递：插件没有第二次投递给别的会话的路径', async () => {
  const ctx = makeCtx();
  await runHandoff(ctx, GOOD, EXEC);
  assert.equal(ctx.calls.prompt.length, 1);
  // 全部投递都指向同一个新建会话（不存在"再投给某个已有会话"）
  assert.ok(ctx.calls.prompt.every((r) => r.sessionId === 'sess-new-1'));
});

test('改名成功 ⇒ 返回标题', async () => {
  const ctx = makeCtx();
  const result = await runHandoff(ctx, { ...GOOD, title: '交接：卸载 bus' }, EXEC);
  assert.equal(ctx.calls.rename[0].title, '交接：卸载 bus');
  assert.equal(result.title, '交接：卸载 bus');
});

test('改名失败 ⇒ 只报 titleError，不影响交接本身', async () => {
  const ctx = makeCtx({ renameThrows: 'rename boom' });
  const result = await runHandoff(ctx, { ...GOOD, title: 'x' }, EXEC);
  assert.match(result.titleError, /rename boom/);
  assert.equal(result.prompted, true);
  assert.equal(result.ok, true);
});

test('建会话失败 ⇒ 报 create-failed，不投递', async () => {
  const ctx = makeCtx({ createThrows: 'create boom' });
  const result = await runHandoff(ctx, GOOD, EXEC);
  assert.match(result.error, /create-failed: create boom/);
  assert.equal(ctx.calls.prompt.length, 0);
});

test('投递失败 ⇒ 如实报 promptError，且会话已建（sessionId 仍返回）', async () => {
  const ctx = makeCtx({ promptThrows: 'prompt boom' });
  const result = await runHandoff(ctx, GOOD, EXEC);
  assert.match(result.promptError, /prompt boom/);
  assert.equal(result.prompted, false);
  assert.equal(result.sessionId, 'sess-new-1');
});

// ── DSH 0.4.0 workspace v3 ──────────────────────────────────────────
test('DSH 0.4.0 workspace v3：默认环境主目录命中 ⇒ 传 workspaceId，提示不含 undefined', async () => {
  const registry = {
    list: () => [{ id: 'ws-3', title: '新版', defaultEnvironmentId: 'env-3' }],
    environments: { mainDirectory: (id) => (id === 'env-3' ? CWD : '/nope') },
  };
  const ctx = makeCtx({ registry });
  const result = await runHandoff(ctx, GOOD, EXEC);
  assert.deepEqual(ctx.calls.create[0], { workspaceId: 'ws-3' });
  assert.equal(result.workspaceApplied, 'ws-3');
  const text = describeWorkspaces(registry);
  assert.match(text, /ws-3\s\|\s新版\s\|\s/);
  assert.doesNotMatch(text, /undefined/);
});

test('DSH 0.4.0 resolveByPath 优先：命中时直接返回该工作区', async () => {
  const workspace = { id: 'ws-4', title: '解析命中', defaultEnvironmentId: 'env-4' };
  const registry = {
    list: () => [workspace],
    environments: { mainDirectory: () => '/elsewhere' },
    resolveByPath: async (p) => (p === CWD ? workspace : undefined),
  };
  const found = await findWorkspaceForPath(registry, CWD);
  assert.equal(found, workspace);
});
