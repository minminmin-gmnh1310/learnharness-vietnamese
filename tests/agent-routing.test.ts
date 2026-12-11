import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { resolveAgentRoute } from "../src/core/agent-routing.ts";
import { applyStudyModel, sanitizeUserSettings, STUDY_AGENT_ROLES, STUDY_MODES } from "../src/core/settings.ts";
import { resolveSessionAgentRoute } from "../src/server/chat-routing.ts";
import { parseStudyModelsBody } from "../src/server/settings-body.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";

const model = { provider: "openrouter", id: "vendor/colliding:free" };
const manual = { ...model, provider: "claude-code" };
const direct = { ...model, provider: "deepseek" };

test("quick apply produces all 12 exact pins with their mode and role defaults", () => {
	const studyModels = applyStudyModel(model);
	const expected = [["low", "low", "low", "low"], ["medium", "medium", "high", "low"], ["high", "medium", "high", "low"]] as const;
	for (const [i, studyMode] of STUDY_MODES.entries()) {
		for (const [j, role] of STUDY_AGENT_ROLES.entries()) {
			const effort = expected[i]![j];
			assert.deepEqual(studyModels[studyMode]?.[role], { provider: model.provider, model: model.id, reasoningEffort: effort });
			assert.deepEqual(resolveAgentRoute({ role, studyMode, settings: { studyModels } }), { role, model, studyMode, thinkingLevel: effort });
		}
	}
	assert.deepEqual(parseStudyModelsBody(studyModels), { ok: true, settings: studyModels });
	assert.equal(parseStudyModelsBody({ fast: { practice: { model: model.id, reasoningEffort: "high" } } }).ok, false);
});

test("legacy settings migrate deterministically and keep exact IDs, leaving unrelated preferences intact", () => {
	const legacy = {
		version: 1, general: { studyMode: "deep" }, graph: { extractionLanguage: "vi" }, unknownProperty: 42,
		models: { strong: { model: direct }, cheap: { model: manual }, vision: { model: direct } },
		agentRouting: {
			teacher: { model: `${model.provider}:${model.id}`, reasoningEffort: "auto", fallbacks: [manual] },
			verifier: { model: manual, reasoningEffort: "high" },
			extractor: { model: direct },
			background: { model }, baseline: direct, openrouterFreeOnly: true,
		},
	};
	const settings = sanitizeUserSettings(legacy);
	assert.ok(settings);
	assert.equal(settings.agentRouting, undefined);
	assert.equal(settings.unknownProperty, 42);
	assert.deepEqual(settings.graph, legacy.graph);
	assert.deepEqual(sanitizeUserSettings(settings), settings);
	for (const [role, ref] of [["teaching", model], ["probing", model], ["practice", manual], ["background", direct]] as const) {
		assert.deepEqual(resolveAgentRoute({ role, studyMode: "deep", settings })?.model, ref);
	}
	const fallback = sanitizeUserSettings({ version: 1, models: legacy.models, agentRouting: { teacher: { model: {} }, extractor: null } });
	assert.deepEqual(resolveAgentRoute({ role: "background", studyMode: "balanced", settings: fallback })?.model, manual);
	assert.deepEqual(resolveAgentRoute({ role: "practice", studyMode: "balanced", settings: fallback })?.model, direct);
	assert.equal(sanitizeUserSettings({ version: 1, studyModels: { fast: { teaching: null }, deep: 5 } })?.studyModels?.fast?.teaching, undefined);
});

test("diagnosis, teaching, checks and practice use the current mode and old manual pins are preserved", () => {
	const studyModels = applyStudyModel(model);
	studyModels.deep!.teaching = { provider: direct.provider, model: direct.id, reasoningEffort: "medium" };
	studyModels.deep!.practice = { provider: manual.provider, model: manual.id, reasoningEffort: "high" };
	const settings = { version: 1, studyModels };
	const record = { kind: "teach", messages: [], settings: { studyMode: "deep" } } as unknown as ChatRecord;
	const input = { type: "text", text: "Example" } as const;
	assert.equal(resolveSessionAgentRoute(record, input, settings)?.role, "probing");
	const teaching = { ...record, messages: [
		{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "probe-call" })], { stopReason: "toolUse" }), id: "assistant" },
		{ role: "toolResult" as const, id: "result", toolCallId: "probe-call", toolName: "probe_done", content: [], isError: false, timestamp: 1 },
	] };
	assert.deepEqual(resolveSessionAgentRoute(teaching, input, settings)?.model, direct);
	assert.equal(resolveSessionAgentRoute(teaching, { type: "answer", toolCallId: "question", answer: { kind: "quiz", questionText: "Example", dontKnow: true, answers: [], answeredAt: "2026-12-11T00:00:00Z" } }, settings)?.role, "probing");
	assert.deepEqual(resolveSessionAgentRoute({ ...teaching, kind: "practice" }, input, settings)?.model, manual);
	const pinned = { ...teaching, settings: { studyMode: "fast", model: manual, thinkingLevel: "off" } } as ChatRecord;
	assert.equal(resolveSessionAgentRoute(pinned, input, settings)?.thinkingLevel, "off");
	assert.deepEqual(resolveSessionAgentRoute(pinned, input, settings)?.model, manual);
	assert.deepEqual(resolveAgentRoute({ role: "background", studyMode: "fast", settings, sessionModelOverride: manual })?.model, model);
});
