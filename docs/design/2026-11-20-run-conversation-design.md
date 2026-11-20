# A run's conversation in the web UI

## Intent

Runs start hidden, and a quiet one (`report nothing` or `snooze`) never shows a
tab. That is fine, and the user wants to keep it. What they miss from
claude-reminders is the agent's own account of what it did: the
daily upstream-sync agent used to end its tab with what it had updated. Today
the web UI shows only the one-line report reason and a `claude --resume`
command for a terminal.

They want to open any run in the web UI, on the Mac or the phone, and read its
conversation: what the agent said at each step and its closing write-up.

There are two parts, and the first is a prerequisite for the second:

1. **The closing write-up is lost today.** When a hidden run reports `nothing`
   or `snooze`, `applyReport` yields a `kill` effect, and `quietClose` closes
   the terminal 1.5 s later (`KILL_DELAY_MS`, `packages/dispatch/src/promote.ts`).
   The agent is still mid-turn: the report is a Bash call, and the agent's
   closing message comes after it. Run 3d1d257a (2026-11-20, an upstream-sync job) shows
   this. Its transcript ends with an API request at 15:06:54, the second the
   run ended. Neither the `report` tool call nor any final text made it to disk.
   A viewer alone would show the work but never the write-up.
2. **The viewer**: a Conversation page for a run, built from Claude Code's
   own session file.

## Goals

- A hidden run that reports `nothing` or `snooze` keeps running until the agent
  ends its turn, then its terminal is closed. The closing message is in the
  transcript.
- From any run in the web UI that has a Claude session, a **Conversation**
  link opens a page showing that run's conversation as a readable thread (the
  view the user picked):
  - the brief, collapsed, at the top;
  - each agent text message, in order, as prose (Markdown rendered);
  - each tool call as a one-line collapsed **step** ("Ran `git fetch upstream`",
    "Read `briefs/…md`") that expands to show its input and output;
  - the final write-up as the last message.
- Works for a run that is still going (it shows what has been written so far)
  and for any finished cronbot run.
- Reads well at phone width.

## Non-goals

- Thinking blocks, and Claude's bookkeeping entries (`attachment`,
  `api-request`, `mode`, `cost-state`, …). They are not shown.
- Live streaming. The page shows the transcript as it is when loaded; a
  reload (or a Refresh button) picks up more.
- Codex. Its adapter does not get a reader in this change. The user's 21 jobs all
  run Claude; Codex runs simply show no Conversation link.
- Runs imported from claude-reminders. They have no session id, so they get no
  link.
- MCP and the claude-reminders compat route. The conversation is a web UI and
  `/v1` feature only.
- Copying transcripts into cronbot's own store (approach 2, below).
- Changing the brief's "How to finish" text. Reporting stays as it is; only
  when the terminal closes changes.

## Anti-goals

- A hidden terminal that never closes. Whatever defers the close must still
  close it, even if the stop signal never comes or the daemon restarts.
- A quiet run that becomes visible because of this change. Deferring the close
  must not promote anything.
- Reading the transcript may never break the run's page. A missing, unreadable
  or unrecognised file degrades to "No conversation to show", with the reason,
  and the rest of the run still renders.

## Constraints

- Claude Code keeps sessions at `<claude config dir>/projects/<encoded cwd>/<session id>.jsonl`.
  The config dir is `$CLAUDE_CONFIG_DIR` or `~/.claude`. The folder-name
  encoding is Claude's own and undocumented, so find the file by session id
  (`projects/*/<session id>.jsonl`), not by re-encoding the job's cwd. A run
  records `session_id` but no cwd of its own.
- The format is undocumented and changes between Claude Code versions. All
  knowledge of it lives in the Claude adapter (`packages/agents/src/claude.ts`
  or a sibling file there). Unknown entry types and content blocks are skipped,
  not errors.
- The user's `cleanupPeriodDays` is 3650, so transcripts stay on disk for years;
  nothing needs to be copied for retention.
