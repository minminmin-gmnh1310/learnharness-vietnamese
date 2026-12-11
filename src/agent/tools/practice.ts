/**
 * THE PRACTICE TOOLS (practice sessions, owner design 2026-10-04): the
 * practice agent's interaction tools — `problem` (pose: terminates the turn;
 * the commitment rides the call's arguments, hidden from the learner UI)
 * and `conclude` (end the problem: normal result, allowing closing prose).
 * The registry also carries side tools. The gating law (owner
 * ruling): an agent cannot pose while a problem is active and cannot
 * conclude with nothing active — activeProblemOf is the single fold both
 * gates read.
 *
 * Mechanics-only descriptions (the doctrine ruling, 2026-10-04): the tool
 * descriptions carry WHAT to pass and WHAT happens — the theory, the
 * commit-before-pose law, the hint ladder all live in the system prompt
 * (prompts/practice/10-doctrine.md).
 */

import { Type, type Static } from "typebox";
import { practicePedagogySchema, practiceProblemInputSchema } from "../../core/practice-problems.ts";
import {
	interleavesPractice, nextPracticeFormat, nextPracticeStage, practicePedagogyState, readPracticePedagogy,
	recordPracticeConclusion, recordPracticePose, TRANSFER_LIMIT, type PracticePedagogyState,
} from "../../core/practice-pedagogy.ts";
import type { ChatSettings } from "../../core/contracts/chat.ts";
import type { StudyMode } from "../../core/settings.ts";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { resolveTargetId } from "../../core/chains.ts";
import { readTool } from "./read.ts";
import { lsTool } from "./ls.ts";
import { findTool } from "./find.ts";
import { grepTool } from "./grep.ts";
import { jobTools, type JobToolContext } from "./jobs.ts";
import { proberGraphTools, type GraphToolContext } from "./graph.ts";
import { createShowImageTool } from "./show-image.ts";
import type { ChatStore } from "../../core/ports.ts";
import { activeProblemOf } from "../../core/native-messages.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { concludeResult, invalidInputResult, problemResult } from "../tool-execute.ts";
import { healEncodedArguments, healToolRecord } from "./heal.ts";
import { quizBatchTool } from "./quiz-batch.ts";


/** The record-reading context the gates need (the plan-tools idiom). */
export interface PracticeToolContext {
	chatId: string;
	chatStore: { getChat(id: string): {
		messages: LhMessage[]; kind?: string; settings?: ChatSettings; mistakeIds?: readonly string[];
	} | null } & Partial<Pick<ChatStore, "saveImageSnapshot">>;
	/** The WHOLE-graph node list, read fresh per pose (owner round 9 — the
	 *  mastery-trace contract): targets validate against every proposition,
	 *  not just the session's picks, so pickless sessions and future
	 *  graph-tools poses stay valid. Absent (tests) = no validation. */
	graphNodes?: () => ReadonlyArray<Pick<import("../../core/contracts/graph.ts").GraphNode, "id" | "name">>;
	/** THE RARELY-NEEDED SET (owner round 10, 2026-10-05): the map readers
	 *  behind the SAME settings gate as the prober's (graphToolsEnabled at
	 *  the composition root); the research + pdf jobs (both keyless).
	 *  Each absent context (tests) = absent from the registry. */
	graph?: GraphToolContext;
	jobs?: JobToolContext;
}

/** TURN-SCOPED GATE STATE (the BKT incident, 2026-10-05): the gates used
 *  to read the STORED record — but the record freezes at the turn's
 *  write-ahead (persistTurn lands only at turn END), so a mid-turn
 *  conclude → pose pair could never see each other: every conclude
 *  succeeded against the stale record and every following pose died on
 *  "a problem is already active" until the model gave up ("the problem
 *  slot is stuck"). The gate seeds ONCE from the record at construction
 *  (one practiceTools per turn — chat-handler builds the agent per
 *  request, so there is no cross-turn leakage), and the executes flip
 *  this closure — the intra-turn truth the record cannot hold yet. */
export interface PracticeGate {
	problemActive: boolean;
	pedagogy?: PracticePedagogyState;
}

/** Seed the turn's gate from the record (result-aware activeProblemOf —
 *  only a cleanly-posed problem counts). */
export function createPracticeGate(ctx: PracticeToolContext, pedagogy?: PracticePedagogyState, studyMode?: StudyMode): PracticeGate {
	const record = ctx.chatStore.getChat(ctx.chatId);
	const settings = { ...record?.settings, studyMode: studyMode ?? record?.settings?.studyMode };
	return {
		problemActive: record ? activeProblemOf(record.messages) !== null : false,
		pedagogy: pedagogy ?? practicePedagogyState(record?.messages ?? [], settings, record?.mistakeIds?.length),
	};
}

// ─── problem: the pose ───────────────────────────────────────────────────────

export const problemInputObject = Type.Object({ ...practiceProblemInputSchema.properties, ...practicePedagogySchema.properties });

export type ProblemInput = Static<typeof problemInputObject>;

