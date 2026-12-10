import { promisify } from "node:util";
import { crc32, deflateRaw, inflateRaw } from "node:zlib";

export const MAX_BACKUP_BYTES = 128 * 1024 * 1024;
export const BACKUP_MANIFEST = "manifest.json";
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const UTF8 = 0x0800;
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const compress = promisify(deflateRaw);
const decompress = promisify(inflateRaw);

export class InvalidBackup extends Error {
	constructor() { super("Tệp ZIP không phải bản sao lưu Elnope hợp lệ hoặc vượt giới hạn."); }
}

function ensure(ok: unknown): asserts ok {
	if (!ok) throw new InvalidBackup();
}

function safeName(name: string): boolean {
	return name.length <= 240 && name.split("/").every((segment) =>
		/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(segment) && !segment.endsWith(".") &&
		!/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment));
}

/** ZIP32 with UTF-8 file names and no extra fields, descriptors or ZIP64. */
export async function encodeBackupZip(files: ReadonlyMap<string, Buffer>): Promise<Buffer> {
	ensure(files.size > 0 && files.size <= MAX_ENTRIES);
	const localParts: Buffer[] = [];
	const centralParts: Buffer[] = [];
	const seen = new Set<string>();
	let offset = 0;
	let centralSize = 0;
	let total = 0;
	for (const [name, input] of files) {
		ensure(safeName(name) && !seen.has(name.toLowerCase()));
		seen.add(name.toLowerCase());
		total += input.length;
		ensure(input.length <= MAX_ENTRY_BYTES && total <= MAX_BACKUP_BYTES);
		const nameBytes = Buffer.from(name);
		const deflated = name === BACKUP_MANIFEST ? input : await compress(input, { level: 3 });
		const method = deflated.length < input.length ? 8 : 0;
		const data = method === 8 ? deflated : input;
		const checksum = crc32(input);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(LOCAL);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(UTF8, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt16LE(33, 12); // 1980-01-01, valid DOS date
		local.writeUInt32LE(checksum, 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(input.length, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		localParts.push(local, nameBytes, data);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(CENTRAL);
		central.writeUInt16LE(20, 4);
		local.copy(central, 6, 4, 28);
		central.writeUInt32LE(offset, 42);
		centralParts.push(central, nameBytes);
		offset += local.length + nameBytes.length + data.length;
		centralSize += central.length + nameBytes.length;
	}
	const end = Buffer.alloc(22);
	end.writeUInt32LE(END);
	end.writeUInt16LE(files.size, 8);
	end.writeUInt16LE(files.size, 10);
	end.writeUInt32LE(centralSize, 12);
	end.writeUInt32LE(offset, 16);
	ensure(offset + centralSize + end.length <= MAX_BACKUP_BYTES);
	return Buffer.concat([...localParts, ...centralParts, end]);
}

/** Read only the first local entry when identifying managed snapshots. */
export function readBackupManifest(prefix: Buffer): Buffer | undefined {
	if (prefix.length < 30 || prefix.readUInt32LE() !== LOCAL || prefix.readUInt16LE(8) !== 0 ||
		prefix.readUInt16LE(28) !== 0) return undefined;
	const start = 30 + prefix.readUInt16LE(26);
	const end = start + prefix.readUInt32LE(18);
	if (end > prefix.length || prefix.toString("utf8", 30, start) !== BACKUP_MANIFEST) return undefined;
	const contents = prefix.subarray(start, end);
	return crc32(contents) === prefix.readUInt32LE(14) ? contents : undefined;
}

export async function decodeBackupZip(zip: Buffer): Promise<Map<string, Buffer>> {
	ensure(zip.length >= 22 && zip.length <= MAX_BACKUP_BYTES);
	const end = zip.length - 22;
	const count = zip.readUInt16LE(end + 10);
	const start = zip.readUInt32LE(end + 16);
	ensure(zip.readUInt32LE(end) === END && zip.readUInt32LE(end + 4) === 0 &&
		zip.readUInt16LE(end + 8) === count && count > 0 && count <= MAX_ENTRIES &&
		zip.readUInt16LE(end + 20) === 0 && start + zip.readUInt32LE(end + 12) === end);
	const files = new Map<string, Buffer>();
	const seen = new Set<string>();
	let pointer = start;
	let offset = 0;
	let total = 0;
	for (let i = 0; i < count; i++) {
		ensure(pointer + 46 <= end && zip.readUInt32LE(pointer) === CENTRAL);
		const method = zip.readUInt16LE(pointer + 10);
		const checksum = zip.readUInt32LE(pointer + 16);
		const compressed = zip.readUInt32LE(pointer + 20);
		const size = zip.readUInt32LE(pointer + 24);
		const length = zip.readUInt16LE(pointer + 28);
		total += size;
		ensure(pointer + 46 + length <= end && zip.readUInt16LE(pointer + 8) === UTF8 &&
			(method === 0 || method === 8) && size <= MAX_ENTRY_BYTES && total <= MAX_BACKUP_BYTES &&
			zip.readUInt32LE(pointer + 30) === 0 && zip.readUInt16LE(pointer + 34) === 0 &&
			zip.readUInt32LE(pointer + 38) === 0 && zip.readUInt32LE(pointer + 42) === offset);
		const rawName = zip.subarray(pointer + 46, pointer + 46 + length);
		const name = rawName.toString("utf8");
		const begin = offset + 30 + length;
		ensure(safeName(name) && !seen.has(name.toLowerCase()) && begin + compressed <= start &&
			zip.readUInt32LE(offset) === LOCAL &&
			zip.subarray(offset + 4, offset + 28).equals(zip.subarray(pointer + 6, pointer + 30)) &&
			zip.readUInt16LE(offset + 28) === 0 && zip.subarray(offset + 30, begin).equals(rawName));
		const data = zip.subarray(begin, begin + compressed);
		let contents: Buffer;
		try { contents = method === 0 ? data : await decompress(data, { maxOutputLength: Math.max(1, size) }); }
		catch { throw new InvalidBackup(); }
		ensure(contents.length === size && crc32(contents) === checksum);
		files.set(name, contents);
		seen.add(name.toLowerCase());
		offset = begin + compressed;
		pointer += 46 + length;
	}
	ensure(pointer === end && offset === start);
	return files;
}
