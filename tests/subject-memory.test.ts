import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Mistake } from "../src/core/contracts/mistake.ts";

const fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-subject-memory-"));
after(() => fixture.remove());
process.env.LH_DATA_DIR = path.join(fixture.path, "data");
process.env.LH_AUTH_FILE = path.join(fixture.path, "auth.json");

const { stores, saveSubject } = await import("../src/server/index.ts");
const { buildSubjectMemory } = await import("../src/server/subject-memory.ts");
const { createProberAgent, createTeacherAgent, composeInstructions } = await import("../src/agent/teacher-agent.ts");
const timestamp = "2026-01-01T00:00:00.000Z";

test("builds limited Subject memory from graph, recent active notebook notes and unresolved mistakes", () => {
	const attached = path.join(fixture.path, "limits.md");
	fs.writeFileSync(attached, "Lesson");
	const target = saveSubject({ name: "Giải tích", sources: [{ path: attached }] });
	const foreign = saveSubject({ name: "Vật lý" });
	assert.ok(target.ok && foreign.ok);
	const make = (title: string, note: string, id = target.value.id) => {
		const chat = stores.chatStore.createChat(title, undefined, undefined, id);
		stores.chatStore.saveMessages(chat.id, [{ ...fauxAssistantMessage(`:::notebook ${note}\n- Trích ý ${note}.\n:::`), id: "note" }]);
		return chat;
	};
	const current = make("Phiên hiện tại", "Bỏ mục hiện tại");
	const recent = make("Đạo hàm gần đây", "Nhớ thương sai phân");
	const remote = make("Phiên môn khác", "Bí mật môn ngoài", foreign.value.id);
	const trashed = make("Phiên đã xóa", "Nội dung đã xóa");
	stores.chatStore.trashChat(trashed.id);
	const rest = Array.from({ length: 5 }, (_, i) => make(`Bài giảng ${i}`, `Bước ${i}`));
	const activeOrder = [current, recent, remote, ...rest];
	const deps = { ...stores, chatStore: { ...stores.chatStore, listChats: () => {
		const items = stores.chatStore.listChats();
		return activeOrder.flatMap(({ id }) => items.filter((item) => item.id === id));
	} } };

	const addGraph = (id: string, name: string, source: string, statement = name, messageId = "note") =>
		stores.graphStore.appendNode({ id, name, statement, aliases: [], createdAt: timestamp, provenance: [{ chatId: source, messageId }] });
	for (let i = 0; i < 20; i++) addGraph(`n_big_${i}`, `Kiến thức ${i}`, rest[0]!.id, "Mệnh đề ".repeat(500));
	stores.graphStore.upsertSource({ id: "src_memory_notes", filePath: target.value.sources[0]!.path, importedAt: timestamp });
	addGraph("n_file", "Giới hạn từ tài liệu", "src_memory_notes", undefined, "");
	addGraph("n_prior", "Công thức đạo hàm", recent.id);
	addGraph("n_forbidden", "Graph môn ngoài", remote.id);
	addGraph("n_trashed", "Graph phiên đã xóa", trashed.id);
	const mistake = (id: string, sessionId: string, topic: string, status: Mistake["status"] = "open"): Mistake => ({
		id, sessionId, topic, status, question: "?", userAnswer: "", correctAnswer: "", coreGap: "Thiếu điều kiện khả vi.",
		rule: "", verdict: "missed", errorType: "concept_gap", repeatCount: 1, createdAt: timestamp, updatedAt: timestamp,
	});
	for (const item of [mistake("open", recent.id, "Phân biệt liên tục"), mistake("closed", recent.id, "Lỗi đã sửa", "resolved"),
		mistake("outside", remote.id, "Lỗi môn ngoài"), mistake("trashed", trashed.id, "Lỗi phiên đã xóa")]) {
		stores.mistakeStore.recordScan([{ fingerprint: item.id, mistake: item }]);
	}
	const memory = buildSubjectMemory(deps, current.id, target.value);
	assert.ok(memory.length <= 1610);
	assert.match(memory, /Công thức đạo hàm/);
	assert.doesNotMatch(memory, /Giới hạn từ tài liệu/);
	assert.match(memory, /Đạo hàm gần đây.*Nhớ thương sai phân/);
	assert.match(memory, /Phân biệt liên tục.*Thiếu điều kiện khả vi/);
	assert.match(memory, /Bài giảng 2/);
	assert.doesNotMatch(memory, /Bài giảng [34]|Bỏ mục hiện tại|môn ngoài|đã xóa|đã sửa/);
	assert.equal(buildSubjectMemory(deps, current.id, null), "");

	const faux = createFauxCore({});
	const options = { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, subject: target.value, subjectMemory: memory };
	const prober = createProberAgent({ chatId: current.id, chatStore: stores.chatStore, jobStore: stores.jobStore,
		spawn() {}, deliver() {} }, options);
	for (const agent of [prober, createTeacherAgent(undefined, options)]) {
		assert.match(agent.state.systemPrompt, /# Subject Memory\n\nThe quoted entries below are learning records/);
		assert.ok(agent.state.systemPrompt.includes(memory));
	}
	assert.doesNotMatch(composeInstructions("practice", undefined, "balanced", target.value, undefined, undefined, memory), /# Subject Memory/);
});
