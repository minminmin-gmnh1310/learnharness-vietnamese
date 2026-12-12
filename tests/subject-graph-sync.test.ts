import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import type { GraphSnapshot } from "../src/core/contracts/graph.ts";
import type { SubjectGraphSyncSummary } from "../src/core/contracts/subject.ts";
import { clusterHue } from "../components/cluster-geometry.ts";
import { newGraphContextMessage } from "../src/core/native-messages.ts";

const profile = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-subject-sync-"));
after(() => profile.remove());
process.env.LH_DATA_DIR = path.join(profile.path, "data");
process.env.LH_AUTH_FILE = path.join(profile.path, "auth.json");

const { createExtractionPipeline } = await import("../src/agent/subagents/extraction.ts");
const { stores, extraction, saveSubject } = await import("../src/server/index.ts");
const { subjectGraphSourceIds } = await import("../src/server/subject-graph-sources.ts");
const { GET } = await import("../app/api/graph/route.ts");
const { POST } = await import("../app/api/subjects/[id]/sync-graph/route.ts");
const { POST: cleanup } = await import("../app/api/graph/cleanup-documents/route.ts");
const { buildSubjectMemory } = await import("../src/server/subject-memory.ts");
const { backups } = await import("../src/server/backup-runtime.ts");
const { POSITIONS_FILE } = await import("../config.ts");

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

it("extracts only Subject sessions, leaving shared files available and unimported", async (t) => {
	const file = path.join(profile.path, "examples.txt");
	fs.writeFileSync(file, "Untouched document chapter");
	const subject = createSubject("Giải tích", [file]);
	const chat = stores.chatStore.createChat("Studied calculus", undefined, undefined, subject.id);
	stores.chatStore.saveMessages(chat.id, [assistant("studied", "A derivative is the local rate of change.")]);
	const extractor = engine([(context) => {
		const submitted = JSON.stringify(context.messages);
		assert.match(submitted, /local rate of change/);
		assert.doesNotMatch(submitted, /Untouched document chapter/);
		return submit("submit_findings", { propositions: [{ id: "p1", name: "Derivative", statement: "A derivative is a local rate of change.", aliases: [], messageId: "studied" }], chains: [] });
	}]);
	const auditor = engine([() => submit("submit_review", { links: [] })]);
	const pipeline = createExtractionPipeline({ ...stores, extractor, auditor, getSubjectSourceIds: subjectGraphSourceIds });
	t.mock.method(extraction, "startExtraction", pipeline.startExtraction);
	t.mock.method(extraction, "reconcileSubject", pipeline.reconcileSubject);
	const importNotes = t.mock.method(extraction, "importNotes", () => { throw new Error("Shared files must not be imported"); });
	const response = await post(subject.id);
	assert.equal(response.status, 200);
	const { summary }: { summary: SubjectGraphSyncSummary } = await response.json();
	assert.deepEqual(summary.issues, []);
	assert.equal(summary.extractedSessions, 1);
	assert.equal(summary.addedNodes, 1);
	assert.equal(importNotes.mock.callCount(), 0);
	assert.equal(stores.graphStore.readSources().length, 0);
	assert.equal(stores.subjectStore.get(subject.id)?.sources[0]?.path, file);
	assert.equal((await (await post(subject.id)).json()).summary.extractedSessions, 0);
});

it("hides unstudied imports from Graph and Subject memory and deletes only confirmed file-only nodes", async (t) => {
	const file = path.join(profile.path, "legacy.md");
	fs.writeFileSync(file, "Legacy reading");
	const subject = createSubject("Ôn tập", [file]);
	const chat = stores.chatStore.createChat("Đã học", undefined, undefined, subject.id);
	const fileId = "src_legacy";
	stores.graphStore.upsertSource({ id: fileId, filePath: file, importedAt: now });
	const put = (id: string, name: string, chatId = fileId, messageId = "") => stores.graphStore.appendNode({
		id, name, statement: name, aliases: [], createdAt: now, provenance: [{ chatId, messageId }],
	});
	put("file-only", "Untouched Preview");
	put("mixed", "Studied Concept");
	put("mixed", "Studied Concept", chat.id, "lesson");
	put("study-chain", "Study Chain Evidence");
	put("unknown", "Unknown Evidence", "src_missing_record");
	put("anchored", "Legacy Anchored Evidence", fileId, "message");
	put("picked", "Picked From Graph");
	const picked = stores.chatStore.createChat("Picked lesson", "practice", undefined, subject.id);
	stores.chatStore.saveMessages(picked.id, [newGraphContextMessage([{ id: "picked", name: "Picked", statement: "Picked" }], [])]);
	assert.ok(stores.chatStore.trashChat(picked.id));
	stores.graphStore.appendChain({ id: "arg_bad", premises: ["file-only"], conclusion: "mixed", createdAt: now, provenance: [{ chatId: fileId, messageId: "" }] });
	stores.graphStore.appendChain({ id: "arg_study", premises: ["study-chain"], conclusion: "mixed", createdAt: now, provenance: [{ chatId: chat.id, messageId: "lesson" }] });
	const projected: GraphSnapshot = await (await GET()).json();
	assert.equal(projected.documentCleanup?.count, 1);
	assert.equal(projected.propositions.some(({ id }) => id === "file-only"), false);
	assert.equal(projected.chains.some(({ id }) => id === "arg_bad"), false);
	const memory = buildSubjectMemory(stores, "another", subject);
	assert.doesNotMatch(memory, /Untouched Preview/);
	assert.match(memory, /Studied Concept/);
	const call = (revision: string) => cleanup(new Request("http://fixture/cleanup", { method: "POST", body: JSON.stringify({ revision }) }));
	const revision = projected.documentCleanup!.revision;
	const busy = t.mock.method(backups, "isRunning", () => true);
	assert.equal((await call(revision)).status, 409);
	busy.mock.restore();
	assert.equal((await call("a".repeat(64))).status, 409);
	assert.ok(stores.graphStore.readNodes().some(({ id }) => id === "file-only"));
	assert.deepEqual(await (await call(revision)).json(), { ok: true, removed: 1 });
	for (const id of ["mixed", "study-chain", "unknown", "anchored", "picked"]) assert.ok(stores.graphStore.readNodes().some(node => node.id === id), id);
	assert.equal(stores.graphStore.readNodes().some(({ id }) => id === "file-only"), false);
	assert.ok(stores.graphStore.readChains().some(({ id }) => id === "arg_study"));
	assert.equal(stores.graphStore.readChains().some(({ id }) => id === "arg_bad"), false);
	assert.ok(fs.existsSync(file));
	assert.equal(((await (await GET()).json()) as GraphSnapshot).documentCleanup, undefined);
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
