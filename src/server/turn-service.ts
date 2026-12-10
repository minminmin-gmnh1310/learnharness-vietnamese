/**
 * The chat-turn services — one named seam per turn
 * responsibility, extracted from the chat-handler so it composes instead of
 * implementing. Each takes its dependencies explicitly (storage ports, the
 * job runner) — no module here imports an adapter.
 *
 *   persistTurn        — the canonical state write (Wave B: native history;
 *                        id stamping, placeholder filtering, plan-block
 *                        emission, abort-partial persistence)
 *   triggerExtraction  — the graph write channel: fires the extraction
 *                        pipeline (the sole graph writer) once a chat
 *                        reaches the message or completed-step threshold.
 *
 * Logs are the minimal-observability baseline: one line per failure, tagged
 * [chat <id>] — structured logging lands behind these seams later.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "../core/native-messages.ts";
import { failedOutputCallIds, newMessageId, PRACTICE_CONCLUDE_TOOL, userFacingTextOf } from "../core/native-messages.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { planBlocksFor } from "../core/plan-blocks.ts";
import { AUTO_EXTRACT_MESSAGES, AUTO_EXTRACT_MILESTONE_MESSAGES, coverageOf, practiceReveals, type CoverageEntry } from "../core/coverage.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { extractNotebookNotes } from "../core/notebook-notes.ts";
import type { ChatStore, GraphStore } from "../core/ports.ts";
import type { ExtractionPipeline } from "../agent/subagents/extraction.ts";
import { formatExtractionError } from "../agent/subagents/extraction.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";

/** Distinguish a failed canonical save from later bookkeeping failures. */
export class TurnPersistenceError extends Error {
	constructor(cause: unknown) {
		super("The reply could not be saved.", { cause });
		this.name = "TurnPersistenceError";
	}
}

/**
 * The canonical state write (Wave B, owner-approved 2026-09-26): append the
 * turn's own messages — the agent loop's native history, provider/model/
 * usage/thinkingSignature stamped by pi itself. Persists even when aborted
 * — the partial transcript (including a pending question's unanswered
 * call) is what makes resume work.
 *
 * - Id stamping: pi messages carry no id; the record's identity needs one
 *   per message (client keys, append-only adoption, the continuation
 *   seam). Minted here, at the single canonical write.
 * - Placeholder filtering: a cleanly-posed question's synthetic
 *   "question posed" result is an in-memory loop device (Wave A's
 *   terminate) — NEVER persisted (fork 1: the record ends at the
 *   unanswered call; the learner's answer arrives as the real tool
 *   result). Errored question calls DO persist — the model's retry
 *   context.
 * - Plan blocks: one frozen snapshot per successful plan_init call,
 *   idempotent (persist replays are safe).
 *
 * Returns the stamped new messages (usage provenance reads them). Throws
 * TurnPersistenceError on failure so the runner can report it before DONE.
 */
export function persistTurn(
	chatStore: ChatStore,
	chatId: string,
	baseCount: number,
	turnMessages: readonly AgentMessage[],
	isAborted: boolean,
	agentRoute?: import("../core/agent-routing.ts").AgentRouteMetadata,
): LhMessage[] {
	try {
		const record = chatStore.getChat(chatId);
		if (!record) throw new Error(`Chat not found: ${chatId}`);
		const stamped: LhMessage[] = [];
		for (const m of turnMessages.slice(baseCount)) {
			const message = m as LhMessage;
			// The placeholder question result: loop device, never a record fact.
			if (
				(message as { role?: string }).role === "toolResult" &&
				(QUESTION_TOOLS as readonly string[]).includes((message as ToolResultMessage).toolName) &&
				!(message as ToolResultMessage).isError
			) {
				continue;
			}
			const routed = message.role === "assistant" && agentRoute && !message.agentRoute ? { ...message, agentRoute } : message;
			stamped.push(routed.id ? routed : { ...routed, id: newMessageId() });
		}
		const tree = record.tree;
		const blocks = planBlocksFor(record.messages, stamped, tree, [
			...record.messages,
			...stamped,
		]);
		chatStore.saveMessages(chatId, [...record.messages, ...stamped, ...blocks]);
		return stamped;
	} catch (err) {
		console.error(`[chat ${chatId}] persist failed:`, err, { isAborted });
		throw new TurnPersistenceError(err);
	}
}

