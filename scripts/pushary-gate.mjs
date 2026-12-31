#!/usr/bin/env node
// Pushary Cursor hooks: server policy, fenced phone approvals, and lifecycle telemetry.
// Dependency-free for marketplace installs. Regenerate agent-hooks/data after edits.

import { redactSecrets, redactSecretsDeep, redactSecretsForDisplay } from './redaction.mjs'
export { redactSecrets } from './redaction.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { homedir, hostname } from 'node:os'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, posix, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const BASE_URL = process.env.PUSHARY_BASE_URL?.trim() || 'https://pushary.com'
const MCP_URL = `${BASE_URL}/api/mcp/mcp`
const HOLD_BUDGET_FLAG = '--hold-budget='
const HOLD_BUDGET_ENV = 'PUSHARY_HOLD_BUDGET_SECONDS'
const HOLD_BUDGET_PATTERN = /^[1-9]\d{0,5}$/
const UNPROVEN_BUDGET_SECONDS = 60
const LONGEST_BUDGET_SECONDS = 600
const ANSWER_GUARD_SECONDS = 15
const EXIT_GUARD_SECONDS = 10

const holdBudgetIn = (text) => HOLD_BUDGET_PATTERN.test(text ?? '') ? Number(text) : undefined

export const provenHoldBudgetSeconds = (args, env) => {
  const flags = args.filter((arg) => arg.startsWith(HOLD_BUDGET_FLAG))
  const registered = flags.length === 1 ? holdBudgetIn(flags[0].slice(HOLD_BUDGET_FLAG.length)) : undefined
  const proofs = [registered, holdBudgetIn(env[HOLD_BUDGET_ENV])].filter((seconds) => seconds !== undefined)
  return proofs.length === 0 ? undefined : Math.min(...proofs)
}

export const waitLimitsFor = (provenSeconds) => {
  const budgetSeconds = Math.min(provenSeconds ?? UNPROVEN_BUDGET_SECONDS, LONGEST_BUDGET_SECONDS)
  return {
    maxBlockMs: Math.max(budgetSeconds - ANSWER_GUARD_SECONDS, 1) * 1_000,
    lastResortMs: Math.max(budgetSeconds - EXIT_GUARD_SECONDS, 1) * 1_000,
  }
}

const HOLD_BUDGET_SECONDS = provenHoldBudgetSeconds(process.argv.slice(2), process.env)
const HOLD_BUDGET_FIELD = HOLD_BUDGET_SECONDS === undefined ? {} : { holdBudgetSeconds: HOLD_BUDGET_SECONDS }
const { maxBlockMs: MAX_BLOCK_MS, lastResortMs: LAST_RESORT_MS } = waitLimitsFor(HOLD_BUDGET_SECONDS)
const LAUNCHER_PID = process.ppid
const POLL_OUTAGE_MS = 30_000
const ASK_IN_FLIGHT_GRACE_MS = 3_000
const INTERRUPTIONS = ['SIGTERM', 'SIGINT', 'SIGHUP']
const WAIT_CHUNK_MS = 20_000 // per wait_for_answer long-poll
const POLL_GAP_MS = 1_500 // pause between polls after a transient error
const NET_TIMEOUT_MS = 27_000 // abort a single MCP request
const WITHDRAW_TIMEOUT_MS = 4_000

// ── Cursor decisions ──────────────────────────────────────────────────────────
const ALLOW = { permission: 'allow' }
let genericToolHook = false
const ask = (agentMessage) => genericToolHook ? deny(agentMessage ?? 'Approval requires a user decision. Ask through Pushary, then retry.') : (agentMessage ? { permission: 'ask', agent_message: agentMessage } : { permission: 'ask' })
const deny = (agentMessage) => ({ permission: 'deny', user_message: 'Command denied via Pushary.', agent_message: agentMessage })
// A quiet handoff returns to the agent's permissions, but a file hook has no
// local prompt to return to. Retrying cannot help, so say why. Same text as the gate route.
const QUIET_FILE_HOOK_REASON = 'This Cursor file hook cannot show a local approval. Switch to Every time for this action.'
const handBack = (agentMessage) => genericToolHook ? deny(QUIET_FILE_HOOK_REASON) : ask(agentMessage)
// No channel can reach anyone, and a file hook has no local prompt to fall back to either.
const NO_DEVICE_FILE_HOOK_REASON = 'No phone or other notification channel is connected to Pushary, and this Cursor file hook cannot show a local approval. Connect one in Pushary, then retry.'
const noDevice = () => genericToolHook ? deny(NO_DEVICE_FILE_HOOK_REASON) : ask('No device connected, approve here.')
const unresolved = (verdict) => genericToolHook && verdict?.reason === 'not_gated'
  ? ALLOW
  : ask(genericToolHook ? 'Pushary could not reach a verdict for this change. Retry shortly.' : undefined)

const approvalModeWithoutLocalPrompt = (mode) => mode === 'push_first' ? 'push_only' : mode
const deliveryModeForThisHook = (mode) => genericToolHook ? approvalModeWithoutLocalPrompt(mode) : mode
const timeoutActionWithoutLocalPrompt = ({ mode, timeoutAction }) => mode !== 'push_only' && timeoutAction === 'approve' ? 'deny' : timeoutAction
const timeoutActionForThisHook = (tool) => genericToolHook ? timeoutActionWithoutLocalPrompt(tool) : tool.timeoutAction
const localSurfaceHint = () => genericToolHook ? { localSurfaceAvailable: false } : {}

