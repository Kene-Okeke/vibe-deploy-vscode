// NEW (first deploy from VS Code): a small ZIP writer, so a folder can be put online through the same upload as
// the website's ZIP button (POST /api/v1/projects). Plain Node (zlib), no extra packages. Only what the server
// needs: files with their paths, compressed with deflate. No ZIP64: the limits below keep every ZIP far under 4 GB.
import { deflateRawSync } from 'zlib';

// NEW: the same limits the builder uses for a project's real files (vibe-agent inspector.py)
export const MAX_FILES = 2000;
export const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

export interface ZipEntry {
	path: string; // "src/App.jsx", always with "/"
	bytes: Buffer;
}

// NEW: CRC-32, the checksum every ZIP entry carries (zlib.crc32 needs a newer Node than VS Code 1.90 has)
const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

export function crc32(bytes: Buffer): number {
	let crc = 0xffffffff;
	for (let index = 0; index < bytes.length; index++) {
		crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

// NEW: a fixed date (1 Jan 2020) for every file: the server looks at contents, not dates
const DOS_TIME = 0;
const DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1;

// NEW: the ZIP file's bytes. Small files that don't shrink are stored as they are
export function makeZip(entries: ZipEntry[]): Buffer {
	const parts: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = Buffer.from(entry.path, 'utf8');
		const deflated = deflateRawSync(entry.bytes);
		const useDeflate = deflated.length < entry.bytes.length;
		const data = useDeflate ? deflated : entry.bytes;
		const method = useDeflate ? 8 : 0;
		const crc = crc32(entry.bytes);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);          // version needed
		local.writeUInt16LE(0x0800, 6);      // names are UTF-8
		local.writeUInt16LE(method, 8);
		local.writeUInt16LE(DOS_TIME, 10);
		local.writeUInt16LE(DOS_DATE, 12);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(entry.bytes.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(0, 28);
		parts.push(local, name, data);

		const header = Buffer.alloc(46);
		header.writeUInt32LE(0x02014b50, 0);
		header.writeUInt16LE(20, 4);         // made by
		header.writeUInt16LE(20, 6);         // version needed
		header.writeUInt16LE(0x0800, 8);
		header.writeUInt16LE(method, 10);
		header.writeUInt16LE(DOS_TIME, 12);
		header.writeUInt16LE(DOS_DATE, 14);
		header.writeUInt32LE(crc, 16);
		header.writeUInt32LE(data.length, 20);
		header.writeUInt32LE(entry.bytes.length, 24);
		header.writeUInt16LE(name.length, 28);
		header.writeUInt32LE(offset, 42);    // where its local header starts
		central.push(header, name);

		offset += local.length + name.length + data.length;
	}
	const centralBytes = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(centralBytes.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...parts, centralBytes, end]);
}
