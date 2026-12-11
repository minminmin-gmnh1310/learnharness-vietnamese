import type { AgentTool } from "@earendil-works/pi-agent-core";
import { QUIZ_BATCH_TOOL, parseQuizBatch, quizBatchSchema } from "../../core/quiz-batch.ts";
import { masteryBatchProblems } from "../../core/mastery-check.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import { DEFAULT_STUDY_MODE, type StudyMode } from "../../core/settings.ts";
import { invalidInputResult, questionResult } from "../tool-execute.ts";

export function quizBatchTool(blocked?: () => boolean, teacher?: { getChat: () => ChatRecord | null | undefined; studyMode?: StudyMode }): AgentTool<typeof quizBatchSchema> {
	let posedMastery = false;
	return {
		name: QUIZ_BATCH_TOOL,
		label: QUIZ_BATCH_TOOL,
		description: teacher
			? "Pose a 3–15 question interactive multiple-choice drill. For an end-of-plan check or remediation use mastery: check or retest and tag each question with its plan stepIds. Call alone and wait for the graded result."
			: "Pose a 3–15 question interactive multiple-choice drill. Call this tool alone and wait for the graded batch result.",
		parameters: quizBatchSchema,
		executionMode: "sequential",
		execute: async (_id, input) => {
			if (blocked?.()) return invalidInputResult(QUIZ_BATCH_TOOL, ["Resolve the active Practice problem before posing an MCQ batch."]);
			const batch = parseQuizBatch(input);
			if (!batch) return invalidInputResult(QUIZ_BATCH_TOOL, ["Supply 3–15 distinct questions with four distinct options, a valid correctIndex, and an explanation."]);
			if (batch.mastery && posedMastery) return invalidInputResult(QUIZ_BATCH_TOOL, ["Pose one mastery card per turn and wait for the learner."]);
			const problems = masteryBatchProblems(batch, teacher?.getChat(), teacher?.studyMode ?? DEFAULT_STUDY_MODE);
			if (problems.length) return invalidInputResult(QUIZ_BATCH_TOOL, problems);
			if (batch.mastery) posedMastery = true;
			return questionResult();
		},
	};
}
