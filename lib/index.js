/**
 * dsh-session-handoff-lite —— **极简交接插件**。
 *
 * 只做一件事：
 *   在**当前会话所在的工作区**里建一个**同级的新会话**（不是子进程、不是子智能体），
 *   并把一段**格式固定**的交接摘要投递进去。
 *
 * 新会话收到的是**背景**，不是任务：固定须知写着
 *   「以上为交接背景，你只需了解，静待用户指令，不得采取任何动作。」
 *   ⇒ 交接**不会自动执行**，也不会出现「交接完还在持续下达指令」的现象。
 *
 * 刻意**不做**的事（保持极简，也是这次事故的教训）：
 *   · 不做 `send` / 回程 —— 唯一的跨会话投递就是建所时那一次；
 *   · 不做会话寻址（list/search）—— 不给「随手找到别的会话投消息」留口子；
 *   · 不做目录锁 / 任务台账 / 线程 —— 与交接无关。
 *
 * 零外部依赖：只 import `node:*` 与本包自己的文件。
 *
 * @module dsh-session-handoff-lite
 */

import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defineTool } from './toolkit.js';
import { resolvePreset } from './preset.js';
import { validateHandoffArgs, buildHandoffText, HANDOFF_PREAMBLE } from './format.js';
import { registryOf, findWorkspaceForPath, describeWorkspaces } from './workspace.js';

/** 插件 id（必须与 cordis.patch.yml 里 insert 的 id 一致）。 */
export const name = 'session-handoff-lite';

/** 宿主里要注入的服务。 */
export const inject = ['tools', 'sessionController'];

/**
 * 启动探针的落点（插件被 apply 时写一行；探针失败不影响插件）。
 *
 * 跟随 `DSH_HOME`，未设置时退回用户主目录下的 `.dsh`，不写死任何机器路径。
 */
const PROBE_DIR = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'state', 'dsh-session-handoff-lite');

/** 预览长度上限（字符）。 */
const PREVIEW_LIMIT = 1200;
/** 投递等待上限（毫秒）。 */
const PROMPT_TIMEOUT_MS = 30_000;

/**
 * 注册 `handoff` 工具。
 *
 * @param {object} ctx - 插件上下文。
 */
export function apply(ctx) {
  markLoaded();
  ctx.tools.register(defineTool({
    name: 'handoff',
    description:
      '把当前会话的上下文交接出去：在**当前工作区**新建一个**同级会话**（不是子进程、不是子智能体），' +
      '并投递一段格式固定的交接摘要。' +
      '用途：当前会话上下文过长时，把「背景 / 已知结论 / 接下来要做」一次性交出去。' +
      '⚠️ 交接**不自动执行** —— 新会话只承接背景，会静待用户指令。' +
      '参数必须按固定格式填：background（任务来龙去脉，≥20 字）、findings（已知结论，≥1 条）、' +
      'next（接下来要做的事，≥1 条）、files（关键文件路径，可选）、constraints（约束与禁忌，可选）、' +
      'title（新会话标题，可选）。' +
      '本工具**只建会话 + 投递一次**：没有回程、不能对同一个会话反复投递、也不能建到别的工作区。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['background', 'findings', 'next'],
      properties: {
        background: {
          type: 'string',
          description: '交接背景：任务是什么、怎么来的、走到哪一步了。至少 20 字。',
        },
        findings: {
          type: 'array',
          items: { type: 'string' },
          description: '已知结论：已经查明/已经做完的事，每条一行。至少 1 条。',
        },
        next: {
          type: 'array',
          items: { type: 'string' },
          description: '接下来要做：接手方该做的事，每条一行。至少 1 条。',
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: '关键文件路径：接手方大概率要碰的文件。可选。',
        },
        constraints: {
          type: 'array',
          items: { type: 'string' },
          description: '约束与禁忌：不能碰什么、必须遵守什么。可选。',
        },
        title: {
          type: 'string',
          description: '新会话标题（方便在 GUI 里认出来）。可选。',
        },
        dryRun: {
          type: 'boolean',
          description: '只回报将要投递的正文，不建会话也不发消息。可选。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', description: '是否成功建会话并投递。' },
          dryRun: { type: 'boolean', description: '是否只是预演。' },
          sessionId: { type: 'string', description: '新建的同级会话 ID。' },
          title: { type: 'string', description: '新会话标题（改名成功时）。' },
          workspaceApplied: { type: 'string', description: '新会话归入的工作区 ID。' },
          workspaceHow: { type: 'string', description: '归组方式：auto-cwd = 按当前会话工作目录自动归组。' },
          workspaceHint: { type: 'string', description: '没归上组时的补救提示。' },
          prompted: { type: 'boolean', description: '消息是否已确认投递。' },
          promptPreview: { type: 'string', description: '实际投递的正文预览（含交接须知）。' },
          promptLength: { type: 'number', description: '实际投递的正文长度。' },
          requestId: { type: 'string', description: '本次投递的幂等键（重试请复用它）。' },
          error: { type: 'string', description: '前置校验失败（此时零副作用，没有建任何会话）。' },
          titleError: { type: 'string', description: '改名失败的原因（不影响交接本身）。' },
          promptError: { type: 'string', description: '投递失败的原因（会话可能已建好）。' },
        },
      },
      render: (args, value) => {
        const lines = [];
        if (value.error !== undefined) lines.push(`交接未执行：${value.error}`);
        if (value.dryRun === true) lines.push('预演：没有建会话，也没有发消息');
        if (value.sessionId !== undefined) lines.push(`新会话 ${value.sessionId}`);
        if (value.title !== undefined) lines.push(`标题 ${value.title}`);
        if (value.workspaceApplied !== undefined) {
          lines.push(`归组工作区 ${value.workspaceApplied}（${value.workspaceHow ?? 'auto-cwd'}）`);
        }
        if (value.workspaceHint !== undefined) lines.push(`⚠️ ${value.workspaceHint}`);
        if (value.prompted === true) lines.push('交接摘要已投递（新会话静待用户指令）');
        if (value.promptError !== undefined) lines.push(`⚠️ 投递未确认：${value.promptError}`);
        if (value.titleError !== undefined) lines.push(`⚠️ 改名失败：${value.titleError}`);
        if (value.promptPreview !== undefined) lines.push('', value.promptPreview);
        return lines.map((line) => ({ type: 'text', text: line }));
      },
    },
    async execute(args, exec) {
      return runHandoff(ctx, args, exec);
    },
  }));
}

