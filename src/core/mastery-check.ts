import type { ChatRecord } from "./contracts/chat.ts";
import type { StudyMode } from "./settings.ts";
import { gradeQuizBatch, normalizeQuizText, parseQuizBatch, QUIZ_BATCH_TOOL, type QuizBatch } from "./quiz-batch.ts";
import type { QuestionAnswerData } from "./question-core.ts";

export const MAX_REMEDIATION_ROUNDS = 2;

export function masteryQuestionRange(studyMode: StudyMode): readonly [number, number] {
	return studyMode === "fast" ? [5, 6] : [8, 12];
}

type PlanRecord = Pick<ChatRecord, "messages" | "tree" | "kind">;

export function planMasteryState(record: PlanRecord | null | undefined) {
	const nodes = record?.tree?.nodes;
	if (!record || record.kind === "practice" || !nodes || nodes.length < 2) return;
	const planIndex = record.messages.findLastIndex((message) => message.role === "toolResult"
		&& message.toolName === "plan_init" && !message.isError
		&& (message.details as { ok?: unknown } | undefined)?.ok === true);
	if (planIndex === -1) return;

	const attempts = new Map<string, QuizBatch>();
	const usedQuestions = new Set<string>();
	let checked = false;
	let stopped = false;
	let rounds = 0;
	let remaining = nodes.map(({ id }) => id);

	for (const message of record.messages.slice(planIndex + 1)) {
		if (message.role === "assistant" && message.stopReason !== "aborted" && message.stopReason !== "error") {
			for (const call of message.content) {
				if (call.type !== "toolCall") continue;
				if (call.name === QUIZ_BATCH_TOOL) {
					const batch = parseQuizBatch(call.arguments);
					if (batch?.mastery) attempts.set(call.id, batch);
					else batch?.questions.forEach(({ question }) => usedQuestions.add(normalizeQuizText(question)));
				} else if (call.name === "quiz" || call.name === "explain") {
					const question = call.arguments?.question;
					if (typeof question === "string") usedQuestions.add(normalizeQuizText(question));
				}
			}
		}
		if (message.role !== "toolResult" || message.toolName !== QUIZ_BATCH_TOOL) continue;
		const batch = attempts.get(message.toolCallId);
		attempts.delete(message.toolCallId);
		if (!batch || message.isError || stopped || (batch.mastery === "retest" && !checked) || !remaining.length || rounds >= MAX_REMEDIATION_ROUNDS) continue;
		const answer = message.details as QuestionAnswerData | undefined;
		if (answer?.dismissed) {
			stopped = true;
			continue;
		}
		const graded = gradeQuizBatch(batch, answer?.batch?.selections);
		if (!graded) continue;
		batch.questions.forEach(({ question }) => usedQuestions.add(normalizeQuizText(question)));
		if (batch.mastery === "check") {
			if (checked) continue;
			checked = true;
		} else {
			rounds++;
		}
		const missed = new Set(graded.missed.flatMap(({ index }) => batch.questions[index]?.stepIds ?? []));
		remaining = remaining.filter((id) => missed.has(id));
	}

	return { nodes, checked, stopped, rounds, remaining, usedQuestions, awaiting: attempts.size > 0 };
}

export function masteryBatchProblems(batch: QuizBatch, record: PlanRecord | null | undefined, studyMode: StudyMode): string[] {
	if (!batch.mastery) return [];
	const state = planMasteryState(record);
	if (!state) return ["Plan mastery batches require a previously presented multi-step teaching plan."];
	if (state.awaiting) return ["Wait for the learner to finish or dismiss the current mastery batch."];
	if (state.stopped || !state.remaining.length || state.rounds >= MAX_REMEDIATION_ROUNDS) {
		return ["This plan's mastery loop has ended. Do not start another automatic round."];
	}
	const expected = state.checked ? "retest" : "check";
	if (batch.mastery !== expected) return [`The next mastery batch must be "${expected}".`];
	if (expected === "check") {
		const [min, max] = masteryQuestionRange(studyMode);
		if (batch.questions.length < min || batch.questions.length > max) {
			return [`Use ${min}–${max} questions for the end-of-plan check in this study mode.`];
		}
	}
	const steps = new Set(state.remaining);
	const seen = new Set<string>();
	for (const question of batch.questions) {
		if (!question.stepIds?.length || question.stepIds.some((id) => !steps.has(id))) {
			return ["Tag every question with the stepIds it actually tests. Use only these plan steps: " + state.remaining.join(", ")];
		}
		for (const id of question.stepIds) seen.add(id);
		if (state.usedQuestions.has(normalizeQuizText(question.question))) {
			return ["A question repeats an earlier prompt. Retest with a fresh isomorphic variant."];
		}
	}
	return seen.size < steps.size ? ["Cover all required steps. Missing: " + state.remaining.filter((id) => !seen.has(id)).join(", ")] : [];
}
