// Import this first in every test file. It points every path cronbot reads or
// writes at a fresh temp directory, so a test can never touch real state.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const testRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cronbot-test-')));
export const testHome = join(testRoot, 'home');
export const testConfigDir = join(testRoot, 'config');
export const testStateDir = join(testRoot, 'state');

for (const dir of [testHome, testConfigDir, testStateDir]) mkdirSync(dir, { recursive: true });

process.env.HOME = testHome;
process.env.CRONBOT_CONFIG_DIR = testConfigDir;
process.env.CRONBOT_STATE_DIR = testStateDir;
// Nothing may fall back to the real XDG dirs, and a test run started from
// inside a cronbot run must not look like one.
delete process.env.XDG_CONFIG_HOME;
delete process.env.XDG_STATE_HOME;
delete process.env.CRONBOT_RUN;
// Nor may it read the session that is running the tests, or link skills into the
// real agents' config dirs.
delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.CLAUDE_SESSION_ID;
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;
// Tests exercise degrade/promote paths that notify; never show those on the desktop.
process.env.CRONBOT_NOTIFY = 'off';

process.on('exit', () => rmSync(testRoot, { recursive: true, force: true }));