/**
 * 交接主体。
 *
 * @param {object} ctx - 插件上下文。
 * @param {object} args - 模型给的参数。
 * @param {object} exec - 工具执行上下文。
 * @returns {Promise<object>} 返回对象（字段与 output.schema 一致）。
 */
export async function runHandoff(ctx, args, exec) {
  const dryRun = args?.dryRun === true;
  const requestId = `session-handoff-lite:${randomUUID()}`;
  const base = {
    ok: false,
    dryRun,
    prompted: false,
    requestId,
    promptPreview: '',
    promptLength: 0,
  };

  // ── 前置校验：不合格就一个会话都不建 ──────────────────────────────
  const checked = validateHandoffArgs(args);
  if (checked.ok !== true) {
    return { ...base, error: checked.error };
  }
  const value = checked.value;

  // ── 正文（格式写死；须知固定文案） ───────────────────────────────
  const deliverText = buildHandoffText(value);
  base.promptPreview = preview(deliverText);
  base.promptLength = deliverText.length;

  // 调用方的工作目录（**继承当前会话工作区**）与 preset
  const callerCwd = typeof exec?.agent?.session?.header?.cwd === 'string'
    ? exec.agent.session.header.cwd
    : undefined;
  const presetInfo = resolvePreset(ctx.get('agentPresets'), exec);

  if (dryRun) {
    return {
      ...base,
      ok: true,
      ...(callerCwd === undefined ? {} : { workspaceHow: 'auto-cwd' }),
    };
  }

  // ── 工作区归属：按当前会话 cwd 自动归组 ──────────────────────────
  const registry = registryOf(ctx);
  let workspaceId;
  let workspaceHow;
  if (callerCwd !== undefined) {
    const matched = await findWorkspaceForPath(registry, callerCwd);
    if (matched !== undefined) {
      workspaceId = matched.id;
      workspaceHow = 'auto-cwd';
    }
  }
  const result = {
    ...base,
    ...(workspaceId === undefined ? {} : { workspaceApplied: workspaceId, workspaceHow }),
    ...(workspaceId === undefined
      ? {
          workspaceHint:
            `当前目录没有对应的已登记 workspace，新会话会落在「未分组」` +
            `（已登记：${describeWorkspaces(registry)}）。`,
        }
      : {}),
  };

  // ── 建会话（**同级顶层会话**：sessionController.create，不是 subagent） ──
  let created;
  try {
    created = await ctx.sessionController.create({
      ...(workspaceId === undefined
        ? (callerCwd === undefined ? {} : { cwd: callerCwd })
        : { workspaceId }),
      ...(presetInfo.inherited && presetInfo.preset !== undefined
        ? { agentPreset: presetInfo.preset }
        : {}),
    });
  } catch (error) {
    return { ...result, error: `create-failed: ${messageOf(error)}` };
  }
  const sessionId = created.sessionId;
  result.sessionId = sessionId;
  result.ok = true;

  // ── 改名（失败不影响交接本身） ───────────────────────────────────
  if (value.title !== undefined) {
    try {
      const renamed = await ctx.sessionController.rename({ sessionId, title: value.title });
      if (typeof renamed?.title === 'string') result.title = renamed.title;
    } catch (error) {
      result.titleError = messageOf(error);
    }
  }

  // ── 投递（detached signal：永不 abort；独立等待上限） ─────────────
  try {
    const outcome = await withDeadline(
      ctx.sessionController.prompt(
        {
          requestId,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: deliverText }],
        },
        detachedSignal(),
      ),
      PROMPT_TIMEOUT_MS,
    );
    if (outcome.timedOut) {
      result.promptError =
        `投递超时（${PROMPT_TIMEOUT_MS}ms，未确认送达；宿主可能仍在投递）。` +
        `先查后判：用返回的 sessionId 确认是否已送达；` +
        `确需重试请复用同一 requestId（${requestId}），不要新建会话`;
    } else {
      result.prompted = true;
      // ── v2：通知「会话回收站」把旧会话排队入站（单向事件，无依赖） ──
      // 只有「交接会话已建好」且「交接正文确认投递」才发；
      // 投递超时/异常时 prompted 仍为 false 且照常 return ⇒ 不会误入站（到期会真删）。
      // ⚠️ 调用方会话 id 的来源已核对：本文件第 176 行就在用
      //    `exec?.agent?.session?.header?.cwd` 取调用方的工作目录 ⇒ 同一个 header 上的
      //    `.id` 就是调用方会话 id（devkit patches/handoff-lite.md §4 的待确认项已确证）。
      const callerSessionId = exec?.agent?.session?.header?.id
      if (result.ok === true
          && typeof callerSessionId === 'string' && callerSessionId !== ''
          && callerSessionId !== sessionId) {
        try {
          ctx.emit('session-handoff-lite/handoff-completed', {
            callerSessionId,
            newSessionId: sessionId,
            requestId,
            prompted: true,
          })
        } catch { /* 回收站不在场也不能让交接失败 */ }
      }
    }
  } catch (error) {
    result.promptError = messageOf(error);
  }
  return result;
}

