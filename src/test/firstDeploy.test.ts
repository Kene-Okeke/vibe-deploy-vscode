// NEW (first deploy from VS Code): in a real VS Code window, against the pretend server. A folder that isn't on
// Vibe Deploy yet: nothing is suggested until the app is ready, then "Put it online" uploads it (no secrets, no
// installed packages) as a new project, links the folder and follows it to live. Runs after extension.test.ts
import * as assert from 'assert';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Controller, LINK_IT, NEVER_ASK, NOT_NOW, PUT_ONLINE } from '../controller';
import { ASK_AGAIN_MS, WORK_MS } from '../ready';
import { sha256 } from '../scan';
import { formOf, MockApi } from './mockApi';

const EXTENSION_ID = 'vibedeploy.vibe-deploy';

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

// NEW: what a terminal command looks like to the extension (VS Code 1.93+ sends these)
function command(value: string, exitCode?: number) {
	return { execution: { commandLine: { value } }, terminal: {} as vscode.Terminal, exitCode };
}

suite('First deploy from VS Code', function () {
	this.timeout(30000);
	let mock: MockApi;
	let controller: Controller;
	let folder: string;
	let clock = 0;
	const questions: string[] = [];
	let answer: string | undefined = NOT_NOW;
	const opened: string[] = [];
	const state = (controller: Controller) => (controller as unknown as { context: vscode.ExtensionContext }).context;

	async function freshFolderRecord(): Promise<void> {
		await state(controller).globalState.update('vibeDeploy.suggest', undefined);
		await state(controller).workspaceState.update('vibeDeploy.link', undefined);
		await controller.refresh();
	}

	// a save in the folder, then the quiet moment
	async function saveAndWait(): Promise<void> {
		controller.savedElsewhere(vscode.Uri.file(path.join(folder, 'src', 'main.js')));
		await controller.checkSuggestion();
	}

	async function signIn(): Promise<void> {
		const url = new URL(await controller.signIn());
		mock.codes.set('code-' + url.searchParams.get('state'), url.searchParams.get('challenge')!);
		await controller.handleUri(vscode.Uri.parse(
			`${vscode.env.uriScheme}://${EXTENSION_ID}/auth?code=code-${url.searchParams.get('state')}&state=${url.searchParams.get('state')}`));
	}

	suiteSetup(async () => {
		mock = new MockApi();
		await mock.start();
		mock.projects = [];
		await vscode.workspace.getConfiguration('vibeDeploy').update('apiUrl', mock.url, vscode.ConfigurationTarget.Global);
		const extension = vscode.extensions.getExtension<{ controller: Controller }>(EXTENSION_ID);
		controller = (await extension!.activate()).controller;
		controller.askSuggest = async (message) => {
			questions.push(message);
			return answer;
		};
		controller.openBrowser = async (url) => {
			opened.push(url);
			return true;
		};
		controller.now = () => clock;
		controller.ask = async () => NOT_NOW; // the Redeploy question, for folders this suite links
		controller.pollMs = 50;
		controller.useQuietMs(60 * 60 * 1000); // the tests call checkSuggestion themselves, at the right moments

		folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
		for (const name of await fs.readdir(folder)) {
			await fs.rm(path.join(folder, name), { recursive: true, force: true });
		}
		await fs.mkdir(path.join(folder, 'src'));
		await fs.mkdir(path.join(folder, 'node_modules', 'react'), { recursive: true });
		await fs.writeFile(path.join(folder, 'package.json'), '{"name":"shop","scripts":{"dev":"vite","build":"vite build"}}');
		await fs.writeFile(path.join(folder, 'src', 'main.js'), 'console.log("shop")');
		await fs.writeFile(path.join(folder, '.env'), 'SECRET=never-uploaded');
		await fs.writeFile(path.join(folder, 'node_modules', 'react', 'index.js'), 'big');
		await freshFolderRecord();
		await signIn();
	});

	// the other suites share this window and its folder: leave both as they were
	suiteTeardown(async () => {
		controller.now = () => Date.now();
		for (const name of await fs.readdir(folder)) {
			await fs.rm(path.join(folder, name), { recursive: true, force: true });
		}
		await freshFolderRecord();
		await mock.stop();
	});

	test('the command is there', async () => {
		assert.ok((await vscode.commands.getCommands(true)).includes('vibeDeploy.putOnline'));
	});

	test('brand new: nothing is suggested yet', async () => {
		clock = 1_000_000;
		await saveAndWait();
		assert.deepStrictEqual(questions, []);
	});

	test('worked on for a while, but it never ran: nothing', async () => {
		clock += WORK_MS;
		await saveAndWait();
		assert.deepStrictEqual(questions, []);
	});

	test('npm run dev crashed straight away: still nothing', async () => {
		const crashed = command('npm run dev', 1);
		controller.commandStarted(crashed);
		controller.commandEnded(crashed);
		await saveAndWait();
		assert.deepStrictEqual(questions, []);
	});

	test('the build worked, but the Problems panel shows an error: nothing', async () => {
		const built = command('npm run build', 0);
		controller.commandStarted(built);
		controller.commandEnded(built);
		const problems = vscode.languages.createDiagnosticCollection('test');
		problems.set(vscode.Uri.file(path.join(folder, 'src', 'main.js')), [
			new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), 'Unexpected token', vscode.DiagnosticSeverity.Error)]);
		try {
			await saveAndWait();
			assert.deepStrictEqual(questions, []);
		} finally {
			problems.dispose();
		}
	});

	test('ready: asked once; "Not now" waits a few days; never more than twice', async () => {
		answer = NOT_NOW;
		await saveAndWait();
		assert.strictEqual(questions.length, 1);
		assert.strictEqual(questions[0], 'Your app looks ready to go live. Put shop online with Vibe Deploy? It takes about 2 minutes.');
		await saveAndWait();
		assert.strictEqual(questions.length, 1, 'asked again straight away');
		clock += ASK_AGAIN_MS;
		await saveAndWait();
		assert.strictEqual(questions.length, 2);
		clock += ASK_AGAIN_MS * 10;
		await saveAndWait();
		assert.strictEqual(questions.length, 2, 'asked a third time');
		assert.strictEqual(mock.sent('POST', '/api/v1/projects').length, 0, 'uploaded without a yes');
	});

	test('"Don\'t ask for this folder" is never asked again', async () => {
		await freshFolderRecord();
		questions.length = 0;
		answer = NEVER_ASK;
		await saveAndWait();
		await controller.markRan(folder);
		clock += WORK_MS;
		await saveAndWait();
		assert.strictEqual(questions.length, 1);
		clock += ASK_AGAIN_MS * 10;
		await saveAndWait();
		assert.strictEqual(questions.length, 1);
	});

	test('Put it online: one upload of every file but secrets and installed packages, linked, followed to live', async () => {
		await freshFolderRecord();
		questions.length = 0;
		answer = PUT_ONLINE;
		await saveAndWait(); // remembers the folder
		await controller.markRan(folder);
		clock += WORK_MS;
		await saveAndWait();
		assert.strictEqual(questions.length, 1);
		await until(() => /✓ Live/.test(controller.statusText), 'status ✓ Live');

		const sent = mock.sent('POST', '/api/v1/projects');
		assert.strictEqual(sent.length, 1);
		const form = await formOf(sent[0]);
		assert.strictEqual(form.get('project_name'), 'shop');
		assert.strictEqual(form.get('source'), 'vscode');
		const zip = Buffer.from(await (form.get('file') as Blob).arrayBuffer());
		assert.ok(zip.includes(Buffer.from('package.json')) && zip.includes(Buffer.from('src/main.js')));
		assert.ok(!zip.includes(Buffer.from('.env')), 'the .env file was uploaded');
		assert.ok(!zip.includes(Buffer.from('node_modules')), 'installed packages were uploaded');
		assert.deepStrictEqual(controller.link(), { projectId: 8, projectName: 'shop', folder });
		// a linked folder gets the Redeploy question from now on, not this one
		questions.length = 0;
		clock += ASK_AGAIN_MS * 10;
		await saveAndWait();
		assert.deepStrictEqual(questions, []);
	});

	test('a folder that is already one of their projects is linked, not made twice', async () => {
		await freshFolderRecord();
		questions.length = 0;
		answer = LINK_IT;
		mock.projects = [{ id: 7, name: 'my-app', subdomain: 'my-app' }];
		mock.manifest = {
			number: 1, root: '',
			files: {
				'package.json': { sha256: sha256(await fs.readFile(path.join(folder, 'package.json'))), size: 1 },
				'src/main.js': { sha256: 'older', size: 1 },
			},
		};
		await saveAndWait();
		await controller.markRan(folder);
		clock += WORK_MS;
		await saveAndWait();
		assert.strictEqual(questions.length, 1);
		assert.match(questions[0], /^This folder looks like my-app on Vibe Deploy\. Link it/);
		assert.strictEqual(controller.link()?.projectId, 7);
		assert.strictEqual(mock.sent('POST', '/api/v1/projects').length, 1, 'made a second project');
		mock.projects = [];
	});

	test('signed out: Put it online signs in first, then carries on by itself', async () => {
		await freshFolderRecord();
		await controller.signOut();
		mock.newDeploymentStatuses = ['live'];
		const before = mock.sent('POST', '/api/v1/projects').length;
		opened.length = 0;
		await controller.putOnline(folder);
		assert.strictEqual(mock.sent('POST', '/api/v1/projects').length, before, 'uploaded while signed out');
		const url = new URL(opened[0]);
		mock.codes.set('later', url.searchParams.get('challenge')!);
		await controller.handleUri(vscode.Uri.parse(`${vscode.env.uriScheme}://${EXTENSION_ID}/auth?code=later&state=${url.searchParams.get('state')}`));
		await until(() => mock.sent('POST', '/api/v1/projects').length === before + 1, 'the upload after signing in');
		await until(() => /✓ Live/.test(controller.statusText), 'status ✓ Live');
	});

	test('the server says no (no credits left): the reason is shown, nothing is linked', async () => {
		await freshFolderRecord();
		mock.createAnswer = { status: 402, body: { detail: 'You have no credits left. Add credits to deploy.' } };
		const result = await controller.putOnline(folder);
		assert.strictEqual(result, undefined);
		assert.strictEqual(controller.link(), undefined);
	});
});