function pedagogyProblemError(state: PracticePedagogyState | undefined, input: ProblemInput): string | undefined {
	if (!state) return;
	const metadata = readPracticePedagogy(input);
	const { patternTag, transferLevel, questionFormat } = metadata;
	const limit = TRANSFER_LIMIT[state.mode];
	if (transferLevel !== undefined && transferLevel > limit) return `The current study mode permits transferLevel 1–${limit}.`;
	if (state.mode === "fast" && metadata.scaffoldLevel === 70) return "Fast practice uses scaffoldLevel 100, 30 or 0.";
	const previousOnPattern = patternTag ? state.progress.get(patternTag) : undefined;
	if (transferLevel !== undefined && transferLevel > 3 && previousOnPattern?.transferLevel === undefined) {
		return "Establish the pattern with a Level 1–3 checkpoint before posing an advanced transfer problem.";
	}
	if (previousOnPattern && transferLevel !== undefined && previousOnPattern.transferLevel !== undefined) {
		const next = nextPracticeStage(previousOnPattern, state.mode).transferLevel;
		if (transferLevel > next) return `Earn the intermediate checkpoints for this pattern before proposing a level above ${next}.`;
	}
	if (!interleavesPractice(state, metadata)) return;
	const previous = state.lastConcluded;
	if ((previous?.patternTag || previous?.questionFormat || metadata.availablePatterns?.length) && (!patternTag || !questionFormat)) {
		return "Supply both patternTag and questionFormat for the interleaved problem.";
	}
	if (patternTag && patternTag === previous?.patternTag) return "Choose a different pattern from the previous problem.";
	const nextFormat = nextPracticeFormat(previous?.questionFormat);
	if (nextFormat && questionFormat !== undefined && questionFormat !== nextFormat) return `Use the next questionFormat in rotation: ${nextFormat}.`;
	if (patternTag) {
		const flat = input.statement.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d")
			.replace(/[^a-z0-9]+/g, " ");
		const family = patternTag.split("_")[0]!;
		const name = patternTag.replaceAll("_", " ");
		const directCue = new RegExp(`\\b(?:use|using|apply|ap dung|su dung|dung) (?:the )?(?:(?:dinh ly|cong thuc|phuong phap) )?${family}\\b`);
		if (` ${flat.trim()} `.includes(` ${name} `) || directCue.test(flat)) {
			return "Keep the statement blind. Reveal the named method only after conclude.";
		}
	}
}

export function problemTool(
	gate: PracticeGate,
	graphNodes?: PracticeToolContext["graphNodes"],
): AgentTool<typeof problemInputObject> {
	return {
		name: "problem",
		label: "problem",
		description:
			"Pose one practice problem. Ends the turn — the learner works in the thinking field; their thinking " +
			"traces and answer commits arrive back as labeled messages. The modelSolution rides this call's " +
			"arguments and stays hidden from the learner until you conclude (conclude shows it verbatim — the " +
			"reveal needs no new field). Only one problem may be active — conclude it before posing the next.",
		parameters: problemInputObject,
		executionMode: "sequential",
		prepareArguments: (args: unknown) => {
			const healed = healEncodedArguments(args, problemInputObject);
			// TARGET NORMALIZATION (owner round 9): names silently become ids —
			// the RECORD carries canonical ids (the mastery trace groups on
			// them); unresolvable strings pass through for execute to reject.
			// UNTAGGED PROBLEMS (owner round 12): an explicit empty list is
			// the model saying "no targets" — healed AWAY, so the record's
			// canonical form is tagged-or-absent, never [].
			if (!graphNodes) {
				const bare = (healed as { target?: unknown }).target;
				return Array.isArray(bare) && bare.length === 0
					? ({ ...(healed as Record<string, unknown>), target: undefined } as never)
					: (healed as never);
			}
			const target = (healed as { target?: unknown }).target;
			if (!Array.isArray(target) || target.length === 0) {
				return { ...(healed as Record<string, unknown>), target: undefined } as never;
			}
			const list = graphNodes();
			const normalized = target.map((t) =>
				typeof t === "string" ? (resolveTargetId(t, list) ?? t) : t,
			);
			if (normalized.every((t, i) => t === target[i])) return healed as never;
			return { ...(healed as Record<string, unknown>), target: normalized } as never;
		},
		execute: async (_toolCallId, input) => {
			if (gate.problemActive) return admitPracticeProblem(gate, input, graphNodes)!;
			const error = pedagogyProblemError(gate.pedagogy, input);
			if (error) return invalidInputResult("problem", [error]);
			const refused = admitPracticeProblem(gate, input, graphNodes);
			if (refused) return refused;
			if (gate.pedagogy) recordPracticePose(gate.pedagogy, input);
			return problemResult();
		},
	};
}

/** One synchronous admission for native AND plugin poses; no await can split the gate. */
export function admitPracticeProblem(gate: PracticeGate, input: { target?: string[] }, graphNodes?: PracticeToolContext["graphNodes"], toolName = "problem") {
	if (gate.problemActive) return invalidInputResult(toolName, ["a problem is already active — call conclude on it before posing the next one"]);
	if (graphNodes && input.target?.length) {
		const list = graphNodes();
		const unknown = input.target.filter(target => resolveTargetId(target, list) === null);
		if (unknown.length) return invalidInputResult(toolName, [`target ${JSON.stringify(unknown)} is not a known proposition — targets must be proposition ids from the session context; if the material is not in the map, omit target entirely`]);
	}
	gate.problemActive = true;
	return undefined;
}