/**
 * 启动探针：插件被 apply 时写一行（证明「插件真的挂上了」）。
 *
 * 起因：2026-11-11 装完第一版后，插件进了 patch 树、启动日志也无报错，
 * 但工具始终不出现 —— **静默失败**。有了这行日志，下次一眼就能分辨
 * 「没加载」与「加载了但工具没注册」。
 *
 * @returns {void}
 */
function markLoaded() {
  try {
    mkdirSync(PROBE_DIR, { recursive: true });
    appendFileSync(
      `${PROBE_DIR}/loaded.log`,
      `${new Date().toISOString()} pid=${process.pid} name=${name} tools=handoff\n`,
    );
  } catch {
    // 探针失败不影响插件本身
  }
}

/**
 * 永不 abort 的 signal（投递不该因为调用方回合结束而中断）。
 *
 * @returns {AbortSignal} 信号。
 */
function detachedSignal() {
  return new AbortController().signal;
}

/**
 * 给 promise 加超时。
 *
 * @param {Promise<unknown>} promise - 待等待的 promise。
 * @param {number} timeoutMs - 上限毫秒数。
 * @returns {Promise<{timedOut: boolean, value?: unknown}>}
 */
export async function withDeadline(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      Promise.resolve(promise).then((value) => ({ timedOut: false, value })),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {string} text - 原文。
 * @returns {string} 预览（过长时截断）。
 */
function preview(text) {
  if (text.length <= PREVIEW_LIMIT) return text;
  return `${text.slice(0, PREVIEW_LIMIT)}…（共 ${text.length} 字）`;
}

/**
 * @param {unknown} error - 捕获到的错误。
 * @returns {string} 可读说明。
 */
function messageOf(error) {
  if (error === undefined || error === null) return 'unknown error';
  if (typeof error === 'string') return error;
  return String(error.message ?? error);
}

export { HANDOFF_PREAMBLE };
