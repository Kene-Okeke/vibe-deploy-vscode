// NEW: the "send only what changed" request, checked against the pretend server
import * as assert from 'assert';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Api, ApiError } from '../api';
import { buildPatchForm, MAX_PATCH_FILES } from '../patch';
import { challengeOf, makeState, makeVerifier } from '../pkce';
import { formOf, MockApi } from './mockApi';

suite('Sending changes', () => {
	let root: string;
	let mock: MockApi;

	setup(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), 'vibe-patch-'));
		await fs.mkdir(path.join(root, 'src'));
		await fs.writeFile(path.join(root, 'src', 'App.jsx'), 'new app');
		await fs.writeFile(path.join(root, 'new.css'), 'body{}');
		mock = new MockApi();
		await mock.start();
	});

	teardown(async () => {
		await mock.stop();
		await fs.rm(root, { recursive: true, force: true });
	});

	test('sends the base version, the changed files and the deleted paths', async () => {
		const changes = { added: ['new.css'], changed: ['src/App.jsx'], deleted: ['old.js'], total: 3 };
		const built = await buildPatchForm(root, 4, changes);
		assert.ok(built.form, built.error);
		const started = await new Api(mock.url + '/', mock.token).sendChanges(7, built.form!);
		assert.strictEqual(started.version, 2);

		const [request] = mock.sent('POST', '/api/v1/projects/7/versions/patch');
		assert.strictEqual(request.authorization, `Bearer ${mock.token}`);
		const form = await formOf(request);
		assert.strictEqual(form.get('base_version'), '4');
		assert.strictEqual(form.get('source'), 'vscode');
		assert.deepStrictEqual(JSON.parse(String(form.get('paths'))), ['src/App.jsx', 'new.css']);
		assert.deepStrictEqual(JSON.parse(String(form.get('deleted'))), ['old.js']);
		const files = form.getAll('files') as File[];
		assert.deepStrictEqual(await Promise.all(files.map((file) => file.text())), ['new app', 'body{}']);
	});

	test('never sends a secret, even if asked to', async () => {
		await fs.writeFile(path.join(root, '.env'), 'SECRET=1');
		const built = await buildPatchForm(root, 1, { added: ['.env'], changed: [], deleted: [], total: 1 });
		assert.match(built.error ?? '', /never leave your computer/);
	});

	test('too many files: says to upload a ZIP instead, before reading anything', async () => {
		const many = Array.from({ length: MAX_PATCH_FILES + 1 }, (_, index) => `f${index}.txt`);
		const built = await buildPatchForm(root, 1, { added: many, changed: [], deleted: [], total: many.length });
		assert.match(built.error ?? '', /More than 500 files/);
	});

	test('a newer version on the server gives its message in plain words', async () => {
		mock.patchAnswer = { status: 409, body: { detail: 'Your project has a newer version (5). Reload and try again.' } };
		const built = await buildPatchForm(root, 4, { added: [], changed: ['src/App.jsx'], deleted: [], total: 1 });
		await assert.rejects(new Api(mock.url, mock.token).sendChanges(7, built.form!), (error: ApiError) =>
			error.status === 409 && /newer version \(5\)/.test(error.message));
	});

	test('an unreachable server says so in plain words', async () => {
		await assert.rejects(new Api('http://127.0.0.1:9', 'x').projects(), (error: ApiError) =>
			error.status === 0 && /Can't reach Vibe Deploy/.test(error.message));
	});

	test('sign-in secret: the challenge is the standard S256 fingerprint and is never the secret', () => {
		const verifier = makeVerifier();
		assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
		assert.match(challengeOf(verifier), /^[A-Za-z0-9_-]{43}$/);
		assert.notStrictEqual(challengeOf(verifier), verifier);
		// the example from the PKCE standard (RFC 7636)
		assert.strictEqual(challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
		assert.notStrictEqual(makeState(), makeState());
	});
});