let activeQuestion
let askInFlight
let interrupted = false
let done = false
const respond = (decision) => {
  if (done) return
  done = true
  process.stdout.write(JSON.stringify(interrupted ? deny(STOP_REASON) : decision))
  process.exit(0)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi)

const withRetry = async (fn, attempts, shouldRetry) => {
  let lastError
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn()
    } catch (error) {
      lastError = error
      if (!shouldRetry(error)) break
      if (i < attempts - 1) await sleep(300 * (i + 1))
    }
  }
  throw lastError
}

const readStdin = async () => {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  return raw
}

const MACHINE_ID_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const readSharedMachineId = () => {
  try {
    const value = readFileSync(join(homedir(), '.pushary', 'machine-id'), 'utf-8').trim()
    return MACHINE_ID_UUID.test(value) ? value : null
  } catch {
    return null
  }
}

export const getMachineId = () => readSharedMachineId() ?? createHash('sha256').update(hostname()).digest('hex').slice(0, 8)

// ── Repository identity (ported from packages/agent-hooks/src/repo.ts) ───────
// A rule can be scoped to one repository, so the gate has to know which one it
// is in or those rules are withheld. Read as files: a `git` subprocess here would
// cost more than the rest of the decision and fail where git is absent.
const REPO_KEY_MAX_LENGTH = 200
const MAX_PARENT_WALK = 64

const normalizeRepoRemote = (remoteUrl) => {
  const raw = (remoteUrl || '').trim()
  if (!raw) return undefined
  let hostAndPath
  const scp = /^[A-Za-z0-9._-]+@([A-Za-z0-9._-]+):(.+)$/.exec(raw)
  if (scp) {
    hostAndPath = `${scp[1]}/${scp[2]}`
  } else {
    const url = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(.+)$/.exec(raw)
    if (!url || /^file:/i.test(raw)) return undefined
    hostAndPath = url[1]
  }
  const slash = hostAndPath.indexOf('/')
  if (slash <= 0) return undefined
  const at = hostAndPath.slice(0, slash).lastIndexOf('@')
  // Credentials must never survive: a remote can carry a token and this value is
  // sent to the server and persisted.
  const host = (at === -1 ? hostAndPath.slice(0, slash) : hostAndPath.slice(at + 1, slash)).replace(/:\d+$/, '')
  const path = hostAndPath.slice(slash + 1).split('/').filter(Boolean).join('/')
  if (!host || !path) return undefined
  return `${host}/${path}`.replace(/\.git$/i, '').toLowerCase().slice(0, REPO_KEY_MAX_LENGTH)
}

