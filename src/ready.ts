// NEW (first deploy from VS Code): is this folder an app that is ready to go live? We only suggest Vibe Deploy
// when it is, so the first deploy works. "Ready" means: an app we can host, it has run on this computer, nothing
// is showing errors, and the person has been working on it for a while. Plain Node (no VS Code), so the tests can
// run it on a temporary folder. Only a few small files are ever read (package.json, requirements.txt...)
import { promises as fs } from 'fs';
import * as nodePath from 'path';
import { isIgnored } from './ignore';

// NEW: how long someone works on a folder before we suggest anything (a brand-new project isn't ready yet)
export const WORK_MS = 30 * 60 * 1000;
// NEW: "Not now" asks again after this long, and never more than MAX_ASKS times for a folder
export const ASK_AGAIN_MS = 3 * 24 * 60 * 60 * 1000;
export const MAX_ASKS = 2;
// NEW: a dev server still running after this long started fine (a broken app usually crashes at once)
export const RUN_OK_MS = 20 * 1000;

const SMALL_FILE_BYTES = 256 * 1024;
const MAX_SUBFOLDERS = 30;

// NEW: what we remember about one folder (in the editor's own storage, never in the project)
export interface FolderRecord {
	firstSeenAt: number;  // the first save we noticed
	ranOk: boolean;       // the app ran or built on this computer
	asked: number;        // how many times we suggested it
	lastAskedAt: number;
	never: boolean;       // "Don't ask for this folder"
}

export function newRecord(now: number): FolderRecord {
	return { firstSeenAt: now, ranOk: false, asked: 0, lastAskedAt: 0, never: false };
}

export interface App {
	kind: 'node' | 'python' | 'static';
	name: string; // the project name to suggest
}

async function readSmall(path: string): Promise<string | undefined> {
	try {
		const stat = await fs.stat(path);
		if (!stat.isFile() || stat.size > SMALL_FILE_BYTES) {
			return undefined;
		}
		return await fs.readFile(path, 'utf8');
	} catch {
		return undefined;
	}
}

const NODE_SCRIPTS = ['build', 'start', 'dev', 'serve'];
const PYTHON_WEB = /\b(fastapi|flask|django)\b/i;

// NEW: one folder on its own: a Node app with a way to build or start it, a Python web app, or a plain website
async function appIn(folder: string): Promise<App['kind'] | undefined> {
	const packageText = await readSmall(nodePath.join(folder, 'package.json'));
	if (packageText) {
		try {
			const json = JSON.parse(packageText) as { scripts?: Record<string, string> };
			if (json.scripts && NODE_SCRIPTS.some((name) => typeof json.scripts![name] === 'string')) {
				return 'node';
			}
		} catch {
			// a broken package.json: not ready
		}
	}
	for (const name of ['requirements.txt', 'pyproject.toml', 'Pipfile']) {
		const text = await readSmall(nodePath.join(folder, name));
		if (text && PYTHON_WEB.test(text)) {
			return 'python';
		}
	}
	if (await readSmall(nodePath.join(folder, 'composer.json'))) {
		return 'static'; // Laravel and other PHP apps: the server works out the rest
	}
	if (await readSmall(nodePath.join(folder, 'index.html'))) {
		return 'static';
	}
	return undefined;
}

// NEW: the folders right inside the project (frontend/, backend/...), skipping node_modules and the like
async function subfolders(root: string): Promise<string[]> {
	let entries;
	try {
		entries = await fs.readdir(root, { withFileTypes: true });
	} catch {
		return [];
	}
	const folders: string[] = [];
	for (const entry of entries) {
		if (entry.isDirectory() && !entry.name.startsWith('.') && !isIgnored(entry.name)) {
			folders.push(entry.name);
		}
		if (folders.length >= MAX_SUBFOLDERS) {
			break;
		}
	}
	return folders.sort();
}

// NEW: a friendly project name: the package.json name, or the folder's name
async function nameOf(root: string): Promise<string> {
	const packageText = await readSmall(nodePath.join(root, 'package.json'));
	if (packageText) {
		try {
			const name = (JSON.parse(packageText) as { name?: unknown }).name;
			if (typeof name === 'string' && name.trim() && !name.startsWith('@')) {
				return name.trim().slice(0, 60);
			}
		} catch {
			// fall back to the folder name
		}
	}
	return (nodePath.basename(root) || 'my-app').slice(0, 60);
}

// NEW: the app in this folder (at the top, or one level down like frontend/ and backend/), or undefined
export async function findApp(root: string): Promise<App | undefined> {
	let kind = await appIn(root);
	if (!kind) {
		for (const folder of await subfolders(root)) {
			kind = await appIn(nodePath.join(root, folder));
			if (kind) {
				break;
			}
		}
	}
	return kind ? { kind, name: await nameOf(root) } : undefined;
}

const BUILT_FOLDERS = ['dist', 'build', 'out', '.next'];

async function isFolder(path: string): Promise<boolean> {
	try {
		return (await fs.stat(path)).isDirectory();
	} catch {
		return false;
	}
}

// NEW: signs on disk that the app was built or run here, for editors that can't tell us about terminal commands:
// a build folder (dist/, .next/...) or Python's __pycache__ (made when Python runs the code)
export async function hasRunSigns(root: string): Promise<boolean> {
	const places = [root, ...(await subfolders(root)).map((folder) => nodePath.join(root, folder))];
	for (const place of places) {
		for (const name of [...BUILT_FOLDERS, '__pycache__']) {
			if (await isFolder(nodePath.join(place, name))) {
				return true;
			}
		}
	}
	return false;
}

// NEW: a terminal command that builds or runs an app: npm run dev, npm run build, next dev, vite, python app.py,
// uvicorn main:app, flask run, php artisan serve, node server.js...
const RUN_COMMANDS = [
	/\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|build|serve|preview)\b/,
	/\b(npx\s+|bunx\s+)?(vite|next|astro|nuxt)(\s+(dev|build|start|preview))?\s*$/,
	/\b(npx\s+|bunx\s+)?(vite|next|astro|nuxt)\s+(dev|build|start|preview)\b/,
	/\bpython3?\s+(?!-)[\w./-]+\.py\b/,                // python app.py, python manage.py runserver
	/\bpython3?\s+-m\s+(?!pip\b|venv\b)[\w.]+/,        // python -m uvicorn ..., python -m flask run
	/\buvicorn\s+\S+/,
	/\bflask\s+run\b/,
	/\bphp\s+artisan\s+serve\b/,
	/\bnode\s+[\w./-]+\.(m?js|cjs)\b/,
];

export function isRunCommand(commandLine: string): boolean {
	return RUN_COMMANDS.some((pattern) => pattern.test(commandLine.trim()));
}

export interface Facts {
	app: App | undefined;
	ranOk: boolean;  // from the terminal, or signs on disk
	errors: number;  // errors showing in the Problems panel for this folder
}

// NEW: should we suggest putting this folder online now?
export function shouldSuggest(record: FolderRecord, facts: Facts, now: number): boolean {
	if (record.never || record.asked >= MAX_ASKS) {
		return false;
	}
	if (record.asked > 0 && now - record.lastAskedAt < ASK_AGAIN_MS) {
		return false;
	}
	if (now - record.firstSeenAt < WORK_MS) {
		return false;
	}
	return Boolean(facts.app) && (record.ranOk || facts.ranOk) && facts.errors === 0;
}
