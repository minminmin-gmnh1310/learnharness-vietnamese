import { newGraphContextMessage, resolveStudyMode, titleFromPrompt, type StudyMode } from "../core/index.ts";
import { graphView } from "./graph.ts";
import { stores } from "./stores.ts";

export function createGraphSession(nodeId: string, kind: "teach" | "practice", mode?: StudyMode) {
	const graph = graphView();
	const node = graph.propositions.find(({ id }) => id === nodeId);
	if (!node) return null;
	const owner = graph.clusters.find(({ id, members }) => id.startsWith("subject:") && members.includes(nodeId));
	const subjectId = owner?.id.slice("subject:".length) ?? null;
	const title = titleFromPrompt(`${kind === "practice" ? "Luyện tập" : "Học sâu"}: ${node.name}`);
	const adjacent = new Set<string>();
	for (const edge of graph.logicalEdges) if (edge.to === nodeId) adjacent.add(edge.from);
	for (const edge of graph.logicalEdges) if (edge.from === nodeId) adjacent.add(edge.to);
	adjacent.delete(nodeId);
	const nodes = new Map(graph.propositions.map((entry) => [entry.id, entry]));
	const neighbors = [...adjacent].slice(0, 8).flatMap((id) => nodes.get(id)?.name ?? []);
	const openingPrompt = kind === "practice"
		? `Bạn hãy cho mình luyện tập đúng mệnh đề “${node.name}”. Bắt đầu bằng một bài tập mới.`
		: [
			`Mình muốn học sâu phần “${node.name}”.`,
			`Mệnh đề: ${node.statement}`,
			neighbors.length ? `Các mệnh đề liên quan: ${neighbors.join("; ")}.` : "",
			"Giúp mình hiểu trực giác, cơ chế hoặc cách suy ra mệnh đề, các trường hợp biên và hướng mở rộng phù hợp. Dựa vào những gì mình đã nắm trong môn để đi thẳng vào phần cần đào sâu.",
		].filter(Boolean).join("\n\n");
	const chat = stores.chatStore.createChat(title, kind === "practice" ? kind : undefined, {
		studyMode: mode ?? resolveStudyMode(stores.settingsStore.readSettings()?.general),
	}, subjectId, undefined, {
		titleSource: "graph",
		messages: [newGraphContextMessage([{ id: node.id, name: node.name, statement: node.statement }], [])],
	});
	return { id: chat.id, title: chat.title, subjectId, openingPrompt };
}
