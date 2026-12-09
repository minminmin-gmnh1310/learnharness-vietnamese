import type { ChatSettings } from "./contracts/chat.ts";
import type { LhMessage } from "./native-messages.ts";
import { PRACTICE_QUESTION_FORMATS, PRACTICE_SCAFFOLD_LEVELS, PRACTICE_TRANSFER_LEVELS, type PracticePedagogy } from "./practice-problems.ts";
import { resolveStudyMode } from "./settings-resolution.ts";
import type { StudyMode } from "./settings.ts";

export const TRANSFER_LIMIT = { fast: 3, balanced: 4, deep: 6 } as const;
const HISTORY_LIMIT = 8;

type PracticeAssessment = { outcome?: unknown; rung?: unknown };
type Level = typeof PRACTICE_TRANSFER_LEVELS[number];
type Scaffold = typeof PRACTICE_SCAFFOLD_LEVELS[number];

export interface PracticeProgress {
	patternTag?: string;
	questionFormat?: PracticePedagogy["questionFormat"];
	scaffoldLevel?: Scaffold;
	transferLevel?: Level;
	unaided: boolean;
	outcome: string;
}

export interface PracticePedagogyState {
	mode: StudyMode;
	interleave: boolean;
	singlePattern: boolean;
	multipleTargets: boolean;
	active?: PracticePedagogy;
	lastConcluded?: PracticeProgress;
	recent: PracticeProgress[];
	knownPatterns: Set<string>;
	progress: Map<string, PracticeProgress>;
}

export function readPracticePedagogy(input: unknown): PracticePedagogy {
	if (!input || typeof input !== "object") return {};
	const { patternTag, questionFormat, scaffoldLevel, transferLevel, availablePatterns } = input as PracticePedagogy;
	return {
		patternTag: typeof patternTag === "string" && /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(patternTag) ? patternTag : undefined,
		questionFormat: PRACTICE_QUESTION_FORMATS.includes(questionFormat!) ? questionFormat : undefined,
		scaffoldLevel: PRACTICE_SCAFFOLD_LEVELS.includes(scaffoldLevel!) ? scaffoldLevel : undefined,
		transferLevel: PRACTICE_TRANSFER_LEVELS.includes(transferLevel!) ? transferLevel : undefined,
		availablePatterns: Array.isArray(availablePatterns) ? availablePatterns.filter((tag) => typeof tag === "string" && /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(tag)).slice(0, 16) : undefined,
	};
}

