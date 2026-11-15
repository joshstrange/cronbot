# Migrating from claude-reminders

cronbot is the successor to claude-reminders. It keeps the same verbs and flags
(`add`, `edit`, `list`, `show`, `next`, `snooze`, `rm`, `done`, `fire`,
`doctor`), so muscle memory carries over, and adds `--agent`, `report`, `runs`,
`tick`, `daemon`, `ui`, `install`, `uninstall` and `import`. (`serve` still works as
a deprecated alias of `daemon`.)

**Never run both schedulers live.** claude-reminders and cronbot each dispatch
every job that is due, so with both running every job fires twice. And each
import rewinds cronbot's due times to the JSON's, so importing while cronbot's
scheduler runs fires again what cronbot already ran. Until the cutover below,
cronbot's scheduler stays off: `cronbot install` (which starts it) is the last
step, not the first.

## Steps

1. Install the binary only: `npm i -g cronbot`. Do **not** run
   `cronbot install` yet; nothing is scheduled until you do.
2. Optional shadow run, while claude-reminders stays in charge. This is a
   dry run only: it imports into cronbot's own store and shows what cronbot
   would dispatch, but launches nothing.

   ```bash
   cronbot import /path/to/reminders.json --dry-run   # counts only
   cronbot import /path/to/reminders.json
   cronbot tick --dry-run                             # what a tick would do now
   ```

   Repeat as often as you like. Do not run `cronbot tick` without `--dry-run`,
   `cronbot fire`, or `cronbot install` during the shadow run.

3. Cut over, in this order:
   1. **Stop claude-reminders' scheduler** (unload its launchd agent or systemd
      timer) and make sure no `remind` tick is still running.
   2. Run the final import: `cronbot import /path/to/reminders.json`.
   3. If `~/.local/bin/remind` is claude-reminders' own link, remove it, then
      start cronbot: `cronbot install` (or `cronbot install --alias remind`).
      `--alias` refuses to replace a link that points at another tool.
   4. Check: `cronbot list`, then `cronbot doctor`.

4. From now on, change jobs in cronbot only. Do not re-import: the old JSON
   no longer matches what cronbot has run.

cronbot runs as **one** background service, `com.cronbot.daemon` on macOS or
`cronbot.service` on Linux: the API, the web UI and the scheduler in one process.
If you ran an earlier cronbot that installed separate serve and tick services
(`com.cronbot.serve` and `com.cronbot.tick`, or `cronbot-serve.service` and
`cronbot-tick.service`/`.timer`), running `cronbot install` migrates them
automatically: it stops and removes the old ones, then installs the daemon.
Anything of yours that checks for the old labels to tell whether cronbot is live
should check for `com.cronbot.daemon` too.

## `cronbot import`

- **The JSON wins.** Each imported job (`r-…` ids) overwrites the same job in
  cronbot: its due time, and its agent and permission mode. A job you deleted
  in cronbot comes back if the JSON still lists it. That is why import belongs
  only to the shadow run and the cutover, never after it.
- **It is safe to re-run on the same file.** Importing the same file twice
  changes nothing the second time.
- `--dry-run` reports the counts and writes nothing.
- `--verify-with <path-to-remind>` checks every imported due time against
  claude-reminders' own date resolution.

## Differences to know about

- There is a web UI: run `cronbot ui` to sign in (see [web-ui.md](web-ui.md)).
  Runs imported from claude-reminders never appear in its "Waiting on you".
- Runs start hidden, and you only see a tab when the agent reports `needs-you`
  (or anything unexpected happens). See [how-runs-work.md](how-runs-work.md).
- The default Herdr space is `cronbot`, not `Reminders`. Set `default_workspace`
  to keep the old one.
- The binary is `cronbot`. `cronbot install --alias remind` links `remind` to it.
- Old HTTP clients can be served by setting `compat.claude_reminders_api = true`.
- `push_command` gets cronbot's own JSON on stdin (see
  [configuration.md](configuration.md)), not the shape claude-reminders' hooks
  sent. A script written for the old shape needs a small wrapper.
- While old tabs are still open, the pile-up guard also respects their labels.
- Install the new skill from `skills/cronbot/` in place of the old one.
