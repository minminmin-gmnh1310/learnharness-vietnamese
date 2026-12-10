import type { Subject } from "../core/contracts/subject.ts";
import { getGraph } from "../core/graph.ts";
import { collectSessionNotebookNotes } from "../core/notebook-notes.ts";
import { scopeSubjectGraph } from "../core/subject-graph.ts";
import type { ChatStore, GraphStore, MistakeStore } from "../core/ports.ts";
import { subjectSourceIndex } from "./subject-graph-sources.ts";

interface SubjectMemoryStores {
	chatStore: Pick<ChatStore, "listChats" | "getChat">;
	graphStore: Pick<GraphStore, "readSources" | "readNodes" | "readChains">;
	mistakeStore: Pick<MistakeStore, "list">;
}

function excerpt(value: string, max: number): string {
	const single = value.replace(/\s+/g, " ").trim();
	if (single.length <= max) return single;
	const prefix = single.slice(0, max - 1);
	const boundary = prefix.lastIndexOf(" ");
	return `${boundary >= max / 2 ? prefix.slice(0, boundary) : prefix}…`;
}

function section(label: string, entries: readonly string[], limit: number): string {
	const lines = [label];
	let size = label.length;
	for (const entry of entries) {
		const line = `- ${entry}`;
		if (size + line.length + 1 > limit) continue;
		lines.push(line);
		size += line.length + 1;
	}
	return lines.length > 1 ? lines.join("\n") : "";
}

/** The three sections share about 400 tokens of data by the app's chars/4
 * estimate, leaving room for the fixed memory instructions. */
export function buildSubjectMemory(deps: SubjectMemoryStores, chatId: string, subject: Subject | null): string {
	if (!subject) return "";
	try {
		const active = deps.chatStore.listChats().filter((chat) => chat.subjectId === subject.id);
		const activeIds = new Set(active.map(({ id }) => id));
		const others = active.filter(({ id }) => id !== chatId);
		const sources = new Set(others.map(({ id }) => id));
		for (const [id, owners] of subjectSourceIndex([subject], deps.graphStore.readSources()).byId) {
			if (owners.has(subject.id)) sources.add(id);
		}
		const graph = scopeSubjectGraph(getGraph(deps.graphStore), sources);
		const concepts = [...graph.nodes].reverse().map(({ name, statement, provenance }) =>
			JSON.stringify([excerpt(name, 52), excerpt(statement, 104),
				provenance.some(({ chatId: from }) => activeIds.has(from) && from !== chatId) ? "phiên học" : "tài liệu hoặc chuỗi liên quan"]));
		const sessions = others.slice(0, 4).map(({ id, title }) => {
			const record = deps.chatStore.getChat(id);
			const [note] = record ? collectSessionNotebookNotes(record.messages).slice(-1) : [];
			return JSON.stringify([excerpt(title, 54), ...(note ? [excerpt(note.title, 41), excerpt(note.markdown, 60)] : [])]);
		});
		const mistakes = deps.mistakeStore.list()
			.filter(({ sessionId, status }) => status === "open" && activeIds.has(sessionId))
			.sort((a, b) => b.repeatCount - a.repeatCount || b.updatedAt.localeCompare(a.updatedAt))
			.map(({ topic, coreGap }) => JSON.stringify([excerpt(topic, 56), excerpt(coreGap, 126)]));
		return [
			section("Lỗi còn mở (chủ đề, điểm hổng)", mistakes, 430),
			section("Phiên gần đây (tên phiên, ghi chú gần nhất)", sessions, 620),
			section("Kiến thức trong Graph (khái niệm, mệnh đề, nguồn)", concepts, 555),
		].filter(Boolean).join("\n\n");
	} catch (error) {
		console.error(`[chat ${chatId}] could not load Subject memory:`, error);
		return "";
	}
}
