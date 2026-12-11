import { clearOpeningPrompt, OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "./opening-prompt";
import type { StudyMode } from "@/src/core";

export interface SessionCreation {
	title: string;
	kind?: "teach" | "practice";
	graphNodeId?: string;
	studyMode?: StudyMode;
	subjectId?: string;
	mistakeIds?: readonly string[];
	graphContext?: { propositions: readonly { id: string; name: string; statement: string }[] };
}

/** Per source-composer instance. Retain a successful creation if storage
 * fails, so an unchanged retry does not create another empty session.
 * Changed text/context/settings is a different start, not a stale title.
 */
export class SessionStarter {
	private created?: { identity: string; id: string; prompt: string };

	async start(body: SessionCreation, fetchLike: typeof fetch, settingsIdentity?: string): Promise<string> {
		const identity = JSON.stringify([body, settingsIdentity]);
		if (this.created?.identity !== identity) {
			if (this.created) clearOpeningPrompt(this.created.id);
			this.created = undefined;
			const res = await fetchLike("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!res.ok) throw new Error(OPENING_PROMPT_FAILURE);
			const result = await res.json() as { id?: unknown; openingPrompt?: unknown };
			if (typeof result.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(result.id)) throw new Error(OPENING_PROMPT_FAILURE);
			const prompt = body.graphNodeId ? result.openingPrompt : body.title;
			if (typeof prompt !== "string" || !prompt.trim()) throw new Error(OPENING_PROMPT_FAILURE);
			this.created = { identity, id: result.id, prompt };
		}
		if (!stashOpeningPrompt(this.created.id, this.created.prompt)) throw new Error(OPENING_PROMPT_FAILURE);
		return `/chat/${this.created.id}`;
	}
}
