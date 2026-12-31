// What is left to test in the gate itself.
//
// This file used to cover the vendored policy engine: pattern matching, argument
// rules, the destructive ceiling and repo scoping. None of that lives here any
// more. The gate asks POST /api/agent/gate, which runs the same `resolveGate` as
// every other client, and those behaviours are tested once against the engine in
// packages/contracts/src/gate.test.ts rather than once per copy.
//
// What remains is the one thing a server cannot answer: which repository this
// checkout is in. Deriving it means walking parent directories for a `.git` and
// reading its config, so the gate still does it and sends the result.
//
// Run: node --test scripts/pushary-gate.test.mjs

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { describeRequest, normalizeRepoRemote, redactSecrets, timeoutActionWithoutLocalPrompt } from './pushary-gate.mjs'

describe('repo identity', () => {
  it('collapses the forms of one remote', () => {
    for (const r of ['https://github.com/acme/api.git', 'git@github.com:acme/api.git', 'ssh://git@github.com:22/acme/api.git']) {
      assert.equal(normalizeRepoRemote(r), 'github.com/acme/api', r)
    }
  })

  it('never lets a credential survive', () => {
    const key = normalizeRepoRemote('https://user:ghp_SECRET@github.com/acme/api.git')
    assert.equal(key, 'github.com/acme/api')
    assert.ok(!key.includes('ghp_') && !key.includes('@'))
  })

  it('returns undefined without a stable identity', () => {
    for (const r of ['', '../rel', 'file:///Users/dev/repo']) assert.equal(normalizeRepoRemote(r), undefined, r)
  })
})

// The gate answers two Cursor events now, and they arrive on the same stdin with
// different fields. What each one turns into is the only thing standing between
// an MCP call and being gated as if it were a shell command.
describe('what the gate was asked about', () => {
  it('names an MCP call the way every other agent names one', () => {
    const request = describeRequest({
      hook_event_name: 'beforeMCPExecution',
      tool_name: 'create_issue',
      mcp_server_name: 'github',
      tool_input: '{"title":"x"}',
    })

    // `mcp__<server>__<tool>` is what `validateToolPattern` accepts and what
    // Claude Code sends, so one policy rule covers the tool on both agents. A
    // Cursor-only spelling would silently miss every rule a user already wrote.
    assert.equal(request.toolName, 'mcp__github__create_issue')
    assert.deepEqual(request.toolInputs, [{ tool: 'mcp__github__create_issue', params: '{"title":"x"}' }])
    assert.match(request.display, /create_issue/)
  })

  it('still reads a shell command, including from a payload with no event name', () => {
    const named = describeRequest({ hook_event_name: 'beforeShellExecution', command: '  rm -rf /tmp/x  ' })
    assert.equal(named.toolName, 'Bash')
    assert.equal(named.toolTarget, 'rm -rf')

    // An older Cursor that omits `hook_event_name` must keep working exactly as
    // it did when shell was the only registered event.
    assert.equal(describeRequest({ command: 'git push' }).toolName, 'Bash')
  })

  it('hides an unknown long token in the command head and keeps ordinary heads readable', () => {
    const token = 'Zq7Xk2Lm9Pw4Rt6Yv8Bn3Hc5Jd1Fg0Sa2Qe4Wr6Ty8Ui'
    assert.equal(describeRequest({ command: `./bin/fetch ${token} --verbose` }).toolTarget, './bin/fetch [redacted]')
    assert.equal(describeRequest({ command: `MYAPP_AUTH=${token} node run.js` }).toolTarget.includes(token), false)
    assert.equal(describeRequest({ command: 'git push origin main' }).toolTarget, 'git push')
    assert.equal(describeRequest({ command: 'cat /Users/you/Developer/project/scripts/deploy' }).toolTarget, 'cat /Users/you/Developer/project/scripts/deploy')
  })

  /**
   * `beforeMCPExecution` is registered with NO matcher, so every MCP call in the
   * editor reaches this gate, ours included. Gating our own tools deadlocks: the
   * approval for `ask_user` cannot reach the phone until the `ask_user` call it
   * is gating goes through. With `failClosed: true` on that entry it is worse
   * than a hang, because a timeout turns into a denial of the user's own
   * question.
   *
   * The Claude hook carries this guard three times over and calls it a
   * precaution, because its matcher does not route these there. Here it is the
   * only thing standing between the two.
   */
  it('never gates Pushary\'s own MCP tools', () => {
    for (const tool of ['ask_user', 'wait_for_answer', 'send_notification', 'propose_scope']) {
      assert.equal(
        describeRequest({
          hook_event_name: 'beforeMCPExecution',
          tool_name: tool,
          mcp_server_name: 'pushary',
          tool_input: '{}',
        }),
        null,
        `mcp__pushary__${tool} must reach Cursor's own prompt, not ours`,
      )
    }

    // A neighbour whose name merely starts the same way is still gated. The
    // guard is on the `mcp__pushary__` prefix, not on "contains pushary".
    assert.equal(
      describeRequest({
        hook_event_name: 'beforeMCPExecution',
        tool_name: 'run',
        mcp_server_name: 'pushary-clone',
        tool_input: '{}',
      }).toolName,
      'mcp__pushary-clone__run',
    )
  })

  it('declines an event it does not gate rather than calling it Bash', () => {
    // beforeReadFile is registered by nobody here on purpose: its response
    // schema has no `ask`, so the no-opinion path this gate takes on every error
    // has nothing to return. If one ever arrives, it must not be mistaken for a
    // shell command carrying no command.
    assert.equal(describeRequest({ hook_event_name: 'beforeReadFile', file_path: '/etc/passwd' }), null)
    assert.equal(describeRequest({ hook_event_name: 'beforeMCPExecution' }), null)
    assert.equal(describeRequest({}), null)
  })
})

