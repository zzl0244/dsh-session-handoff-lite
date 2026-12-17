/**
 * preset 继承的**四态**解析（成功 / 不可解析 / 无 Agent / 查询失败，另有 1 个防御态）。
 *
 * 结论来自零成本探针（`../../probe/preset-ctx-probe.mjs`，A1–A7 + B1–B6 全绿）：
 *
 *   - `composedPreset(ctx)` 收的是**Agent 的 scoped ctx**；`exec.agent.ctx` 正是它
 *     （`Agent.ctx = createScope(loopCtx, this).ctx`，其 scope 父键指向 preset generation）。
 *   - 传错 ctx（插件 ctx / 根 ctx）返回 **undefined 且不抛错** ⇒ 静默失败，
 *     所以这里必须显式判空，并把「为什么没继承」写进返回值。
 *   - `inspectCompositions(ctx)` 是公开 API，能区分「Agent 在 preset 组内」
 *     与「Agent 本身是 preset-free 组合」。
 *
 * ⚠️ 一个必须记住的前提：只有 ctx **确定来自 `exec.agent.ctx`** 时，
 * 「composedPreset 为空 ⇒ 该 Agent 没有 preset」才成立。
 * 本模块因此把 ctx 来源写死在调用点（`exec.agent.ctx`），不做任何回退到插件 ctx 的尝试。
 *
 * @module dsh-session-handoff/preset
 */

/**
 * 未继承的原因。
 *
 * ⚠️ **命名口径（2026-11-10 第二轮外部复核第 4 条）**：
 * 旧名 `agent-not-in-preset` 是**过度断言** —— 它把「解析不出 presetId」说成
 * 「该 Agent 没有 preset」。实际上**返回值区分不了**下面这几种情形：
 * ① preset-free 组合；② preset 已卸载（generation 被回收）；
 * ③ Agent 被重绑到别的 generation；④ 用的是默认 preset；
 * 它们全都是「`composedPreset` 空 + `inspectCompositions` 空」。
 * ⇒ 改成中性名 `preset-not-resolvable`：**只说「没解析出来」，不假装能区分原因**。
 */
export const PRESET_REASON = {
  /** 工具在 Agent 之外被调用（`exec.agent` 缺失）。 */
  NO_AGENT: 'no-agent-in-exec',
  /**
   * `exec.agent` 在，但 **`exec.agent.ctx` 不是对象**（宿主改版 / Agent 构造异常）。
   * ⚠️ 与 `no-agent-in-exec` 分开：后者断言「工具在 Agent 之外被调用」，
   * 这一支断言的是「**Agent 在，但拿不到它的 ctx**」—— 两者含义不同，混在一起就是过度断言。
   */
  AGENT_CTX_MISSING: 'agent-ctx-missing',
  /** 解析不出 presetId（原因可能是上面 ①②③④ 之一，**返回值区分不了**）。 */
  NOT_RESOLVABLE: 'preset-not-resolvable',
  /**
   * 组内确有 generation（`inspectCompositions` 非空），但 `composedPreset` **没给出非空字符串**。
   * ⚠️ 可达情形（第四轮复核订正，比旧说法更宽）：
   * ① `mount.presetId` 不是字符串（数据损坏）；
   * ② `composedPreset` 返回**空字符串 `''`**（是字符串但为空 ⇒ 同样落到本支）。
   * ⇒ 判据的准确说法是「**未返回非空字符串，但组内确有 generation**」，
   * 而不是「presetId 不是字符串」。正常宿主几乎不触发 ⇒ 保留它是**防御**：真出现就记缺陷。
   */
  INCONSISTENT: 'inconsistent',
  /**
   * 查询本身失败。
   * ⚠️ 这一支**混装**了多种返回值区分不了的情形：服务缺失 / `composedPreset` 抛错 /
   * `inspectCompositions` 抛错 / generation 数据损坏。
   * 原始错误在**返回对象的 `error` 属性**里如实回传（插件再把它放进工具返回的 `presetError` 字段）。
   */
  LOOKUP_FAILED: 'lookup-failed',
};

/**
 * 解析调用方会话当前生效的 preset。
 *
 * @param {object|undefined} presets - `agentPresets` 服务（宿主 preset 注册表）。
 * @param {object|undefined} exec - 工具执行上下文（只用 `exec.agent.ctx`）。
 * @returns {{inherited: boolean, preset: string|undefined, reason: string|undefined, compositions: Array<object>}}
 *   `inherited` 为真时 `preset` 是 presetId；为假时 `reason` 说明原因。
 */
export function resolvePreset(presets, exec) {
  const agent = exec?.agent;
  if (agent === undefined || agent === null) {
    return { inherited: false, preset: undefined, reason: PRESET_REASON.NO_AGENT, compositions: [] };
  }
  const agentCtx = agent.ctx;
  if (agentCtx === undefined || agentCtx === null || typeof agentCtx !== 'object') {
    // Agent 在，但拿不到它的 ctx ⇒ 与「工具在 Agent 之外被调用」**分开报**（别过度断言）
    return { inherited: false, preset: undefined, reason: PRESET_REASON.AGENT_CTX_MISSING, compositions: [] };
  }
  if (presets === undefined || typeof presets.composedPreset !== 'function') {
    return { inherited: false, preset: undefined, reason: PRESET_REASON.LOOKUP_FAILED, compositions: [] };
  }
  let composed;
  let compositions = [];
  try {
    composed = presets.composedPreset(agentCtx);
    if (typeof presets.inspectCompositions === 'function') {
      const listed = presets.inspectCompositions(agentCtx);
      if (Array.isArray(listed)) compositions = listed;
    }
  } catch (error) {
    return {
      inherited: false,
      preset: undefined,
      reason: PRESET_REASON.LOOKUP_FAILED,
      compositions: [],
      error: String(error?.message ?? error),
    };
  }
  if (typeof composed === 'string' && composed !== '') {
    return { inherited: true, preset: composed, reason: undefined, compositions };
  }
  if (compositions.length > 0) {
    // 有组合记录却拿不到字符串 presetId ⇒ 服务端数据异常（正常宿主几乎不可达），记缺陷不放过。
    return { inherited: false, preset: undefined, reason: PRESET_REASON.INCONSISTENT, compositions };
  }
  // 解析不出来。⚠️ 具体是「preset-free / 已卸载 / 被重绑 / 默认 preset」中的哪一种，
  // **返回值区分不了** ⇒ 用中性 reason，不做过度断言。
  return { inherited: false, preset: undefined, reason: PRESET_REASON.NOT_RESOLVABLE, compositions };
}
