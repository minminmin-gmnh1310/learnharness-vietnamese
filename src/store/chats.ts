/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import type { ChatRecord, ChatSettings, ChatSummary, ExtractionRunUsage, ImageSnapshot, PlanTree, SideChatThread, TrashedChatSummary, TurnUsage } from "../core/contracts.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf, PRACTICE_PROBLEM_TOOL } from "../core/native-messages.ts";
import { sessionNotebookOccurrences, type SessionNotebookOccurrence } from "../core/notebook-notes.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { createFileCache } from "./file-cache.ts";

const metadataCache = createFileCache<{
	title: string;
	subjectId: string | null;
	summary: ChatSummary | null;
	extractions: ExtractionRunUsage[] | undefined;
	notebookNotes: SessionNotebookOccurrence[];
	studyNodeIds: string[] | null;
} | null>();

const trashDir = path.join(/* turbopackIgnore: true */ PATHS.data, "trash", "chats");
const trashCache = createFileCache<{ summary: TrashedChatSummary; studyNodeIds: string[] | null } | null>();

function trashFiles() {
	try {
		return fs.readdirSync(/* turbopackIgnore: true */ trashDir, { withFileTypes: true }).flatMap((entry) => {
			const match = entry.isFile() && /^(\d{13})_([A-Za-z0-9_-]+)\.json$/.exec(entry.name);
			return match ? [{ id: match[2]!, at: Number(match[1]), file: path.join(trashDir, entry.name) }] : [];
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

function trashMetadata({ id, at, file }: ReturnType<typeof trashFiles>[number]) {
	return trashCache.read(file, () => {
		const record = readChat(id, file);
		return record && { summary: { id, title: record.title, subjectId: record.subjectId ?? null, deletedAt: new Date(at).toISOString() },
			studyNodeIds: studyTargets(record.messages) };
	});
}

function listTrash(): TrashedChatSummary[] {
	return trashFiles().sort((a, b) => b.at - a.at).flatMap(file => {
		const entry = trashMetadata(file);
		return entry ? [{ ...entry.summary }] : [];
	});
}

function studyTargets(messages: readonly LhMessage[]): string[] | null {
	if (!Array.isArray(messages)) return null;
	const ids = new Set<string>();
	for (const message of messages) {
		if (!message || typeof message !== "object") return null;
		if (message.role === "custom" && message.customType === "graph-context") {
			const picks = (message.details as { propositions?: { id?: unknown }[] } | undefined)?.propositions;
			if (Array.isArray(picks)) for (const pick of picks) if (typeof pick?.id === "string") ids.add(pick.id);
		} else if (message.role === "assistant") {
			if (!Array.isArray(message.content)) return null;
			for (const block of message.content) {
				if (block.type !== "toolCall" || block.name !== PRACTICE_PROBLEM_TOOL || !Array.isArray(block.arguments?.target)) continue;
				for (const id of block.arguments.target) if (typeof id === "string") ids.add(id);
			}
		}
	}
	return [...ids];
}

export function readStudyNodeIds(): ReadonlySet<string> | null {
	try {
		const active = fs.existsSync(PATHS.chats) ? fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats, { withFileTypes: true }) : [];
		const ids = new Set<string>();
		for (const entry of active) {
			if (!entry.isFile() || !/^[A-Za-z0-9_-]+\.json$/.test(entry.name)) continue;
			const meta = chatMetadata(entry.name.slice(0, -5));
			if (!meta?.studyNodeIds) return null;
			for (const id of meta.studyNodeIds) ids.add(id);
		}
		for (const entry of trashFiles()) {
			const meta = trashMetadata(entry);
			if (!meta?.studyNodeIds) return null;
			for (const id of meta.studyNodeIds) ids.add(id);
		}
		return ids;
	} catch { return null; }
}

function trashChat(id: string, at = Date.now()): boolean {
	if (!getChat(id)) return false;
	const from = chatFile(id);
	fs.mkdirSync(trashDir, { recursive: true });
	const to = path.join(trashDir, `${at}_${id}.json`);
	if (fs.existsSync(to)) throw new Error("Trash already contains this session.");
	fs.renameSync(from, to);
	metadataCache.invalidate(from);
	trashCache.invalidate(to);
	removeLeftoverTemps(from);
	emit("chats-changed", {});
	return true;
}

function restoreTrashedChat(id: string, hasSubject: (id: string) => boolean): boolean {
	const entry = trashFiles().find((candidate) => candidate.id === id);
	if (!entry) return false;
	const record = readChat(id, entry.file);
	if (!record) return false;
	const file = chatFile(id);
	if (fs.existsSync(file)) throw new Error("An active session already has this ID.");
	const detach = record.subjectId && !hasSubject(record.subjectId);
	fs.mkdirSync(PATHS.chats, { recursive: true });
	fs.renameSync(entry.file, file);
	try {
		if (detach) writeChat({ ...record, subjectId: null });
	} catch (error) {
		fs.renameSync(file, entry.file);
		throw error;
	} finally {
		trashCache.invalidate(entry.file);
		metadataCache.invalidate(file);
	}
	emit("chats-changed", {});
	return true;
}

function deleteTrashedChat(id: string): boolean {
	const entry = trashFiles().find((candidate) => candidate.id === id);
	if (!entry) return false;
	fs.unlinkSync(entry.file);
	trashCache.invalidate(entry.file);
	emit("chats-changed", {});
	return true;
}

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat (below,
 *  each emits post-write). The content writers (saveMessages,
 *  appendTurnUsage, appendExtractionUsage, saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
function createChat(title: string, kind?: "practice", settings?: ChatSettings, subjectId: string | null = null, mistakeIds?: readonly string[],
	initial?: { titleSource: ChatRecord["titleSource"]; messages?: LhMessage[] }): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		createdAt: now,
		updatedAt: now,
		messages: initial?.messages ?? [],
		...(initial?.titleSource ? { titleSource: initial.titleSource } : {}),
		subjectId,
		...(kind === "practice" && mistakeIds?.length ? { mistakeIds: [...mistakeIds] } : {}),
		...(settings === undefined ? {} : { settings }),
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind === "practice" ? { kind: "practice" as const } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). */
function writeChat(record: ChatRecord): void {
	const file = chatFile(record.id);
	metadataCache.invalidate(file);
	writeFileAtomicSync(file, JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION }, null, "\t"), { allowInPlaceFallback: true });
}

function getChat(id: string): ChatRecord | null {
	try {
		return readChat(id, chatFile(id));
	} catch {
		return null;
	}
}

function readChat(id: string, file: string): ChatRecord | null {
	const parsed: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8"));
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = (parsed as { version?: unknown }).version;
	if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	const record = parsed as ChatRecord;
	record.subjectId ??= null;
	return record;
}

function chatMetadata(id: string) {
	let file: string;
	try { file = chatFile(id); } catch { return undefined; }
	return metadataCache.read(file, () => {
		const record = readChat(id, file);
		if (!record) return null;
		const { messages, tree, turns, extractions, imageSnapshots: _imageSnapshots, sideChats: _sideChats, mistakeIds: _mistakeIds, ...summary } = record;
		let entry: ChatSummary | null;
		try {
			entry = {
				...summary,
				kind: summary.kind ?? "teach",
				messageCount: messages.length,
				phase: phaseAt3Lh(messages),
				pendingQuestion: danglingQuestionOf(messages) !== null,
				pendingProblem: activeProblemOf(messages) !== null,
			};
		} catch (err) {
			console.error(`[chat ${id}] summary projection failed:`, err);
			entry = null;
		}
		let notebookNotes: SessionNotebookOccurrence[] = [];
		if (Array.isArray(messages)) {
			try { notebookNotes = [...sessionNotebookOccurrences(messages)]; }
			catch (error) { console.error(`[chat ${id}] notebook projection failed:`, error); }
		}
		return { title: record.title, subjectId: record.subjectId ?? null, summary: entry, extractions, notebookNotes, studyNodeIds: studyTargets(messages) };
	});
}

function listChats(): ChatSummary[] {
	try {
		return fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats)
			.filter((f) => f.endsWith(".json"))
			.flatMap((f) => {
				const summary = chatMetadata(f.slice(0, -5))?.summary;
				return summary ? [structuredClone(summary)] : [];
			})
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function saveMessages(id: string, messages: LhMessage[]): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	writeChat(record);
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
	writeChat(record);
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record);
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings | undefined, subjectId?: string | null): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	const moved = subjectId !== undefined && record.subjectId !== subjectId;
	if (settings !== undefined) record.settings = settings;
	if (subjectId !== undefined) record.subjectId = subjectId;
	writeChat(record);
	if (moved) emit("chats-changed", {});
}

