import type { AgentTool } from "@earendil-works/pi-agent-core";
import { QUIZ_BATCH_TOOL, parseQuizBatch, quizBatchSchema } from "../../core/quiz-batch.ts";
import { invalidInputResult, questionResult } from "../tool-execute.ts";

export function quizBatchTool(blocked?: () => boolean): AgentTool<typeof quizBatchSchema> {
	return {
		name: QUIZ_BATCH_TOOL,
		label: QUIZ_BATCH_TOOL,
		description: "Pose a 3–15 question interactive multiple-choice drill. Call this tool alone and wait for the graded batch result.",
		parameters: quizBatchSchema,
		executionMode: "sequential",
		execute: async (_id, input) => {
			if (blocked?.()) return invalidInputResult(QUIZ_BATCH_TOOL, ["Resolve the active Practice problem before posing an MCQ batch."]);
			if (!parseQuizBatch(input)) return invalidInputResult(QUIZ_BATCH_TOOL, ["Supply 3–15 distinct questions with four distinct options, a valid correctIndex, and an explanation."]);
			return questionResult();
		},
	};
}