interface AutoExtractionTrigger {
	enabled: () => boolean;
	completed: readonly LhMessage[];
}

const autoExtractionQueues = (globalThis as typeof globalThis & { __lhAutoExtractionQueues?: Map<string, Set<string>> })
	.__lhAutoExtractionQueues ??= new Map();

export function shouldAutoExtract(record: Pick<ChatRecord, "id" | "kind" | "messages">,
	entries: readonly CoverageEntry[], newIds: ReadonlySet<string>,
): boolean {
	const reveals = record.kind === "practice" ? practiceReveals(record.messages) : undefined;
	const coverage = coverageOf(record.messages, entries, record.id, reveals);
	if (coverage.uncoveredCount >= AUTO_EXTRACT_MESSAGES) return true;
	if (coverage.uncoveredCount < AUTO_EXTRACT_MILESTONE_MESSAGES) return false;
	if (reveals?.some(({ resultId }) => newIds.has(resultId))) return true;
	const finished = record.messages.filter((message) => message.role === "assistant" && newIds.has(message.id)
		&& message.stopReason !== "error" && message.stopReason !== "aborted");
	const failedOutputs = failedOutputCallIds(record.messages);
	return finished.some((message) => userFacingTextOf(message.content, failedOutputs)
		.some((text) => extractNotebookNotes(text).notes.length > 0));
}

/** Coalesce settled turns and never hold up chat completion. The pipeline
 * owns the final exclusion against manual runs and Subject sync. */
export function triggerExtraction(
	deps: { chatStore: ChatStore; graphStore: GraphStore },
	extraction: Pick<ExtractionPipeline, "runExtraction">,
	chatId: string,
	{ enabled, completed }: AutoExtractionTrigger,
): void {
	const newIds = completed.flatMap((message) =>
		(message.role === "assistant" && !["aborted", "error"].includes(message.stopReason))
		|| (message.role === "toolResult" && message.toolName === PRACTICE_CONCLUDE_TOOL && !message.isError) ? [message.id] : []);
	if (!newIds.length) return;
	const queued = autoExtractionQueues.get(chatId);
	if (queued) {
		for (const id of newIds) queued.add(id);
		return;
	}
	const pending = new Set(newIds);
	autoExtractionQueues.set(chatId, pending);
	setImmediate(async () => {
		try {
			while (pending.size && enabled()) {
				const batch = new Set(pending);
				pending.clear();
				const record = deps.chatStore.getChat(chatId);
				if (record && shouldAutoExtract(record, deps.graphStore.readCoverage(), batch)) {
					try { await extraction.runExtraction(chatId, { background: true }); }
					catch (error) { console.info(`[chat ${chatId}] background extraction: ${formatExtractionError(error)}`); }
				}
			}
		} catch (error) {
			console.error(`[chat ${chatId}] background extraction check failed:`, error);
		} finally { autoExtractionQueues.delete(chatId); }
	});
}

/** Queue scanning after turn settlement so it never holds the reply's completion. */
export function triggerMistakeCapture(scan: (chatId: string, options: { fromIndex: number }) => Promise<number>,
	chatId: string, fromIndex: number): void {
	if (process.env.NODE_ENV === "test") return;
	setImmediate(() => {
		void scan(chatId, { fromIndex }).catch((error) => {
			if (error instanceof ModelsNotConfiguredError || error instanceof ProviderKeyMissingError) return;
			console.error(`[chat ${chatId}] mistake capture failed:`, error);
		});
	});
}
