import fs from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { backupSettings } from "../core/backup-settings.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts/chat.ts";
import { CURRENT_GRAPH_FORMAT_VERSION } from "../core/contracts/graph.ts";
import { MISTAKE_ERROR_TYPES, MISTAKE_VERDICTS } from "../core/contracts/mistake.ts";
import { CURRENT_SETTINGS_VERSION, sanitizeUserSettings } from "../core/settings.ts";
import { isCheckpoint, isCoverageEntry, isGraphChain, isGraphNode } from "../store/graph.ts";
import { parseMistakeLedger } from "../store/mistakes.ts";
import { fileAccessFromRecord } from "../store/settings.ts";
import { parseSubjectLedger } from "../store/subjects.ts";
import { InvalidBackup, MAX_BACKUP_BYTES } from "./backup-zip.ts";

const ledgers = new Map<string, (value: unknown) => boolean>([
	["graph/nodes.jsonl", isGraphNode],
	["graph/chains.jsonl", isGraphChain],
	["graph/sessions.jsonl", isCheckpoint],
	["graph/coverage.jsonl", isCoverageEntry],
]);
const rootFiles = new Set(["settings.json", "subjects.json", "mistakes.jsonl"]);
const graphFiles = new Set(["sources.json", "source-organization.json", "positions.json", "render-settings.json", "format.json"]);
const folders = ["chats", "trash/chats", "graph"];
const chatFile = /^(?:chats\/|trash\/chats\/\d{13}_)([A-Za-z0-9_-]+)\.json$/;

export function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function allowed(name: string): boolean {
	return rootFiles.has(name) || ledgers.has(name) || (name.startsWith("graph/") && graphFiles.has(name.slice(6))) || chatFile.test(name);
}

export function requireDirectory(directory: string): fs.Stats | undefined {
	const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
	if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new InvalidBackup();
	return stat;
}

export function requireFile(file: string): fs.Stats | undefined {
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (stat && (!stat.isFile() || stat.nlink > 1)) throw new InvalidBackup();
	return stat;
}

function inventory(root: string): Map<string, fs.Stats> {
	const files = new Map<string, fs.Stats>();
	let size = 0;
	const collect = (name: string) => {
		const file = path.join(root, name);
		const stat = requireFile(file);
		if (!stat) return;
		size += stat.size;
		if (size > MAX_BACKUP_BYTES || files.size >= 9_999) throw new InvalidBackup();
		files.set(name, stat);
	};
	if (!requireDirectory(root)) return files;
	for (const name of rootFiles) collect(name);
	for (const folder of folders) {
		if (folder.startsWith("trash/") && !requireDirectory(path.join(root, "trash"))) continue;
		const directory = path.join(root, folder);
		if (!requireDirectory(directory)) continue;
		for (const name of fs.readdirSync(/* turbopackIgnore: true */ directory)) {
			const relative = `${folder}/${name}`;
			if (allowed(relative)) collect(relative);
		}
	}
	return files;
}

/** The final restore check and the mutation share one non-yielding section. */
export function captureBackupData(root: string): Map<string, Buffer> {
	return new Map([...inventory(root).keys()].map((name) => {
		const file = path.join(root, name);
		return [name, fs.readFileSync(/* turbopackIgnore: true */ file)];
	}));
}

/** Let the server answer requests during disk reads. Rather than publish
 * a mix of revisions, retry a snapshot when any scoped file changed. */
export async function readBackupData(root: string): Promise<Map<string, Buffer> | null> {
	const before = inventory(root);
	const data = new Map<string, Buffer>();
	for (const [name, stat] of before) {
		const file = path.join(root, name);
		let bytes: Buffer;
		try { bytes = await readFile(/* turbopackIgnore: true */ file); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
		if (bytes.length !== stat.size) return null;
		data.set(name, bytes);
	}
	const after = inventory(root);
	if (before.size !== after.size || [...before].some(([name, stat]) => {
		const current = after.get(name);
		return !current || stat.size !== current.size || stat.mtimeMs !== current.mtimeMs ||
			stat.ctimeMs !== current.ctimeMs || stat.ino !== current.ino;
	})) return null;
	return data;
}

/** Only the app's typed, non-credential settings travel in an archive. */
export function portableSettings(bytes: Buffer) {
	const value: unknown = JSON.parse(bytes.toString("utf8"));
	if (!record(value)) throw new InvalidBackup();
	const { version, general, dictation, claudeCode, agent, models, studyModels, genzshop, customProvider, appearance, graph, compaction } =
		sanitizeUserSettings(value)!;
	return {
		version, general, dictation, claudeCode, models, studyModels, genzshop, customProvider, appearance, graph, compaction,
		agent: fileAccessFromRecord(value).ok ? agent : { ...agent, fileAccess: { restricted: true, folders: [] } },
		...(value.backup !== undefined ? {
			backup: { intervalHours: backupSettings(value.backup).intervalHours, maxSnapshots: backupSettings(value.backup).maxSnapshots },
		} : {}),
	};
}

export function encodeSettings(settings: unknown): Buffer {
	return Buffer.from(JSON.stringify(settings, null, "\t") + "\n");
}

function validVersion(value: unknown, max: number): boolean {
	return value === undefined || (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max);
}

function validateFile(name: string, data: Buffer): boolean {
	const text = new TextDecoder("utf8", { fatal: true }).decode(data);
	const row = ledgers.get(name);
	if (row) return text.split("\n").every((line) => !line.trim() || row(JSON.parse(line)));
	if (name === "mistakes.jsonl") {
		return [...parseMistakeLedger(text).values()].every(({ mistake }) => !mistake || (
			["sessionId", "question", "userAnswer", "correctAnswer", "coreGap", "rule", "topic", "createdAt", "updatedAt"]
				.every((field) => typeof (mistake as unknown as Record<string, unknown>)[field] === "string") &&
			MISTAKE_VERDICTS.includes(mistake.verdict) && MISTAKE_ERROR_TYPES.includes(mistake.errorType) &&
			(mistake.status === "open" || mistake.status === "resolved") &&
			Number.isInteger(mistake.repeatCount) && mistake.repeatCount >= 1
		));
	}
	if (name === "subjects.json") return Boolean(parseSubjectLedger(text));
	if (!allowed(name)) return false;
	const value: unknown = JSON.parse(text);
	if (!record(value)) return false;
	const chat = chatFile.exec(name);
	if (chat) {
		return value.id === chat[1] && typeof value.title === "string" && typeof value.createdAt === "string" &&
			typeof value.updatedAt === "string" && validVersion(value.version, CURRENT_CHAT_VERSION) &&
			Array.isArray(value.messages) && value.messages.every((message) => record(message) && typeof message.role === "string");
	}
	if (name === "settings.json") return validVersion(value.version, CURRENT_SETTINGS_VERSION);
	if (name === "graph/format.json") return validVersion(value.version, CURRENT_GRAPH_FORMAT_VERSION);
	if (name === "graph/sources.json") return Object.entries(value).every(([id, source]) =>
		record(source) && source.id === id && typeof source.filePath === "string" && typeof source.importedAt === "string");
	return true;
}

export function validateBackupData(files: ReadonlyMap<string, Buffer>): void {
	try {
		if (!files.size || ![...files].every(([name, data]) => validateFile(name, data))) throw new InvalidBackup();
	} catch {
		throw new InvalidBackup();
	}
}