- Transcripts hold tool output, which can include secrets. The endpoint sits
  behind the same auth as the rest of `/v1` (bearer token or web session
  cookie) and nothing else. It is reachable over the tailnet like every other
  route; that is accepted.
- Size: today's upstream-sync run is 845 KB and 117 lines, almost all of it tool
  output. Long outputs must be cut so the page stays light on a phone.
- The daemon is the only reader. It runs on the same machine as the agent, as
  the same user.
- Stop signal: Claude's `Stop` hook already runs
  `cronbot report --if-unreported` at the end of every turn, and the server
  receives it as an `if_unreported` report. Today `applyReport` returns early
  with no effects when the run is no longer `running`, which is exactly the
  case after `report nothing`. That early return is where the deferred close
  hooks in.
- `quiet` runs never yield `kill` once promoted, and that stays true.

## Approaches

1. **Read Claude's own session file when the page asks (chosen).** A new
   `GET /v1/runs/:id/conversation` has the run's agent adapter find and parse
   the session file and return a normalized thread. No copy, works while a run
   is going, and nothing new is stored. Its cost is depending on Claude's
   undocumented format, kept inside the adapter.
2. **Copy the conversation into cronbot when a run ends.** Same parser, but
   the result is stored in cronbot's runs dir. Survives Claude deleting its
   files, but the user keeps them for 10 years, so it buys little. It doubles
   storage, has to wait for the agent to finish writing, and shows nothing
   while a run is going.
3. **A longer report instead of a transcript.** Ask the agent for a full
   write-up in `--reason`/`--summary`. Cheapest, but it is not the
   conversation the user asked to see. Dropped.

The user chose 1 on 2026-11-20.

## Decided

### Part 1: close a quiet run's terminal when its turn ends

- `report nothing` / `snooze` on a hidden run still records the outcome, ends
  the run (`ended_at`), and finishes a one-off, exactly as now. What changes is
  the `kill` effect. It no longer closes the terminal 1.5 s later. Instead it
  arms a **deferred close**: close when the agent's turn ends, or at a
  backstop, whichever comes first.
