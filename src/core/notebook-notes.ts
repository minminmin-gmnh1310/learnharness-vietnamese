import { readContentSpans } from "./content-reader.ts";
import { genzshopVisibleContent } from "./genzshop-output.ts";
import { failedOutputCallIds, userFacingTextOf, type LhMessage } from "./native-messages.ts";

export interface NotebookNote {
	title: string;
	markdown: string;
}

export interface NotebookExtraction {
	bodyMarkdown: string;
	notes: NotebookNote[];
}

/** Only complete, flush-left blocks in Markdown prose are extracted. Keep the
 * original source outside them and leave incomplete streamed blocks visible. */
export function extractNotebookNotes(content: string): NotebookExtraction {
	if (!content.includes(":::notebook")) return { bodyMarkdown: content, notes: [] };

	const spans = readContentSpans(content);
	let spanIndex = 0;
	let spanEnd = spans[0]?.raw.length ?? 0;
	let opening: { start: number; bodyStart: number; title: string } | undefined;
	let cursor = 0;
	let bodyMarkdown = "";
	const notes: NotebookNote[] = [];

	for (const match of content.matchAll(/^:::(?:notebook[ \t]+([^ \t\r\n][^\r\n]*))?[ \t]*(?:\r\n?|\n|$)/gm)) {
		const start = match.index;
		while (spanIndex < spans.length && start >= spanEnd) spanEnd += spans[++spanIndex]?.raw.length ?? 0;
		if (spans[spanIndex]?.kind !== "prose") continue;

		const end = start + match[0].length;
		if (match[1]) {
			opening = { start, bodyStart: end, title: match[1].trim() };
		} else if (opening) {
			const markdown = content.slice(opening.bodyStart, start)
				.replace(/^(?:[ \t]*(?:\r\n?|\n))+|(?:(?:\r\n?|\n)[ \t]*)+$/g, "");
			if (markdown.trim()) {
				notes.push({ title: opening.title, markdown });
				bodyMarkdown += content.slice(cursor, opening.start);
				cursor = end;
			}
			opening = undefined;
		}
	}

	return { bodyMarkdown: bodyMarkdown + content.slice(cursor), notes };
}

export function collectSessionNotebookNotes(
	messages: readonly LhMessage[],
	read = extractNotebookNotes,
): NotebookNote[] {
	return [...sessionNotebookOccurrences(messages, read)].map(({ note }) => note);
}

export interface SessionNotebookOccurrence {
	note: NotebookNote;
	messageId: string;
	timestamp: number;
	index: number;
}

export function* sessionNotebookOccurrences(
	messages: readonly LhMessage[],
	read = extractNotebookNotes,
): Generator<SessionNotebookOccurrence> {
	const failedOutputs = failedOutputCallIds(messages);
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		let index = 0;
		for (const text of userFacingTextOf(genzshopVisibleContent(message), failedOutputs)) {
			for (const note of read(text).notes) yield { note, messageId: message.id, timestamp: message.timestamp, index: index++ };
		}
	}
}

export function notebookHeadingText(value: string): string {
	return value.trim().replace(/\s+/g, " ").replace(/[\\`*_#[\]<>&]/g, "\\$&");
}

export function formatNotebookNoteMarkdown(note: NotebookNote): string {
	return `# ${notebookHeadingText(note.title)}\n\n${note.markdown}\n`;
}

export function compileSessionNotebookMarkdown({ sessionTitle, subjectName, notes, newestFirst = false }: {
	sessionTitle: string;
	subjectName?: string | null;
	notes: readonly NotebookNote[];
	newestFirst?: boolean;
}): string {
	const sections = [`# Vở ghi: ${notebookHeadingText(sessionTitle) || "Phiên học"}`];
	if (subjectName?.trim()) sections.push(`**Môn học:** ${notebookHeadingText(subjectName)}`);
	const entries = notes.map((note, index) => `## ${index + 1}. ${notebookHeadingText(note.title)}\n\n${note.markdown}`);
	sections.push(...(newestFirst ? entries.reverse() : entries));
	return `${sections.join("\n\n")}\n`;
}
