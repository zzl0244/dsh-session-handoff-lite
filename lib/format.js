/**
 * format.js —— **交接摘要的格式写死在代码里**（不是靠模型自觉）。
 *
 * 设计要点：
 *   1. 工具参数是**结构化**的（background / findings / next / files / constraints），
 *      正文由本模块按固定模板拼装 ⇒ 模型写不出格式外的正文。
 *   2. 交接须知是**固定文案**，逐字不改：
 *      「以上为交接背景，你只需了解，静待用户指令，不得采取任何动作。」
 *      —— 本插件**不自动执行**交接，新会话只承接背景，等用户指令。
 *   3. 校验全部在**副作用之前**完成：不合格直接返回错误，一个会话都不会建。
 *
 * @module dsh-session-handoff-lite/format
 */

/** 交接须知（固定文案，逐字不可改）。 */
export const HANDOFF_PREAMBLE =
  '【交接须知】以上为交接背景，你只需了解，静待用户指令，不得采取任何动作。';

/** 段落标题（固定顺序）。 */
export const SECTION_TITLES = {
  background: '交接背景',
  findings: '已知结论',
  next: '接下来要做',
  files: '关键文件',
  constraints: '约束',
};

/** 背景最少字数（低于此值视为没写背景 ⇒ 不建会话）。 */
export const MIN_BACKGROUND = 20;
/** 标题最长字数。 */
export const MAX_TITLE = 100;

/**
 * 校验交接参数。
 *
 * @param {object} args - 模型给的参数。
 * @returns {{ok: true, value: object} | {ok: false, error: string}}
 *   `ok=false` 时 `error` 是机器可读的错误码。
 */
export function validateHandoffArgs(args) {
  const background = typeof args?.background === 'string' ? args.background.trim() : '';
  if (background === '') return { ok: false, error: 'background-required' };
  if (background.length < MIN_BACKGROUND) {
    return { ok: false, error: `background-too-short: 至少 ${MIN_BACKGROUND} 字，说明任务来龙去脉` };
  }
  const findings = normalizeList(args?.findings);
  if (findings === undefined) return { ok: false, error: 'findings-invalid: 必须是字符串数组' };
  if (findings.length === 0) return { ok: false, error: 'findings-required: 至少写一条已知结论' };
  const next = normalizeList(args?.next);
  if (next === undefined) return { ok: false, error: 'next-invalid: 必须是字符串数组' };
  if (next.length === 0) return { ok: false, error: 'next-required: 至少写一条接下来要做的事' };
  const files = normalizeList(args?.files);
  if (files === undefined) return { ok: false, error: 'files-invalid: 必须是字符串数组' };
  const constraints = normalizeList(args?.constraints);
  if (constraints === undefined) return { ok: false, error: 'constraints-invalid: 必须是字符串数组' };
  let title;
  if (args?.title !== undefined && args?.title !== null) {
    if (typeof args.title !== 'string') return { ok: false, error: 'title-invalid: 必须是字符串' };
    title = args.title.trim();
    if (title.length > MAX_TITLE) return { ok: false, error: `title-too-long: 最多 ${MAX_TITLE} 字` };
    if (title === '') title = undefined;
  }
  return {
    ok: true,
    value: { background, findings, next, files, constraints, title },
  };
}

/**
 * 按固定模板拼装交接正文。
 *
 * @param {object} value - `validateHandoffArgs` 产出的规范化值。
 * @returns {string} 实际投递的正文（须知在前）。
 */
export function buildHandoffText(value) {
  const parts = [HANDOFF_PREAMBLE, '', `## ${SECTION_TITLES.background}`, value.background];
  parts.push('', `## ${SECTION_TITLES.findings}`, ...bullet(value.findings));
  parts.push('', `## ${SECTION_TITLES.next}`, ...bullet(value.next));
  if (value.files.length > 0) parts.push('', `## ${SECTION_TITLES.files}`, ...bullet(value.files));
  if (value.constraints.length > 0) {
    parts.push('', `## ${SECTION_TITLES.constraints}`, ...bullet(value.constraints));
  }
  return parts.join('\n');
}

/**
 * 把字符串数组规范成「去掉空项的数组」。
 *
 * @param {unknown} raw - 候选值。
 * @returns {string[]|undefined} 规范化结果；不是数组或含非字符串项时返回 undefined。
 */
function normalizeList(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return undefined;
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') return undefined;
    const text = item.trim();
    if (text !== '') out.push(text);
  }
  return out;
}

/**
 * 把数组渲染成 Markdown 列表。
 *
 * @param {string[]} items - 条目。
 * @returns {string[]} 行数组。
 */
function bullet(items) {
  return items.map((item) => `- ${item}`);
}
