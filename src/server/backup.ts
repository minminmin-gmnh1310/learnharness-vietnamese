import fs from "node:fs";
import * as files from "node:fs/promises";
import path from "node:path";
import { backupSettings, type BackupSettings } from "../core/backup-settings.ts";
import type { UserSettings } from "../core/settings.ts";
import { invalidateFileCaches } from "../store/file-cache.ts";
import { captureBackupData, encodeSettings, portableSettings, readBackupData, record, requireFile, validateBackupData } from "./backup-data.ts";
import { BACKUP_MANIFEST, decodeBackupZip, encodeBackupZip, InvalidBackup, MAX_BACKUP_BYTES, readBackupManifest } from "./backup-zip.ts";

const SNAPSHOT_NAME = /^elnope-backup-\d{8}-\d{6}\.zip$/;
const MANIFEST = Buffer.from('{"format":"elnope-harness-backup","version":1}\n');
const BUSY = "Hãy thử lại khi phiên chat và các tác vụ nền đã hoàn tất.";
const UNAVAILABLE = "Không thể truy cập thư mục sao lưu. Hãy kiểm tra đường dẫn và quyền truy cập.";
const RUN_FAILED = "Sao lưu thất bại. Hãy kiểm tra dung lượng và dữ liệu học tập.";

interface BackupDeps {
	dataDir: string;
	protectedPaths: string[];
	readSettings(): UserSettings | null;
	writeSettings(settings: UserSettings): void;
	busy(): boolean;
	onRestore?(): void;
	now?: () => number;
}

export class BackupFailure extends Error {
	constructor(message: string, readonly status: number) { super(message); }
}

function inside(parent: string, child: string): boolean {
	const relative = path.relative(parent, child);
	return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function canonical(file: string): string {
	try { return fs.realpathSync.native(file); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		const parent = path.dirname(file);
		if (parent === file) return file;
		return path.join(canonical(parent), path.basename(file));
	}
}

function isManifest(bytes: Buffer | undefined): boolean {
	return bytes?.equals(MANIFEST) === true;
}

async function isSnapshot(file: string): Promise<boolean> {
	try {
		if (!requireFile(file)) return false;
		const handle = await files.open(file, "r");
		try {
			const prefix = Buffer.alloc(128);
			const { bytesRead } = await handle.read(prefix);
			return isManifest(readBackupManifest(prefix.subarray(0, bytesRead)));
		} finally { await handle.close(); }
	} catch { return false; }
}

async function listSnapshots(directory: string): Promise<string[]> {
	const names = await files.readdir(directory);
	const snapshots: string[] = [];
	for (const name of names.filter((name) => SNAPSHOT_NAME.test(name)).sort().reverse()) {
		if (await isSnapshot(path.join(directory, name))) snapshots.push(name);
	}
	return snapshots;
}

function snapshotBytes(data: ReadonlyMap<string, Buffer>): Promise<Buffer> {
	const entries = new Map(data);
	const settings = entries.get("settings.json");
	if (settings) entries.set("settings.json", encodeSettings(portableSettings(settings)));
	if (!entries.size) entries.set("settings.json", encodeSettings({ version: 1 }));
	return encodeBackupZip(new Map([[BACKUP_MANIFEST, MANIFEST], ...entries]));
}

async function writeSnapshot(directory: string, prefix: string, zip: Buffer, now: number): Promise<string> {
	for (let second = 0; second < 60; second++) {
		const stamp = new Date(now + second * 1000).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
		const file = path.join(directory, `${prefix}-${stamp}.zip`);
		const temp = `${file}.tmp`;
		let handle: files.FileHandle;
		try { handle = await files.open(temp, "wx", 0o600); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			throw error;
		}
		try {
			try {
				if (fs.lstatSync(file, { throwIfNoEntry: false })) continue;
				await handle.writeFile(zip);
				await handle.sync();
			} finally { await handle.close(); }
			await files.rename(temp, file);
			return file;
		} finally {
			await files.unlink(temp).catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT") console.error("[backup] could not remove temporary archive:", error.code);
			});
		}
	}
	throw new BackupFailure("Đã có nhiều bản sao lưu được tạo cùng lúc. Hãy thử lại.", 409);
}

function equalFiles(a: Map<string, Buffer>, b: Map<string, Buffer>): boolean {
	return a.size === b.size && [...a].every(([key, contents]) => b.get(key)?.equals(contents));
}