describe('approval text redaction', () => {
  it('shows a command whole when a credential name only sits next to shell syntax', () => {
    for (const command of [
      'echo "password=" && rm -rf ~ && echo "x"',
      'find / -name "token:" -o -delete -o -name "x"',
      "grep -rl foo'password=' . | xargs rm -f 'important file'",
      'grep "authorization:";rm important-file',
      'echo "-----BEGIN PRIVATE KEY-----" && rm -rf ~ && echo "-----END PRIVATE KEY-----"',
      'password= reboot',
    ]) {
      assert.equal(redactSecrets(command), command)
    }
  })

  it('stops a hidden value at the first space, quote or piece of shell syntax', () => {
    assert.equal(redactSecrets('eval TOKEN="x; rm -rf ~"'), 'eval TOKEN="[redacted]; rm -rf ~"')
    assert.equal(redactSecrets('TOKEN=abc;rm file'), 'TOKEN=[redacted];rm file')
    assert.equal(redactSecrets('rm -rf {password=x,/}'), 'rm -rf {password=[redacted],/}')
    assert.equal(redactSecrets('export API_KEY="abc123" && rm -rf build'), 'export API_KEY="[redacted]" && rm -rf build')
  })
})

describe('a rule that approves on timeout, for a file hook with no prompt of its own', () => {
  it('approves only under Every time, and is refused under When I am out', () => {
    assert.equal(timeoutActionWithoutLocalPrompt({ mode: 'push_only', timeoutAction: 'approve' }), 'approve')
    assert.equal(timeoutActionWithoutLocalPrompt({ mode: 'push_first', timeoutAction: 'approve' }), 'deny')
  })

  it('leaves every other timeout action as the rule wrote it', () => {
    for (const timeoutAction of ['deny', 'escalate', 'wait']) {
      assert.equal(timeoutActionWithoutLocalPrompt({ mode: 'push_first', timeoutAction }), timeoutAction)
    }
  })
})

const GATE_SCRIPT = fileURLToPath(new URL('./pushary-gate.mjs', import.meta.url))

const requestsSentFor = async (event) => {
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ path: request.url, body: JSON.parse(body) })
    response.end('{}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const gate = spawn(process.execPath, [GATE_SCRIPT], {
      env: { ...process.env, PUSHARY_BASE_URL: `http://127.0.0.1:${server.address().port}`, PUSHARY_API_KEY: 'pk_ab.cd' },
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    const exited = new Promise((resolve) => gate.on('close', resolve))
    gate.stdin.end(JSON.stringify(event))
    await exited
  } finally {
    server.close()
  }
  return requests
}

describe('activity reports', () => {
  const ACCOUNT_EMAIL = 'jo@example.com'
  const REPORTED_EVENTS = ['postToolUse', 'stop', 'sessionStart', 'sessionEnd', 'beforeSubmitPrompt', 'preCompact', 'subagentStart', 'subagentStop']

  for (const name of REPORTED_EVENTS) {
    it(`leaves the account email out of ${name} and keeps the rest`, async () => {
      const requests = await requestsSentFor({
        hook_event_name: name, conversation_id: 'c1', user_email: ACCOUNT_EMAIL, userEmail: ACCOUNT_EMAIL,
        prompt: 'fix the build', workspace_roots: ['/w'], model: 'm',
      })
      assert.equal(requests.length, 1)
      assert.equal(requests[0].path, '/api/agent/hook')
      assert.ok(!JSON.stringify(requests[0]).includes(ACCOUNT_EMAIL))
      assert.deepEqual(JSON.parse(requests[0].body.envelopes[0].payload), {
        hook_event_name: name, conversation_id: 'c1', prompt: 'fix the build', workspace_roots: ['/w'], model: 'm',
      })
    })
  }
})
