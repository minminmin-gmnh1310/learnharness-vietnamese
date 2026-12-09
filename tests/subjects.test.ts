import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import type { Subject } from "../src/core/contracts/subject.ts";

const profile = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-subjects-"));
after(() => profile.remove());
process.env.LH_DATA_DIR = path.join(profile.path, "data");
process.env.LH_AUTH_FILE = path.join(profile.path, "auth.json");
const { PATHS, LEDGER_FILES, SUBJECTS_FILE } = await import("../config.ts");
const { stores } = await import("../src/server/stores.ts");
const { GET, POST } = await import("../app/api/subjects/route.ts");
const detail = await import("../app/api/subjects/[id]/route.ts");
const chats = await import("../app/api/chats/route.ts");
const graphRoute = await import("../app/api/graph/route.ts");
const chatSettings = await import("../app/api/chats/[id]/settings/route.ts");
const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: string, body?: unknown) => new Request("http://localhost/api", {
	method,
	...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

async function createSubject(body: unknown): Promise<Subject> {
	const response = await POST(request("POST", body));
	assert.equal(response.status, 201, await response.clone().text());
	return (await response.json()).subject;
}

async function createChat(body: unknown): Promise<string> {
	const response = await chats.POST(request("POST", body));
	assert.equal(response.status, 200, await response.clone().text());
	return (await response.json()).id;
}

it("validates and deduplicates local sources, preserves their identity on edit, and updates cached reads", async () => {
	const folder = path.join(profile.path, "course");
	fs.mkdirSync(folder);
	const notes = path.join(folder, "notes.md");
	const slides = path.join(folder, "slides.pdf");
	fs.writeFileSync(notes, "Unique file body should stay out of the system prompt.");
	fs.writeFileSync(slides, "%PDF-1.4");

	for (const input of [
		{ name: " " },
		{ name: "Math", defaultStudyMode: "sprint" },
		{ name: "Math", sources: [{ path: "" }] },
		{ name: "Math", sources: [{ path: path.join(folder, "missing.tex") }] },
		{ name: "Math", sources: [{ path: folder }] },
	]) assert.equal((await POST(request("POST", input))).status, 400);

	const subject = await createSubject({
		name: "  Giải tích ",
		instructions: " Work from worked examples. ",
		sources: [{ path: notes, name: "My notes" }, { path: `${folder}${path.sep}.${path.sep}notes.md` }, { path: slides }],
	});
	assert.equal(subject.name, "Giải tích");
	assert.equal(subject.defaultStudyMode, "balanced");
	assert.equal(subject.sources.length, 2);
	assert.equal(subject.sources[0]!.path, fs.realpathSync.native(notes));
	assert.equal(subject.sources[1]!.name, "slides.pdf");
	assert.equal((await GET().json()).subjects.find((s: Subject) => s.id === subject.id).name, subject.name);
	assert.deepEqual((await (await detail.GET(request("GET"), context(subject.id))).json()).subject, subject);

	const update = await detail.PATCH(request("PATCH", { defaultStudyMode: "deep", sources: [{ path: notes, name: "Lecture A" }] }), context(subject.id));
	assert.equal(update.status, 200);
	const updated: Subject = (await update.json()).subject;
	assert.equal(updated.sources.length, 1);
	assert.deepEqual(updated.sources[0], { ...subject.sources[0], name: "Lecture A" });
	assert.equal(stores.subjectStore.get(subject.id)?.defaultStudyMode, "deep");
	assert.equal(stores.subjectStore.get(subject.id)?.instructions, subject.instructions);

	for (const agent of ["prober", "teacher", "practice"] as const) {
		const prompt = composeInstructions(agent, undefined, "deep", updated);
		assert.match(prompt, /Subject Project Context/);
		assert.ok(prompt.includes("Giải tích") && prompt.includes(updated.sources[0]!.path));
		assert.match(prompt, /pdf tool for PDFs/);
		assert.match(prompt, /instead of asking the learner to upload/);
		assert.doesNotMatch(prompt, /Unique file body/);
		assert.doesNotMatch(composeInstructions(agent), /Subject Project Context/);
	}

	const before = fs.readFileSync(SUBJECTS_FILE, "utf8");
	fs.writeFileSync(SUBJECTS_FILE, before.replace("Lecture A", "Externally renamed notes"));
	assert.equal(stores.subjectStore.get(subject.id)?.sources[0]?.name, "Externally renamed notes");
});

it("honors the existing restrictions when adding a local file", async () => {
	const restricted = path.join(profile.path, "restricted");
	fs.mkdirSync(restricted);
	const file = path.join(profile.path, "outside.tex");
	fs.writeFileSync(file, "Outside the allowed folder");
	const previous = stores.settingsStore.readSettings();
	try {
		stores.settingsStore.writeSettings({ version: 1, agent: { fileAccess: { restricted: true, folders: [restricted] } } });
		const response = await POST(request("POST", { name: "Physics", sources: [{ path: file }] }));
		assert.equal(response.status, 400);
		assert.match((await response.json()).error, /file-access permissions/);
	} finally {
		stores.settingsStore.writeSettings(previous ?? { version: 1 });
	}
});

it("inherits mode, moves sessions without changing settings, and deletes a subject without touching Graph or transcripts", async () => {
	const first = await createSubject({ name: "Math", defaultStudyMode: "deep" });
	const second = await createSubject({ name: "Physics", defaultStudyMode: "fast" });
	const one = await createChat({ title: "Math intro", subjectId: first.id });
	const two = await createChat({ title: "Math practice", kind: "practice", subjectId: first.id, studyMode: "balanced" });
	assert.equal(stores.chatStore.getChat(one)?.settings?.studyMode, "deep");
	assert.equal(stores.chatStore.getChat(two)?.settings?.studyMode, "balanced");
	const legacy = stores.chatStore.createChat("Old chat");
	const legacyPath = path.join(PATHS.chats, legacy.id + ".json");
	const old = JSON.parse(fs.readFileSync(legacyPath, "utf8"));
	delete old.subjectId;
	fs.writeFileSync(legacyPath, JSON.stringify(old));
	assert.equal(stores.chatStore.getChat(legacy.id)?.subjectId, null);

	const move = (id: string, body: unknown) => chatSettings.PUT(request("PUT", body), context(id));
	assert.equal((await chats.POST(request("POST", { subjectId: "missing" }))).status, 404);
	assert.equal((await move(one, { subjectId: 7 })).status, 400);
	assert.equal((await move(one, { subjectId: "missing" })).status, 404);
	assert.equal((await move(two, { subjectId: second.id })).status, 200);
	assert.deepEqual(stores.chatStore.getChat(two)?.settings, { studyMode: "balanced" });
	assert.equal((await move(two, { studyMode: "fast" })).status, 200);
	assert.equal(stores.chatStore.getChat(two)?.subjectId, second.id);
	assert.equal((await move(legacy.id, { subjectId: first.id })).status, 200);
	assert.equal(stores.chatStore.getChat(legacy.id)?.settings, undefined);
	assert.equal((await move(legacy.id, { subjectId: null })).status, 200);

	stores.chatStore.saveMessages(one, [newUserMessage("Preserve this transcript")]);
	const record = stores.chatStore.getChat(one)!;
	stores.graphStore.appendNode({ id: "n_subject_test", name: "Derivative", statement: "A graph node.",
		aliases: [], createdAt: record.createdAt, provenance: [{ chatId: one, messageId: "" }] });
	stores.graphStore.appendNode({ id: "n_shared_subject_test", name: "Acceleration", statement: "A node shared by both subjects.",
		aliases: [], createdAt: record.createdAt, provenance: [{ chatId: one, messageId: "" }, { chatId: two, messageId: "" }] });
	const graph = fs.readFileSync(LEDGER_FILES.nodes, "utf8");
	const subjectIds = async (nodeId: string) => {
		const response = await graphRoute.GET();
		assert.equal(response.status, 200);
		return (await response.json()).nodes.find((node: { id: string }) => node.id === nodeId).subjectIds;
	};
	assert.deepEqual(await subjectIds("n_subject_test"), [first.id]);
	assert.deepEqual(await subjectIds("n_shared_subject_test"), [first.id, second.id].sort());

	const deleted = await detail.DELETE(request("DELETE"), context(first.id));
	assert.deepEqual(await deleted.json(), { ok: true, unassignedSessions: 1 });
	assert.deepEqual(stores.chatStore.getChat(one), { ...record, subjectId: null });
	assert.equal(stores.chatStore.getChat(two)?.subjectId, second.id);
	assert.equal(fs.readFileSync(LEDGER_FILES.nodes, "utf8"), graph);
	assert.equal(await subjectIds("n_subject_test"), undefined);
	assert.deepEqual(await subjectIds("n_shared_subject_test"), [second.id]);
	assert.equal((await detail.GET(request("GET"), context(first.id))).status, 404);
	assert.equal((await detail.DELETE(request("DELETE"), context(first.id))).status, 404);
	const listing = await (await chats.GET()).json();
	assert.equal(listing.chats.find((entry: { id: string }) => entry.id === legacy.id).subjectId, null);
});
