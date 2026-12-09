import { chainsForSelection, formatChainLine, isStudyMode, resolveStudyMode } from "@/src/core";
import { newGraphContextMessage, type GraphContextPick } from "@/src/core";
import { compactionInFlight, createChat, isTurnRunning, listChats, readSettingsRecord, resolveMistakeDrill, resolveSubjectAssignment, stores, titleFromPrompt } from "@/src/server";
import type { ChatListItem } from "@/src/core";

/** The session picker's list: record-derived summaries (phase, pending
 *  question) + live liveness — a running turn marks the session busy
 *  (contracts.ts ChatListItem; the store can't see liveness, the route is
 *  the merge point). Owner, minimal-color round: background jobs NO LONGER
 *  count — the sidebar's Background agents section is their channel now
 *  (a running spinner per row would double-signal them), so busy means
 *  exactly "a teach turn is in flight". */
export async function GET() {
	const chats: ChatListItem[] = listChats().map((c) => ({
		...c,
		busy: isTurnRunning(c.id),
		compacting: compactionInFlight(c.id),
	}));
	return Response.json({ chats });
}

export async function POST(req: Request) {
	const body = ((await req.json().catch(() => null)) ?? {}) as {
		title?: unknown; kind?: unknown; graphContext?: unknown; studyMode?: unknown; subjectId?: unknown; mistakeIds?: unknown; interleave?: unknown;
	};
	if (body.studyMode !== undefined && !isStudyMode(body.studyMode)) {
		return Response.json({ error: "studyMode must be fast, balanced, or deep" }, { status: 400 });
	}
	const assignment = resolveSubjectAssignment(body.subjectId);
	if (!assignment.ok) return Response.json({ error: assignment.error }, { status: assignment.status });
	const subject = assignment.value;
	const drill = resolveMistakeDrill(body.mistakeIds, subject?.id);
	if (!drill.ok) return Response.json({ error: drill.error }, { status: drill.status });
	if (drill.ids && body.kind !== undefined && body.kind !== "practice") {
		return Response.json({ error: "Mistake drills require a practice session" }, { status: 400 });
	}
	const title = typeof body.title === "string" ? body.title : "";
	// Practice sessions (owner, 2026-10-04): kind "practice" marks the
	// record — the practice agent + its tools from turn 1, no extraction.
	const kind = body.kind === "practice" || drill.ids ? ("practice" as const) : undefined;
	if (body.interleave !== undefined && (typeof body.interleave !== "boolean" || kind !== "practice")) {
		return Response.json({ error: "interleave must be a boolean for a practice session" }, { status: 400 });
	}
	// PER-SESSION MODELS (owner, 2026-09-28): a session owns its model +
	// thinking level from birth — stamped verbatim from the STRONG slot,
	// the new-session default. From here the strong slot never reaches
	// this session again: in-session picks write the session's own record
	// (PUT /api/chats/:id/settings). No strong slot configured (fresh BYOK
	// boot) → no model stamp; the turn gate's 503 models_not_configured envelope
	// refuses honestly until the setup flow fills the slot.
	const record = readSettingsRecord();
	const strong = record?.models?.strong;
	const chat = createChat(titleFromPrompt(title || "Untitled session"), kind, {
		studyMode: body.studyMode ?? (drill.ids && subject ? "fast" : subject?.defaultStudyMode) ?? resolveStudyMode(record?.general),
		...(typeof body.interleave === "boolean" ? { interleave: body.interleave } : {}),
		...(strong?.model ? {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		} : {}),
	}, subject?.id ?? null, drill.ids);
	// The session's map context (owner, 2026-10-04): the picked
	// propositions ride the CREATION — message[0] is a graph-context
	// marker (a separate custom message BEFORE the learner's first user
	// message), carrying the picks plus the reasoning chains among them.
	// The picks carry their own name/statement (what the learner saw at
	// pick time); the chains derive from the CURRENT graph snapshot.
	const rawPicks = (body.graphContext as { propositions?: unknown } | undefined)?.propositions;
	const picks: GraphContextPick[] = Array.isArray(rawPicks)
		? rawPicks
				.filter(
						(p): p is GraphContextPick =>
							typeof p === "object" &&
							p !== null &&
							typeof (p as GraphContextPick).id === "string" &&
							typeof (p as GraphContextPick).name === "string" &&
							typeof (p as GraphContextPick).statement === "string",
					)
					.slice(0, 64)
			: [];
	if (picks.length > 0) {
		const byId = new Map(stores.graphStore.readNodes().map((n) => [n.id, n]));
		const pickedNodes = picks.map((p) => byId.get(p.id)).filter((n) => n !== undefined);
		const chainLines = chainsForSelection(pickedNodes, stores.graphStore.readChains()).map((c) =>
			formatChainLine(c, Object.fromEntries(byId)),
		);
		stores.chatStore.saveMessages(chat.id, [newGraphContextMessage(picks, chainLines)]);
	}
	return Response.json({ id: chat.id, title: chat.title, subjectId: chat.subjectId });
}
