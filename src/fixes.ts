// NEW (fixes to your files): when Vibe Deploy fixed something to make the app work (a change the user approved on
// the website), the extension offers to put the same fix in the user's own files. No VS Code here, so it can be
// tested on its own. The rules match the website's "Apply to my folder" (vibe-deploy frontend/src/sync/applyFix.js):
//   - the file already matches the fixed version: nothing to do
//   - every edit's "find" text is there exactly once: make the edits (the user's other changes stay)
//   - otherwise: don't guess. The file is a conflict and is left alone
// Windows line endings in the user's file stay Windows line endings.
import * as nodePath from 'path';

export interface FixEdit {
	find: string; // with \n line endings, exactly once in the file
	replace: string;
}

export interface FixedFile {
	path: string;       // in the upload's ZIP, e.g. "recall/backend/routes/api.php"
	local_path: string; // in the project folder, e.g. "backend/routes/api.php"
	explanation: string;
	edits: FixEdit[];
	before: string;
	after: string;
}

export interface DeploymentFixes {
	deployment_id: number;
	project_id: number;
	status: string;
	source: string | null;
	root: string;
	files: FixedFile[];
}

function normalize(text: string): string {
	return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

// NEW: the file's new text, 'same' when it already has the fix, or null when the edits don't fit
export function planFile(current: string, file: Pick<FixedFile, 'edits' | 'after'>): string | 'same' | null {
	const text = normalize(current);
	if (text === normalize(file.after)) {
		return 'same';
	}
	let next = text;
	for (const edit of file.edits) {
		if (edit.find === edit.replace) {
			return null;
		}
		const first = next.indexOf(edit.find);
		if (first === -1 || next.indexOf(edit.find, first + 1) !== -1) {
			return null;
		}
		next = next.slice(0, first) + edit.replace + next.slice(first + edit.find.length);
	}
	return current.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next;
}

// NEW: the file's place on disk, or undefined when the path would leave the project folder
export function fileOnDisk(folder: string, localPath: string): string | undefined {
	if (!localPath || localPath.includes('\\') || localPath.startsWith('/') || localPath.split('/').some((piece) => piece === '' || piece === '.' || piece === '..')) {
		return undefined;
	}
	const full = nodePath.join(folder, ...localPath.split('/'));
	const relative = nodePath.relative(folder, full);
	return relative.startsWith('..') || nodePath.isAbsolute(relative) ? undefined : full;
}

// NEW: "a", "a and b", "a, b and c"
export function listWords(items: string[]): string {
	if (items.length <= 1) {
		return items.join('');
	}
	return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
