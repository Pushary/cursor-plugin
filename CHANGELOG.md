# Changelog

## 0.2.49

- The phone now shows how long this rule really waits. After the editor closed the gate by force, a card could look live for up to 10 minutes, even under a 20 second rule.

## 0.2.48

- Activity reports no longer include your Cursor account email. Cursor adds it to every event it gives the plugin, and Pushary does not use it. If Pushary's setup installed your hook, run `npx -y pushary@latest setup` once after the next `pushary` release to get this.

## 0.2.47

- When a policy runs a step because nobody answered, the gate now tells Pushary when that happens. A phone call that would come too late is skipped, and does not count as reaching you.

## 0.2.46

- The gate waits up to 10 minutes for your answer instead of 45 seconds, when its hook was registered with the longer limit. The Marketplace plugin registers it with this update. If Pushary's setup installed your hook, run `npx -y pushary@latest setup` once. Until then it keeps waiting 45 seconds.
- A policy that waits longer than 45 seconds is now followed to its end, including what it does when nobody answers.
- One failed check for your answer no longer stops the step. After 30 seconds without a reply from Pushary the gate stops, unless you had already answered. A rule that approves when nobody answers never approves after a failed check.
- When the editor stops the hook, the gate refuses the step and tries to take the question back, so your phone does not keep asking. If the editor ends the hook by force, the question stays open until it expires.
- With phone calls on, the editor's own prompt waits until a call had time to ring, up to 5 minutes.

## 0.2.45

- A question somebody else cancelled as the wait ended no longer runs the command under a rule that approves when nobody answers. The gate stops instead.
- When nobody answered and Pushary cannot confirm that the question reached a phone, such a rule refuses the command instead of approving it.

## 0.2.44

- Approval text hides passwords in more commands written for Windows: `.exe` programs, PowerShell variables and commands split over lines in PowerShell.

## 0.2.43

- `pushary` skill 0.14.6, from 0.14.5: when Pushary says the account has no active plan, the agent passes the message on once and asks in the chat instead of retrying. A question only the approvers can answer stays with them. Setup lists every agent id, and the plan facts now say what the trial, Agent Pro, Team, the student plan and Claude Remote Control include. When you signed in to connect, the agent can keep a question open for up to 24 hours.

## 0.2.42

