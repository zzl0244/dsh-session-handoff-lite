# dsh-session-handoff-lite

> **极简交接插件**：在当前会话的工作区里建一个**同级会话**，投递一段**格式固定**的交接摘要。
> 交接**不自动执行** —— 新会话只承接背景，静待用户指令。

[English](README.en.md)

## 为什么是「极简」

跨会话投递能力一旦做全（寻址 + send + 台账），很容易重新长出「交接完还在持续下达指令」的膨胀。
所以本插件只留**一件事**：

| 能力 | 有无 |
|---|---|
| 在当前工作区建**同级**会话（`sessionController.create`，不是子进程/子智能体） | ✅ |
| 投递一次格式固定的交接摘要 | ✅ |
| `send` / 回程（往别的会话再投消息） | ❌ |
| 会话寻址（list / search 别的会话） | ❌ |
| 目录锁 / 任务台账 / 线程 | ❌ |

⇒ 结构上就没有「反复投送」的表达方式。

## 工具契约

工具名：`handoff`（只有一个）。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `background` | string | ✅ | 交接背景：任务是什么、怎么来的、走到哪步。**≥20 字** |
| `findings` | string[] | ✅ | 已知结论：已查明/已做完的事。**≥1 条** |
| `next` | string[] | ✅ | 接下来要做的事。**≥1 条** |
| `files` | string[] | — | 关键文件路径 |
| `constraints` | string[] | — | 约束与禁忌 |
| `title` | string | — | 新会话标题（便于 GUI 认出来） |
| `dryRun` | boolean | — | 只预览正文，不建会话不投递 |

**格式是代码写死的**：正文由 `lib/format.js` 按固定模板拼装，模型填不出格式外的内容。
校验在副作用之前完成 ⇒ 参数不合格时**一个会话都不会建**。

投递正文固定以这句开头：

```
【交接须知】以上为交接背景，你只需了解，静待用户指令，不得采取任何动作。
```

## 行为

1. 校验参数（不合格 ⇒ 零副作用返回 `error`）；
2. 取当前会话的 cwd ⇒ 在 workspace 注册表里按路径命中 ⇒ 传 `workspaceId` 建会话（**GUI 分组正确**，不会落「未分组」）；
3. `sessionController.create` 建**同级顶层会话**（继承调用方 preset，拿不到就用部署默认）；
4. `rename` 改标题（失败只报 `titleError`，不影响交接）；
5. `prompt` 投递摘要（幂等键 `requestId` 随返回回显，**未确认送达时重试要复用它、不要新建会话**）。

### 交接完成事件

第 5 步**确认投递成功之后**，额外发一个单向事件：

```
session-handoff-lite/handoff-completed
  { callerSessionId, newSessionId, requestId, prompted: true }
```

- 用途：告诉「会话回收站」插件旧会话可以排队入站了。
- 边界：**只发通知、不发指令**；投递超时/异常/建会话失败 ⇒ **不发**；
  `ctx.emit` 包在 try/catch 里 ⇒ 没有订阅方也不影响交接。

## 安装

### 方式一：从 GitHub 仓库安装（推荐）

在 DSH 里用插件管理器安装，target 填仓库地址（`plugin_manager` 的 `install_bundle`）：

```
git+https://github.com/zzl0244/dsh-session-handoff-lite.git
```

或者直接用 CLI（转发给 pnpm）：

```bash
dsh plugin --profile web add git+https://github.com/zzl0244/dsh-session-handoff-lite.git
```

装完后确认该 bundle 已在 profile 的 `dsh.profile.bundles` 里被选中；插件是启动期加载的，
**首次安装需要重启 DSH** 才生效。

### 方式二：本地目录安装

先 clone 或拷贝本仓库，再在插件管理器里「Add plugin」指向本目录（含 `package.json` 与
`cordis.patch.yml` 的那一层）。


### 局域网直连（NAS 包仓库，不需要外网）

同一局域网内可以直接从 NAS 上的只读包仓库拉预编译包（**不碰 GitHub、不碰 npm**）：

```bash
dsh plugin --profile web add http://192.168.2.108:8901/dsh-session-handoff-lite-0.1.0.tgz
```

## 卸载

从 profile 的 `package.json` 的 `dependencies` 与 `dsh.profile.bundles` 两处删掉包名，
再 `pnpm install` 并重启 DSH 即可。本插件不写任何工作区文件、不留后台任务。

## 数据与隐私

- 只在 `$DSH_HOME/state/dsh-session-handoff-lite/loaded.log` 追加一行启动探针（不含任何会话内容）。
- 不读取、不上传、不缓存会话内容；交接正文只投递给**本机**的新会话。

## 测试

```bash
node --test test/*.test.mjs
```

## DSH 0.4.0 兼容（2026-12-27）

- workspace 存储升到 v3 后 `Workspace.path` 不再存在：`findWorkspaceForPath` 先走公开的 `registry.resolveByPath(cwd)`，再按 `registry.environments.mainDirectory(defaultEnvironmentId)` 匹配（旧 `item.path` 仅作旧版/测试替身回退）；`describeWorkspaces` 提示串不再输出 `undefined`。
- `engines.dsh`：`>=0.3.0-rc.1 <0.5.0-0`；版本 `0.1.1 → 0.1.2`。
- 验证：`node --test test/*.test.mjs` **22/22**（新增 workspace v3 环境目录与 `resolveByPath` 用例）。

## 许可

[MIT](LICENSE)
