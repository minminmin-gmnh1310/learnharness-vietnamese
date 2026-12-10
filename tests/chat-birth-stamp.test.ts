/**
 * POST /api/chats pins the configured Teacher model at birth. The Strong
 * slot supplies the model for users without a Teacher pin. Reasoning
 * follows the current study mode until explicitly set.
 *
 * This pin drives the actual route handler (framework-free
 * Request/Response) under an isolated LH_DATA_DIR — the seam must be set
 * before the first import that transitively loads config.ts, so every
 * app-module import is dynamic (the prompt-overrides discipline).
 */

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

describe("POST /api/chats — the birth stamp", () => {
	it("stamps the legacy Strong model and leaves the study mode in charge of reasoning", async () => {
		writeSettings({
			version: 1,
			models: {
				strong: {
					model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
					thinkingLevel: "low",
				},
			},
		});
		const res = await post();
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.deepEqual(record.settings, {
			studyMode: "balanced",
			model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
		});
	});

	it("stamps the study mode even before a model is configured", async () => {
		fs.rmSync(path.join(TMP_DATA, "settings.json"), { force: true });
		assert.equal(readSettings(), null);
		const res = await post();
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.deepEqual(record.settings, { studyMode: "balanced" });
	});

	it("keeps new sessions on automatic reasoning when the Strong slot has no level", async () => {
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } } },
		});
		const res = await post();
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.equal(record.settings?.thinkingLevel, undefined);
		assert.deepEqual(record.settings, { studyMode: "balanced", model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	});

	it("prefers the configured Teacher model while preserving its free suffix", async () => {
		writeSettings({ version: 1, agentRouting: { teacher: { model: { provider: "openrouter", id: "meta/muse-ember-1.1:free" } } } });
		const { id } = (await (await post()).json()) as { id: string };
		assert.deepEqual(chatStore.getChat(id)?.settings, {
			studyMode: "balanced", model: { provider: "openrouter", id: "meta/muse-ember-1.1:free" },
		});
	});

	it("changing the strong slot afterward NEVER touches existing sessions — the stamp is a copy, not a live view", async () => {
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } },
		});
		const first = (await (await post()).json()) as { id: string };
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openai", id: "gpt-6-luna" }, thinkingLevel: "low" } },
		});
		const second = (await (await post()).json()) as { id: string };
		// The pre-change session keeps its stamp; the post-change session
		// carries the new default. This is the regression pin for the
		// reported bug (2026-09-28): both UIs showed the strong slot while
		// every chat ran a fossil stamp.
		const firstRecord = chatStore.getChat(first.id);
		const secondRecord = chatStore.getChat(second.id);
		assert.ok(firstRecord && secondRecord);
		assert.equal(firstRecord.settings?.model?.id, "z-ai/glm-5.3-flash");
		assert.equal(secondRecord.settings?.model?.id, "gpt-6-luna");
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
