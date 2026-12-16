// NEW: the platform's ignore rules, so the extension skips the same files the website, the server and the
// builder do. Exact copies of the lists in vibe-deploy/backend/app/ignore_rules.py (which copies them from the
// worker). The test "ignore list matches the server" fails if they ever differ.

// NEW: folders the builder never unzips
export const NEVER_NEEDED = ['__MACOSX', 'node_modules', '.git', '.venv', 'venv', '__pycache__', 'vendor'];

// NEW: files left out of every build (secrets, databases, installed packages, junk)
export const DOCKERIGNORE = [
	'**/.env', '**/.env.*', '!**/.env.example',
	'**/*.pem', '**/*.key', '**/*.p12', '**/*.pfx', '**/id_rsa*',
	'**/*.sql', '**/*.sqlite', '**/*.sqlite3', '**/*.db', '**/*.dump',
	'**/node_modules', '**/.venv', '**/venv', '**/__pycache__', '**/*.pyc',
	'**/.next',
	'**/.git', '**/.DS_Store', '**/*.log', '**/.vscode', '**/.idea', '**/coverage',
	'Dockerfile', '.dockerignore',
];

// NEW: these two are about the builder's own files, not the user's: a user's Dockerfile is a normal file
const NOT_USER_RULES = ['Dockerfile', '.dockerignore'];

// NEW: "*.pem" -> a test for one name. Only * and ? are used in the lists above
function globToRegExp(glob: string): RegExp {
	let text = '^';
	for (const character of glob) {
		if (character === '*') {
			text += '.*';
		} else if (character === '?') {
			text += '.';
		} else {
			text += character.replace(/[.+^${}()|[\]\\]/g, '\\$&');
		}
	}
	return new RegExp(text + '$');
}

// NEW: "**/x" means a file or folder called x at any depth; everything inside a matching folder matches too
function matches(pattern: string, path: string): boolean {
	if (pattern.startsWith('**/')) {
		const test = globToRegExp(pattern.slice(3));
		return path.split('/').some((piece) => test.test(piece));
	}
	return globToRegExp(pattern).test(path);
}

// NEW: true when the platform would skip this file or folder. path uses "/" and is relative to the project folder
export function isIgnored(path: string): boolean {
	for (const piece of path.split('/')) {
		if (NEVER_NEEDED.includes(piece)) {
			return true;
		}
	}
	// same order as a .dockerignore: a later "!" rule lets a file back in (.env.example is fine)
	let ignored = false;
	for (const pattern of DOCKERIGNORE) {
		if (NOT_USER_RULES.includes(pattern)) {
			continue;
		}
		if (pattern.startsWith('!')) {
			if (matches(pattern.slice(1), path)) {
				ignored = false;
			}
		} else if (matches(pattern, path)) {
			ignored = true;
		}
	}
	return ignored;
}
