/**
 * Extraction coverage uses learner-facing text and send_to_user messages,
 * plus the model solution after a clean Practice conclusion.
 * Answered study questions contribute their displayed prompt and correction.
 * Raw learner messages, thinking and document tool results remain excluded.
 * The fingerprint and the extractor's prompt share the same view lines.
 *
 * A per-chat append-only ledger records which messages have been
 * extracted by CONTENT FINGERPRINT; "uncovered" is DERIVED at read time
 * (fingerprint the current transcript, diff against the ledger) — never
 * dual-tracked. Runs are token-budgeted batches of the oldest uncovered
 * study passages: greedy consecutive fill, a message is never split, and
 * a single over-budget message rides alone. Displayed question feedback
 * joins the originating question's passage.
 */

import { createHash } from "node:crypto";

import type { CoverageEntry } from "./contracts/graph.ts";
import { failedOutputCallIds, modelSolutionForConclude, PRACTICE_CONCLUDE_TOOL, userFacingTextOf, type LhMessage } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import type { QuestionAnswerData } from "./question-core.ts";
import { parseQuizBatch } from "./quiz-batch.ts";

export type { CoverageEntry };
export const AUTO_EXTRACT_MESSAGES = 8;
export const AUTO_EXTRACT_MILESTONE_MESSAGES = 2;

/**
 * The extraction-relevant lines of ONE native message — the shared seam
 * between the extractor's prompt and messageFingerprint (coverage).
 * TEACHER PROSE ONLY (owner, 2026-09-28): an assistant message yields one
 * line per learner-facing prose block; everything else (user messages,
 * tool results, markers) yields NOTHING and is invisible to coverage.
 * `mid` is the message id — part of the hash input, so the same prose in two messages
 * is two slots (per-message coverage).
 */
export function messageViewLines(
	message: LhMessage,
	mid: string,
	failedOutputCalls: ReadonlySet<string> = failedOutputCallIds([message]),
): string[] {
	const lines: string[] = [];
	if ((message as { role?: string }).role !== "assistant") return lines;
	for (const text of userFacingTextOf((message as { content: unknown }).content, failedOutputCalls)) {
		lines.push(`TEACHER [${mid}] ${text.trim()}`);
	}
	return lines;
}

/**
 * The teacher's prose blocks of a transcript, in order — the extractor's
 * prompt material. SAME selection as messageViewLines (the parity
 * doctrine survives the ruling in this one function pair), rendered
 * without the provenance prefix: plain paragraphs.
 */
export function teacherProseBlocks(messages: ReadonlyArray<LhMessage>): string[] {
	const out: string[] = [];
	const failedOutputCalls = failedOutputCallIds(messages);
	for (const message of messages) {
		if ((message as { role?: string }).role !== "assistant") continue;
		for (const text of userFacingTextOf((message as { content: unknown }).content, failedOutputCalls)) out.push(text.trim());
	}
	return out;
}

/** Tokens of a message's view — chars/4, ceil, the app-wide estimate. */
export function viewTokens(lines: string[]): number {
	return Math.ceil(lines.join("\n").length / 4);
}

/**
 * A message's coverage fingerprint: sha256 of role + its view lines (the
 * teacher prose, with the message id as the tag). Changes exactly when
 * the teacher prose of the message changes — nothing else can re-open it.
 */
export function messageFingerprint(message: LhMessage, failedOutputCalls?: ReadonlySet<string>): string {
	return fingerprintLines(message.role, messageViewLines(message, message.id, failedOutputCalls));
}

function fingerprintLines(role: string, lines: string[]): string {
	const h = createHash("sha256");
	h.update(JSON.stringify([role, lines]));
	return h.digest("hex");
}

/** Only acknowledged native conclusions reveal the prior pose's solution.
 * The result ID lets the post-turn trigger distinguish a new conclusion. */
export function practiceReveals(messages: readonly LhMessage[]) {
	const results = new Map(messages.flatMap((message) => message.role === "toolResult" && !message.isError &&
		message.toolName === PRACTICE_CONCLUDE_TOOL ? [[message.toolCallId, message.id] as const] : []));
	if (!results.size) return [];
	return messages.flatMap((message) => message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted"
		? message.content.flatMap((call) => {
			if (call.type !== "toolCall" || call.name !== PRACTICE_CONCLUDE_TOOL || call.arguments.outcome === "dismissed") return [];
			const resultId = results.get(call.id);
			if (!resultId) return [];
			const solution = modelSolutionForConclude(messages, call.id) ?? call.arguments.solutionReveal;
			return [{ messageId: message.id, resultId, solution: typeof solution === "string" ? solution.trim() : "" }];
		}) : []);
}

/** One message's coverage-relevant projection. */
export interface CoverageSlot {
	message: LhMessage;
	fp: string;
	tokens: number;
	lines: string[];
}

/** Fingerprint a whole transcript, in order (used by the trigger, the run,
 *  and the coverage view — one derivation everywhere). */
