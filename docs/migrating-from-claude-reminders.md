# Migrating from claude-reminders

cronbot is the successor to claude-reminders. It keeps the same verbs and flags
(`add`, `edit`, `list`, `show`, `next`, `snooze`, `rm`, `done`, `fire`,
`doctor`), so muscle memory carries over, and adds `--agent`, `report`, `runs`,
`tick`, `serve`, `install`, `uninstall` and `import`.

## Steps

1. Install and start the services: `npm i -g cronbot && cronbot install`.
2. Import your reminders:

   ```bash
   cronbot import /path/to/reminders.json --dry-run   # counts only
   cronbot import /path/to/reminders.json
   ```

3. Check: `cronbot list`, then `cronbot doctor`.
4. Retire the old scheduler once you are happy.

## `cronbot import`

- **The JSON wins.** Each imported job overwrites the same job in cronbot, so you
  can keep using claude-reminders and re-run the import to catch up.
- **It is safe to re-run.** Importing the same file twice changes nothing the
  second time.
- `--dry-run` reports the counts and writes nothing.
- `--verify-with <path-to-remind>` checks every imported due time against
  claude-reminders' own date resolution.

## Differences to know about

- Runs start hidden, and you only see a tab when the agent reports `needs-you`
  (or anything unexpected happens). See [how-runs-work.md](how-runs-work.md).
- The default Herdr space is `cronbot`, not `Reminders`. Set `default_workspace`
  to keep the old one.
- The binary is `cronbot`. `cronbot install --alias remind` links `remind` to it.
- Old HTTP clients can be served by setting `compat.claude_reminders_api = true`.
- While old tabs are still open, the pile-up guard also respects their labels.
- Install the new skill from `skills/cronbot/` in place of the old one.
