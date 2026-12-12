import type { ChatRecord } from "./contracts/chat.ts";
import type { StudyMode } from "./settings.ts";
import { gradeQuizBatch, normalizeQuizText, parseQuizBatch, QUIZ_BATCH_TOOL, type QuizBatch } from "./quiz-batch.ts";
import type { QuestionAnswerData } from "./question-core.ts";
import { coerceCorrectAnswer, normalizeQuizType } from "./question-core.ts";
import { parseExplainInput, parseQuizInput } from "./tool-parts.ts";
import { topoFor } from "./plan-tree.ts";

export const MAX_REMEDIATION_ROUNDS = 2;

export function masteryQuestionRange(studyMode: StudyMode): readonly [number, number] {
	return studyMode === "fast" ? [5, 6] : [8, 12];
}

type PlanRecord = Pick<ChatRecord, "messages" | "tree" | "kind">;

export function planMasteryState(record: PlanRecord | null | undefined) {
	const tree = record?.tree;
	if (!record || record.kind === "practice" || !tree || tree.nodes.length < 2) return;
	const { nodes } = tree;
	const planIndex = record.messages.findLastIndex((message) => message.role === "toolResult"
		&& message.toolName === "plan_init" && !message.isError
		&& (message.details as { ok?: unknown } | undefined)?.ok === true);
	if (planIndex === -1) return;

	const attempts = new Map<string, QuizBatch>();
	const usedQuestions = new Set<string>();
	const stepOrder = new Map(topoFor(nodes, tree.edges).order.map(({ id }, index) => [id, index]));
	const completed = new Set<string>();
	const checks = new Map<string, { step: string; correctValues?: string[] }>();
	let currentStep: string | undefined;
	let answeredRecall: string | undefined;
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
					const step = call.arguments?.nodeId;
					const quiz = call.name === "quiz" ? parseQuizInput(call.arguments) : undefined;
					const input = quiz ?? (call.name === "explain" ? parseExplainInput(call.arguments) : undefined);
					if (typeof step !== "string" || call.argumentsError || message.stopReason === "length" || !input) continue;
					const position = stepOrder.get(step);
					const questionType = normalizeQuizType(input.type);
					if (position === undefined || !questionType) continue;
					const recallPosition = answeredRecall ? stepOrder.get(answeredRecall) : undefined;
					if (currentStep !== step) {
						if (recallPosition !== undefined && position <= recallPosition) answeredRecall = undefined;
						currentStep = step;
					}
					if (questionType !== "check") continue;
					if (answeredRecall && recallPosition !== undefined && position > recallPosition) completed.add(answeredRecall);
					answeredRecall = undefined;
					if (quiz) {
						const values = quiz.options.map(option => option.value?.trim() || option.label.trim());
						checks.set(call.id, { step, correctValues: coerceCorrectAnswer(quiz.correctAnswer, values) });
					} else {
						checks.set(call.id, { step });
					}
				}
			}
		}
		if (message.role === "toolResult" && (message.toolName === "quiz" || message.toolName === "explain")) {
			const check = checks.get(message.toolCallId);
			checks.delete(message.toolCallId);
			const answer = message.details as QuestionAnswerData | undefined;
			if (!check || message.isError || answer?.dismissed || answer?.dontKnow || !answer?.answeredAt) continue;
			if (message.toolName === "quiz") {
				if (answer.kind !== "quiz" || !Array.isArray(answer.answers)) continue;
				const picked = new Set(answer.answers.map(option => option?.value));
				if (answer.correct === true && check.correctValues?.length &&
					picked.size === check.correctValues.length && check.correctValues.every(value => picked.has(value))) completed.add(check.step);
			} else if (answer.kind === "explain" && typeof answer.text === "string" && answer.text.trim() && check.step === currentStep) {
				answeredRecall = check.step;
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

	return { nodes, checked, stopped, rounds, remaining, usedQuestions, completed, answeredRecall, awaiting: attempts.size > 0 };
}

export function masteryBatchProblems(batch: QuizBatch, record: PlanRecord | null | undefined, studyMode: StudyMode): string[] {
	if (batch.mastery !== "check" && batch.confirmedFinalStepId !== undefined) return ["Only an end-of-plan mastery check may confirm the final free-recall step."];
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
		const unfinished = state.nodes.filter(({ id }) => !state.completed.has(id)).map(({ id }) => id);
		const confirmed = unfinished.length === 1 && batch.confirmedFinalStepId === unfinished[0] && batch.confirmedFinalStepId === state.answeredRecall;
		if (unfinished.length && !confirmed) {
			return [`Teach and verify the remaining plan steps before the end-of-plan check: ${unfinished.join(", ")}. If only the last free-recall step remains and its saved answer shows understanding, give feedback and set confirmedFinalStepId to that step.`];
		}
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
