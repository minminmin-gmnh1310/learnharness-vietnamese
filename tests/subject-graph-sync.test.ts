import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import type { GraphChain, GraphNode, GraphSnapshot } from "../src/core/contracts/graph.ts";
import type { SubjectGraphSyncSummary } from "../src/core/contracts/subject.ts";
import { clusterHue } from "../components/cluster-geometry.ts";

const profile = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-subject-sync-"));
after(() => profile.remove());
process.env.LH_DATA_DIR = path.join(profile.path, "data");
process.env.LH_AUTH_FILE = path.join(profile.path, "auth.json");

const { createExtractionPipeline } = await import("../src/agent/subagents/extraction.ts");
const { stores, extraction, saveSubject, notesContentSha256 } = await import("../src/server/index.ts");
const { subjectGraphSourceIds } = await import("../src/server/subject-graph-sources.ts");
const { coverageSlots } = await import("../src/core/coverage.ts");
const { GET } = await import("../app/api/graph/route.ts");
const { POST } = await import("../app/api/subjects/[id]/sync-graph/route.ts");
const { LEDGER_FILES, POSITIONS_FILE } = await import("../config.ts");

const now = "2026-01-01T00:00:00.000Z";
const assistant = (id: string, text: string) => ({ ...fauxAssistantMessage(text), id });
const submit = (name: string, args: ToolCall["arguments"]) => fauxAssistantMessage(
	[fauxToolCall(name, args, { id: `${name}-call` })], { stopReason: "toolUse" },
);
function engine(responses: FauxResponseStep[]) {
	const core = createFauxCore({});
	core.setResponses(responses);
	return { model: core.getModel(), streamFn: core.streamSimple };
}
function createSubject(name: string, sources: string[] = []) {
	const result = saveSubject({ name, sources: sources.map((file) => ({ path: file })) });
	assert.ok(result.ok);
	return result.value;
}
const post = (id: string) => POST(new Request("http://fixture/sync-graph", { method: "POST" }), { params: Promise.resolve({ id }) });

