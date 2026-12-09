export const MISTAKE_VERDICTS = ["missed", "partly_correct"] as const;
export const MISTAKE_ERROR_TYPES = [
	"incomplete_reasoning", "confusable_pair", "formula_error", "concept_gap", "careless", "unanswered",
] as const;

export interface Mistake {
	id: string;
	sessionId: string;
	messageId?: string;
	subjectId?: string | null;
	question: string;
	userAnswer: string;
	correctAnswer: string;
	coreGap: string;
	rule: string;
	topic: string;
	verdict: typeof MISTAKE_VERDICTS[number];
	errorType: typeof MISTAKE_ERROR_TYPES[number];
	status: "open" | "resolved";
	repeatCount: number;
	createdAt: string;
	updatedAt: string;
}

export type MistakeFinding = Pick<Mistake, "coreGap" | "rule" | "topic" | "verdict" | "errorType">;
export type MistakePatch = Partial<Pick<Mistake, "status" | "repeatCount">>;

export interface MistakeListItem extends Mistake {
	subjectId: string | null;
	sessionTitle: string | null;
}

export interface MistakesSnapshot {
	mistakes: MistakeListItem[];
	counts: { open: number; resolved: number; openBySubject: Record<string, number> };
}
