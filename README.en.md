# dsh-session-handoff-lite

> **Minimal session handoff plugin for DSH**: creates one **sibling session** in the current
> session's workspace and delivers a **fixed-format** handoff summary.
> The handoff **never auto-executes** — the new session only receives the background and waits
> for the user.

[中文](README.md)

## Why "lite"

Once cross-session delivery grows to full power (addressing + send + a ledger), it tends to grow
back the "keep pushing instructions after the handoff" problem. So this plugin keeps exactly
**one** capability:

| Capability | |
|---|---|
| Create a **sibling** session in the current workspace (`sessionController.create`, not a subprocess or a subagent) | ✅ |
| Deliver one fixed-format handoff summary | ✅ |
| `send` / send-back (deliver to another session) | ❌ |
| Session addressing (list / search other sessions) | ❌ |
| Directory lock / task ledger / threads | ❌ |

⇒ Structurally there is no way to express "keep delivering".

## Tool contract

Tool name: `handoff` (the only one).

| Parameter | Type | Required | Meaning |
|---|---|---|---|
| `background` | string | ✅ | Background: what the task is, how it started, where it stands. **≥20 characters** |
| `findings` | string[] | ✅ | Known conclusions. **≥1 item** |
| `next` | string[] | ✅ | What to do next. **≥1 item** |
| `files` | string[] | — | Key file paths |
| `constraints` | string[] | — | Constraints and taboos |
| `title` | string | — | Title of the new session |
| `dryRun` | boolean | — | Preview the body only; no session is created |

**The format is hard-coded**: `lib/format.js` assembles the body from a fixed template, so a model
cannot produce anything outside it. Validation happens **before** any side effect ⇒ an invalid call
creates **zero** sessions.

The delivered body always starts with:

```
【交接须知】以上为交接背景，你只需了解，静待用户指令，不得采取任何动作。
```

## Behaviour

1. Validate arguments (invalid ⇒ zero side effects, returns `error`);
2. Take the current session's cwd ⇒ match it in the workspace registry ⇒ create the session with
   that `workspaceId` (so it lands in the right GUI group);
3. `sessionController.create` creates a **top-level sibling session** (inheriting the caller's
   preset, falling back to the deployment default);
4. `rename` sets the title (a failure is reported as `titleError` and does not break the handoff);
5. `prompt` delivers the summary (the idempotency key `requestId` comes back with the result — retry
   with the same key, do not create a second session).

### Handoff-completed event

After step 5 confirms delivery, one one-way event is emitted:

```
session-handoff-lite/handoff-completed
  { callerSessionId, newSessionId, requestId, prompted: true }
```

- Purpose: tells the session-trash plugin that the old session may be queued for cleanup.
- Boundaries: **notification only, never an instruction**; a timeout, an exception or a failed
  session creation means the event is **not** emitted; `ctx.emit` is wrapped in try/catch, so a
  missing subscriber changes nothing.

## Install

### From the GitHub repository (recommended)

Install with the plugin manager, target = the repository address (`plugin_manager`'s
`install_bundle`):

```
git+https://github.com/zzl0244/dsh-session-handoff-lite.git
```

Or with the CLI (it forwards to pnpm):

```bash
dsh plugin --profile web add git+https://github.com/zzl0244/dsh-session-handoff-lite.git
```

After installing, make sure the bundle is selected in the profile's `dsh.profile.bundles`. The
plugin loads at startup, so **a restart is required** after the first install.

### From a local directory

Clone or copy this repository, then use "Add plugin" in the plugin manager and point it at the
directory that holds `package.json` and `cordis.patch.yml`.


### LAN install (read-only package repository on the NAS)

On the same LAN you can pull the prebuilt package straight from the read-only repository on
the NAS (**no GitHub, no npm** involved):

```bash
dsh plugin --profile web add http://192.168.2.108:8901/dsh-session-handoff-lite-0.1.0.tgz
```

## Uninstall

Remove the package name from the profile's `package.json` `dependencies` and from
`dsh.profile.bundles`, run `pnpm install`, and restart DSH. The plugin writes no workspace files
and leaves no background task behind.

## Data and privacy

- The only thing written is one startup probe line in
  `$DSH_HOME/state/dsh-session-handoff-lite/loaded.log` (no session content).
- No session content is read, uploaded or cached; the handoff body goes to a **local** session only.

## Tests

```bash
node --test test/*.test.mjs
```

## DSH 0.4.0 compatibility (2026-12-27)

- With workspace storage v3, `Workspace.path` no longer exists: `findWorkspaceForPath` first uses the public `registry.resolveByPath(cwd)`, then matches through `registry.environments.mainDirectory(defaultEnvironmentId)` (old `item.path` is only a fallback for older hosts/test doubles); the `describeWorkspaces` hint no longer prints `undefined`.
- `engines.dsh`: `>=0.3.0-rc.1 <0.5.0-0`; version `0.1.1 → 0.1.2`.
- Verified: `node --test test/*.test.mjs` **22/22** (added workspace-v3 environment directory and `resolveByPath` cases).

## License

[MIT](LICENSE)