it("syncs new messages and files once, reconciles scoped concepts and preserves chat and document anchors", async (t) => {
	const makeFile = (name: string, text: string) => {
		const file = path.join(profile.path, name);
		fs.writeFileSync(file, text);
		return file;
	};
	const unchanged = makeFile("limits.md", "Định nghĩa giới hạn của thương sai phân.");
	const changed = makeFile("examples.txt", "Ghi chú văn bản về tuyến tính hóa.");
	const missing = makeFile("missing.tex", "Tệp sẽ được xóa.");
	const subject = createSubject("Giải tích", [unchanged, changed, missing]);
	const other = createSubject("Vật lý");
	fs.unlinkSync(missing);
	const first = stores.chatStore.createChat("Definitions in English", undefined, undefined, subject.id);
	const second = stores.chatStore.createChat("Định nghĩa tiếng Việt", undefined, undefined, subject.id);
	const current = stores.chatStore.createChat("Ứng dụng mới", undefined, undefined, subject.id);
	const practice = stores.chatStore.createChat("Practice", "practice", undefined, subject.id);
	const outside = stores.chatStore.createChat("Subject outside scope", undefined, undefined, other.id);
	for (const [chat, msg] of [[first, assistant("old-en", "The derivative is the limit of the difference quotient.")],
		[second, assistant("old-vi", "Đạo hàm là giới hạn của thương sai phân.")]] as const) {
		stores.chatStore.saveMessages(chat.id, [msg]);
		const { fp, tokens } = coverageSlots([msg])[0]!;
		stores.graphStore.appendCoverage({ chatId: chat.id, fp, tokens, foldedAt: now });
	}
	stores.chatStore.saveMessages(current.id, [assistant("new-vi", "Đạo hàm là hệ số của số hạng bậc nhất.")]);
	stores.chatStore.saveMessages(practice.id, [assistant("ignored", "Not a teaching session.")]);
	const sourceId = "src_limits";
	const sourcePath = subject.sources[0]!.path.replaceAll("\\", "/");
	stores.graphStore.upsertSource({ id: sourceId, filePath: sourcePath, importedAt: now, completedContentSha256: notesContentSha256(fs.readFileSync(unchanged)) });
	const node = (id: string, name: string, statement: string, chatId: string, messageId = ""): GraphNode =>
		({ id, name, statement, aliases: [], provenance: [{ chatId, messageId }], createdAt: now });
	for (const n of [
		node("n_en", "Derivative", "The derivative is the limit of the difference quotient.", first.id, "old-en"),
		node("n_vi", "Đạo hàm", "Đạo hàm là giới hạn của thương sai phân.", second.id, "old-vi"),
		node("n_limit", "Thương sai phân", "Thương sai phân tiến đến một giới hạn hữu hạn tại điểm đang xét.", sourceId),
		node("n_outside", "Unrelated material", "Energy is conserved.", outside.id),
	]) stores.graphStore.appendNode(n);
	const chain: GraphChain = { id: "arg_source", premises: ["n_limit"], conclusion: "n_vi", createdAt: now, provenance: [{ chatId: sourceId, messageId: "" }] };
	stores.graphStore.appendChain(chain);
	const before: GraphSnapshot = await (await GET()).json();
	assert.deepEqual(before.propositions.find(({ id }) => id === "n_limit")?.subjectIds, [subject.id]);
	assert.deepEqual(before.chains.find(({ id }) => id === chain.id)?.subjectIds, [subject.id]);
	assert.deepEqual(before.propositions.find(({ id }) => id === "n_en")?.subjectIds, [subject.id]);
	assert.equal(before.fileSources[sourceId], sourcePath);

	let release!: () => void;
	let admitted!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const entered = new Promise<void>((resolve) => { admitted = resolve; });
	let extractionCalls = 0;
	let linkerCalls = 0;
	const extractor = engine([
		async (context) => {
			extractionCalls++;
			admitted();
			await gate;
			const prompt = JSON.stringify(context.messages);
			assert.match(prompt, /EXISTING SUBJECT KNOWLEDGE.*n_limit/);
			assert.match(prompt, /different wording/);
			assert.match(prompt, /natural Vietnamese/);
			assert.doesNotMatch(prompt, /n_outside/);
			return submit("submit_findings", { propositions: [{ id: "p1", name: "Hệ số bậc nhất", statement: "Đạo hàm cho hệ số bậc nhất.", aliases: [], messageId: "new-vi" }],
				chains: [{ premises: ["n_vi"], conclusion: "p1" }] });
		},
		(context) => {
			extractionCalls++;
			const prompt = JSON.stringify(context.messages);
			assert.match(prompt, /EXISTING SUBJECT KNOWLEDGE.*Hệ số bậc nhất/);
			assert.match(prompt, /Ghi chú văn bản/);
			return submit("submit_findings", { propositions: [{ id: "p1", name: "Tuyến tính hóa", statement: "Dùng số hạng bậc nhất để xấp xỉ cục bộ.", aliases: [] }], chains: [] });
		},
		(context) => {
			extractionCalls++;
			assert.match(JSON.stringify(context.messages), /Phần tài liệu bổ sung/);
			return submit("submit_findings", { propositions: [{ id: "p1", name: "Sai số", statement: "Sai số tuyến tính hóa tiến về không nhanh hơn độ dịch chuyển.", aliases: [] }], chains: [] });
		},
	]);
	const auditor = engine([
		(context) => {
			const prompt = JSON.stringify(context.messages);
			assert.match(prompt, /subjectCandidateIds/);
			assert.match(prompt, /Prefer an equivalent record from this Subject/);
			return submit("submit_review", { links: [] });
		},
		() => submit("submit_review", { links: [] }),
		(context) => {
			linkerCalls++;
			const user = context.messages.find((message) => message.role === "user");
			assert.ok(user && typeof user.content === "string");
			const review: { propositions: GraphNode[] } = JSON.parse(user.content);
			const newNote = review.propositions.find(({ name }) => name === "Tuyến tính hóa")!;
			const coefficient = review.propositions.find(({ name }) => name === "Hệ số bậc nhất")!;
			assert.ok(newNote && coefficient);
			assert.ok(!review.propositions.some(({ id }) => id === "n_outside"));
			return submit("submit_subject_links", { duplicates: [{ duplicateId: "n_en", canonicalId: "n_vi" }],
				chains: [{ premises: [coefficient.id], conclusion: newNote.id }] });
		},
		() => submit("submit_review", { links: [] }),
		() => { linkerCalls++; return submit("submit_subject_links", { duplicates: [], chains: [] }); },
	]);
	const pipeline = createExtractionPipeline({ ...stores, extractor, auditor, getSubjectSourceIds: subjectGraphSourceIds });
	for (const key of ["startExtraction", "importNotes", "reconcileSubject"] as const) t.mock.method(extraction, key, pipeline[key]);
	assert.equal((await post("missing")).status, 404);
	const waiting = post(subject.id);
	await entered;
	try { assert.equal((await post(subject.id)).status, 409); }
	finally { release(); }
	const response = await waiting;
	assert.equal(response.status, 200);
	const { summary }: { summary: SubjectGraphSyncSummary } = await response.json();
	assert.deepEqual(summary.issues, []);
	assert.equal(summary.extractedSessions, 1);
	assert.equal(summary.skippedSessions, 2);
	assert.equal(summary.importedSources, 1);
	assert.equal(summary.addedNodes, 2);
	assert.equal(summary.addedChains, 2);
	assert.equal(summary.mergedDuplicates, 1);
	assert.deepEqual(summary.skippedFiles.map(({ reason }) => reason), ["unchanged", "missing"]);
	const after: GraphSnapshot = await (await GET()).json();
	const merged = after.propositions.find(({ id }) => id === "n_en")!;
	assert.equal(merged.name, "Đạo hàm");
	assert.ok(merged.aliases.includes("Derivative"));
	assert.deepEqual(new Set(merged.provenance.map(({ messageId }) => messageId)), new Set(["old-en", "old-vi"]));
	assert.deepEqual(stores.graphStore.readNodes().filter(({ id }) => id === merged.id).map((row) => row.provenance[0]?.messageId), ["old-vi", "old-en"]);
	assert.equal(after.propositions.some(({ id }) => id === "n_vi"), false);
	assert.equal(after.chains.find(({ id }) => id === chain.id)?.conclusion, merged.id);
	const imported = after.propositions.find(({ name }) => name === "Tuyến tính hóa")!;
	assert.deepEqual(imported.subjectIds, [subject.id]);
	const bridge = after.chains.find(({ conclusion }) => conclusion === imported.id)!;
	assert.deepEqual(bridge.subjectIds, [subject.id]);
	assert.deepEqual(new Set(bridge.provenance.map(({ chatId }) => chatId)), new Set([current.id, imported.provenance[0]!.chatId]));
	const ledgers = [LEDGER_FILES.nodes, LEDGER_FILES.chains].map((file) => fs.readFileSync(file, "utf8"));
	const repeated = (await (await post(subject.id)).json()).summary as SubjectGraphSyncSummary;
	assert.equal(repeated.extractedSessions, 0);
	assert.equal(repeated.importedSources, 0);
	assert.equal(repeated.addedChains, 0);
	assert.deepEqual(repeated.issues, []);
	assert.equal(extractionCalls, 2);
	assert.equal(linkerCalls, 1);
	assert.deepEqual([LEDGER_FILES.nodes, LEDGER_FILES.chains].map((file) => fs.readFileSync(file, "utf8")), ledgers);

	fs.appendFileSync(changed, "\nPhần tài liệu bổ sung: tốc độ tiệm cận của sai số.");
	const modified = (await (await post(subject.id)).json()).summary as SubjectGraphSyncSummary;
	assert.deepEqual(modified.issues, []);
	assert.equal(modified.importedSources, 1);
	assert.equal(modified.addedNodes, 1);
	const sameSource = stores.graphStore.readSources().filter(({ id }) => id === imported.provenance[0]!.chatId);
	assert.equal(sameSource[0]?.completedContentSha256, notesContentSha256(fs.readFileSync(changed)));
	assert.equal(stores.graphStore.readSources().length, 2);
	assert.equal(extractionCalls, 3);
	assert.equal(linkerCalls, 2);
});

