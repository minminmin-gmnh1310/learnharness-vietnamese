import { notebookHeadingText, type NotebookNote } from "./notebook-notes.ts";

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
}

export function subjectRawNotebookMarkdown(subjectName: string, entries: readonly SubjectNotebookEntry[]): string {
	const headings = [`# Vở ghi gốc: ${notebookHeadingText(subjectName)}`];
	entries.forEach((entry, index) => headings.push(
		`## ${index + 1}. ${notebookHeadingText(entry.title)}\n\n*Nguồn: ${notebookHeadingText(entry.sessionTitle)}*\n\n${entry.markdown}`,
	));
	return headings.join("\n\n") + "\n";
}
