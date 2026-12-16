// CHANGED: the starter's test settings, plus a fresh empty folder for the test window to open (the tests write a
// tiny app into it) and no other extensions. Set VIBE_DEPLOY_LOCAL_TEST=1 to also run the test against the
// local backend (npm run test:local).
import { defineConfig } from '@vscode/test-cli';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const local = process.env.VIBE_DEPLOY_LOCAL_TEST === '1';

export default defineConfig({
	files: local ? 'out/test/local.test.js' : 'out/test/**/*.test.js',
	workspaceFolder: mkdtempSync(join(tmpdir(), 'vibe-deploy-test-')),
	launchArgs: ['--disable-extensions'],
	mocha: { timeout: local ? 900000 : 20000 }, // the local test sets its own, shorter limit unless it waits for live
});
