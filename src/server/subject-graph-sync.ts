import { open, stat } from "node:fs/promises";
import path from "node:path";
import { MAX_IMPORT_BYTES } from "../../lib/notes-import-limits.ts";
import { resolveSourcePath } from "../agent/tools/fs-shared.ts";
import { extractionError, formatExtractionError, NotesImportError, SubjectReconciliationRetryError } from "../agent/subagents/extraction.ts";
import { emit } from "../core/events.ts";
import type { EmissionStats } from "../core/contracts/graph.ts";
import type { SubjectGraphSyncSummary, SubjectSource } from "../core/contracts/subject.ts";
import { extraction } from "./chat-handler.ts";
import { decodeNotesFile, notesContentSha256 } from "./notes-import.ts";
import { stores } from "./stores.ts";
import { subjectFileKey, subjectGraphSources } from "./subject-graph-sources.ts";

const globalSyncs = globalThis as typeof globalThis & { __lhSubjectGraphSyncs?: Set<string> };
const running = globalSyncs.__lhSubjectGraphSyncs ??= new Set();

export function hasRunningSubjectSync(): boolean {
	return running.size > 0;
}

async function readAttachedFile(source: SubjectSource): Promise<Uint8Array> {
	// Reapply the current file-access policy on every sync, before opening
	// anything. The path comes only from the saved Subject, never the POST body.
	const file = resolveSourcePath(source.path);
	if (subjectFileKey(file) !== subjectFileKey(source.path)) throw new Error("Đường dẫn tài liệu đã đổi. Hãy thêm lại tệp.");
	const initial = await stat(file);
	if (!initial.isFile() || (process.platform === "win32" && path.basename(file).includes(":"))) throw new Error("Đường dẫn không phải tệp tài liệu.");
	if (initial.size > MAX_IMPORT_BYTES) throw new Error("Tệp vượt quá giới hạn 25 MB.");
	const handle = await open(file, "r");
	try {
		const size = initial.size;
		const buffer = Buffer.alloc(size + 1);
		let bytesRead = 0;
		while (bytesRead < buffer.length) {
			const next = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
			if (!next.bytesRead) break;
			bytesRead += next.bytesRead;
		}
		const end = await handle.stat();
		if (!end.isFile() || bytesRead !== size || end.size !== size || end.mtimeMs !== initial.mtimeMs) {
			throw new Error("Tệp đã thay đổi trong lúc đọc. Hãy thử lại.");
		}
		return buffer.subarray(0, size);
	} finally { await handle.close(); }
}

type Outcome = { status: "not_found" | "busy" } | { status: "completed"; summary: SubjectGraphSyncSummary };

export async function syncSubjectGraph(id: string): Promise<Outcome> {
	const subject = stores.subjectStore.get(id);
	if (!subject) return { status: "not_found" };
	if (running.has(id)) return { status: "busy" };
	running.add(id);
	const summary: SubjectGraphSyncSummary = {
		extractedSessions: 0, skippedSessions: 0, importedSources: 0,
		addedNodes: 0, addedChains: 0, mergedDuplicates: 0, skippedFiles: [], issues: [],
	};
	const addStats = (stats: EmissionStats) => {
		summary.addedNodes += stats.nodes;
		summary.addedChains += stats.chains ?? 0;
	};
	try {
		// Older material becomes context for newer sessions. Existing coverage
		// gates both explicit sync and the automatic extraction after a turn.
		for (const chat of stores.chatStore.listChats().reverse()) {
			if (chat.subjectId !== id || chat.kind === "practice" || stores.chatStore.getChatSourceMetadata(chat.id)?.subjectId !== id) continue;
			try {
				const started = await extraction.startExtraction(chat.id);
				if (started.status === "started") {
					addStats(await started.done);
					summary.extractedSessions++;
					const partial = extractionError(chat.id);
					if (partial) summary.issues.push({ sessionId: chat.id, error: partial });
				} else {
					summary.skippedSessions++;
					if (started.status === "already_running") summary.issues.push({ sessionId: chat.id, error: "Phiên đang được trích xuất." });
				}
			} catch (error) { summary.issues.push({ sessionId: chat.id, error: formatExtractionError(error) }); }
		}

		for (const source of subject.sources) {
			let bytes: Uint8Array;
			try {
				if (!stores.subjectStore.get(id)?.sources.some(({ id }) => id === source.id)) continue;
				bytes = await readAttachedFile(source);
			} catch (error) {
				const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
				summary.skippedFiles.push({ path: source.path, reason: missing ? "missing" : "unreadable",
					error: missing ? "Không tìm thấy tệp." : "Không đọc được tài liệu theo cài đặt và giới hạn hiện tại." });
				continue;
			}
			try {
				const contentSha256 = notesContentSha256(bytes);
				const fileKey = subjectFileKey(source.path);
				const existing = stores.graphStore.readSources().filter((file) => file.id === source.id || subjectFileKey(file.filePath) === fileKey);
				if (existing.some((file) => file.completedContentSha256 === contentSha256)) {
					summary.skippedFiles.push({ path: source.path, reason: "unchanged" });
					continue;
				}
				const notes = await decodeNotesFile(source.path, bytes);
				if (notes.kind === "refused") {
					summary.skippedFiles.push({ path: source.path, reason: "unreadable", error: notes.error });
					continue;
				}
				if (!stores.subjectStore.get(id)?.sources.some(({ id }) => id === source.id)) continue;
				const prior = existing[0];
				addStats(await extraction.importNotes({ filePath: prior?.filePath ?? source.path, sourceId: prior?.id, text: notes.text, contentSha256, subjectId: id }));
				summary.importedSources++;
			} catch (error) {
				if (error instanceof NotesImportError) addStats(error.partialStats);
				summary.skippedFiles.push({ path: source.path, reason: "failed", error: formatExtractionError(error) });
			}
		}

		try {
			const linked = await extraction.reconcileSubject({ id, name: subject.name, sourceIds: () => subjectGraphSources(id),
				previousFingerprint: stores.subjectStore.graphFingerprint(id) });
			summary.addedChains += linked.addedChains;
			summary.mergedDuplicates += linked.mergedDuplicates;
			stores.subjectStore.saveGraphFingerprint(id, linked.fingerprint);
		} catch (error) { summary.issues.push({ error: error instanceof SubjectReconciliationRetryError ? error.message : formatExtractionError(error) }); }
		return { status: "completed", summary };
	} finally {
		running.delete(id);
		emit("sources-changed", {});
	}
}
