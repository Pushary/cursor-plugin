# Security

## Reporting a vulnerability

Email **security@pushary.com** with details and reproduction steps. Please do not open a public
issue for security reports. We aim to acknowledge within 72 hours.

## What this plugin sends

Everything goes to `https://pushary.com`. The hooks and the MCP connection send your API key with it,
from the `PUSHARY_API_KEY` environment variable or from the plugin's `mcp.json` when Pushary's setup
wrote it there. No key is committed to this repository. Setting `PUSHARY_BASE_URL` sends
the hook traffic, including your key, to that address instead, so use an `https://` address.

`scripts/pushary-gate.mjs` sends data at three moments.

**Before shell commands, MCP calls and file changes.** The gate asks Pushary whether your policy
allows the step. This covers every shell command, every MCP call except those to Pushary's own tools,
and the `Write`, `Delete` and `Edit` tools. It sends:

- the tool name and the tool's full input, such as the command or the text of an edit. **Secrets are
  not removed from this request**, because your rules are matched against the real input,
- the full path of the working directory,
- the repository address from the `origin` git remote, for example `github.com/acme/app`, without the user name
  or password in it, or the folder name when there is no remote,
- the Cursor conversation id.

**When your policy asks a person, or notifies you.** The gate sends a question or a notification to
you, or to the person your routing rule names. It contains the command or the tool input, with secrets it recognises removed first, and
an agent label (`Cursor - <project>`). It also carries the conversation id and a machine id. A
question also carries the repository address and, for a file change, the file's full path.

**After session events.** Hooks report each session start and end, prompt you submit, tool result,
context compaction, subagent start and stop, and finished turn. Tool results include tools the gate
does not check, such as file reads.

Each report contains the event Cursor gives the hook, without your Cursor account email. That includes
your prompt text, the input and output of tools and, when Cursor provides them, the model name, the
workspace folder paths and the path of the conversation transcript file. Secrets it recognises are
removed first; the paths are not. A report also carries the working directory, the repository address
and a machine id. An event larger than 256 KB is not sent. Versions before 0.2.48 also sent the
account email when Cursor provided it.

The machine id is the random id that Pushary's own setup stores in `~/.pushary/machine-id`. Without
that file it is the first 8 hex characters of a SHA-256 of your hostname, never the hostname itself.

Secret removal matches known shapes, such as API keys, bearer tokens and `password=`. It can miss a
secret in a shape it does not know. In activity reports, a plain password in a field of its own, such
as `{"password": "..."}`, is not recognised.

When the agent calls a Pushary MCP tool, such as `ask_user` or `send_notification`, Cursor sends what
the agent wrote to `https://pushary.com/api/mcp/mcp`. The plugin does not remove secrets from it.

The script has no third-party dependencies and writes nothing to disk. The full source is in this
repository, so read it before installing.

## Failure behavior

The three gate hooks are registered with `failClosed: true`. If the script crashes, times out or
returns invalid output, Cursor blocks the step instead of running it. The hooks that report session
events are not, so a failed report never blocks the agent.

For shell commands and MCP calls, the gate can hand a step to Cursor's own approval prompt (`ask`).
Cursor has no such prompt for file changes, so **wherever this list says `ask`, a file change is
denied instead**.

- no API key, unreachable network, or no usable verdict: `ask`
- Pushary replies that it does not check this step, for example because the workspace has no active
  plan: `ask`. This is the one exception for file changes: **the change runs**
- your policy leaves the step to the editor, or only notifies you: `ask`
- no phone is connected, or Pushary hands the question back because you are at the keyboard: `ask`
- nobody answers in time: a rule that tries the phone first and then the editor gives `ask`. A rule
  that waits only for the phone does what its timeout action says: `ask`, `deny` or approve. If that
  rule's wait is longer than the hook can stay open, the result is `ask`. A rule that approves never
  does so after the connection to Pushary failed during the wait
- the question could not be created, was cancelled, or its state could not be confirmed: `deny`
- too many open questions in the session: `ask`, or `deny` when your policy denies unanswered steps
- kill switch active in your dashboard: `deny`
- hook input that is not valid JSON: `deny`
- anything that hangs: 10 seconds before the hook's timeout, a guard takes back any open question. It
  uses an answer that already arrived, and otherwise emits `deny`. The timeout is 10 minutes, or 60
  seconds in hooks an older version registered

## Hook execution model

Hooks execute shell commands with the same permissions as Cursor. This plugin runs
`node ./scripts/pushary-gate.mjs` before the steps and on the session events above. Review the script
before installing, and treat any plugin that registers hooks the same way.
