// NEW: one test against the real Vibe Deploy backend running on this computer (npm run test:local).
// It makes a throwaway account and project, signs the extension in the real way (code + secret),
// sends one changed file, checks the server made version 2 from it, then deletes the project and signs out.
// Never run against the real site: the address comes from VIBE_DEPLOY_API_URL and must be localhost.
import * as assert from 'assert';
import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { Controller, REDEPLOY } from '../controller';

const API = process.env.VIBE_DEPLOY_API_URL || 'http://localhost:8000';
const EXTENSION_ID = 'vibedeploy.vibe-deploy';

// NEW: one request to the local backend as the throwaway user (the website's side of things)
async function call(method: string, route: string, token?: string, body?: string | FormData, json = false): Promise<any> {
	const headers: Record<string, string> = {};
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}
	if (json) {
		headers['Content-Type'] = 'application/json';
	}
	const response = await fetch(API + route, { method, headers, body });
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`${method} ${route} -> ${response.status} ${text}`);
	}
	return text ? JSON.parse(text) : undefined;
}

// skipped in the normal test run: it needs the backend running (npm run test:local)
const localSuite = process.env.VIBE_DEPLOY_LOCAL_TEST === '1' ? suite : suite.skip;

localSuite('Against the local backend', function () {
	// NEW: with VIBE_DEPLOY_WAIT_LIVE=1 (the worker is running too) it also waits for the app to go live
	const waitLive = process.env.VIBE_DEPLOY_WAIT_LIVE === '1';
	this.timeout(waitLive ? 900000 : 120000);

	test('sign in, link, send one changed file, version 2 is made from it, sign out', async () => {
		assert.match(API, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, 'only ever run this against the local backend');

		// 1. a throwaway account (random email and password, never printed)
		const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
		const signup = await call('POST', '/api/v1/auth/signup', undefined, JSON.stringify({
			username: `ext-test-${id}`, email: `ext-test-${id}@example.test`, password: `Pw-${id}-${Math.random().toString(36)}`,
		}), true);
		const userToken: string = signup.access_token;

		// 2. a tiny app, uploaded as a ZIP the normal way (version 1)
		const folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
		await fs.writeFile(path.join(folder, 'index.html'), '<h1>Hello from version 1</h1>');
		await fs.writeFile(path.join(folder, 'style.css'), 'h1 { color: black; }');
		const zipPath = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'vibe-zip-')), 'app.zip');
		execFileSync('zip', ['-q', '-r', zipPath, 'index.html', 'style.css'], { cwd: folder });
		const upload = new FormData();
		upload.append('project_name', `ext-test-${id}`);
		upload.append('file', new Blob([new Uint8Array(await fs.readFile(zipPath))]), 'app.zip');
		const project = await call('POST', '/api/v1/projects', userToken, upload);
		const projectId: number = project.project_id;

		try {
			// 3. the extension, pointed at the local backend
			await vscode.workspace.getConfiguration('vibeDeploy').update('apiUrl', API, vscode.ConfigurationTarget.Global);
			await vscode.workspace.getConfiguration('vibeDeploy').update('websiteUrl', 'http://localhost:5173', vscode.ConfigurationTarget.Global);
			const controller = (await vscode.extensions.getExtension<{ controller: Controller }>(EXTENSION_ID)!.activate()).controller;
			controller.openBrowser = async () => true;
			controller.ask = async () => REDEPLOY;
			controller.useQuietMs(300);

			// 4. sign in the real way: the website's Allow button makes a code for our challenge, the extension swaps it
			const signIn = new URL(await controller.signIn());
			const made = await call('POST', '/api/v1/editor/codes', userToken, JSON.stringify({
				challenge: signIn.searchParams.get('challenge'), editor: 'Test editor',
			}), true);
			await controller.handleUri(vscode.Uri.parse(
				`${vscode.env.uriScheme}://${EXTENSION_ID}/auth?code=${made.code}&state=${signIn.searchParams.get('state')}`));
			const connections = await call('GET', '/api/v1/editor/tokens', userToken);
			assert.strictEqual(connections.length, 1, 'one connected editor on the Account page');
			assert.strictEqual(connections[0].editor, 'Test editor');

			// 5. link, change one file and delete another, and let the watcher do the rest
			assert.strictEqual(await controller.linkTo({ id: projectId, name: `ext-test-${id}` }, folder), true);
			await fs.writeFile(path.join(folder, 'index.html'), '<h1>Hello from the editor</h1>');
			await fs.rm(path.join(folder, 'style.css'));
			let versions: any[] = [];
			const started = Date.now();
			while (Date.now() - started < 60000) {
				versions = await call('GET', `/api/v1/projects/${projectId}/versions`, userToken);
				if (versions.length >= 2) {
					break;
				}
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
			const latest = versions.find((version) => version.number === 2);
			assert.ok(latest, 'version 2 was made');
			assert.strictEqual(latest.source, 'vscode');
			const changes = await call('GET', `/api/v1/projects/${projectId}/versions/2/changes`, userToken);
			assert.deepStrictEqual(changes.changed, ['index.html']);
			assert.deepStrictEqual(changes.deleted, ['style.css']);
			assert.deepStrictEqual(changes.added, []);

			// NEW: 5b. with the worker running: the status bar reaches "✓ Live" and the live app shows the edit
			if (waitLive) {
				const waitStarted = Date.now();
				while (!/✓ Live|✗ Failed/.test(controller.statusText) && Date.now() - waitStarted < 840000) {
					await new Promise((resolve) => setTimeout(resolve, 1000));
				}
				assert.match(controller.statusText, /✓ Live/, 'the redeploy from the editor went live');
				const live = await call('GET', `/api/v1/projects/${projectId}`, userToken);
				const page = await (await fetch(live.live_deployment.url)).text();
				assert.ok(page.includes('Hello from the editor'), 'the live app shows the change made in the editor');
			}

			// 6. sign out: the server forgets the editor's token (gone from Connected editors)
			await controller.signOut();
			assert.strictEqual((await call('GET', '/api/v1/editor/tokens', userToken)).length, 0);
		} finally {
			// the server won't delete a project while its deployment is queued (no worker running): leave it then
			try {
				await call('DELETE', `/api/v1/projects/${projectId}`, userToken);
			} catch (error) {
				console.log(`Left the test project #${projectId} behind: ${(error as Error).message}`);
			}
		}
	});
});
