import { extractionError, formatExtractionError, SubjectReconciliationRetryError } from "../agent/subagents/extraction.ts";
import { emit } from "../core/events.ts";
import type { EmissionStats } from "../core/contracts/graph.ts";
import type { SubjectGraphSyncSummary } from "../core/contracts/subject.ts";
import { extraction } from "./chat-handler.ts";
import { stores } from "./stores.ts";
import { subjectGraphSources } from "./subject-graph-sources.ts";

const globalSyncs = globalThis as typeof globalThis & { __lhSubjectGraphSyncs?: Set<string> };
const running = globalSyncs.__lhSubjectGraphSyncs ??= new Set();

export function hasRunningSubjectSync(): boolean {
	return running.size > 0;
}

type Outcome = { status: "not_found" | "busy" } | { status: "completed"; summary: SubjectGraphSyncSummary };

export async function syncSubjectGraph(id: string): Promise<Outcome> {
	const subject = stores.subjectStore.get(id);
	if (!subject) return { status: "not_found" };
	if (running.has(id)) return { status: "busy" };
	running.add(id);
	const summary: SubjectGraphSyncSummary = {
		extractedSessions: 0, skippedSessions: 0,
		addedNodes: 0, addedChains: 0, mergedDuplicates: 0, issues: [],
	};
	const addStats = (stats: EmissionStats) => {
		summary.addedNodes += stats.nodes;
		summary.addedChains += stats.chains ?? 0;
	};
	try {
		// Older material becomes context for newer sessions. Existing coverage
		// gates both explicit sync and the automatic extraction after a turn.
		for (const chat of stores.chatStore.listChats().reverse()) {
			if (chat.subjectId !== id || stores.chatStore.getChatSourceMetadata(chat.id)?.subjectId !== id) continue;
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
