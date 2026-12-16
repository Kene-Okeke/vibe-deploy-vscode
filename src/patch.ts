// NEW: the request body for "send only what changed" (POST /api/v1/projects/{id}/versions/patch).
// Same limits as the server (vibe-deploy/backend/app/patches.py), so the user hears about them before
// anything is uploaded. Files are read from disk at this moment, so the newest save is what gets sent.
import { promises as fs } from 'fs';
import * as nodePath from 'path';
import { isIgnored } from './ignore';
import { Changes } from './scan';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_PATCH_BYTES = 100 * 1024 * 1024;
export const MAX_PATCH_FILES = 500;
export const MAX_DELETED = 2000;

// NEW: says it in plain words; the user can always upload a ZIP on the website instead
const ZIP_INSTEAD = 'Upload a ZIP of your project on the website instead.';

export type PatchResult = { form: FormData; error?: undefined } | { form?: undefined; error: string };

// NEW: builds the form, or says in plain words why it can't be sent
export async function buildPatchForm(root: string, baseVersion: number, changes: Changes, source = 'vscode'): Promise<PatchResult> {
	const paths = [...changes.changed, ...changes.added];
	if (paths.length > MAX_PATCH_FILES) {
		return { error: `More than ${MAX_PATCH_FILES} files changed at once. ${ZIP_INSTEAD}` };
	}
	if (changes.deleted.length > MAX_DELETED) {
		return { error: `More than ${MAX_DELETED} files were deleted at once. ${ZIP_INSTEAD}` };
	}
	const form = new FormData();
	form.append('base_version', String(baseVersion));
	form.append('source', source);
	form.append('paths', JSON.stringify(paths));
	form.append('deleted', JSON.stringify(changes.deleted));
	let total = 0;
	for (const path of paths) {
		// never send a secret, even if a caller made a mistake (the server refuses them too)
		if (isIgnored(path)) {
			return { error: `${path} can't be uploaded: secrets, databases and installed packages never leave your computer.` };
		}
		let bytes: Buffer;
		try {
			bytes = await fs.readFile(nodePath.join(root, ...path.split('/')));
		} catch {
			return { error: `${path} couldn't be read. It may have just been moved or deleted. Try again.` };
		}
		if (bytes.length > MAX_FILE_BYTES) {
			return { error: `${path} is over 25 MB. ${ZIP_INSTEAD}` };
		}
		total += bytes.length;
		if (total > MAX_PATCH_BYTES) {
			return { error: `These changes are over 100 MB together. ${ZIP_INSTEAD}` };
		}
		// the n-th file goes with the n-th path; the file name itself is only a label
		form.append('files', new Blob([new Uint8Array(bytes)]), path.split('/').pop() || 'file');
	}
	return { form };
}
