import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { healEncodedArguments } from "./argument-heal.ts";
import type { QuestionAnswerData } from "./question-core.ts";

export const QUIZ_BATCH_TOOL = "quiz_batch";
export const QUIZ_BATCH_LABEL = "Bài trắc nghiệm";

const line = Type.String({ minLength: 1, maxLength: 2400 });
export const quizBatchSchema = Type.Object({
	mastery: Type.Optional(Type.Union([Type.Literal("check"), Type.Literal("retest")])),
	confirmedFinalStepId: Type.Optional(Type.String({ pattern: "^[a-z0-9_-]+$",
		description: "For an end-of-plan check only, confirm the final free-recall step after grading its saved answer as correct." })),
	questions: Type.Array(Type.Object({
		question: line,
		options: Type.Array(line, { minItems: 4, maxItems: 4 }),
		explanation: line,
		correctIndex: Type.Integer({ minimum: 0, maximum: 3, description: "Zero-based option index: A=0, B=1, C=2, D=3." }),
		topic: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
		stepIds: Type.Optional(Type.Array(Type.String({ pattern: "^[a-z0-9_-]+$" }), { minItems: 1, uniqueItems: true })),
	}, { additionalProperties: false }), { minItems: 3, maxItems: 15 }),
}, { additionalProperties: false });
export type QuizBatch = Static<typeof quizBatchSchema>;

export const normalizeQuizText = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

export function parseQuizBatch(raw: unknown): QuizBatch | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const batch = Value.Convert(quizBatchSchema, structuredClone(healEncodedArguments(raw, quizBatchSchema)));
	if (!Value.Check(quizBatchSchema, batch)) return undefined;
	const prompts = new Set<string>();
	for (const item of batch.questions) {
		const prompt = normalizeQuizText(item.question);
		const options = item.options.map(normalizeQuizText);
		if (!prompt || prompts.has(prompt) || !item.explanation.trim() ||
			(item.topic !== undefined && !item.topic.trim()) || options.includes("") || new Set(options).size !== 4) return undefined;
		prompts.add(prompt);
	}
	return batch;
}

export interface QuizBatchMiss {
	index: number;
	question: string;
	selected: string;
	correct: string;
	explanation: string;
	topic?: string;
	stepIds?: string[];
}

export interface QuizBatchResult {
	selections: number[];
	score: number;
	total: number;
	missed: QuizBatchMiss[];
}

export function isQuizBatchDraft(value: unknown, limit: number): value is number[] {
	return Array.isArray(value) && value.length <= limit && Array.from(value).every((index) => Number.isInteger(index) && index >= 0 && index < 4);
}

export function gradeQuizBatch(batch: QuizBatch, selections: unknown): QuizBatchResult | undefined {
	const total = batch.questions.length;
	if (!isQuizBatchDraft(selections, total) || selections.length !== total) return undefined;
	const missed = batch.questions.flatMap((item, index) => {
		const selected = selections[index]!;
		if (selected === item.correctIndex) return [];
		return [{
			index, question: item.question, selected: item.options[selected]!, correct: item.options[item.correctIndex]!,
			explanation: item.explanation, ...(item.topic ? { topic: item.topic } : {}), ...(item.stepIds ? { stepIds: item.stepIds } : {}),
		}];
	});
	return { selections: [...selections], score: total - missed.length, total, missed };
}

export function quizBatchAnswer(batch: QuizBatchResult): QuestionAnswerData {
	return { kind: "quiz", tool: QUIZ_BATCH_TOOL, questionText: QUIZ_BATCH_LABEL, answers: [], dontKnow: false,
		answeredAt: new Date().toISOString(), batch };
}