function replaceFiles(root: string, stage: string, before: Map<string, Buffer>, next: Map<string, Buffer>) {
	const undo: Array<() => void> = [];
	try {
		for (const name of new Set([...before.keys(), ...next.keys()])) {
			if (next.get(name)?.equals(before.get(name) ?? Buffer.alloc(0)) && before.has(name)) continue;
			const target = path.join(root, name);
			if (before.has(name)) {
				const saved = path.join(stage, "previous", name);
				fs.mkdirSync(path.dirname(saved), { recursive: true });
				fs.renameSync(target, saved);
				undo.push(() => fs.renameSync(saved, target));
			}
			if (next.has(name)) {
				fs.mkdirSync(path.dirname(target), { recursive: true });
				fs.renameSync(path.join(stage, "incoming", name), target);
				undo.push(() => fs.unlinkSync(target));
			}
		}
	} catch (error) {
		let rolledBack = true;
		for (const revert of undo.reverse()) {
			try { revert(); }
			catch { rolledBack = false; }
		}
		if (!rolledBack) {
			throw new BackupFailure("Khôi phục bị gián đoạn. Bản sao cứu hộ và dữ liệu tạm vẫn còn trên máy.", 500);
		}
		throw error;
	}
}

export function isBackupDue(config: BackupSettings, now: number): boolean {
	return config.enabled && Boolean(config.directory) &&
		(!config.lastBackupAt || now - Date.parse(config.lastBackupAt) >= config.intervalHours * 3_600_000);
}

