import { notebookHeadingText, type NotebookNote } from "./notebook-notes.ts";
import { resolveAgentRoute } from "./agent-routing.ts";
import type { AgentModelRef, StudyMode, UserSettings } from "./settings.ts";

export function subjectNotebookDefaultRoute(settings: Pick<UserSettings, "studyModels"> | null | undefined, studyMode: StudyMode) {
	return resolveAgentRoute({ settings, studyMode, role: "background" }) ??
		resolveAgentRoute({ settings, studyMode, role: "teaching" });
}

export interface SubjectNotebookEntry extends NotebookNote {
	id: string;
	sessionId: string;
	sessionTitle: string;
	sessionCreatedAt: string;
	timestamp: number;
	sessionOrder: number;
}

export interface CompiledSubjectNotebook {
	compiledMarkdown: string;
	compiledAt: string;
	sourceFingerprint: string;
	sourceEntryCount: number;
	modelLabel?: string;
}

export interface SubjectNotebookSnapshot {
	rawEntries: SubjectNotebookEntry[];
	sourceFingerprint: string;
	savedCompiled: CompiledSubjectNotebook | null;
	compilerModel?: AgentModelRef;
}

export function subjectRawNotebookMarkdown(subjectName: string, entries: readonly SubjectNotebookEntry[]): string {
	const headings = [`# Vở ghi gốc: ${notebookHeadingText(subjectName)}`];
	entries.forEach((entry, index) => headings.push(
		`## ${index + 1}. ${notebookHeadingText(entry.title)}\n\n*Nguồn: ${notebookHeadingText(entry.sessionTitle)}*\n\n${entry.markdown}`,
	));
	return headings.join("\n\n") + "\n";
}
