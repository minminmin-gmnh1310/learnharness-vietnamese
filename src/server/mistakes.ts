import { createHash, randomUUID } from "node:crypto";
import { mistakeEvidence, type MistakeEvidence } from "../agent/subagents/mistakes.ts";
import type { MistakeFinding, MistakePatch, MistakesSnapshot } from "../core/contracts/mistake.ts";
import type { ChatStore, MistakeStore } from "../core/ports.ts";
import { stores } from "./stores.ts";

type Analyze = (sessionId: string, evidence: readonly MistakeEvidence[], signal?: AbortSignal) => Promise<Map<number, MistakeFinding>>;
type ScanOptions = { fromIndex?: number; signal?: AbortSignal };

// Manual scans, route instances, and completed turns share one queue per session.
const scanQueues = (globalThis as typeof globalThis & { __lhMistakeScans?: Map<string, Promise<number>> })
	.__lhMistakeScans ??= new Map();

export function hasRunningMistakeScan(): boolean {
	return scanQueues.size > 0;
}

export function createMistakeScanner(deps: { chatStore: ChatStore; mistakeStore: MistakeStore }, analyze: Analyze) {
	async function run(sessionId: string, { fromIndex, signal }: ScanOptions) {
		signal?.throwIfAborted();
		const chat = deps.chatStore.getChat(sessionId);
		if (!chat) return 0;
		const scanned = deps.mistakeStore.scanned();
		const pending = new Map<string, MistakeEvidence>();
		for (const item of mistakeEvidence(chat.messages, fromIndex)) {
			const fingerprint = createHash("sha256").update(JSON.stringify([sessionId, item.key])).digest("hex");
			if (!scanned.has(fingerprint) && !pending.has(fingerprint)) pending.set(fingerprint, item);
		}
		const batches: Array<Array<[string, MistakeEvidence]>> = [];
		let chars = 0;
		for (const entry of pending) {
			const size = JSON.stringify(entry[1]).length;
			let batch = batches.at(-1);
			if (!batch || batch.length >= 8 || chars + size > 24_000) {
				batch = [];
				batches.push(batch);
				chars = 0;
			}
			batch.push(entry);
			chars += size;
		}
		let created = 0;
		for (const batch of batches) {
			signal?.throwIfAborted();
			const findings = await analyze(sessionId, batch.map(([, item]) => item), signal);
			signal?.throwIfAborted();
			const now = new Date().toISOString();
			created += deps.mistakeStore.recordScan(batch.map(([fingerprint, item], index) => {
				const result = findings.get(index);
				return {
					fingerprint,
					...(result && { mistake: {
						...result, id: `mistake_${randomUUID()}`, sessionId, messageId: item.messageId,
						question: item.question, userAnswer: item.userAnswer, correctAnswer: item.correctAnswer,
						status: "open" as const, repeatCount: 1, createdAt: now, updatedAt: now,
					} }),
				};
			}));
		}
		return created;
	}

	return (sessionId: string, options: ScanOptions = {}): Promise<number> => {
		const previous = scanQueues.get(sessionId);
		const scan = (previous ? previous.catch(() => 0) : Promise.resolve()).then(() => run(sessionId, options)).finally(() => {
			if (scanQueues.get(sessionId) === scan) scanQueues.delete(sessionId);
		});
		scanQueues.set(sessionId, scan);
		return scan;
	};
}

export function mistakeList(): MistakesSnapshot {
	const metadata = new Map<string, ReturnType<typeof stores.chatStore.getChatSourceMetadata>>();
	const mistakes = stores.mistakeStore.list().map((mistake) => {
		if (!metadata.has(mistake.sessionId)) metadata.set(mistake.sessionId, stores.chatStore.getChatSourceMetadata(mistake.sessionId));
		const session = metadata.get(mistake.sessionId);
		return { ...mistake, subjectId: session?.subjectId ?? null, sessionTitle: session?.title ?? null };
	}).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	let open = 0;
	const bySubject = new Map<string, number>();
	for (const mistake of mistakes) {
		if (mistake.status !== "open") continue;
		open++;
		if (mistake.subjectId) bySubject.set(mistake.subjectId, (bySubject.get(mistake.subjectId) ?? 0) + 1);
	}
	return { mistakes, counts: { open, resolved: mistakes.length - open, openBySubject: Object.fromEntries(bySubject) } };
}

export function parseMistakePatch(body: unknown): MistakePatch | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const { status, repeatCount } = body as { status?: unknown; repeatCount?: unknown };
	if (status === undefined && repeatCount === undefined) return null;
	if (status !== undefined && status !== "open" && status !== "resolved") return null;
	if (repeatCount !== undefined && (typeof repeatCount !== "number" || !Number.isSafeInteger(repeatCount) || repeatCount < 1)) return null;
	return {
		...(status !== undefined && { status }),
		...(typeof repeatCount === "number" && { repeatCount }),
	};
}

export function resolveMistakeDrill(rawIds: unknown, subjectId?: string) {
	if (rawIds === undefined) return { ok: true as const, ids: undefined };
	if (!Array.isArray(rawIds) || rawIds.some((id) => typeof id !== "string" || !id.trim())) {
		return { ok: false as const, status: 400, error: "mistakeIds must be an array of mistake IDs" };
	}
	const mistakes = mistakeList().mistakes;
	const byId = new Map(mistakes.map((mistake) => [mistake.id, mistake]));
	const ids = [...new Set<string>(rawIds)];
	if (!ids.length && subjectId) {
		ids.push(...mistakes.filter((mistake) => mistake.subjectId === subjectId && mistake.status === "open").map((mistake) => mistake.id));
	}
	if (!ids.length) return { ok: false as const, status: 400, error: "No mistakes selected for practice" };
	for (const id of ids) {
		const mistake = byId.get(id);
		if (!mistake) return { ok: false as const, status: 404, error: "Mistake not found" };
		if (subjectId && (mistake.subjectId !== subjectId || mistake.status !== "open")) {
			return { ok: false as const, status: 400, error: "Subject drills require open mistakes from the selected subject" };
		}
	}
	return { ok: true as const, ids };
}

export function practiceMistakes(ids?: readonly string[]) {
	if (!ids?.length) return [];
	const byId = new Map(stores.mistakeStore.list().map((mistake) => [mistake.id, mistake]));
	return ids.flatMap((id) => {
		const mistake = byId.get(id);
		// Seed only the diagnostic pattern. The original item and its answers
		// would invite a repeat instead of fresh retrieval.
		return mistake ? [{ topic: mistake.topic, coreGap: mistake.coreGap, rule: mistake.rule }] : [];
	});
}