export function createBackupService(deps: BackupDeps) {
	let running = false;
	const now = deps.now ?? Date.now;
	const config = () => backupSettings(deps.readSettings()?.backup);
	const safetyDirectory = path.join(path.dirname(deps.dataDir), ".elnope-restore-safety");

	function saveConfig(patch: Partial<BackupSettings>) {
		const record = deps.readSettings() ?? { version: 1 };
		const backup = { ...backupSettings(record.backup), ...patch };
		deps.writeSettings({ ...record, backup });
		return backup;
	}

	function safeDirectory(value: string, forSafety = false): string {
		if (!path.isAbsolute(value)) throw new BackupFailure("Hãy chọn đường dẫn tuyệt đối đến thư mục sao lưu.", 400);
		const directory = canonical(value);
		const protectedPaths = [deps.dataDir, ...deps.protectedPaths, ...(forSafety ? [] : [safetyDirectory])];
		if (protectedPaths.some((file) => inside(canonical(file), directory) || inside(directory, canonical(file)))) {
			throw new BackupFailure("Hãy chọn thư mục riêng cho các bản sao lưu.", 400);
		}
		return directory;
	}

	function configure(value: unknown) {
		if (running) throw new BackupFailure("Đang sao lưu hoặc khôi phục. Hãy thử lại sau.", 409);
		if (!record(value) || typeof value.enabled !== "boolean" || typeof value.directory !== "string" ||
			!Number.isInteger(value.maxSnapshots) || !Number.isInteger(value.intervalHours) ||
			(value.maxSnapshots as number) < 1 || (value.maxSnapshots as number) > 365 ||
			(value.intervalHours as number) < 1 || (value.intervalHours as number) > 720 ||
			(value.enabled && !value.directory.trim())) {
			throw new BackupFailure("Cài đặt sao lưu không hợp lệ.", 400);
		}
		const next = backupSettings(value);
		if (next.directory) safeDirectory(next.directory);
		const changed = config().directory !== next.directory;
		return saveConfig({
			enabled: next.enabled, directory: next.directory, intervalHours: next.intervalHours, maxSnapshots: next.maxSnapshots,
			...(changed ? { lastBackupAt: null, lastBackupError: null } : {}),
		});
	}

	async function status() {
		const settings = config();
		let snapshots: string[] = [];
		let directoryAvailable = false;
		if (settings.directory) {
			try {
				snapshots = await listSnapshots(safeDirectory(settings.directory));
				directoryAvailable = true;
			} catch { /* An offline sync drive is an ordinary settings state. */ }
		}
		return { settings, snapshots, directoryAvailable, running };
	}

	async function exclusive<T>(task: () => Promise<T>): Promise<T> {
		if (running) throw new BackupFailure("Đang sao lưu hoặc khôi phục. Hãy thử lại sau.", 409);
		running = true;
		try { return await task(); }
		finally { running = false; }
	}

	async function run() {
		return exclusive(async () => {
			const settings = config();
			if (!settings.directory) throw new BackupFailure("Hãy chọn thư mục sao lưu trước.", 400);
			let directory: string;
			try {
				directory = safeDirectory(settings.directory);
				if (!(await files.stat(directory)).isDirectory()) throw new Error();
			} catch {
				saveConfig({ lastBackupError: UNAVAILABLE });
				throw new BackupFailure(UNAVAILABLE, 400);
			}
			try {
				const data = await readBackupData(deps.dataDir) ?? await readBackupData(deps.dataDir);
				if (!data) throw new BackupFailure("Dữ liệu vừa thay đổi. Hãy thử sao lưu lại.", 409);
				validateBackupData(data);
				const start = now();
				const file = await writeSnapshot(directory, "elnope-backup", await snapshotBytes(data), start);
				const outdated = (await listSnapshots(directory)).slice(settings.maxSnapshots);
				const cleanup = await Promise.allSettled(outdated.map((name) => files.unlink(path.join(directory, name))));
				const warning = cleanup.some((entry) => entry.status === "rejected") ? "Đã sao lưu, nhưng chưa dọn được một số bản cũ." : null;
				saveConfig({ lastBackupAt: new Date(now()).toISOString(), lastBackupError: warning });
				return { snapshot: path.basename(file), warning };
			} catch (error) {
				saveConfig({ lastBackupError: error instanceof BackupFailure ? error.message : RUN_FAILED });
				throw error instanceof BackupFailure ? error : new BackupFailure(RUN_FAILED, 500);
			}
		});
	}

	async function checkSchedule() {
		if (running || !isBackupDue(config(), now())) return false;
		try { await run(); return true; }
		catch { return false; } // run has already recorded the failure if settings are writable
	}

	async function restore(input: Buffer | string) {
		return exclusive(async () => {
			if (deps.busy()) throw new BackupFailure(BUSY, 409);
			let zip = input;
			if (typeof zip === "string") {
				if (!SNAPSHOT_NAME.test(zip)) throw new InvalidBackup();
				const directory = config().directory;
				if (!directory) throw new BackupFailure("Hãy chọn thư mục sao lưu trước.", 400);
				const file = path.join(safeDirectory(directory), zip);
				const stat = requireFile(file);
				if (!stat) throw new BackupFailure("Không tìm thấy bản sao lưu được chọn.", 404);
				if (stat.size > MAX_BACKUP_BYTES) throw new InvalidBackup();
				zip = await files.readFile(/* turbopackIgnore: true */ file);
			}
			const next = await decodeBackupZip(zip);
			if (!isManifest(next.get(BACKUP_MANIFEST))) throw new InvalidBackup();
			next.delete(BACKUP_MANIFEST);
			validateBackupData(next);
			if (deps.busy()) throw new BackupFailure(BUSY, 409);
			const before = captureBackupData(deps.dataDir);
			const incoming = next.get("settings.json");
			const machineBackup = deps.readSettings()?.backup;
			if (incoming || machineBackup) next.set("settings.json", encodeSettings({
				...(incoming ? portableSettings(incoming) : { version: 1 }),
				...(machineBackup ? { backup: machineBackup } : {}),
			}));
			const safety = safeDirectory(safetyDirectory, true);
			await files.mkdir(safety, { recursive: true, mode: 0o700 });
			const rescue = await writeSnapshot(safety, "elnope-pre-restore", await snapshotBytes(before), now());
			const stage = await files.mkdtemp(path.join(safety, "restore-"));
			let cleanup = true;
			try {
				for (const [name, contents] of next) {
					const file = path.join(stage, "incoming", name);
					await files.mkdir(path.dirname(file), { recursive: true });
					await files.writeFile(file, contents, { mode: 0o600, flush: true });
				}
				// The final idle check and replacement share one synchronous
				// section with the stores on the single server event loop.
				if (deps.busy() || !equalFiles(before, captureBackupData(deps.dataDir))) throw new BackupFailure(BUSY, 409);
				replaceFiles(deps.dataDir, stage, before, next);
			} catch (error) {
				if (error instanceof BackupFailure && error.status === 500) cleanup = false;
				throw error;
			} finally {
				invalidateFileCaches();
				if (cleanup) await files.rm(stage, { recursive: true, force: true }).catch(() => undefined);
			}
			deps.onRestore?.();
			return { restoredFiles: next.size, safetySnapshot: rescue };
		});
	}

	return { configure, status, run, checkSchedule, restore, isRunning: () => running };
}