// ─── conclude: the end of a problem ──────────────────────────────────────────

export const concludeInputObject = Type.Object({
	outcome: Type.Union(
		[
			Type.Literal("solved"),
			Type.Literal("solvedWithHints"),
			Type.Literal("movedOn"),
			Type.Literal("surrendered"),
			Type.Literal("dismissed"),
		],
		{ description: "REQUIRED — the outcome: solved, solvedWithHints, movedOn, or surrendered — bare words, no quotes (dismissed is synthesized, never yours)." },
	),
	verdict: Type.String({
		description: "REQUIRED — the plain-language verdict: what was credited, where it broke. On a wrong answer: localize the break, do NOT give the correction.",
	}),
	rung: Type.Union(
		[Type.Literal("R0"), Type.Literal("R1"), Type.Literal("R2"), Type.Literal("R3"), Type.Literal("R4"), Type.Literal("R5"), Type.Null()],
		{ description: "REQUIRED — the hint-ladder rung the problem needed: R0 through R5, or null = no hint was given (bare, no quotes)." },
	),
	missClass: Type.Union(
		[
			Type.Literal("cue"),
			Type.Literal("discrimination"),
			Type.Literal("execution"),
			Type.Literal("careless"),
			Type.Literal("structural"),
			Type.Null(),
		],
		{ description: "REQUIRED — the miss classification: cue, discrimination, execution, careless, or structural — or null = no miss (bare, no quotes)." },
	),
	retest: Type.Boolean({ description: "REQUIRED — true marks the problem for a fresh-surface retest before the session ends." }),
});

export type ConcludeInput = Static<typeof concludeInputObject>;

export function concludeTool(gate: PracticeGate): AgentTool<typeof concludeInputObject> {
	return {
		name: "conclude",
		label: "conclude",
		description:
			"Conclude the active problem: records the outcome + verdict, reveals the committed solution, and frees " +
			"the learner's composer. After the result, say your closing words about the learner's work if useful, then " +
			"END YOUR TURN — no further tool calls. The next problem is NEVER posed here: it waits for the learner's " +
			"explicit go-ahead (a *Next problem* message, or their own words asking for the next one). Between problems, " +
			"answer their questions about the concluded one. Nothing may conclude unless a problem is active.",
		parameters: concludeInputObject,
		prepareArguments: (args: unknown) => healEncodedArguments(args, concludeInputObject) as never,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			if (!gate.problemActive) {
				return invalidInputResult("conclude", ["no active problem to conclude — pose one first"]);
			}
			if (gate.pedagogy?.active?.scaffoldLevel === 0 && input.outcome === "solved" && input.rung != null) {
				return invalidInputResult("conclude", ["This 0% checkpoint was assisted. Record solvedWithHints and retest before crediting an unaided solve."]);
			}
			gate.problemActive = false;
			if (gate.pedagogy) recordPracticeConclusion(gate.pedagogy, input);
			return concludeResult();
		},
	};
}

/** The practice toolset (the practice agent's whole registry). */
export function practiceTools(ctx: PracticeToolContext, gate: PracticeGate = createPracticeGate(ctx)): Record<string, AgentTool<any>> {
	// ONE gate per turn, shared by native/plugin poses and conclude.
	// THE RARELY-NEEDED SET (owner round 10): read/ls/find/grep over the
	// learner's files (always — the same read-only set the teacher and
	// prober carry), show_image when the snapshot port is present, the
	// research + pdf jobs (available without search keys; demo/visual stay
	// teach-only), and the prober's map readers when the settings gate opened. None are
	// toggle-filtered: problem/conclude are the session; these are
	// exceptions the doctrine says to reach for rarely.
	const jobs = ctx.jobs ? jobTools(ctx.jobs) : null;
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the standard argument heal over the WHOLE registry. problem/conclude
	// keep their own (target-normalizing) prepareArguments as the composed
	// inner pass; the double heal is idempotent by construction.
	return healToolRecord({
		problem: problemTool(gate, ctx.graphNodes),
		conclude: concludeTool(gate),
		quiz_batch: quizBatchTool(() => gate.problemActive),
		read: readTool,
		ls: lsTool,
		find: findTool,
		grep: grepTool,
		...(jobs?.research ? { research: jobs.research } : {}),
		...(jobs ? { pdf: jobs.pdf! } : {}),
		...(ctx.graph ? proberGraphTools(ctx.graph) : {}),
		...(ctx.chatStore?.saveImageSnapshot
			? { show_image: createShowImageTool({ chatId: ctx.chatId, chatStore: { saveImageSnapshot: ctx.chatStore.saveImageSnapshot.bind(ctx.chatStore) }, canAnnotate: false }) }
			: {}),
	});
}