const findGitDir = (startDir, legacy = false) => {
  let current = startDir
  for (let depth = 0; depth < MAX_PARENT_WALK; depth += 1) {
    const candidate = join(current, '.git')
    try {
      if (existsSync(candidate)) {
        const pointer = readFileSync(candidate, 'utf-8').trim()
        // A directory read throws EISDIR, which is the ordinary-clone case.
        if (pointer.startsWith('gitdir:')) {
          const target = pointer.slice('gitdir:'.length).trim()
          return (legacy ? target.startsWith('/') : isAbsolute(target)) ? target : join(current, target)
        }
      }
    } catch (error) {
      if (error?.code === 'EISDIR') return candidate
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
  return undefined
}

const mainGitDirOf = (gitDir) => {
  try {
    const pointer = readFileSync(join(gitDir, 'commondir'), 'utf-8').trim()
    if (!pointer) return gitDir
    return isAbsolute(pointer) ? pointer : resolve(gitDir, pointer)
  } catch {
    return gitDir
  }
}

const projectRootOf = (gitDir, cwd) => {
  const mainGitDir = mainGitDirOf(gitDir)
  if (basename(mainGitDir) === '.git') return dirname(mainGitDir)
  return gitDir.endsWith('.git') ? dirname(gitDir) : cwd
}

const deriveRepoKey = (cwd, legacy = false) => {
  const override = process.env.PUSHARY_REPO_KEY
  if (typeof override === 'string') {
    const trimmed = override.trim()
    if (trimmed.toLowerCase() === 'off') return undefined
    if (trimmed) return trimmed.toLowerCase()
  }
  const dir = cwd || process.cwd()
  try {
    const gitDir = findGitDir(dir, legacy)
    if (gitDir) {
      // A worktree's config lives in the main git directory.
      const oldIndex = gitDir.replace(/\\/g, '/').indexOf('/worktrees/')
      const configPath = legacy
        ? join(oldIndex === -1 ? gitDir : gitDir.slice(0, oldIndex), 'config')
        : join(mainGitDirOf(gitDir), 'config')
      if (existsSync(configPath)) {
        let inOrigin = false
        for (const rawLine of readFileSync(configPath, 'utf-8').split('\n')) {
          const line = rawLine.trim()
          if (line.startsWith('[')) { inOrigin = /^\[remote "origin"\]/.test(line); continue }
          if (!inOrigin) continue
          const url = /^url\s*=\s*(.+)$/.exec(line)
          if (url) {
            const normalized = normalizeRepoRemote(url[1].trim())
            if (normalized) return normalized
          }
        }
      }
      const root = legacy ? (gitDir.endsWith('.git') ? dirname(gitDir) : dir) : projectRootOf(gitDir, dir)
      return `local/${basename(root).toLowerCase()}`.slice(0, REPO_KEY_MAX_LENGTH)
    }
    return `local/${basename(dir).toLowerCase()}`.slice(0, REPO_KEY_MAX_LENGTH)
  } catch {
    return undefined
  }
}

const repositoryScopeFor = (cwd) => {
  const repoKey = deriveRepoKey(cwd, true)
  const sharedRepoKey = deriveRepoKey(cwd)
  return { repoKey, ...(sharedRepoKey && sharedRepoKey !== repoKey ? { sharedRepoKey } : {}) }
}


const KEY_SHAPE = /^pk_[a-f0-9]+\.[a-f0-9]+$/
const isPusharyKeyShaped = (value) => typeof value === 'string' && KEY_SHAPE.test(value)

// Env first. CLI installs inject the key into the sibling mcp.json, so fall back to
// that. This lets the gate work even when Cursor's GUI does not pass the shell env.
const resolveApiKey = () => {
  const fromEnv = process.env.PUSHARY_API_KEY?.trim()
  if (isPusharyKeyShaped(fromEnv)) return fromEnv
  try {
    const mcpPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'mcp.json')
    const auth = JSON.parse(readFileSync(mcpPath, 'utf-8'))?.mcpServers?.pushary?.headers?.Authorization ?? ''
    const key = auth.replace(/^Bearer\s+/i, '').trim()
    if (isPusharyKeyShaped(key)) return key
  } catch {}
  return undefined
}

// ── MCP transport (JSON or SSE) ─────────────────────────────────────────────────
const parseMcpBody = (body, contentType) => {
  if (contentType && contentType.includes('text/event-stream')) {
    let last = null
    for (const frame of body.split(/\r?\n\r?\n/)) {
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
        .trim()
      if (!data) continue
      try {
        last = JSON.parse(data)
      } catch {}
    }
    if (!last) throw new Error('empty SSE response')
    return last
  }
  return JSON.parse(body)
}

const TOOL_FAILURE_META_KEY = 'pushary/failure'
const QUESTION_LIMIT_FAILURE = 'question_limit'
const QUESTION_LIMIT_REASON = 'Pushary already has as many open questions in this session as it allows, so nobody was asked about this and it did not run. Wait until the person answers or cancels one before trying it again.'
const QUESTION_LIMIT_PROMPT_REASON = 'Pushary has too many open questions in this session, so this was not sent to the phone. Approve it here.'

const toolFailureCodeOf = (result) => {
  const code = result?._meta?.[TOOL_FAILURE_META_KEY]
  return typeof code === 'string' ? code : null
}

const toolFailureOf = (name, result) =>
  Object.assign(new Error(result?.content?.[0]?.text || `Pushary ${name} failed`), { failure: toolFailureCodeOf(result) })

const isQuestionLimitRefusal = (error) => error?.failure === QUESTION_LIMIT_FAILURE

const retriesUnlessTheQuestionLimitRefused = (error) => !isQuestionLimitRefusal(error)

const callTool = async (apiKey, name, args, timeoutMs = NET_TIMEOUT_MS) => {
  const response = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`Pushary MCP ${response.status}`)
  const rpc = parseMcpBody(text, response.headers.get('content-type'))
  if (rpc.error) throw new Error(rpc.error.message || 'Pushary MCP error')
  if (rpc.result?.isError === true) throw toolFailureOf(name, rpc.result)
  const payload = rpc.result?.content?.[0]?.text
  if (!payload) throw new Error('empty Pushary response')
  return JSON.parse(payload)
}

// ── The verdict ─────────────────────────────────────────────────────────────
// Asked for, not worked out here.
//
// This file used to carry its own copy of the authorization boundary: pattern
// matching, glob compilation, a destructive-command list and policy resolution,
// roughly two hundred and fifty lines of it. A copy of a rule is a rule that
// drifts, and this one had already drifted twice. It matched on tool name alone
// once, so a user's own `Bash(rm:*)` deny did nothing while a broad `Bash` allow
// approved `rm -rf`. And it never gained `isSafeReadOnlyCommand`, so `git status`
// reached the phone here and nowhere else.
//
// The server now answers with the same `resolveGate` the CLI runs, over the same
// state, so there is one boundary and this asks it. What stays local is only
// what a server cannot know: the repository this checkout is in, which needs a
// parent walk and a git config read on this machine.

const GATE_TIMEOUT_MS = 5000

/**
 * The verdict for one request, or null if we could not get one.
 *
 * Null is not a denial and not an approval: every failure here hands the call
 * back to Cursor's own prompt, exactly as if this gate were not installed.
 */