export function coverageSlots(messages: ReadonlyArray<LhMessage>, reveals: ReturnType<typeof practiceReveals> = []): CoverageSlot[] {
	const failedOutputCalls = failedOutputCallIds(messages);
	const answers = new Map<string, QuestionAnswerData>();
	for (const message of messages) {
		if (message.role !== "toolResult" || message.isError || !(QUESTION_TOOLS as readonly string[]).includes(message.toolName)) continue;
		const answer = message.details as QuestionAnswerData | undefined;
		if (answer && !answer.dismissed && typeof answer.questionText === "string") answers.set(message.toolCallId, answer);
	}
	const solutions = new Map<string, string[]>();
	for (const { messageId, solution } of reveals) {
		if (!solution) continue;
		const lines = solutions.get(messageId) ?? [];
		lines.push(`TEACHER [${messageId}] Revealed practice solution: ${solution}`);
		solutions.set(messageId, lines);
	}
	return messages.map((message) => {
		const lines = [...messageViewLines(message, message.id, failedOutputCalls), ...(solutions.get(message.id) ?? [])];
		if (message.role === "assistant") for (const call of message.content) {
			if (call.type !== "toolCall") continue;
			const answer = answers.get(call.id);
			if (!answer) continue;
			const batch = answer.batch && parseQuizBatch(call.arguments);
			if (batch) {
				for (const item of batch.questions) lines.push(`TEACHER [${message.id}] Answered quiz: ${item.question}\n${item.options[item.correctIndex]}\n${item.explanation}`);
				continue;
			}
			const correctChoices = Array.isArray(answer.options) && Array.isArray(answer.correctIndices)
				? answer.options.filter(option => option && answer.correctIndices!.includes(option.index)).map(option => option.label) : [];
			const correction = [...correctChoices, answer.explanation, answer.committed].filter((value): value is string => typeof value === "string" && !!value.trim());
			lines.push(`TEACHER [${message.id}] Answered study question and displayed feedback: ${[answer.questionText, ...correction].join("\n")}`);
		}
		return { message, lines, fp: fingerprintLines(message.role, lines), tokens: viewTokens(lines) };
	});
}

/** The covered-fingerprint set for one chat, from the ledger. */
export function coveredSet(entries: ReadonlyArray<CoverageEntry>, chatId: string): Set<string> {
	const out = new Set<string>();
	for (const e of entries) if (e.chatId === chatId) out.add(e.fp);
	return out;
}

/** The derived state: which slots are uncovered, plus the token totals.
 *  "Uncovered" needs no ledger of its own — this diff IS the coverage view.
 *  `uncovered` is INDEXES into `slots` (the batcher batches by position).
 *  Messages with NO view lines — every learner message, every tool result,
 *  markers, prose-less assistant turns — are invisible to coverage
 *  entirely: the extractor can never see them, so they are neither covered
 *  nor uncovered. */
export function coverageOf(
	messages: ReadonlyArray<LhMessage>,
	entries: ReadonlyArray<CoverageEntry>,
	chatId: string,
	reveals?: ReturnType<typeof practiceReveals>,
): {
	slots: CoverageSlot[];
	uncovered: number[];
	coveredTokens: number;
	uncoveredTokens: number;
	coveredCount: number;
	uncoveredCount: number;
} {
	const covered = coveredSet(entries, chatId);
	const slots = coverageSlots(messages, reveals);
	const uncovered: number[] = [];
	let coveredTokens = 0;
	let uncoveredTokens = 0;
	for (let i = 0; i < slots.length; i++) {
		const slot = slots[i]!;
		if (slot.tokens === 0) continue; // invisible (including failed output calls)
		if (covered.has(slot.fp)) coveredTokens += slot.tokens;
		else {
			uncovered.push(i);
			uncoveredTokens += slot.tokens;
		}
	}
	const visibleCount = slots.filter((s) => s.tokens > 0).length;
	return {
		slots,
		uncovered,
		coveredTokens,
		uncoveredTokens,
		coveredCount: visibleCount - uncovered.length,
		uncoveredCount: uncovered.length,
	};
}

/**
 * Batch the uncovered teacher-prose messages into token-budgeted RUNS:
 * consecutive slots, oldest first, greedy fill — a message is never split.
 * A single message larger than the budget becomes its own (over-budget)
 * run rather than being dropped. Runs are ephemeral — the durable record
 * is per-message coverage, checkpointed after each run merges.
 */
export function batchRuns(slots: ReadonlyArray<CoverageSlot>, uncovered: ReadonlyArray<number>, budget: number): CoverageSlot[][] {
	if (budget <= 0 || uncovered.length === 0) return [];
	const runs: CoverageSlot[][] = [];
	let current: CoverageSlot[] = [];
	let currentTokens = 0;
	const flush = () => {
		if (current.length > 0) runs.push(current);
		current = [];
		currentTokens = 0;
	};
	for (const i of uncovered) {
		const slot = slots[i]!;
		if (current.length > 0 && currentTokens + slot.tokens > budget) flush();
		current.push(slot);
		currentTokens += slot.tokens;
	}
	flush();
	return runs;
}

/**
 * A batch's deterministic tag: hash of its member fingerprints. This is the
 * observation-ref prefix for the run (obs:<tag>:<sourceId> in the merger):
 * re-running the SAME batch (crash recovery) produces the same refs and
 * dedupes; a re-opened (mutated) message changes the tag, so its fresh
 * understanding observations land as new events — the most-recent fold
 * sees the update. Run-local source ids ("p1"…) alone could never do this:
 * their positions shift between runs.
 */
export function batchTag(batch: ReadonlyArray<CoverageSlot>): string {
	const h = createHash("sha256");
	for (const slot of batch) h.update(slot.fp);
	return h.digest("hex").slice(0, 12);
}
