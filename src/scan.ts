// NEW: reading the project folder on disk and comparing it with the latest version's file list.
// Plain Node (no VS Code), so the tests can run it on a temporary folder.
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as nodePath from 'path';
import { isIgnored } from './ignore';

// NEW: what the server keeps for each file of a version
export interface ManifestFile {
	sha256: string;
	size: number;
}

// NEW: what we keep for each file in the folder. mtimeMs lets the next scan skip re-reading unchanged files
export interface LocalFile {
	sha256: string;
	size: number;
	mtimeMs: number;
}

export interface Changes {
	added: string[];
	changed: string[];
	deleted: string[];
	total: number;
}

// NEW: sha256 of some bytes, as hex (the same fingerprint the server keeps)
export function sha256(bytes: Buffer): string {
	return createHash('sha256').update(bytes).digest('hex');
}

// NEW: every file in the folder the platform would keep: "src/App.jsx" -> { sha256, size, mtimeMs }.
// cache is the previous scan: a file whose size and last-saved time haven't moved keeps its fingerprint.
// Ignored folders (node_modules, .git...) are never opened, and links to other places are skipped,
// so nothing outside the project folder is ever read
export async function scanFolder(root: string, cache: Map<string, LocalFile> = new Map()): Promise<Map<string, LocalFile>> {
	const files = new Map<string, LocalFile>();

	async function walk(directory: string, prefix: string): Promise<void> {
		const entries = await fs.readdir(directory, { withFileTypes: true });
		for (const entry of entries) {
			const path = prefix + entry.name;
			if (isIgnored(path) || entry.isSymbolicLink()) {
				continue;
			}
			const full = nodePath.join(directory, entry.name);
			if (entry.isDirectory()) {
				await walk(full, path + '/');
				continue;
			}
			if (!entry.isFile()) {
				continue;
			}
			let stat;
			try {
				stat = await fs.stat(full);
			} catch {
				continue; // deleted while we were looking
			}
			const before = cache.get(path);
			let fingerprint: string;
			if (before && before.size === stat.size && before.mtimeMs === stat.mtimeMs) {
				fingerprint = before.sha256;
			} else {
				try {
					fingerprint = sha256(await fs.readFile(full));
				} catch {
					continue;
				}
			}
			files.set(path, { sha256: fingerprint, size: stat.size, mtimeMs: stat.mtimeMs });
		}
	}

	await walk(root, '');
	return files;
}

// NEW: what is different on this computer compared with the latest version
export function compareWithManifest(manifestFiles: Record<string, ManifestFile>, local: Map<string, LocalFile>): Changes {
	const added: string[] = [];
	const changed: string[] = [];
	const deleted: string[] = [];
	for (const [path, entry] of local) {
		if (!(path in manifestFiles)) {
			added.push(path);
		} else if (manifestFiles[path].sha256 !== entry.sha256) {
			changed.push(path);
		}
	}
	for (const path of Object.keys(manifestFiles)) {
		if (!local.has(path)) {
			deleted.push(path);
		}
	}
	added.sort();
	changed.sort();
	deleted.sort();
	return { added, changed, deleted, total: added.length + changed.length + deleted.length };
}

// NEW: the same text whenever the folder holds the same changes, so "Not now" isn't asked again for them
export function signatureOf(changes: Changes, local: Map<string, LocalFile>): string {
	const lines = [...changes.added, ...changes.changed].map((path) => path + ':' + (local.get(path)?.sha256 ?? ''));
	return [...lines, ...changes.deleted.map((path) => path + ':deleted')].sort().join('\n');
}

// NEW: is this the right folder? The share of the latest version's files that are also here.
// A project with no files yet can't be checked, so it counts as a match
export function looksLikeProject(manifestFiles: Record<string, ManifestFile>, local: Map<string, LocalFile>, threshold = 0.5): { matches: boolean; share: number } {
	const paths = Object.keys(manifestFiles);
	if (paths.length === 0) {
		return { matches: true, share: 1 };
	}
	const found = paths.filter((path) => local.has(path)).length;
	const share = found / paths.length;
	return { matches: share >= threshold, share };
}

// NEW: "3 files changed" / "1 file changed"
export function countWords(total: number): string {
	return `${total} ${total === 1 ? 'file' : 'files'} changed`;
}
