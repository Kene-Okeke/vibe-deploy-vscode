// NEW: change detection: reading a folder and comparing it with the latest version's file list
import * as assert from 'assert';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { compareWithManifest, countWords, looksLikeProject, scanFolder, sha256, signatureOf } from '../scan';

async function write(root: string, file: string, text: string): Promise<void> {
	await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
	await fs.writeFile(path.join(root, file), text);
}

suite('Change detection', () => {
	let root: string;

	setup(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibe-scan-'));
		await write(root, 'index.html', '<h1>Hi</h1>');
		await write(root, 'src/App.jsx', 'export default 1');
		await write(root, '.env', 'SECRET=1');
		await write(root, '.env.example', 'SECRET=');
		await write(root, 'node_modules/react/index.js', 'x');
		await write(root, 'db.sqlite', 'x');
	});

	teardown(async () => {
		await fs.rm(root, { recursive: true, force: true });
	});

	test('scans every kept file with its fingerprint, skipping ignored ones and links', async () => {
		await fs.symlink(os.tmpdir(), path.join(root, 'outside'));
		const local = await scanFolder(root);
		assert.deepStrictEqual([...local.keys()].sort(), ['.env.example', 'index.html', 'src/App.jsx']);
		assert.strictEqual(local.get('index.html')!.sha256, sha256(Buffer.from('<h1>Hi</h1>')));
		assert.strictEqual(local.get('index.html')!.size, 11);
	});

	test('finds added, changed and deleted files', async () => {
		const manifest = {
			'index.html': { sha256: sha256(Buffer.from('<h1>Hi</h1>')), size: 11 },
			'src/App.jsx': { sha256: sha256(Buffer.from('old')), size: 3 },
			'old.css': { sha256: 'abc', size: 1 },
		};
		const changes = compareWithManifest(manifest, await scanFolder(root));
		assert.deepStrictEqual(changes, { added: ['.env.example'], changed: ['src/App.jsx'], deleted: ['old.css'], total: 3 });
		assert.strictEqual(countWords(changes.total), '3 files changed');
		assert.strictEqual(countWords(1), '1 file changed');
	});

	test('reuses fingerprints of files that were not saved again', async () => {
		const first = await scanFolder(root);
		const cache = new Map(first);
		cache.set('index.html', { ...first.get('index.html')!, sha256: 'from-cache' });
		const second = await scanFolder(root, cache);
		assert.strictEqual(second.get('index.html')!.sha256, 'from-cache');
		// saving again (new time) reads the file again
		const later = new Date(Date.now() + 5000);
		await fs.utimes(path.join(root, 'index.html'), later, later);
		const third = await scanFolder(root, cache);
		assert.strictEqual(third.get('index.html')!.sha256, sha256(Buffer.from('<h1>Hi</h1>')));
	});

	test('tells the right folder from the wrong one', async () => {
		const local = await scanFolder(root);
		const right = { 'index.html': { sha256: 'a', size: 1 }, 'src/App.jsx': { sha256: 'b', size: 1 } };
		const wrong = { 'main.py': { sha256: 'a', size: 1 }, 'app.py': { sha256: 'b', size: 1 }, 'index.html': { sha256: 'c', size: 1 } };
		assert.strictEqual(looksLikeProject(right, local).matches, true);
		assert.strictEqual(looksLikeProject(wrong, local).matches, false);
		assert.strictEqual(looksLikeProject({}, local).matches, true);
	});

	test('the same changes give the same signature, new changes a new one', async () => {
		const manifest = { 'index.html': { sha256: 'old', size: 1 } };
		const local = await scanFolder(root);
		const one = signatureOf(compareWithManifest(manifest, local), local);
		assert.strictEqual(signatureOf(compareWithManifest(manifest, local), local), one);
		await write(root, 'src/App.jsx', 'export default 2');
		const after = await scanFolder(root);
		assert.notStrictEqual(signatureOf(compareWithManifest(manifest, after), after), one);
	});
});