- The agent's turn ending is the `if_unreported` report from the `Stop` hook,
  arriving on a run that has already reported. When that run has a pending
  deferred close, close its terminal (after the same short delay as today, so
  the hook's own `report` call gets its reply).
- **Backstop: 5 minutes** after the report (my call: long enough for a closing
  message and a last command, short enough that an idle agent doesn't hold a
  hidden slot for long). At the backstop, close the terminal regardless.
- The deferred close survives a daemon restart. On startup (or on tick), any
  run whose deferred close is past its backstop is closed. The builder picks
  the storage (a nullable `close_after` instant on the run is the obvious one).
- A run that gets promoted while its close is pending (it can't today, since it
  has ended, but guard it) never has its terminal closed by this path.
- Snooze and nothing behave the same.
- **One report per run** (my call). The longer window makes a second explicit
  report possible: the agent might run `report nothing`, then `report
  needs-you` in its closing turn. Today `applyReport` would accept it, write
  `needs_you` over `nothing`, and `waitingToShow()` could then promote a quiet
  run. A `snooze` would move the job a second time. From now on, an explicit
  report (`needs_you`, `nothing`, `snooze`) on a run **whose deferred close is
  pending** is refused with a clear error ("run X already reported nothing; a
  run reports once"). This matches the brief, which says "Run exactly one of
  these". The rule is deliberately that narrow. Today's legitimate later reports
  keep working: needs-you then nothing or snooze once the user answered in the
  shown tab, a report after a `no_report` timeout, and a late report on a
  skipped run (all pinned by `packages/core/test/runs.test.ts`).
  `if_unreported` keeps its current behaviour, plus the close trigger above. A
  run is never promoted by this path.
- **A closing terminal never blocks the next launch** (my call). `launch` skips
  a job whose tab label is already on a live terminal (`openTab`,
  `packages/dispatch/src/launch.ts`), and a skipped one-off is marked `done`.
  So a 5-minute window would lose `report snooze 2m` on a one-off, and would
  skip a short-interval series or a Run now right after a quiet run. When the
  deferred close is armed, the terminal is relabelled so it no longer carries
  the job's `cronbot.tab` value (for example, `cronbot.tab=<label>#closing`,
  or a separate `cronbot.closing=1` label that `openTab` excludes; the
  builder's call). The next launch then proceeds, and for a moment two
  terminals exist for one job, the old one hidden and on its way out.
  Closing early to free the label was rejected: it cuts off the write-up this
  change exists to keep. If the relabel fails, log it and fall back to today's
  1.5 s close for that run.

### Part 2: the Conversation page

- **Adapter.** `AgentAdapter` gains an optional
  `readConversation(sessionId): Conversation | null`. Claude implements it;
  Codex does not. `null` means no file was found.
- **Thread shape** (the builder may rename fields):
  ```ts
  type Conversation = {
    items: Array<
      | { kind: 'message'; role: 'user' | 'agent'; text: string; at: string | null }
      | { kind: 'step'; tool: string; title: string; input: string;
          output: string | null; output_truncated: boolean; is_error: boolean; at: string | null }
    >;
    /** The last item is agent text, not a step: the agent finished its turn. */
    complete: boolean;
  };
  ```
  - Tool results are paired to their `tool_use` by `tool_use_id`.
  - The first user message is the cronbot launch prompt. Show it as the
    collapsed Brief, with the contents of the run's `brief_path` file when that
    still exists, else the prompt text.
  - Each step's output is cut to the first **16 KB** (my call), with
    `output_truncated: true`. Inputs are short and kept whole.
  - `title` is a one-line human label: for Bash, the command's `description`
    when present, else the first line of the command. For Read/Edit/Write, the
    file's path relative to the job's cwd where possible. For anything else,
    the tool name.
  - Sidechain (subagent) entries are left out in this change (my call). They
    would need nesting to read well.
- **Route.** `GET /v1/runs/:id/conversation` returns
  `{ conversation: Conversation | null, reason: string | null }`. The reason
  explains a null in plain words: "This run has no Claude session (it was
  imported from claude-reminders)", "Codex conversations aren't shown yet", or
  "Claude's session file is gone". A parse failure is logged and returns null
  with a reason, never a 500.
- **Web.**
  - A Conversation link in `RunRow.vue`'s detail, shown when the run has a
    `session_id` and the agent supports reading, next to Resume.
  - It opens a page of its own (my call: a thread is too long for the Activity
    column's expander, and a page reads best on the phone).
  - Routes, nested the same way the job page is so the back button returns to
    where you came from: `activity/runs/:id/conversation` and
    `jobs/:id/runs/:runId/conversation`, or one top-level
    `runs/:id/conversation` if that's simpler; the builder's call.
  - Header: job label, run time, outcome chip, then the thread. Steps use
    `<details>` like the existing "Technical details", in the same style.
  - Agent text is rendered as Markdown, sanitized (no raw HTML).
  - When `complete` is false and the run is still `running`, say "Still
    running" above a Refresh button. When it's false and the run has ended,
    say "The conversation ends here" so a cut-off ending is visible, not
    silent.
  - Copy follows the existing wording rules (docs/web-ui.md).

## Left to the builder

- Storage for the deferred close, and whether tick or the daemon's own timer
  fires the backstop.
- Field names, the exact route shape, and the Markdown renderer (prefer one
  the web app already has; otherwise a small, maintained one).
- Whether the step title logic grows beyond Bash/Read/Edit/Write.
- Test fixtures: a trimmed, scrubbed real transcript for the parser (one with
  a tool error, one cut off mid-turn, one with a sidechain), plus core tests
  for the deferred close (Stop closes it; backstop closes it; restart then
  backstop; a promoted run is never closed; a second explicit report is
  refused; a closing terminal doesn't make the next launch skip).
- Docs: `docs/how-runs-work.md` (the quiet-close row and timing) and
  `docs/web-ui.md` (the Conversation page).