function unassignSubject(subjectId: string): number {
	let changed = 0;
	try {
		if (!fs.existsSync(PATHS.chats)) return 0;
		for (const file of fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats, { withFileTypes: true })) {
			if (!file.isFile() || !file.name.endsWith(".json")) continue;
			const record = getChat(file.name.slice(0, -5));
			if (record?.subjectId !== subjectId) continue;
			writeChat({ ...record, subjectId: null });
			changed++;
		}
		return changed;
	} finally {
		if (changed) emit("chats-changed", {});
	}
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): ChatRecord {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.title = title.trim() || "Untitled session";
	record.titleSource = "manual";
	writeChat(record);
	emit("chats-changed", {});
	emit("chat-title-changed", { chatId: id, title: record.title });
	return record;
}

function claimAutoTitle(id: string): boolean {
	const record = getChat(id);
	if (record?.titleSource !== "pending") return false;
	writeChat({ ...record, titleSource: "attempted" });
	return true;
}

function saveAutoTitle(id: string, title: string): boolean {
	const record = getChat(id);
	if (record?.titleSource !== "attempted") return false;
	writeChat({ ...record, title, titleSource: "auto" });
	emit("chats-changed", {});
	emit("chat-title-changed", { chatId: id, title });
	return true;
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	try {
		const file = chatFile(id);
		metadataCache.invalidate(file);
		fs.unlinkSync(file);
		removeLeftoverTemps(file);
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null {
	const record = getChat(id);
	if (!record) return null;
	const next = update(record.sideChats ?? []);
	if (next.length > 0) record.sideChats = next;
	else delete record.sideChats;
	writeChat(record);
	return next;
}

export const chatStore = {
	createChat,
	getChat,
	listChats,
	listTrash,
	trashChat,
	restoreTrashedChat,
	deleteTrashedChat,
	getChatSourceMetadata(id: string) {
		const metadata = chatMetadata(id);
		return metadata ? { title: metadata.title, subjectId: metadata.subjectId } : undefined;
	},
	getChatExtractions: (id: string) => structuredClone(chatMetadata(id)?.extractions),
	getChatNotebookNotes: (id: string) => structuredClone(chatMetadata(id)?.notebookNotes ?? []),
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveSettings,
	unassignSubject,
	renameChat,
	claimAutoTitle,
	saveAutoTitle,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
} satisfies ChatStore & {
	claimAutoTitle: typeof claimAutoTitle;
	saveAutoTitle: typeof saveAutoTitle;
	listTrash: typeof listTrash;
	trashChat: typeof trashChat;
	restoreTrashedChat: typeof restoreTrashedChat;
	deleteTrashedChat: typeof deleteTrashedChat;
	getChatExtractions(id: string): ExtractionRunUsage[] | undefined;
};
