/** Session creation stores study mode and leaves model resolution to the current role. */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-birth-stamp-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { POST } = await import("../app/api/chats/route.ts");
const { PUT } = await import("../app/api/chats/[id]/settings/route.ts");
const { resolveStudyMode } = await import("../src/core/settings-resolution.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function post(options: { studyMode?: unknown; kind?: "practice" } = {}): Promise<Response> {
	return POST(new Request("http://test/api/chats", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "teach me the chain rule", ...options }),
	}));
}

describe("POST /api/chats loads live role settings for new sessions", () => {
	it("keeps an explicit old pin while new records follow the current mode and role", async () => {
		const model = { provider: "openrouter", id: "meta/muse-ember-1.1:free" };
		writeSettings({ version: 1, agentRouting: { teacher: { model } } });
		const existing = chatStore.createChat("old", undefined, { model });
		const { id } = await (await post({ studyMode: "deep" })).json() as { id: string };
		assert.deepEqual(chatStore.getChat(id)?.settings, { studyMode: "deep" });
		assert.equal(readSettings()?.studyModels?.deep?.probing?.model, model.id);
		assert.deepEqual(chatStore.getChat(existing.id)?.settings?.model, model);
	});
});

describe("study mode persistence", () => {
	it("uses the user default at birth, stamps request overrides, and resolves legacy chats to balanced", async () => {
		writeSettings({ version: 1, general: { studyMode: "deep" } });
		assert.equal(readSettings()?.general?.studyMode, "deep");
		const legacy = chatStore.createChat("Existing lesson");
		assert.equal(resolveStudyMode(chatStore.getChat(legacy.id)?.settings), "balanced");
		chatStore.saveSettings(legacy.id, { thinkingLevel: "low" });
		assert.equal(resolveStudyMode(chatStore.getChat(legacy.id)?.settings), "balanced");
		const { id } = await (await post()).json();
		assert.equal(chatStore.getChat(id)?.settings?.studyMode, "deep");
		const practice = await (await post({ studyMode: "fast", kind: "practice" })).json();
		assert.equal(chatStore.getChat(practice.id)?.settings?.studyMode, "fast");
		assert.equal(chatStore.getChat(practice.id)?.kind, "practice");
		assert.equal((await post({ studyMode: "intensive" })).status, 400);
		writeSettings({ version: 1, general: { studyMode: "balanced" } });
		assert.equal(chatStore.getChat(id)?.settings?.studyMode, "deep");
	});

	it("validates and persists each mode on the session settings route", async () => {
		const chat = chatStore.createChat("Existing lesson");
		const put = (studyMode: unknown) => PUT(new Request(`http://test/api/chats/${chat.id}/settings`, {
			method: "PUT",
			body: JSON.stringify({ studyMode }),
		}), { params: Promise.resolve({ id: chat.id }) });
		for (const studyMode of ["fast", "balanced", "deep"]) {
			const response = await put(studyMode);
			assert.equal(response.status, 200);
			assert.equal((await response.json()).settings.studyMode, studyMode);
			assert.equal(chatStore.getChat(chat.id)?.settings?.studyMode, studyMode);
		}
		for (const invalid of ["intensive", null, 1]) assert.equal((await put(invalid)).status, 400);
		assert.equal(chatStore.getChat(chat.id)?.settings?.studyMode, "deep");
	});
});