- Approval text hides the value after a long credential flag given after a space or `=`, in any command (`--pw hunter2`, `--api-key abc`, `--db-password x`). A bare `--password` with a space stays readable, because `mysql` and `psql` read it as a prompt (#5721).

## 0.2.41

- `pushary` skill 0.14.5, from 0.14.4: the night rule for taking the safe default now says it also needs no reply with `handoffAction: "stop"`, matching the guidance Pushary sends with `personNight`.

## 0.2.40

- `pushary` skill 0.14.4, from 0.14.3: when the agent takes the safe default during the person's night, it first closes the question with `cancel_question`, so the question no longer waits for them in the morning. A reply with `handoffAction: "stop"` means stop. If `cancelledByThisCall` is not true it waits once with `wait_for_answer` and follows the answer, and a question still pending means no default.

## 0.2.39

- `pushary` skill 0.14.3, from 0.14.2: when an `ask_user` reply or a `schedule_reminder` result carries `personNight`, it is night for the person and they are likely asleep. The agent does not try to wake them: it works on something else, takes the safe default and lists it, or stops with a short note, and tells them when their night ends.

## 0.2.38

- `pushary` skill 0.14.2, from 0.14.1: `ask_user` takes PDFs, recordings and a video uploaded with `prepare_attachment`, and links written as https URLs or [label](https://...) open when tapped.

## 0.2.37

- `pushary` skill 0.14.1, from 0.14.0: the Mac branch points to Branch 4 for the command line, which Branch 3 became when the Windows app branch was added.

## 0.2.36

- `pushary` skill 0.14.0, from 0.13.7: offers the Pushary Windows app on Windows, sends clients with no shell to their connector, offers setup once when Pushary is missing, and lists the current plans.

## 0.2.35

- `git push origin fix_auth:main`, `docker rmi user_auth:v2`, `kubectl set image` and `cargo test user_auth::login` show what follows the colon.
- `DB_PWD: password: x` hides the password again.

## 0.2.34

- The gate hides a password glued to `-p` in `docker login -pS3cret`, `podman login` and `mongosh -pS3cret` and the other mongo tools, before an approval leaves the machine.

## 0.2.33

- After a `_PWD` key whose value is a command, every password flag is hidden again, not only the first: `DB_PWD: redis-cli -a pw1 -a pw2` showed both passwords from 0.2.29 to 0.2.31, and `pw2` since 0.2.32.
- The gate hides the password given to `docker login -p x`, `-p=x` or `--password x`, `podman login`, `mongosh -p x` and the other mongo tools, after `redis-cli AUTH`, and in openssl's `-passin=pass:x`, before an approval leaves the machine.

## 0.2.32

- The gate hides the password of a command written as a `_PWD` value, such as `DB_PWD: redis-cli -a x` or `start_pwd: curl -u admin:x`, before an approval leaves the machine. It used to hide only the command word.

## 0.2.31

- The gate hides openssl passwords given with two dashes (`--password pass:x`), in quotes (`-pass "pass:x"`) or on the next line after `\`, and a curl `--user=` password on the next line, before an approval leaves the machine.

## 0.2.30

- The gate hides `_PASS`, `_AUTH` and `SSHPASS` keys in config and JSON form, such as `DB_PASS: x`, and a quoted mail-config `pass: 'x'`, before an approval leaves the machine.

## 0.2.29

- The gate hides `_PWD` keys in config and JSON form, such as `DB_PWD: x` and `"DB_PWD":"x"`, before an approval leaves the machine. Shell defaults such as `${BUILD_PWD:-/}` stay readable.

## 0.2.28

- The gate hides an openssl `-password pass:` value, `MYSQL_PWD=` and `SSHPASS=` before an approval leaves the machine.

## 0.2.27

- The gate hides curl, mysql and redis-cli passwords in a command split over lines with a shell `\` before an approval leaves the machine.

## 0.2.26

- The gate hides `mysql -pVALUE` passwords and `redis-cli -a` / `--pass` passwords before an approval leaves the machine.

## 0.2.25

- The gate reads PowerShell commands the way Windows runs them: a rule stops at a lone carriage return, and `git.exe` and `bash.exe` are refused like `git` and `bash`.

## 0.2.24

- The gate hides the password in more curl commands before an approval leaves the machine: after an email address, an empty user or `--user=`, and in every user flag of a command, not only the first.

## 0.2.23

- The gate hides more secrets before an approval leaves the machine: passwords after `PASS=`, `AUTH=` and `PASSPHRASE=`, keys of 32 to 39 letters and digits, and JSON web tokens, which it now spots in linear time on long text.

## 0.2.22

- Hiding a password inside a URL no longer slows down on long text made of short hyphen-joined words. Before, a few hundred kilobytes of such text could hold the gate for seconds. URL schemes longer than 64 characters with no `.`, `+` or `-` are no longer checked for a password; no registered scheme is that long.

## 0.2.21

- The Cursor gate hides long random tokens in the command head it sends with an approval, not only in the command body. Before, when the server sent back no command of its own, the first two words of the command went out whole, so a 44-character token after a script name reached Pushary in that field. `git push` and long plain paths are unchanged.

## 0.2.20

- The Cursor gate hides 32-character hex keys and base64url tokens (letters, digits, `-` and `_`) in the command it sends to your phone. Before, a 32-character hex key was sent whole every time and a 43-character base64url token most of the time. Ordinary names, UUIDs and timestamps stay readable.

## 0.2.19

- The Cursor gate uses the configured Pushary key when the shell has a placeholder with characters outside the Pushary key alphabet.

## 0.2.18

- The redaction script the gate uses is regenerated from the shared one. It gains one helper the gate does not call, so what the gate sends and blocks is unchanged.

## 0.2.17

- `pushary` skill 0.13.7, from 0.13.6: every Pushary command it gives is written `npx -y pushary@latest …`, and `npx.cmd -y pushary@latest …` in PowerShell, so npm installs the CLI without stopping to ask "Ok to proceed? (y)".

## 0.2.16

- The gate no longer sends a `PUSHARY_API_KEY` that is not a Pushary key. A Pushary key is `pk_`, letters and digits, a dot, and more letters and digits. Any other value is ignored, as if `PUSHARY_API_KEY` were not set: the gate uses the key `pushary setup` wrote into the plugin's `mcp.json`, and with no key there it answers as it does when Pushary is not configured ("Pushary is not configured: ...") and makes no request, for approvals and for the session events it reports. A valid `PUSHARY_API_KEY` still wins over the key in `mcp.json`.

## 0.2.15

- `pushary` skill 0.13.6, from 0.13.5: a risky step, such as a recursive delete, a force-push or a deploy, is no longer described as deny-only on the phone. The Pushary app approves one from 1.0.66 after Face ID or the phone's passcode. The lock screen, an older app and a workspace that requires the keyboard for risky steps still offer only deny and `defer` ("Handle on your machine"). What an agent passes and how it reads `defer` are unchanged.

## 0.2.14

- `pushary` skill 0.13.5, from 0.13.4: on a `select` question, agents pass `allowOther: true` unless their options cover every answer, so you can type your own reply instead of picking the closest option. The Other box shows on the pushary.com decision page and in the Android app from 1.0.64; the iOS app gets it with 1.0.65. Other places you answer show the options as before.

## 0.2.13

- When Pushary already has as many open questions in the session as it allows, the gate asks once instead of three times. A shell command or MCP call then goes to Cursor's own prompt, and the agent is told why ("Pushary has too many open questions in this session, so this was not sent to the phone. Approve it here."). A file edit, which has no prompt of its own, or a call under a rule that refuses when nobody answers, is refused, and the agent is told it did not run. Before, the gate asked three times and refused every call with "Pushary could not create a verifiable approval".

## 0.2.12

- The bundled Pushary skill is 0.13.4, from 0.13.2. When you ask the agent to call, phone or ring you if it gets stuck, it asks with `ask_user`. Pushary phones only when the reply includes `phoneCall`, and the agent does not promise a call otherwise. It tells you when the call rings in your own time (`ringsAtLocal`), not the UTC `ringsAt`. While the question is pending it keeps waiting with the same `correlationId`, so a spoken answer arrives like any other.
- A computer whose key works but has no phone connected pairs one with `npx pushary@latest pair`, which keeps this computer's key. The agent runs it in the background and shows you the link, the QR code and the fingerprint while it waits up to 15 minutes for your phone. The skill used to send it to setup with `--connect app`, which makes a new key.
- The skill's description is shorter and names "call me if you get stuck" among its triggers.
- The gate's redaction also hides the credential after `Authorization: Basic`, `Token`, `Negotiate` or `NTLM`, not only the scheme word, so a command that carries one shows `authorization: [redacted]`.

## 0.2.11

- The gate runs on Windows and from a plugin folder whose path has a space or a symlink. Before, it printed nothing there, so Cursor blocked every shell command, MCP call and file edit the gate covers.

## 0.2.10

- The bundled Pushary skill is 0.13.1. It gives the next step for each `status --json` exit code, lists every agent id setup accepts, and keeps the Mac app in charge of the agents it connected.
- An approval the run cannot continue without is still asked after three pushes, wherever you are, instead of waiting in a chat nobody reads.
- Reminders: a body over 180 characters fails the call, and a reminder reaches you on your phone, or only in the Mac app when no phone is connected.
- The skill tells the agent not to say it notified you when nothing was pushed.
- A Partner customer can answer on a Mac they connected from their phone. The skill used to say they could not.

## 0.2.9

- The always-on rule no longer sends every question to your phone or asks you to approve a plan for work you already asked for. It asks in the chat when you are there and through `ask_user` when you are away.
- The bundled Pushary skill asks each question once, on one channel: in the chat when you are there, through `ask_user` when you are away. It no longer sends a question inside a notification.
- A reversible choice the agent would make anyway, inside the task, is made and listed in its final message instead of asked. An irreversible step, spending money or a decision outside its authority still gets a question.
- A question that closes unanswered is never approval: the agent does not take the step and asks you in the chat instead.
- Notification bodies are kept under 180 characters, where the phone cuts them.

## 0.2.8

- Hidden from Grok Bot. This plugin needs an API key and command hooks on your own computer, which a Bot's cloud computer does not have. Grok Bot users install [Pushary for Grok Bot](https://github.com/Pushary/grok-bot-plugin) instead.

## 0.2.6

- Under When I'm out, a file change nobody answers is refused, even when your rule approves on timeout. Cursor's file hooks have no prompt of their own, so the change used to run once the wait ended. Under Every time a rule that approves on timeout still runs the change, as before.

## 0.2.5

- Under When I'm out, a file change asks your phone every time, also while you are at the keyboard, and waits for your policy's timeout. Cursor's file hooks cannot show a prompt of their own. Before, the change was refused with "Switch to Every time" and nobody was asked, or it was refused after the 10 second push window when you were away. Shell commands and MCP calls keep When I'm out as it was, because Cursor prompts for those itself.
- The bundled Pushary skill says When I'm out waits 10 seconds for your phone by default, not 45.

## 0.2.4

- Stop the gated action when a question is missing after withdrawal, instead of treating it as a timeout that can approve the action.

## 0.2.3

- Approval text never hides part of a command. The value after a credential name is hidden only up to the first space, quote or piece of shell syntax, so `echo "password=" && rm -rf ~` and `eval TOKEN="x; rm -rf ~"` both show the `rm`. A private key block is hidden only when it holds nothing but the key.
- Updates and Terminal hand an approval back to Cursor promptly. The gate no longer waits for a phone answer that Updates never asks for, and it withdraws the phone question before Cursor decides. An answer that arrives in that moment still counts.
- A file change that goes back to the agent's own permissions is refused with the reason, because Cursor file hooks cannot show a local approval. Choose Every time for file changes you want to approve from your phone.
- With no phone or other notification channel connected, a file change is refused with a message that says so. Shell commands and MCP calls still open Cursor's own prompt with "No device connected, approve here."
- Approval questions carry the repository and the tool name the gate judged, so routing and repository rules apply to the question as they did to the gate. A file change is asked about with its full path, so path rules and routing match it. A path longer than 80 characters falls back to the file type instead of making the question fail.

## 0.2.2

- Allow file edits when the server explicitly says the action is not gated.
- Keep unresolved file checks denied with an accurate retry message, while shell/MCP hooks retain the native prompt.

## 0.2.0

The gate stopped carrying its own copy of the policy engine.

Pattern matching, glob compilation, the destructive-command list and policy
resolution all lived in this file, roughly two hundred and fifty lines of it,
kept in step with the real engine by hand. That is how 0.1.1 happened: the copy
matched on tool name alone, so every argument rule was invisible here. It also
never gained the safe read-only allowlist, so `git status` reached your phone
from Cursor and from nowhere else.

The gate now asks the server, which runs the same engine as every other client
over the same policy and mode state. There is nothing left to keep in step.

- The safe read-only allowlist applies here now: ordinary read-only commands
  stop reaching your phone.
- A policy change takes effect immediately. The five-minute on-disk policy cache
  is gone, along with the stale-cache fallback.
- An unreachable Pushary hands the command to Cursor's own prompt, as before.
  Nothing is ever denied because we could not reach the server.

## 0.1.1

Policy parity with the other agents. The gate matched rules on tool NAME alone, so
every argument rule was invisible here: a `Bash(rm:*)` deny you had written did
nothing, and `rm -rf` was auto-approved by a broad `Bash` allow. Cursor was
strictly less safe than Claude Code for the same dashboard policy.

- Argument rules now match: `Bash(git status)` exact, `Bash(npm test:*)` prefix,
  and path-style globs, with the same precedence the hook uses.
- The destructive ceiling applies: a command the classifier flags can no longer
  auto-approve through a general bare-tool or wildcard rule. An explicit rule you
  wrote still wins.
- Repo-scoped rules are honoured. Identity is the normalized git remote, read from
  `.git/config` as a file; credentials are stripped. `PUSHARY_REPO_KEY` pins it,
  `PUSHARY_REPO_KEY=off` disables scoping.
- Approvals now carry the command target and body, so the server can drop the
  one-tap Approve on a dangerous call and the audit trail records Cursor
  decisions at the same grain as every other agent.
- `scripts/pushary-gate.test.mjs` mirrors the monorepo's policy tests, since the
  matcher is vendored and cannot be imported.

Verified against the canonical matcher over 1512 resolutions: zero cases where
the gate is less safe. The remaining differences are all the safe-read-only
allowlist, which is deliberately not vendored because it only ever loosens a
decision.

## 0.1.0

Initial release.

- MCP server (`send_notification`, `ask_user`, `wait_for_answer`, `cancel_question`, `list_sessions`) wired via `mcp.json`, key supplied at runtime through `PUSHARY_API_KEY`.
- Always-on rule and full tool-reference skill so the agent uses Pushary proactively.
- `beforeShellExecution` gate (`scripts/pushary-gate.mjs`, zero-dependency) that evaluates risky commands against your Pushary dashboard policy — auto-approve, the four approval modes, timeout actions, live mode override, and kill switch, scoped to the Cursor conversation. Falls back to Cursor's own prompt when Pushary is unreachable, and is fail-closed: a broken gate blocks rather than allows.
- Commands: `/pushary-test`, `/notify-when-done`.
