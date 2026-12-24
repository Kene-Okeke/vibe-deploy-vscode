// CHANGED: was the starter's sample test. Now runs the whole extension inside a real VS Code window against the
// pretend server: sign in through the browser link, link the folder, save a file, the question after the quiet
// wait, the upload of only that file, and the status bar going to "✓ Live".
import * as assert from 'assert';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { APPLY_FIX, Controller, NOT_NOW, REDEPLOY } from '../controller';
import { isIgnored } from '../ignore';
import { sha256 } from '../scan';
import { formOf, MockApi } from './mockApi';

const EXTENSION_ID = 'vibedeploy.vibe-deploy';

// NEW: wait until something is true (the watcher and the polling run on their own timers)
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 10000): Promise<void> {
	const started = Date.now();
	while (Date.now() - started < ms) {
		if (await check()) {
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.fail(`Timed out waiting for: ${what}`);
}

suite('Extension in VS Code', function () {
	this.timeout(30000);
	let mock: MockApi;
	let controller: Controller;
	let folder: string;
	const questions: string[] = [];
	let answer = REDEPLOY;
	const opened: string[] = [];

	suiteSetup(async () => {
		mock = new MockApi();
		await mock.start();
		const settings = vscode.workspace.getConfiguration('vibeDeploy');
		await settings.update('apiUrl', mock.url, vscode.ConfigurationTarget.Global);
		await settings.update('websiteUrl', 'http://website.test', vscode.ConfigurationTarget.Global);
		await settings.update('autoRedeploy', false, vscode.ConfigurationTarget.Global);

		const extension = vscode.extensions.getExtension<{ controller: Controller }>(EXTENSION_ID);
		assert.ok(extension, 'extension not found');
		controller = (await extension.activate()).controller;
		controller.ask = async (message) => {
			questions.push(message);
			return answer;
		};
		controller.openBrowser = async (url) => {
			opened.push(url);
			return true;
		};
		controller.pollMs = 50;
		controller.useQuietMs(300);

		// the test window's folder (made by .vscode-test.mjs) holds a tiny app
		folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
		await fs.writeFile(path.join(folder, 'index.html'), '<h1>v1</h1>');
		await fs.writeFile(path.join(folder, 'app.js'), 'console.log(1)');
		mock.manifest = {
			number: 1,
			root: '',
			files: {
				'index.html': { sha256: sha256(Buffer.from('<h1>v1</h1>')), size: 11 },
				'app.js': { sha256: sha256(Buffer.from('console.log(1)')), size: 14 },
			},
		};
	});

	suiteTeardown(async () => {
		await mock.stop();
	});

	test('the five commands are there', async () => {
		const commands = await vscode.commands.getCommands(true);
		for (const command of ['vibeDeploy.signIn', 'vibeDeploy.signOut', 'vibeDeploy.linkProject', 'vibeDeploy.redeployNow', 'vibeDeploy.openProject']) {
			assert.ok(commands.includes(command), command);
		}
		assert.match(controller.statusText, /Sign in/);
	});

	test('a sign-in link we did not start is refused', async () => {
		await controller.handleUri(vscode.Uri.parse(`${vscode.env.uriScheme}://${EXTENSION_ID}/auth?code=stolen&state=whatever`));
		assert.strictEqual(mock.sent('POST', '/api/v1/editor/token').length, 0, 'never asked the server');
		assert.match(controller.statusText, /Sign in/);
	});

	test('sign in: browser link with a challenge, code swapped for a token, no token in any link', async () => {
		const url = new URL(await controller.signIn());
		assert.strictEqual(url.origin + url.pathname, 'http://website.test/connect/vscode');
		assert.strictEqual(url.searchParams.get('scheme'), vscode.env.uriScheme);
		const challenge = url.searchParams.get('challenge')!;
		const state = url.searchParams.get('state')!;
		assert.strictEqual(challenge.length, 43);
		assert.ok(url.searchParams.get('editor'));

		// the website (after Allow) made a one-time code for that challenge and sends the editor back with it
		mock.codes.set('one-time-code', challenge);
		await controller.handleUri(vscode.Uri.parse(`${vscode.env.uriScheme}://${EXTENSION_ID}/auth?code=one-time-code&state=${state}`));
		assert.strictEqual(mock.sent('POST', '/api/v1/editor/token').length, 1);
		assert.match(controller.statusText, /Link project/);
		// the same link can't be used twice
		await controller.handleUri(vscode.Uri.parse(`${vscode.env.uriScheme}://${EXTENSION_ID}/auth?code=one-time-code&state=${state}`));
		assert.strictEqual(mock.sent('POST', '/api/v1/editor/token').length, 1);
		for (const request of mock.requests) {
			assert.ok(!request.path.includes(mock.token), 'token in a URL');
		}
	});

	test('link the folder to a project', async () => {
		assert.strictEqual(await controller.linkTo({ id: 7, name: 'my-app' }, folder), true);
		assert.deepStrictEqual(controller.link(), { projectId: 7, projectName: 'my-app', folder });
		assert.match(controller.statusText, /my-app/);
		// nothing was written into the project
		assert.deepStrictEqual((await fs.readdir(folder)).sort(), ['app.js', 'index.html']);
	});

	test('saving an ignored file (.env) asks nothing', async () => {
		await fs.writeFile(path.join(folder, '.env'), 'SECRET=1');
		await new Promise((resolve) => setTimeout(resolve, 1000));
		assert.deepStrictEqual(questions, []);
	});

	test('"Not now" is not asked again for the same changes', async () => {
		answer = NOT_NOW;
		await fs.writeFile(path.join(folder, 'app.js'), 'console.log(2)');
		await until(() => questions.length === 1, 'the question');
		assert.strictEqual(questions[0], '1 file changed. Redeploy to my-app?');
		await controller.checkForChanges();
		assert.strictEqual(questions.length, 1);
		assert.strictEqual(mock.sent('POST', '/api/v1/projects/7/versions/patch').length, 0);
	});

	test('save, wait, Redeploy: only the changed files are sent and the status bar ends on ✓ Live', async () => {
		answer = REDEPLOY;
		await fs.writeFile(path.join(folder, 'style.css'), 'h1{color:red}');
		await until(() => questions.length === 2, 'the second question');
		assert.strictEqual(questions[1], '2 files changed. Redeploy to my-app?');
		await until(() => /✓ Live/.test(controller.statusText), 'status ✓ Live');

		const [request] = mock.sent('POST', '/api/v1/projects/7/versions/patch');
		const form = await formOf(request);
		assert.strictEqual(form.get('base_version'), '1');
		assert.deepStrictEqual(JSON.parse(String(form.get('paths'))), ['app.js', 'style.css']);
		assert.deepStrictEqual(JSON.parse(String(form.get('deleted'))), []);

		await controller.openStatusPage();
		assert.strictEqual(opened.at(-1), 'http://website.test/projects/7/deployments/55/success');
	});

	test('a failed deployment: status bar says so and opens the failure page', async () => {
		mock.deploymentStatuses = ['building', 'failed'];
		await controller.redeploy();
		assert.match(controller.statusText, /✗ Failed, click to see why/);
		await controller.openStatusPage();
		assert.strictEqual(opened.at(-1), 'http://website.test/projects/7/deployments/55/failed');
	});

	test('open project in browser', async () => {
		await controller.openProject();
		assert.strictEqual(opened.at(-1), 'http://website.test/projects/7');
	});

	// NEW (fixes to your files)
	test('Apply in VS Code from the website: the fix goes in the file, the user\'s other lines stay, no Redeploy question for it', async () => {
		answer = NOT_NOW;
		const before = "\n<?php // api\nRoute::get('/a');\nRoute::get('/mine');";
		// the latest version already has this file as it is on disk, so only our fix will differ
		const files: Record<string, { sha256: string; size: number }> = {};
		for (const name of await fs.readdir(folder)) {
			if (isIgnored(name)) {
				continue; // never uploaded (.env from an earlier test), so never in a version
			}
			const data = await fs.readFile(path.join(folder, name));
			files[name] = { sha256: sha256(data), size: data.length };
		}
		files['api.php'] = { sha256: sha256(Buffer.from(before)), size: Buffer.byteLength(before) };
		mock.manifest = { number: 3, root: '', files };
		await fs.writeFile(path.join(folder, 'api.php'), before);
		await new Promise((resolve) => setTimeout(resolve, 800));
		const asked = questions.length;

		mock.fixes.set(60, {
			deployment_id: 60, project_id: 7, status: 'live', source: 'vscode', root: '',
			files: [{
				path: 'api.php', local_path: 'api.php', explanation: 'A blank line before <?php breaks your API.',
				edits: [{ find: '\n<?php', replace: '<?php' }],
				before: "\n<?php // api\nRoute::get('/a');", after: "<?php // api\nRoute::get('/a');",
			}],
		});
		const fixQuestions: string[] = [];
		controller.askFix = async (message) => {
			fixQuestions.push(message);
			return APPLY_FIX;
		};
		await controller.handleUri(vscode.Uri.parse('vscode://vibedeploy.vibe-deploy/fixes?deployment=60&project=7'));
		assert.strictEqual(fixQuestions[0], 'Vibe Deploy fixed api.php so your app works. A blank line before <?php breaks your API. Put the fix in your files too?');
		assert.strictEqual(await fs.readFile(path.join(folder, 'api.php'), 'utf8'), "<?php // api\nRoute::get('/a');\nRoute::get('/mine');");

		await new Promise((resolve) => setTimeout(resolve, 1000)); // longer than the quiet wait
		assert.deepStrictEqual(questions.slice(asked), [], 'asked to redeploy just for our fix');

		await controller.offerFixes(60); // answered already: not asked again
		assert.strictEqual(fixQuestions.length, 1);
	});

	test('a fix that no longer fits the file: nothing is changed, and the user is told why', async () => {
		mock.fixes.set(61, {
			deployment_id: 61, project_id: 7, status: 'live', source: 'vscode', root: '',
			files: [{ path: 'app.js', local_path: 'app.js', explanation: '', edits: [{ find: 'not in the file', replace: 'x' }], before: '', after: 'x' }],
		});
		const original = await fs.readFile(path.join(folder, 'app.js'), 'utf8');
		const fixQuestions: string[] = [];
		controller.askFix = async (message) => {
			fixQuestions.push(message);
			return undefined;
		};
		await controller.offerFixes(61, true);
		assert.match(fixQuestions[0], /app\.js changed where we fixed it/);
		assert.strictEqual(await fs.readFile(path.join(folder, 'app.js'), 'utf8'), original);
	});

	test('when the window opens: the newest live deployment\'s fix is offered once', async () => {
		mock.deploymentList = [{ id: 63, project_id: 7, status: 'failed' }, { id: 62, project_id: 7, status: 'live' }, { id: 50, project_id: 7, status: 'live' }];
		mock.fixes.set(62, {
			deployment_id: 62, project_id: 7, status: 'live', source: 'zip', root: '',
			files: [{ path: 'api.php', local_path: 'api.php', explanation: '', edits: [{ find: 'Route::get(\'/a\');', replace: 'Route::get(\'/b\');' }], before: '', after: "<?php // api\nRoute::get('/b');" }],
		});
		const fixQuestions: string[] = [];
		controller.askFix = async (message) => {
			fixQuestions.push(message);
			return 'No thanks';
		};
		await controller.lookForFixes(true);
		assert.strictEqual(fixQuestions.length, 1);
		assert.match(fixQuestions[0], /^Vibe Deploy fixed api\.php/);
		await controller.lookForFixes(true);
		assert.strictEqual(fixQuestions.length, 1, 'asked again after No thanks');
		assert.ok(!mock.requests.some((request) => request.path === '/api/v1/deployments/63/fixes'), 'looked at a failed deployment');
	});

	test('disconnected on the website: the extension notices and signs out', async () => {
		mock.token = 'a-different-token'; // the old one no longer works
		await controller.redeploy();
		assert.match(controller.statusText, /Sign in/);
	});
});
