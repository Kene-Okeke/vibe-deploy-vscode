// NEW (first deploy from VS Code): when a folder counts as an app that is ready to go live
import * as assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { ASK_AGAIN_MS, findApp, hasRunSigns, isRunCommand, MAX_ASKS, newRecord, shouldSuggest, WORK_MS } from '../ready';

async function folderWith(files: Record<string, string>): Promise<string> {
	const root = await fs.mkdtemp(path.join(tmpdir(), 'vibe-ready-'));
	for (const [name, text] of Object.entries(files)) {
		await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
		await fs.writeFile(path.join(root, name), text);
	}
	return root;
}

suite('Is the app ready?', () => {
	test('apps we can host are found, with a friendly name', async () => {
		assert.deepStrictEqual(await findApp(await folderWith({ 'package.json': '{"name":"shop","scripts":{"dev":"vite"}}' })), { kind: 'node', name: 'shop' });
		const python = await folderWith({ 'requirements.txt': 'fastapi\nuvicorn' });
		assert.deepStrictEqual(await findApp(python), { kind: 'python', name: path.basename(python) });
		assert.strictEqual((await findApp(await folderWith({ 'index.html': '<h1>hi</h1>' })))?.kind, 'static');
		assert.strictEqual((await findApp(await folderWith({ 'composer.json': '{}' })))?.kind, 'static');
		assert.strictEqual((await findApp(await folderWith({ 'backend/requirements.txt': 'Flask==3', 'frontend/notes.md': '' })))?.kind, 'python', 'one folder down');
	});

	test('folders that aren\'t apps yet are not', async () => {
		assert.strictEqual(await findApp(await folderWith({ 'notes.md': '# ideas' })), undefined);
		assert.strictEqual(await findApp(await folderWith({ 'package.json': '{"name":"x","dependencies":{"react":"18"}}' })), undefined, 'no way to build or start it');
		assert.strictEqual(await findApp(await folderWith({ 'package.json': '{ broken' })), undefined);
		assert.strictEqual(await findApp(await folderWith({ 'requirements.txt': 'pandas\nnumpy' })), undefined, 'a data script, not a web app');
		assert.strictEqual(await findApp(await folderWith({ 'node_modules/x/package.json': '{"scripts":{"build":"x"}}' })), undefined, 'installed packages don\'t count');
		assert.strictEqual((await findApp(await folderWith({ 'package.json': '{"name":"@me/app","scripts":{"build":"x"}}' })))?.name !== '@me/app', true);
	});

	test('signs it ran here: a build folder or Python\'s __pycache__', async () => {
		assert.strictEqual(await hasRunSigns(await folderWith({ 'package.json': '{}' })), false);
		assert.strictEqual(await hasRunSigns(await folderWith({ 'dist/index.html': '' })), true);
		assert.strictEqual(await hasRunSigns(await folderWith({ 'web/.next/x': '' })), true);
		assert.strictEqual(await hasRunSigns(await folderWith({ 'api/__pycache__/main.pyc': '' })), true);
	});

	test('commands that run or build the app', () => {
		for (const command of ['npm run dev', 'npm start', 'pnpm build', 'yarn dev', 'bun run build', 'npx vite', 'next dev', 'npx next build', 'vite build',
			'python app.py', 'python3 manage.py runserver', 'python -m uvicorn main:app', 'uvicorn main:app --reload', 'flask run', 'php artisan serve', 'node server.js', 'cd web && npm run dev']) {
			assert.strictEqual(isRunCommand(command), true, command);
		}
		for (const command of ['npm install', 'npm i react', 'git status', 'python', 'python -m pip install flask', 'python -m venv .venv', 'python --version', 'ls', 'npx vitest', 'next lint', 'npm test']) {
			assert.strictEqual(isRunCommand(command), false, command);
		}
	});

	test('when to suggest', () => {
		const start = 1_000_000;
		const app = { kind: 'node' as const, name: 'shop' };
		const ready = { app, ranOk: true, errors: 0 };
		const record = newRecord(start);
		const later = start + WORK_MS;
		assert.strictEqual(shouldSuggest(record, ready, later), true);
		assert.strictEqual(shouldSuggest(record, ready, later - 1), false, 'brand new: not yet');
		assert.strictEqual(shouldSuggest(record, { ...ready, app: undefined }, later), false, 'not an app');
		assert.strictEqual(shouldSuggest(record, { ...ready, ranOk: false }, later), false, 'never ran');
		assert.strictEqual(shouldSuggest({ ...record, ranOk: true }, { ...ready, ranOk: false }, later), true, 'ran earlier');
		assert.strictEqual(shouldSuggest(record, { ...ready, errors: 1 }, later), false, 'errors showing');
		const askedOnce = { ...record, asked: 1, lastAskedAt: later };
		assert.strictEqual(shouldSuggest(askedOnce, ready, later + ASK_AGAIN_MS - 1), false, 'Not now: wait');
		assert.strictEqual(shouldSuggest(askedOnce, ready, later + ASK_AGAIN_MS), true, 'asked again after a few days');
		assert.strictEqual(shouldSuggest({ ...record, asked: MAX_ASKS, lastAskedAt: 0 }, ready, later * 10), false, 'at most twice');
		assert.strictEqual(shouldSuggest({ ...record, never: true }, ready, later), false, 'Don\'t ask for this folder');
	});
});
