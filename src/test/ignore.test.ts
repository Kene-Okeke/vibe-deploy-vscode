// NEW: the ignore list: what never leaves the user's computer, and that it matches the server's copy
import * as assert from 'assert';
import { existsSync, readFileSync } from 'fs';
import * as path from 'path';
import { DOCKERIGNORE, isIgnored, NEVER_NEEDED } from '../ignore';

// NEW: the main vibe-deploy repo, next to this one on disk (or VIBE_DEPLOY_REPO)
const MAIN_REPO = process.env.VIBE_DEPLOY_REPO || path.resolve(__dirname, '..', '..', '..', 'vibe-deploy');

// NEW: the quoted strings inside `NAME = [ ... ]` in a Python or JavaScript file
function listIn(text: string, name: string): string[] {
	const start = text.search(new RegExp(`${name}\\s*=\\s*\\[`));
	assert.ok(start >= 0, `${name} not found`);
	const open = text.indexOf('[', start);
	const close = text.indexOf(']', open);
	const inside = text.slice(open + 1, close).split('\n').map((line) => line.replace(/#.*$|\/\/.*$/, '')).join('\n');
	return Array.from(inside.matchAll(/["']([^"']*)["']/g), (match) => match[1]);
}

suite('Ignore list', () => {
	test('secrets, databases and installed packages are skipped', () => {
		for (const path of ['.env', 'server/.env', '.env.local', 'keys/server.pem', 'id_rsa', 'id_rsa.pub', 'data.sqlite',
			'dump.sql', 'app.db', 'node_modules/react/index.js', 'web/node_modules/x.js', '.git/config', 'venv/bin/python',
			'.venv/x', '__pycache__/a.pyc', 'vendor/autoload.php', '.next/build', '.DS_Store', 'logs/error.log',
			'.vscode/settings.json', '.idea/x.xml', 'coverage/index.html', 'a/b/c.pyc']) {
			assert.strictEqual(isIgnored(path), true, path);
		}
	});

	test('normal project files are kept', () => {
		for (const path of ['index.html', 'src/App.jsx', '.env.example', 'server/.env.example', 'Dockerfile', '.dockerignore',
			'package.json', 'package-lock.json', 'public/logo.png', 'README.md', 'environment.ts', 'src/db.js', 'database/schema.prisma']) {
			assert.strictEqual(isIgnored(path), false, path);
		}
	});

	test('ignore list matches the server and the website', function () {
		const server = path.join(MAIN_REPO, 'backend', 'app', 'ignore_rules.py');
		const website = path.join(MAIN_REPO, 'frontend', 'src', 'sync', 'ignore.js');
		if (!existsSync(server) || !existsSync(website)) {
			this.skip(); // the main repo isn't next to this one on this computer
		}
		for (const file of [server, website]) {
			const text = readFileSync(file, 'utf8');
			assert.deepStrictEqual(listIn(text, 'NEVER_NEEDED'), NEVER_NEEDED, `NEVER_NEEDED differs from ${file}`);
			assert.deepStrictEqual(listIn(text, 'DOCKERIGNORE'), DOCKERIGNORE, `DOCKERIGNORE differs from ${file}`);
		}
	});
});
