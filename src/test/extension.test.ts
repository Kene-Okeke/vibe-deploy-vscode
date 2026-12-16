// CHANGED: was the starter's sample test. Now runs the whole extension inside a real VS Code window against the
// pretend server: sign in through the browser link, link the folder, save a file, the question after the quiet
// wait, the upload of only that file, and the status bar going to "✓ Live".
import * as assert from 'assert';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Controller, NOT_NOW, REDEPLOY } from '../controller';
import { sha256 } from '../scan';
import { formOf, MockApi } from './mockApi';

const EXTENSION_ID = 'your-publisher-id.vibe-deploy';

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

	test('disconnected on the website: the extension notices and signs out', async () => {
		mock.token = 'a-different-token'; // the old one no longer works
		await controller.redeploy();
		assert.match(controller.statusText, /Sign in/);
	});
});