it("finds Subject provenance when an imported source is attached by ID and only asserted a chain", async () => {
	const subject = createSubject("Giải tích bổ sung");
	stores.subjectStore.save({ ...subject, sources: [{ id: "src_link_only", name: "Bài đọc", path: path.join(profile.path, "reading.md"), addedAt: now }] });
	stores.graphStore.upsertSource({ id: "src_link_only", filePath: "Folder/reading.md", importedAt: now });
	const chat = stores.chatStore.createChat("Unassigned premise source");
	for (const id of ["n_x", "n_y", "n_z"]) stores.graphStore.appendNode({ id, name: id, statement: `Claim ${id}`, aliases: [], createdAt: now,
		provenance: [{ chatId: chat.id, messageId: "" }] });
	stores.graphStore.appendChain({ id: "arg_only", premises: ["n_x"], conclusion: "n_y", createdAt: now, provenance: [{ chatId: "src_link_only", messageId: "" }] });
	stores.graphStore.appendChain({ id: "arg_joint", premises: ["n_x", "n_y"], conclusion: "n_z", createdAt: now, provenance: [{ chatId: "src_link_only", messageId: "" }] });
	const snapshot: GraphSnapshot = await (await GET()).json();
	assert.equal(snapshot.fileSources.src_link_only, "Folder/reading.md");
	assert.deepEqual(snapshot.chains.find(({ id }) => id === "arg_only")?.subjectIds, [subject.id]);
	assert.deepEqual(snapshot.nodes.find(({ id }) => id === "arg_joint")?.subjectIds, [subject.id]);
	assert.deepEqual(snapshot.propositions.find(({ id }) => id === "n_x")?.subjectIds, [subject.id]);
	assert.deepEqual(snapshot.nodeSessions.n_x, [chat.id]);
});

