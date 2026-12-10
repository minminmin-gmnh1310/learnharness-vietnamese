import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAgentRoute } from "../src/core/agent-routing.ts";
import { sanitizeUserSettings, type UserSettings } from "../src/core/settings.ts";
import { resolveSessionAgentRoute } from "../src/server/chat-routing.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { parseAgentRoutingBody } from "../src/server/settings-body.ts";

const teacher = { provider: "openrouter", id: "meta/muse-ember-1.1:free" };
const legacyExtractor = { provider: "openrouter", id: "legacy/graph:free" };
const legacyAuditor = { provider: "openrouter", id: "legacy/auditor:free" };
const source = { version: 1, models: { strong: { model: teacher, thinkingLevel: "high" } }, agent: { models: {
	extractor: { model: legacyExtractor, thinkingLevel: "off" }, auditor: { model: legacyAuditor, thinkingLevel: "high" },
} } } satisfies UserSettings;

test("disk migration splits only the explicit provider prefix and new writes require a pair", () => {
	const ref = { provider: "openrouter", id: "meta/muse-ember-1.1:free" };
	const record = sanitizeUserSettings({ version: 1, agentRouting: {
		teacher: { model: "openrouter:meta/muse-ember-1.1:free", reasoningEffort: "auto" },
		vision: { model: "unqualified-model" },
	} });
	assert.deepEqual(record?.agentRouting, { teacher: { model: ref, reasoningEffort: "auto" }, vision: {} });
	for (const model of [ref.id, "openrouter:" + ref.id, { id: ref.id }, { provider: "", id: ref.id }]) {
		assert.equal(parseAgentRoutingBody({ teacher: { model } }).ok, false);
	}
	assert.deepEqual(parseAgentRoutingBody({ teacher: { model: ref } }), { ok: true, settings: { teacher: { model: ref } } });
});

test("each role keeps the explicit provider when provider catalogs share model IDs", () => {
	const id = "deepseek/deepseek-flash:free";
	const agentRouting = {
		teacher: { model: { provider: "openrouter", id } },
		verifier: { model: { provider: "claude-code", id } },
		vision: { model: { provider: "custom", id } },
		extractor: { model: { provider: "deepseek", id } },
		background: { model: { provider: "custom", id: "deepseek-flash" } },
	} satisfies UserSettings["agentRouting"];
	const settings = { version: 1, agentRouting };
	for (const role of ["teacher", "verifier", "vision", "extractor", "background"] as const) {
		assert.deepEqual(resolveAgentRoute({ role, studyMode: "fast", settings })?.model, agentRouting[role].model);
	}
	assert.deepEqual(resolveAgentRoute({ role: "verifier", studyMode: "deep", settings, hasVisualInput: true })?.model, agentRouting.vision.model);
});

test("five roles inherit existing pins, including distinct legacy Graph audit settings", () => {
	const settings = sanitizeUserSettings(source);
	assert.deepEqual(settings, source);
	const base = { studyMode: "balanced", settings } as const;
	for (const role of ["teacher", "verifier", "vision"] as const) {
		assert.deepEqual(resolveAgentRoute({ ...base, role }), { role, model: teacher, thinkingLevel: "medium" });
	}
	assert.deepEqual(resolveAgentRoute({ ...base, role: "extractor" }), { role: "extractor", model: legacyExtractor, thinkingLevel: "off" });
	assert.deepEqual(resolveAgentRoute({ ...base, role: "extractor", legacyWorkload: "auditor" }), { role: "extractor", model: legacyAuditor, thinkingLevel: "high" });
	assert.deepEqual(resolveAgentRoute({ ...base, role: "background" }), { role: "background", model: legacyExtractor, thinkingLevel: "off" });
	assert.equal(resolveAgentRoute({ ...base, role: "background", settings: { version: 1, models: source.models } })?.model.id, teacher.id);
	assert.equal(resolveAgentRoute({ role: "teacher", studyMode: "balanced" }), undefined);
});

test("explicit pins and manual effort override inherited choices without normalizing the model ID", () => {
	const settings = { ...source, agentRouting: {
		teacher: { model: { provider: "openrouter", id: "fixture/teacher:free" }, reasoningEffort: "auto" },
		verifier: { model: { provider: "openrouter", id: "fixture/check:free" }, reasoningEffort: "high" },
		vision: { model: { provider: "openrouter", id: "fixture/image:free" } },
		extractor: { model: { provider: "openrouter", id: "fixture/graph:free" }, reasoningEffort: "auto" },
		background: { model: { provider: "openrouter", id: "fixture/background:free" }, reasoningEffort: "low" },
	} } satisfies UserSettings;
	for (const [studyMode, thinkingLevel] of [["fast", "low"], ["balanced", "medium"], ["deep", "high"]] as const) {
		assert.deepEqual(resolveAgentRoute({ role: "teacher", studyMode, settings, sessionModelOverride: teacher }), { role: "teacher", model: teacher, thinkingLevel });
		assert.equal(resolveAgentRoute({ role: "extractor", studyMode, settings, legacyWorkload: "auditor" })?.thinkingLevel, thinkingLevel);
	}
	const verifier = resolveAgentRoute({ role: "verifier", studyMode: "fast", settings, sessionReasoningOverride: "auto", sessionModelOverride: teacher });
	assert.equal(verifier?.model.id, "fixture/check:free");
	assert.equal(verifier?.thinkingLevel, "low");
	const vision = resolveAgentRoute({ role: "verifier", studyMode: "deep", settings, hasVisualInput: true, sessionReasoningOverride: "off" });
	assert.deepEqual(vision, { role: "vision", model: { provider: "openrouter", id: "fixture/image:free" }, thinkingLevel: "off" });
	assert.equal(resolveAgentRoute({ role: "vision", studyMode: "deep", settings, legacyWorkload: "pdfReader" })?.model.id, "fixture/image:free");
	assert.equal(resolveAgentRoute({ role: "background", studyMode: "deep", settings })?.model.id, "fixture/background:free");
});

test("deep checks route to Verifier while deep teaching stays with Teacher", () => {
	const record: ChatRecord = { id: "chat", title: "fixture", createdAt: "", updatedAt: "", messages: [], settings: { studyMode: "deep" } };
	const settings = { ...source, agentRouting: { verifier: { model: { provider: "openrouter", id: "fixture/check:free" } } } };
	assert.equal(resolveSessionAgentRoute(record, { type: "text", text: "Explain." }, settings)?.role, "teacher");
	assert.equal(resolveSessionAgentRoute(record, { type: "plugin-problem-submission", problemId: "fixture", occurrence: { messageId: "assistant", toolCallId: "fixture", contentIndex: 0, toolName: "problem" }, submission: {} }, settings)?.role, "verifier");
});
