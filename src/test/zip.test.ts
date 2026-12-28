// NEW (first deploy from VS Code): the ZIP the extension uploads can be read back exactly, like the server will
import * as assert from 'assert';
import { inflateRawSync } from 'zlib';
import { crc32, makeZip } from '../zip';

// NEW: reads a ZIP through its central directory, the way Python's zipfile (the server) does
function readZip(zip: Buffer): Map<string, Buffer> {
	const files = new Map<string, Buffer>();
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	assert.ok(end >= 0, 'no end record');
	const count = zip.readUInt16LE(end + 10);
	let at = zip.readUInt32LE(end + 16);
	for (let index = 0; index < count; index++) {
		assert.strictEqual(zip.readUInt32LE(at), 0x02014b50);
		const method = zip.readUInt16LE(at + 10);
		const crc = zip.readUInt32LE(at + 16);
		const size = zip.readUInt32LE(at + 20);
		const nameLength = zip.readUInt16LE(at + 28);
		const offset = zip.readUInt32LE(at + 42);
		const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
		const localNameLength = zip.readUInt16LE(offset + 26);
		const data = zip.subarray(offset + 30 + localNameLength, offset + 30 + localNameLength + size);
		const bytes = method === 8 ? inflateRawSync(data) : Buffer.from(data);
		assert.strictEqual(crc32(bytes), crc, `checksum of ${name}`);
		files.set(name, bytes);
		at += 46 + nameLength;
	}
	return files;
}

suite('ZIP writer', () => {
	test('CRC-32 matches the known value', () => {
		assert.strictEqual(crc32(Buffer.from('123456789')).toString(16), 'cbf43926');
	});

	test('files come back byte for byte, compressed or stored, with folders and non-English names', () => {
		const big = Buffer.from('hello world '.repeat(2000));
		const binary = Buffer.from([0, 255, 1, 254, 2, 253]);
		const files = [
			{ path: 'package.json', bytes: Buffer.from('{"name":"shop"}') },
			{ path: 'src/App.jsx', bytes: big },
			{ path: 'public/logo.bin', bytes: binary },
			{ path: 'src/café.txt', bytes: Buffer.from('ünïcode') },
			{ path: 'empty.txt', bytes: Buffer.alloc(0) },
		];
		const zip = makeZip(files);
		assert.ok(zip.length < big.length, 'big text was compressed');
		const back = readZip(zip);
		assert.deepStrictEqual([...back.keys()], files.map((file) => file.path));
		for (const file of files) {
			assert.ok(back.get(file.path)!.equals(file.bytes), file.path);
		}
	});

	test('an empty list still makes a valid ZIP', () => {
		assert.strictEqual(readZip(makeZip([])).size, 0);
	});
});
