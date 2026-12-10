import { resolveAgentRoute, resolveStudyMode } from "@/src/core";
import {
	clampChatLevel,
	effectiveSettings,
	getChat,
	parseSettingsBody,
	resolveSubjectAssignment,
	stores,
	validateChatSettings,
} from "@/src/server";

/**
 * Per-chat model, thinking and study mode control: replace-whole settings —
 * the picker sends the complete desired object ({} clears all overrides).
 * PER-SESSION MODELS (owner, 2026-09-28): this route is THE in-session
 * writer — the composer's control binds the session's own record; the
 * strong slot is only the birth default and never reaches an existing
 * session again.
 * Validation is the catalog gate (src/server/model-catalog.ts): unknown
 * provider/model is a 400. Thinking levels never reject (owner,
 * interlude 2026-09-22): a pinned level clamps to the named model's
 * nearest supported and the clamped value is stored. Effective next turn
 * by construction (agents are stateless per turn).
 *
 * The body parsing itself is shared with the draft route
 * (src/server/settings-body.ts, default-settings wave 2026-09-18).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = await req.json().catch(() => null);
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	const parsed = parseSettingsBody(body);
	if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
	if (parsed.settings.interleave !== undefined && chat.kind !== "practice") {
		return Response.json({ error: "interleave is only available in practice sessions" }, { status: 400 });
	}
	const assignment = resolveSubjectAssignment((body as { subjectId?: unknown }).subjectId);
	if (!assignment.ok) return Response.json({ error: assignment.error }, { status: assignment.status });
	const subjectId = assignment.value && assignment.value.id;
	if (subjectId !== undefined && Object.keys(parsed.settings).length === 0) {
		stores.chatStore.saveSettings(id, undefined, subjectId);
		return Response.json({ settings: chat.settings ?? {}, subjectId });
	}
	if (parsed.settings.interleave !== undefined && Object.keys(parsed.settings).length === 1) {
		const settings = { ...chat.settings, interleave: parsed.settings.interleave };
		stores.chatStore.saveSettings(id, settings, subjectId);
		return Response.json({ settings, subjectId: subjectId === undefined ? chat.subjectId ?? null : subjectId });
	}

	const verdict = validateChatSettings(parsed.settings);
	if (!verdict.ok) {
		return Response.json({ error: verdict.error, supported: verdict.supported }, { status: 400 });
	}

	// Replace-whole persists the validated, level-clamped object — no
	// merges, so a stale client can never resurrect a cleared override.
	// Clamp-on-write (owner, interlude 2026-09-22): a pinned thinking
	// level never rejects — it clamps to the named model's nearest
	// supported (body model, else the record's strong slot).
	const next = {
		...parsed.settings,
		...(parsed.settings.interleave === undefined && chat.settings?.interleave !== undefined ? { interleave: chat.settings.interleave } : {}),
	};
	const route = resolveAgentRoute({
		role: chat.kind === "practice" ? "verifier" : "teacher",
		studyMode: resolveStudyMode(next), settings: stores.settingsStore.readSettings(), sessionModelOverride: next.model,
	});
	const settings = clampChatLevel(next, effectiveSettings().models.strong, route?.model);
	stores.chatStore.saveSettings(id, settings, subjectId);
	return Response.json({ settings, subjectId: subjectId === undefined ? chat.subjectId ?? null : subjectId });
}