/** Only a learner-authored focus/mix directive changes scope. Ordinary answers leave it alone. */
function requestedScope(text: string): boolean | undefined {
	const normalized = text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
	if (/\b(?:khong xen ke|(?:do not|don't) (?:mix|interleave))\b/.test(normalized)) return true;
	if (/\b(?:resume (?:mixing|interleaving)|(?:mix|interleave) (?:the |different )?(?:topics|patterns|methods)|xen ke (?:cac |nhieu )?(?:dang|chu de)|tron (?:cac |nhieu )?(?:dang|chu de))\b/.test(normalized)) return false;
	if (/\b(?:(?:only|just) (?:want to )?(?:practice|drill|focus on)|(?:practice|drill) [^.!?\n]{0,80}\bonly\b|focus only on|chi (?:muon )?(?:luyen|on|tap trung|lam)\s|(?:luyen|on|tap trung) (?:rieng|duy nhat|mot dang))/.test(normalized)) return true;
	return undefined;
}

export function recordPracticeConclusion(state: PracticePedagogyState, assessment: PracticeAssessment): void {
	const active = state.active;
	state.active = undefined;
	if (typeof assessment.outcome !== "string") return;
	if (!active) {
		if (assessment.outcome !== "dismissed") state.lastConcluded = undefined;
		return;
	}
	const { patternTag, questionFormat, scaffoldLevel, transferLevel } = active;
	const entry = { patternTag, questionFormat, scaffoldLevel, transferLevel, outcome: assessment.outcome,
		unaided: assessment.outcome === "solved" && assessment.rung == null };
	state.lastConcluded = entry;
	state.recent.push(entry);
	if (state.recent.length > HISTORY_LIMIT) state.recent.shift();
	if (patternTag && assessment.outcome !== "dismissed") {
		state.progress.delete(patternTag);
		state.progress.set(patternTag, entry);
	}
}

export function recordPracticePose(state: PracticePedagogyState, input: unknown): void {
	const data = readPracticePedagogy(input);
	state.active = data;
	if (data.patternTag) state.knownPatterns.add(data.patternTag);
	for (const tag of data.availablePatterns ?? []) state.knownPatterns.add(tag);
}

/** Replays the native tool acknowledgements. Dangling/rejected calls are not evidence. */
export function practicePedagogyState(
	messages: readonly LhMessage[], settings?: Pick<ChatSettings, "studyMode" | "interleave">,
	mistakeCount = 0, pendingText?: string,
): PracticePedagogyState {
	const state: PracticePedagogyState = {
		mode: resolveStudyMode(settings), interleave: settings?.interleave !== false,
		singlePattern: mistakeCount === 1, multipleTargets: mistakeCount > 1,
		recent: [], knownPatterns: new Set(), progress: new Map(),
	};
	const calls = new Map<string, { name: string; arguments: Record<string, unknown> }>();
	const pickedTargets = new Set<string>();
	let focusing = false;
	for (const message of messages) {
		if (message.role === "user") {
			const text = typeof message.content === "string" ? message.content
				: message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
			focusing = requestedScope(text) ?? focusing;
		} else if (message.role === "custom" && message.customType === "graph-context") {
			const picks = (message.details as { propositions?: { id?: string }[] } | undefined)?.propositions;
			if (Array.isArray(picks)) for (const pick of picks) if (pick?.id) pickedTargets.add(pick.id);
		} else if (message.role === "custom" && message.customType === "problem-dismissed") {
			recordPracticeConclusion(state, { outcome: "dismissed" });
		} else if (message.role === "custom" && message.customType === "practice-thinking") {
			const text = (message.details as { text?: unknown } | undefined)?.text;
			if (typeof text === "string") focusing = requestedScope(text) ?? focusing;
		} else if (message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted") {
			for (const block of message.content) {
				if (block.type === "toolCall" && (block.name === "problem" || block.name === "conclude")) calls.set(block.id, block);
			}
		} else if (message.role === "toolResult") {
			const call = calls.get(message.toolCallId);
			calls.delete(message.toolCallId);
			if (message.isError || !call || call.name !== message.toolName) continue;
			if (call.name === "problem") recordPracticePose(state, call.arguments);
			else recordPracticeConclusion(state, call.arguments);
		}
	}
	state.singlePattern ||= (pendingText ? requestedScope(pendingText) : undefined) ?? focusing;
	state.multipleTargets ||= pickedTargets.size >= 2;
	return state;
}

export function interleavesPractice(state: PracticePedagogyState, input?: PracticePedagogy): boolean {
	if (!state.interleave || state.singlePattern) return false;
	if (state.multipleTargets) return true;
	return new Set([...state.knownPatterns, ...(input?.availablePatterns ?? []), ...(input?.patternTag ? [input.patternTag] : [])]).size >= 2;
}

export function nextPracticeFormat(format: PracticePedagogy["questionFormat"]) {
	return format === undefined ? undefined
		: PRACTICE_QUESTION_FORMATS[(PRACTICE_QUESTION_FORMATS.indexOf(format) + 1) % PRACTICE_QUESTION_FORMATS.length];
}

export function nextPracticeStage(entry: PracticeProgress, mode: StudyMode) {
	const ceiling = TRANSFER_LIMIT[mode];
	const level = entry.transferLevel ?? 1;
	const fade: readonly Scaffold[] = mode === "fast" ? [100, 30, 0] : PRACTICE_SCAFFOLD_LEVELS;
	const scaffold = entry.scaffoldLevel ?? 100;
	const index = scaffold === 70 && mode === "fast" ? 0 : fade.indexOf(scaffold);
	const advanced = entry.unaided ? fade[Math.min(index + 1, fade.length - 1)] : scaffold === 0 ? 30 : scaffold;
	const nextLevel = Math.min(ceiling, level + (entry.unaided ? 1 : 0));
	return {
		transferLevel: nextLevel,
		scaffoldLevel: entry.unaided && nextLevel >= 5 ? 0 : advanced,
		mastery: entry.unaided && scaffold === 0 && level === ceiling,
	};
}