it("lays out multiple chats and attached notes as one Subject while retaining standalone groups and source details", async () => {
	const subject = createSubject("Toán cho AI");
	const other = createSubject("Thống kê");
	const first = stores.chatStore.createChat("Chương 11 và 12", undefined, undefined, subject.id);
	const second = stores.chatStore.createChat("Ôn tập toán", undefined, undefined, subject.id);
	const standalone = stores.chatStore.createChat("Phiên độc lập");
	const outside = stores.chatStore.createChat("Chương thống kê", undefined, undefined, other.id);
	const sourceId = "src_subject_cluster";
	const sourcePath = path.join(profile.path, "linear-algebra.md");
	stores.subjectStore.save({ ...subject, sources: [{ id: sourceId, name: "Đại số", path: sourcePath, addedAt: now }] });
	stores.graphStore.upsertSource({ id: sourceId, filePath: sourcePath, importedAt: now });
	const sources = new Map([
		["cluster-a", [first.id, outside.id]], ["cluster-b", [second.id]], ["cluster-file", [sourceId]],
		["cluster-independent-1", [standalone.id]], ["cluster-independent-2", [standalone.id]], ["cluster-independent-3", [standalone.id]],
	]);
	for (const [id, origins] of sources) stores.graphStore.appendNode({ id, name: id, statement: `Claim ${id}`, aliases: [], createdAt: now,
		provenance: origins.map(chatId => ({ chatId, messageId: "" })) });
	stores.graphStore.appendChain({ id: "arg_subject_cluster", premises: ["cluster-a", "cluster-file"], conclusion: "cluster-b", createdAt: now,
		provenance: [{ chatId: second.id, messageId: "" }] });
	stores.graphStore.writePositions({ "cluster-a": { x: -1200, y: 0 }, "cluster-b": { x: 1200, y: 0 }, "cluster-file": { x: 0, y: 400 } });
	const oldLedger = fs.readFileSync(POSITIONS_FILE, "utf-8");
	const snapshot: GraphSnapshot = await (await GET()).json();
	const clusterId = `subject:${subject.id}`;
	const group = snapshot.clusters.find(({ id }) => id === clusterId);
	assert.deepEqual(group, { id: clusterId, label: "Toán cho AI", members: ["arg_subject_cluster", "cluster-a", "cluster-b", "cluster-file"] });
	assert.equal(snapshot.clusters.some(({ id }) => [first.id, second.id, sourceId].includes(id)), false);
	assert.equal(snapshot.clusters.find(({ id }) => id === standalone.id)?.label, "Phiên độc lập");
	assert.deepEqual(snapshot.propositions.find(({ id }) => id === "cluster-a")?.subjectIds, [subject.id, other.id].sort());
	assert.deepEqual(snapshot.nodeSessions["cluster-a"], [first.id, outside.id]);
	assert.equal(snapshot.fileSources[sourceId], sourcePath);
	assert.equal(snapshot.sessions[first.id], "Chương 11 và 12");
	assert.ok(snapshot.edges.some(({ from, to }) => from === "cluster-a" && to === "arg_subject_cluster"));
	const a = snapshot.positions?.["cluster-a"];
	const b = snapshot.positions?.["cluster-b"];
	assert.ok(a && b);
	assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 300, "legacy session islands should converge around the Subject center");
	assert.equal(fs.readFileSync(POSITIONS_FILE, "utf-8"), oldLedger, "GET must not rewrite layout");

	const { commitPositions } = await import("../src/server/commit-positions.ts");
	const dragged = { ...snapshot.positions, "cluster-a": { x: a.x + 5, y: a.y + 5 } };
	commitPositions(dragged);
	stores.subjectStore.save({ ...subject, name: "Toán nền tảng", sources: stores.subjectStore.get(subject.id)!.sources });
	const renamed: GraphSnapshot = await (await GET()).json();
	const renamedCluster = renamed.clusters.find(({ id }) => id === clusterId)!;
	assert.equal(renamedCluster.label, "Toán nền tảng");
	assert.equal(clusterHue(renamedCluster.id), clusterHue(group!.id));
	assert.deepEqual(renamed.positions?.["cluster-a"], dragged["cluster-a"], "reading a renamed Subject must preserve a committed drag");
});