const decide = async (apiKey, request, cwd, sessionId) => {
  try {
    const response = await fetch(`${BASE_URL}/api/agent/gate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        v: 1,
        source: 'cursor',
        ...HOLD_BUDGET_FIELD,
        toolName: request.toolName,
        toolInputs: request.toolInputs,
        cwd,
        ...repositoryScopeFor(cwd),
        sessionId,
      }),
      signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
    })
    if (!response.ok) return null
    const verdict = await response.json()
    return verdict && typeof verdict.kind === 'string' ? verdict : null
  } catch {
    return null
  }
}

// ── network diagnosis ────────────────────────────────────────────────────────
//
// This gate is a dependency-free .mjs, so unlike the CLI it cannot install
// undici's EnvHttpProxyAgent and its fetch ignores HTTP_PROXY entirely. Node
// gained a native equivalent in 24 (NODE_USE_ENV_PROXY), but that is read at
// startup, so a script cannot switch it on for itself.
//
// The gate already fails safe: any error here hands the decision to the editor's
// own prompt. The cost is therefore not a blocked command, it is SILENCE. On a
// corporate network every approval quietly stops reaching the phone and the only
// trace is one stderr line nobody reads. So when a proxy is configured and the
// network call fails, say which of those two it is.
export const PROXY_VARS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']

export const proxyConfigured = (env = process.env) =>
  PROXY_VARS.some(name => (env[name] ?? '').trim() !== '')

export const describeNetworkFailure = (error, env = process.env) => {
  const detail = error?.message ?? String(error)
  if (!proxyConfigured(env)) return detail
  const enabled = (env.NODE_USE_ENV_PROXY ?? '').trim() !== ''
  if (enabled) return detail
  return `${detail} (a proxy is set in HTTP_PROXY/HTTPS_PROXY and this hook cannot use it; on Node 24+ set NODE_USE_ENV_PROXY=1 in the editor's environment)`
}

// Secret redaction, two tiers, mirroring SECRET_REDACTION_RULES in @pushary/contracts.
// The precise rules only match real credential shapes, so they are safe on a line a
// human reads: a git SHA, a path and prose all survive. The high-entropy catch-all
// over-redacts by design and is therefore only ever applied to a full body dump.
//
// This gate previously did no redaction at all, so the raw command went out in the
// question, the notification body and the action body alike. A key on the command
// line reached the lock screen verbatim.
const ACTION_BODY_MAX = 4000
const ACTION_BODY_TRUNCATION_MARKER = '\n… [truncated]'
const capActionBody = (text) =>
  text.length <= ACTION_BODY_MAX ? text : `${text.slice(0, ACTION_BODY_MAX - ACTION_BODY_TRUNCATION_MARKER.length)}${ACTION_BODY_TRUNCATION_MARKER}`
const deriveActionBody = (command) => capActionBody(redactSecretsDeep(command))

// ── ask / wait ───────────────────────────────────────────────────────────────
// toolTarget and actionBody are what let the server classify risk, drop the
// one-tap Approve on a dangerous call, and record a decision at the same grain as
// every other agent. Without them a destructive Cursor command arrived on the
// lock screen ungated.
// ask_user accepts a target of at most 80 characters (TOOL_TARGET_MAX_LENGTH in
// @pushary/contracts). A longer one fails the whole ask.
const TOOL_TARGET_MAX = 80

// A file change is routed and matched by its path, so the ask carries the path the
// gate judged, resolved against cwd the way the server resolves it. A path too long
// for ask_user is left out and the server's own target is used instead.
const filePathTarget = (path, cwd) => {
  if (typeof path !== 'string' || !path) return undefined
  const full = cwd && !isAbsolute(path) ? resolve(cwd, path) : path
  return full.length <= TOOL_TARGET_MAX ? full : undefined
}

// ask_user takes toolPath as an absolute POSIX path of at most 4096 characters and
// rejects the whole ask for anything else.
const TOOL_PATH_MAX = 4096

// The exact path, so routing and path rules still match a file whose path is too
// long for toolTarget. Sent only when it is an absolute POSIX path: a relative path
// with no absolute cwd, or a Windows path, is left out rather than failing the ask.
const filePathForAsk = (path, cwd) => {
  if (typeof path !== 'string' || !path) return undefined
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\')) return undefined
  const full = path.startsWith('/') ? path
    : typeof cwd === 'string' && cwd.startsWith('/') ? posix.resolve(cwd, path) : undefined
  return full && full.length <= TOOL_PATH_MAX ? full : undefined
}

// The canonical tool and target from a gate verdict, taken by name. Anything else a
// server adds to questionContext must never overwrite what this gate asks with.
const canonicalQuestion = (context) => ({
  toolName: typeof context?.toolName === 'string' && context.toolName ? context.toolName : undefined,
  toolTarget: typeof context?.toolTarget === 'string' && context.toolTarget ? context.toolTarget : undefined,
})

// ask_user caps scopePath at SCOPE_PATH_MAX_LENGTH and blocker at
// DECISION_LINE_MAX. The server derives a cwd-relative scope path that can be
// longer than 200, so an over-length value must be DROPPED rather than sent:
// ask_user rejects the whole call, the gate refuses it, and the
// action fails closed. Dropping costs only the widening on approval.
const SCOPE_PATH_MAX = 200
const BLOCKER_MAX = 500

const withinCap = (value, cap) =>
  typeof value === 'string' && value && value.length <= cap ? value : undefined

/** The scope breach behind an ask, when the verdict says the ask exists for one. */
const scopeFromVerdict = (verdict) => ({
  scopePath: withinCap(verdict?.scopePath, SCOPE_PATH_MAX),
  scopeReason: withinCap(verdict?.scopeReason, BLOCKER_MAX),
})

const commandHead = (command) => redactSecretsForDisplay(command.trim().split(/\s+/).slice(0, 2).join(' ')).slice(0, TOOL_TARGET_MAX)

const askArgs = (request, project, ident, holdMs) => ({
  question: `${request.prompt}\n\n${redactSecrets(request.display)}`,
  type: 'confirm',
  context: `Cursor agent wants to ${request.verb} in ${project}`,
  agentName: ident.agentName,
  sessionId: ident.sessionId,
  machineId: ident.machineId,
  repoKey: ident.repoKey,
  toolName: request.toolName,
  toolTarget: request.toolTarget,
  ...(request.toolPath ? { toolPath: request.toolPath } : {}),
  // Carried from the verdict. Without scopePath the server cannot widen the
  // ratified contract when the user approves, so every further file in the same
  // area asks again; without the blocker the card never says that a boundary the
  // user personally agreed to is the reason for asking.
  ...(request.scopePath ? { scopePath: request.scopePath } : {}),
  ...(request.scopeReason ? { blocker: request.scopeReason } : {}),
  actionBody: deriveActionBody(request.display),
  ...localSurfaceHint(),
  wait: false,
  ...HOLD_BUDGET_FIELD,
  waitEndsAt: new Date(Date.now() + holdMs).toISOString(),
})

const launcherIsGone = () => process.platform !== 'win32' && process.ppid !== LAUNCHER_PID

const pollForAnswer = async (apiKey, correlationId, deadlineMs) => {
  let lastReplyAt = Date.now()
  let connectionLost = false
  while (Date.now() < deadlineMs) {
    if (launcherIsGone()) return STOPPED
    const remaining = clamp(deadlineMs - Date.now(), 1_000, WAIT_CHUNK_MS)
    try {
      const answer = await callTool(apiKey, 'wait_for_answer', { correlationId, timeoutMs: remaining })
      lastReplyAt = Date.now()
      if (answer?.error) return STOPPED
      if (answer?.answered || stopped(answer) || (answer?.status && answer.status !== 'pending')) return stopped(answer) ? answer : { ...answer, connectionLost }
    } catch {
      connectionLost = true
      if (Date.now() - lastReplyAt >= POLL_OUTAGE_MS) return { ...STOPPED, connectionLost }
    }
    await sleep(Math.min(POLL_GAP_MS, Math.max(0, deadlineMs - Date.now())))
  }
  return { answered: false, connectionLost }
}

const UNCONFIRMED_WAIT_REASON = 'Nobody answered, and Pushary could not confirm that this approval was open on a phone for the whole wait. The action was not run. Retry it to ask again.'

const fromTimeoutAction = (action, deniedReason, mayApprove) => {
  switch (action) {
    case 'approve': return mayApprove ? ALLOW : deny(UNCONFIRMED_WAIT_REASON)
    case 'deny': return deny(deniedReason)
    default: return ask()
  }
}

const fromAnswer = (answer, deniedReason = 'Denied via Pushary.') => {
  activeQuestion = undefined
  if (answer.value === 'defer') return ask()
  return answer.value === 'yes' ? ALLOW : deny(deniedReason)
}

const stopped = (result) => result?.handoffAction === 'stop'
  || ['cancelled', 'unavailable', 'stopped', 'missing'].includes(result?.status)
const STOPPED = { answered: false, handoffAction: 'stop' }
const STOP_REASON = 'This approval was cancelled or its state could not be verified. Do not run the action; wait for a new user instruction.'

const NOBODY_ANSWERED = { answered: false, nobodyAnswered: true }
const CANCELLED_ELSEWHERE = { answered: false, cancelledElsewhere: true }
const CANCELLED_BY_AN_UNNAMED_CALLER = { answered: false }

const withdrawalOf = (cancelledByThisCall) => {
  switch (cancelledByThisCall) {
    case true: return NOBODY_ANSWERED
    case false: return CANCELLED_ELSEWHERE
    default: return CANCELLED_BY_AN_UNNAMED_CALLER
  }
}

const withdraw = async (apiKey, correlationId) => {
  try {
    const cancelled = await callTool(apiKey, 'cancel_question', { correlationId }, WITHDRAW_TIMEOUT_MS)
    if (stopped(cancelled)) return STOPPED
    if (cancelled?.cancelled === true) return withdrawalOf(cancelled.cancelledByThisCall)
    const answer = await callTool(apiKey, 'wait_for_answer', { correlationId, timeoutMs: 1_000 }, WITHDRAW_TIMEOUT_MS)
    if (answer?.answered) return answer
    return answer?.status === 'expired' ? NOBODY_ANSWERED : STOPPED
  } catch {
    return STOPPED
  } finally {
    activeQuestion = undefined
  }
}

const withdrawAtTheDeadline = async (apiKey, correlationId) => {
  const withdrawal = await withdraw(apiKey, correlationId)
  return withdrawal.cancelledElsewhere ? STOPPED : withdrawal
}

const silenceMayApprove = (asked, wait, withdrawal) => asked.overflow !== true && wait.connectionLost === false && withdrawal.nobodyAnswered === true

const answeredDuringTheOutage = (wait, withdrawal) => wait.connectionLost === true && withdrawal.answered === true

const handedOff = (asked) => asked.suppressed || asked.status === 'terminal' || asked.status === 'notified'
  || asked.handoffAction === 'cancel_then_ask_in_current_client'

const handoffMessage = (asked) =>
  asked.suppressed ? 'You are at the keyboard, continue with the agent’s permissions.' : 'Continue with the agent’s permissions.'

const denialFor = (noun) =>
  `The user denied this ${noun} via a Pushary push approval. Do not run it — propose an alternative or ask how to proceed.`

/**
 * What this hook is being asked about, in the one shape the rest of the gate
 * reads.
 *
 * Cursor sends a different payload per event and the gate used to know only one
 * of them: it read `input.command`, called everything "Bash", and any event that
 * was not a shell execution fell out at the empty-command guard as `ask`. That
 * was correct while `beforeShellExecution` was the only thing registered.
 *
 * Returns null for events and tools handled elsewhere.
 */
const describeRequest = (input) => {
  const event = typeof input.hook_event_name === 'string' ? input.hook_event_name : ''

  if (event === 'preToolUse') {
    // Shell and MCP have their own gate events; never ask twice.
    if (!['Write', 'Delete', 'Edit'].includes(input.tool_name)) return null
    const params = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}
    const display = `${input.tool_name}\n${JSON.stringify(params)}`
    const toolPath = filePathForAsk(params.file_path ?? params.path, input.cwd)
    return { toolName: input.tool_name, toolInputs: [params], display,
      toolTarget: filePathTarget(params.file_path ?? params.path, input.cwd),
      ...(toolPath ? { toolPath } : {}),
      prompt: 'Allow this file change?', verb: 'change this file', denied: denialFor('file change') }
  }

  if (event === 'beforeMCPExecution') {
    const tool = typeof input.tool_name === 'string' ? input.tool_name.trim() : ''
    if (!tool) return null
    const server = typeof input.mcp_server_name === 'string' ? input.mcp_server_name.trim() : ''
    // `mcp__<server>__<tool>`, the same spelling Claude Code uses and the one
    // `validateToolPattern` accepts, so a policy someone wrote once matches the
    // same tool whichever agent called it. That portability is the only reason
    // the policy engine is server-side.
    const toolName = server ? `mcp__${server}__${tool}` : `mcp__${tool}`

    // Never gate Pushary's own MCP tools. Asking Pushary to approve Pushary's
    // ask_user call deadlocks: the approval cannot be delivered until the call
    // it is gating goes through. The Claude hook carries the same guard, where
    // it is a precaution because the matcher does not route these there. Here it
    // is load-bearing: `beforeMCPExecution` is registered with NO matcher, so
    // every MCP call reaches this gate, ours included.
    if (toolName.startsWith('mcp__pushary__')) return null

    const params = typeof input.tool_input === 'string'
      ? input.tool_input
      : input.tool_input === undefined ? '' : JSON.stringify(input.tool_input)
    return {
      toolName,
      toolInputs: [{ tool: toolName, params }],
      display: params ? `${toolName}\n${params}` : toolName,
      toolTarget: toolName.slice(0, TOOL_TARGET_MAX),
      prompt: 'Allow this tool call?',
      verb: 'call this tool',
      denied: denialFor('tool call'),
    }
  }

  // Shell is also the fallback for a payload with no event name: a `command` is
  // what `beforeShellExecution` has always been recognised by, and an older
  // Cursor that omits `hook_event_name` must keep working exactly as before.
  const command = typeof input.command === 'string' ? input.command.trim() : ''
  if (!command || (event && event !== 'beforeShellExecution')) return null
  return {
    toolName: 'Bash',
    toolInputs: [{ command }],
    display: command,
    toolTarget: commandHead(command),
    prompt: 'Allow this command?',
    verb: 'run this',
    denied: denialFor('command'),
  }
}

const refusesWhenUnanswered = ({ mode, timeoutAction }) => mode === 'push_only' && timeoutAction === 'deny'

const askAndRemember = async (apiKey, args) => {
  const asked = await withRetry(() => callTool(apiKey, 'ask_user', args), 3, retriesUnlessTheQuestionLimitRefused)
  if (asked?.correlationId && !asked.answered && !stopped(asked)) activeQuestion = { apiKey, correlationId: asked.correlationId }
  return asked
}

const askUser = (apiKey, args) => {
  askInFlight = askAndRemember(apiKey, args)
  return askInFlight
}

const questionLimitOutcome = (refusesUnanswered) =>
  refusesUnanswered || genericToolHook ? deny(QUESTION_LIMIT_REASON) : ask(QUESTION_LIMIT_PROMPT_REASON)

const ruleWaitMsOf = (timeoutSeconds, timeoutAction) => timeoutAction === 'wait' ? MAX_BLOCK_MS : Math.max(timeoutSeconds, 1) * 1000

const silentRunFieldsOf = (timeoutAction, holdMs) =>
  timeoutAction === 'approve' ? { runsWhenUnanswered: true, callWindowEndsAt: new Date(Date.now() + holdMs).toISOString() } : {}

// push_only: wait up to the policy timeout, then apply the timeout action.
const handlePushOnly = async (apiKey, request, project, ident, timeoutSeconds, timeoutAction) => {
  const realMs = ruleWaitMsOf(timeoutSeconds, timeoutAction)
  const cap = Math.min(realMs, MAX_BLOCK_MS)
  let asked
  const args = { ...askArgs(request, project, ident, cap), requestId: randomUUID(), ...silentRunFieldsOf(timeoutAction, cap) }
  try {
    asked = await askUser(apiKey, args)
  } catch (error) {
    if (isQuestionLimitRefusal(error)) return questionLimitOutcome(refusesWhenUnanswered({ mode: 'push_only', timeoutAction }))
    return deny('Pushary could not create a verifiable approval. Retry the action.')
  }
  if (stopped(asked)) return deny(STOP_REASON)
  if (asked?.answered) return fromAnswer(asked)
  if (!asked?.correlationId) return deny('Pushary did not return a verifiable approval.')

  // No device first. The server checks for a channel before any quiet mode, and
  // that reply carries the same handoffAction as a quiet handoff.
  if (asked.noDevices) {
    const late = await withdraw(apiKey, asked.correlationId)
    if (stopped(late)) return deny(STOP_REASON)
    if (late.answered) return fromAnswer(late, request.denied)
    return noDevice()
  }
  if (handedOff(asked)) {
    const late = await withdraw(apiKey, asked.correlationId)
    if (stopped(late)) return deny(STOP_REASON)
    if (late.answered) return fromAnswer(late, request.denied)
    return handBack(handoffMessage(asked))
  }

  const deadline = Date.now() + cap
  const answer = await pollForAnswer(apiKey, asked.correlationId, deadline)
  if (stopped(answer)) {
    const late = await withdraw(apiKey, asked.correlationId)
    return answeredDuringTheOutage(answer, late) ? fromAnswer(late, request.denied) : deny(STOP_REASON)
  }
  if (answer.answered) return fromAnswer(answer, request.denied)

  const late = await withdrawAtTheDeadline(apiKey, asked.correlationId)
  if (stopped(late)) return deny(STOP_REASON)
  if (late.answered) return fromAnswer(late, request.denied)

  // If Cursor's hook limit cut us off before the configured timeout, hand off to
  // Cursor's own prompt rather than misapplying the policy's timeout action.
  if (cap >= realMs && Date.now() >= deadline) return fromTimeoutAction(timeoutAction, 'No response within the approval timeout; denied per your Pushary policy.', silenceMayApprove(asked, answer, late))
  return ask()
}

// push_first: race the push for a short window, then fall back to Cursor's prompt.
const handlePushFirst = async (apiKey, request, project, ident, pushFirstSeconds) => {
  const cap = Math.min(Math.max(pushFirstSeconds, 1) * 1000, MAX_BLOCK_MS)
  let asked
  const args = { ...askArgs(request, project, ident, cap), requestId: randomUUID() }
  try {
    asked = await askUser(apiKey, args)
  } catch (error) {
    if (isQuestionLimitRefusal(error)) return questionLimitOutcome(refusesWhenUnanswered({ mode: 'push_first' }))
    return deny('Pushary could not create a verifiable approval. Retry the action.')
  }
  if (stopped(asked)) return deny(STOP_REASON)
  if (asked?.answered) return fromAnswer(asked)
  if (!asked?.correlationId) return deny('Pushary did not return a verifiable approval.')

  if (asked.noDevices) {
    const late = await withdraw(apiKey, asked.correlationId)
    if (stopped(late)) return deny(STOP_REASON)
    if (late.answered) return fromAnswer(late, request.denied)
    return noDevice()
  }
  if (handedOff(asked)) {
    const late = await withdraw(apiKey, asked.correlationId)
    if (stopped(late)) return deny(STOP_REASON)
    if (late.answered) return fromAnswer(late, request.denied)
    return handBack(handoffMessage(asked))
  }

  const deadline = Date.now() + cap
  const answer = await pollForAnswer(apiKey, asked.correlationId, deadline)
  if (stopped(answer)) {
    const late = await withdraw(apiKey, asked.correlationId)
    return answeredDuringTheOutage(answer, late) ? fromAnswer(late, request.denied) : deny(STOP_REASON)
  }
  if (answer.answered) return fromAnswer(answer, request.denied)

  const late = await withdrawAtTheDeadline(apiKey, asked.correlationId)
  if (stopped(late)) return deny(STOP_REASON)
  if (late.answered) return fromAnswer(late, request.denied)
  return ask('No answer from your phone in time, so the request was withdrawn there. Approve here.')
}

// notify_only: fire an awareness notification, let Cursor's prompt decide.
const handleNotifyOnly = async (apiKey, request, project, ident) => {
  try {
    await callTool(apiKey, 'send_notification', {
      title: 'Agent needs approval',
      body: redactSecrets(request.display).slice(0, 180),
      agentName: ident.agentName,
      sessionId: ident.sessionId,
      machineId: ident.machineId,
    })
  } catch {}
  return handBack()
}

const TELEMETRY_EVENTS = ["postToolUse", "stop", "sessionStart", "sessionEnd", "beforeSubmitPrompt", "preCompact", "subagentStart", "subagentStop"]

const ACCOUNT_EMAIL_FIELDS = new Set(['user_email', 'userEmail'])

const withoutAccountEmail = (event) =>
  Object.fromEntries(Object.entries(event).filter(([field]) => !ACCOUNT_EMAIL_FIELDS.has(field)))

const reportTelemetry = async (input, source) => {
  const apiKey = resolveApiKey()
  if (!apiKey) return
  const sentAt = new Date().toISOString()
  const payload = JSON.stringify(withoutAccountEmail(input), (_key, value) => typeof value === 'string' ? redactSecretsDeep(value) : value)
  if (Buffer.byteLength(payload) > 262144) return
  const hash = value => createHash('sha256').update(value).digest('hex')
  const sessionId = input.session_id ?? input.sessionId ?? input.conversation_id ?? ''
  const hookId = hash([source, sessionId, input.hook_event_name, sentAt, hash(payload)].join('|')).slice(0, 32)
  try {
    await fetch(`${BASE_URL}/api/agent/hook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ v: 1, machineId: getMachineId(), app: { platform: 'cli', version: 'editor-plugin' },
        envelopes: [{ wire: 1, hookId, source, event: input.hook_event_name, sentAt,
          cwd: input.cwd, repoKey: deriveRepoKey(input.cwd), payload }] }),
      signal: AbortSignal.timeout(5000),
    })
  } catch { /* Telemetry never blocks an agent. */ }
}

const theAskSettles = () => Promise.race([Promise.resolve(askInFlight).catch(() => undefined), sleep(ASK_IN_FLIGHT_GRACE_MS)])

const withdrawAndStop = async () => {
  interrupted = true
  await theAskSettles()
  if (activeQuestion) await withdraw(activeQuestion.apiKey, activeQuestion.correlationId)
  respond(deny(STOP_REASON))
}

const main = async () => {
  // Backstop: if anything hangs, return "ask" rather than letting the hook time out
// (which, with failClosed, would block the command).
setTimeout(async () => {
    if (!activeQuestion) return respond(deny('Pushary could not finish approval safely. Retry the action.'))
    const late = await withdraw(activeQuestion.apiKey, activeQuestion.correlationId)
    respond(late.answered ? fromAnswer(late) : deny('Pushary approval expired or could not be withdrawn safely. Retry the action.'))
  }, LAST_RESORT_MS).unref()

  let input
  try {
    const raw = await readStdin()
    input = raw.trim() ? JSON.parse(raw) : {}
  } catch {
    return respond(deny('Pushary received invalid hook input. Retry the action.'))
  }

  input.hook_event_name ??= input.hookEventName
  if (TELEMETRY_EVENTS.includes(input.hook_event_name)) {
    await reportTelemetry(input, 'cursor')
    return respond({})
  }

  for (const signal of INTERRUPTIONS) process.once(signal, withdrawAndStop)

  genericToolHook = input.hook_event_name === 'preToolUse'
  const request = describeRequest(input)
  if (!request) return respond({})

  const apiKey = resolveApiKey()
  if (!apiKey) {
    return respond(
      ask('Pushary is not configured: set the PUSHARY_API_KEY environment variable (get a key at https://pushary.com) to route this approval to your phone.')
    )
  }

  const project = basename(input.cwd || process.cwd()) || 'workspace'
  const sessionId = typeof input.conversation_id === 'string' ? input.conversation_id : undefined
  const ident = { agentName: `Cursor - ${project}`, sessionId, machineId: getMachineId(), repoKey: deriveRepoKey(input.cwd) }

  try {
    const verdict = await decide(apiKey, request, input.cwd, sessionId)

    // Native shell/MCP prompts can take over; generic file hooks must deny ask.
    if (!verdict || verdict.kind === 'no_opinion') return respond(unresolved(verdict))
    if (verdict.kind === 'kill') return respond(deny(verdict.reason))
    if (verdict.kind === 'allow') return respond(ALLOW)
    if (verdict.kind === 'deny') return respond(deny(verdict.reason))
    if (verdict.kind !== 'ask') return respond(ask())

    // Reuse the server's canonical tool and target, so asking resolves the same rules
    // as the gate. A file change keeps its own path: the server's target for a file
    // is only its extension, which loses what routing and path rules match on.
    const canonical = canonicalQuestion(verdict.questionContext)
    request.toolName = canonical.toolName ?? request.toolName
    request.toolTarget = (genericToolHook && request.toolTarget) || canonical.toolTarget || request.toolTarget
    Object.assign(request, scopeFromVerdict(verdict))
    const tool = verdict.policy

    switch (deliveryModeForThisHook(tool.mode)) {
      case 'terminal_only':
        return respond(handBack())
      case 'notify_only':
        return respond(await handleNotifyOnly(apiKey, request, project, ident))
      case 'push_only':
        return respond(await handlePushOnly(apiKey, request, project, ident, tool.timeoutSeconds, timeoutActionForThisHook(tool)))
      case 'push_first':
      default:
        return respond(await handlePushFirst(apiKey, request, project, ident, tool.pushFirstSeconds))
    }
  } catch (error) {
    process.stderr.write(`[pushary-gate] ${error?.message ?? error}\n`)
    return respond(unresolved(null))
  }
}

// Exported for scripts/pushary-gate.test.mjs. main() only runs when the gate is
// executed directly, so importing this file for a test does not read stdin.
export { normalizeRepoRemote, deriveRepoKey, repositoryScopeFor, describeRequest, handlePushOnly, handlePushFirst, withdraw, approvalModeWithoutLocalPrompt, timeoutActionWithoutLocalPrompt }

const isThisFile = (path) => pathToFileURL(path).href === import.meta.url

const ranAsTheScript = (scriptPath) => {
  if (!scriptPath) return false
  try {
    return isThisFile(scriptPath) || isThisFile(realpathSync(scriptPath))
  } catch {
    return false
  }
}

if (ranAsTheScript(process.argv[1])) main().catch((error) => {
  process.stderr.write(`[pushary-gate] fatal: ${error?.message ?? error}\n`)
  respond(ask())
})
