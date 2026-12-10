import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";

const fixture = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-chat-trash-"));
after(() => fixture.remove());
process.env.LH_DATA_DIR = path.join(fixture.path, "data");
process.env.LH_AUTH_FILE = path.join(fixture.path, "auth.json");

const { stores, saveSubject } = await import("../src/server/index.ts");
const { DELETE: trashChat } = await import("../app/api/chats/[id]/route.ts");
const trash = await import("../app/api/chats/trash/route.ts");
const { DELETE: deleteOne } = await import("../app/api/chats/trash/[id]/route.ts");
const { POST: restore } = await import("../app/api/chats/trash/[id]/restore/route.ts");
const { GET: activeChats } = await import("../app/api/chats/route.ts");
const { GET: readGraph } = await import("../app/api/graph/route.ts");
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string) => new Request("http://fixture/api/chats/trash", { method });
const DAY = 24 * 3600 * 1000;

test("moves an active chat to Trash and restores its transcript, original Subject and coverage", async () => {
	const result = saveSubject({ name: "Xác suất" });
	assert.ok(result.ok);
	const chat = stores.chatStore.createChat("Kỳ vọng", undefined, undefined, result.value.id);
	const message = { ...fauxAssistantMessage(":::notebook Kỳ vọng\n- Tính tuyến tính.\n:::"), id: "msg_a" };
	stores.chatStore.saveMessages(chat.id, [message]);
	const before = stores.chatStore.getChat(chat.id);
	const now = new Date().toISOString();
	stores.graphStore.appendNode({ id: "n_kyvong", name: "Kỳ vọng", statement: "Kỳ vọng có tính tuyến tính.", aliases: [], createdAt: now,
		provenance: [{ chatId: chat.id, messageId: message.id }] });
	stores.graphStore.appendCoverage({ chatId: chat.id, fp: "test-fp", tokens: 3, foldedAt: now });
	assert.ok(stores.chatStore.listChats().some(({ id }) => id === chat.id));
	assert.equal((await trashChat(req("DELETE"), context(chat.id))).status, 200);
	assert.equal(stores.chatStore.getChat(chat.id), null);
	assert.equal(stores.chatStore.getChatSourceMetadata(chat.id), undefined);
	assert.equal((await (await activeChats()).json()).chats.some(({ id }: { id: string }) => id === chat.id), false);
	const [entry] = (await trash.GET().json()).chats;
	assert.equal(entry.title, "Kỳ vọng");
	assert.equal(entry.subjectId, result.value.id);
	assert.equal(entry.subjectName, "Xác suất");
	assert.ok(Date.parse(entry.deletedAt) > 0);
	assert.equal(stores.graphStore.readCoverage().length, 1);
	assert.equal((await (await readGraph()).json()).propositions.find(({ id }: { id: string }) => id === "n_kyvong").subjectIds, undefined);
	assert.equal((await restore(req("POST"), context(chat.id))).status, 200);
	assert.deepEqual(stores.chatStore.getChat(chat.id), before);
	assert.deepEqual((await (await readGraph()).json()).propositions.find(({ id }: { id: string }) => id === "n_kyvong").subjectIds, [result.value.id]);
	assert.equal((await trash.GET().json()).chats.length, 0);
});

test("restores without a deleted Subject, purges at 30 days, and permanently deletes only trashed chats", async () => {
	const subject = saveSubject({ name: "Deleted Subject" });
	assert.ok(subject.ok);
	const original = stores.chatStore.createChat("Restore unassigned", undefined, undefined, subject.value.id);
	stores.chatStore.trashChat(original.id);
	stores.subjectStore.delete(subject.value.id);
	assert.equal((await restore(req("POST"), context(original.id))).status, 200);
	assert.equal(stores.chatStore.getChat(original.id)?.subjectId, null);
	assert.equal((await deleteOne(req("DELETE"), context(original.id))).status, 404);
	const expired = stores.chatStore.createChat("Old");
	const retained = stores.chatStore.createChat("Recent");
	const erase = stores.chatStore.createChat("Erase");
	const now = Date.now();
	stores.graphStore.appendCoverage({ chatId: expired.id, fp: "old", tokens: 1, foldedAt: new Date(now).toISOString() });
	stores.chatStore.trashChat(expired.id, now - 30 * DAY - 1000);
	stores.chatStore.trashChat(retained.id, now - 29 * DAY);
	stores.chatStore.trashChat(erase.id);
	assert.deepEqual((await trash.GET().json()).chats.map(({ id }: { id: string }) => id), [erase.id, retained.id]);
	assert.equal(stores.graphStore.readCoverage().some(({ chatId }) => chatId === expired.id), false);
	assert.equal((await restore(req("POST"), context(expired.id))).status, 404);
	assert.equal((await deleteOne(req("DELETE"), context(erase.id))).status, 200);
	assert.equal((await restore(req("POST"), context(erase.id))).status, 404);
	assert.deepEqual(await trash.DELETE().json(), { removed: 1 });
	assert.deepEqual((await trash.GET().json()).chats, []);
	assert.ok(stores.chatStore.getChat(original.id));
	assert.ok(stores.graphStore.readNodes().some(({ id }) => id === "n_kyvong"));
});
