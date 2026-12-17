/**
 * workspace.js —— 新会话的工作区归属（**继承当前会话所在工作区**）。
 *
 * 背景（来自旧 handoff 的实测教训）：
 *   · 宿主只在 `session.create` 传了 `workspaceId` 时才 `attachSession`；
 *     只传 `cwd` 建出来的会话**不在任何工作区的 sessionIds 里** ⇒ GUI 落「未分组」。
 *   · 所以这里的做法是：先按**调用方 cwd** 在注册表里找同名工作区，找到就传
 *     `workspaceId`；找不到才退回只传 `cwd`（并在返回里如实说明会落「未分组」）。
 *
 * 本模块与旧 handoff 的同名逻辑等价，但只保留「按路径自动归组」这一条
 * （用户拍板：新会话一律建在**当前会话工作区**，不接受外部指定别的 workspace）。
 *
 * @module dsh-session-handoff-lite/workspace
 */

/**
 * 取宿主的 workspace 注册表（拿不到就退化成 undefined ⇒ 不归组）。
 *
 * @param {object} ctx - 插件上下文。
 * @returns {object|undefined} 注册表。
 */
export function registryOf(ctx) {
  try {
    const found = typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
    return found ?? ctx?.workspaceRegistry;
  } catch {
    return ctx?.workspaceRegistry;
  }
}

/**
 * 列出已登记的工作区（拿不到就空数组）。
 *
 * @param {object|undefined} registry - workspace 注册表。
 * @returns {Array<object>} 工作区实体数组。
 */
function listOf(registry) {
  if (registry === undefined || typeof registry.list !== 'function') return [];
  try {
    return registry.list();
  } catch {
    return [];
  }
}

/**
 * 找出路径正好等于该目录的已登记工作区（用于「按 cwd 自动归组」）。
 *
 * @param {object|undefined} registry - workspace 注册表。
 * @param {string} cwd - 会话工作目录。
 * @returns {Promise<object|undefined>} 工作区实体。
 */
export async function findWorkspaceForPath(registry, cwd) {
  if (registry === undefined || typeof cwd !== 'string' || cwd === '') return undefined;
  const exact = listOf(registry).find((item) => item.path === cwd);
  if (exact !== undefined) return exact;
  if (typeof registry.resolveByPath === 'function') {
    try {
      return (await registry.resolveByPath(cwd)) ?? undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * 把已登记工作区列成一行，给错误/提示文案用。
 *
 * @param {object|undefined} registry - workspace 注册表。
 * @returns {string} 可读列表。
 */
export function describeWorkspaces(registry) {
  const list = listOf(registry);
  if (list.length === 0) return '（没有已登记的 workspace）';
  return list.map((item) => `${item.id} | ${item.title ?? '(未命名)'} | ${item.path}`).join('； ');
}
