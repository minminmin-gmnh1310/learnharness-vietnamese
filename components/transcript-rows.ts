import { extractNotebookNotes, type LhViewMessage, type NotebookExtraction } from "@/src/core";

/** Reused by the windowed rows and full-session notebook, including when the
 * live projection rebuilds its message objects. Bound the retained source. */
export function createNotebookReader(): (text: string) => NotebookExtraction {
	const cache = new Map<string, NotebookExtraction>();
	return (text) => {
		if (!text.includes(":::notebook")) return { bodyMarkdown: text, notes: [] };
		const cached = cache.get(text);
		if (cached) return cached;
		const result = extractNotebookNotes(text);
		cache.set(text, result);
		if (cache.size > 256) cache.delete(cache.keys().next().value!);
		return result;
	};
}

export function isSubagentSteer(message: LhViewMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

/** Keep the latest learner turn and any live tail fully laid out. Background
 * deliveries and aborts carry teacher-facing text, not a new learner turn. */
export function newestLearnerTurnFrom(messages: readonly LhViewMessage[]): number {
	return messages.findLastIndex((message) => message.role === "user" && !isSubagentSteer(message)
		&& message.parts.some((part) => part.type === "text" || part.type === "image"));
}

/** The projection rebuilds row and part objects while streaming. Compare their
 * data by value so unchanged rows retain their rendered Markdown and tools. */
export function sameTranscriptRow(previous: unknown, next: unknown): boolean {
	function equal(a: unknown, b: unknown, seen: WeakMap<object, object>): boolean {
		if (Object.is(a, b)) return true;
		if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
		const prototype = Object.getPrototypeOf(a);
		if (prototype !== Object.getPrototypeOf(b) || (prototype !== Object.prototype && prototype !== null && !Array.isArray(a))) return false;
		if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
		const matched = seen.get(a);
		if (matched !== undefined) return matched === b;
		seen.set(a, b);
		const left = Reflect.ownKeys(a);
		if (left.length !== Reflect.ownKeys(b).length) return false;
		return left.every((key) => {
			const av = Object.getOwnPropertyDescriptor(a, key);
			const bv = Object.getOwnPropertyDescriptor(b, key);
			return av && bv && "value" in av && "value" in bv && equal(av.value, bv.value, seen);
		});
	}
	return equal(previous, next, new WeakMap());
}
