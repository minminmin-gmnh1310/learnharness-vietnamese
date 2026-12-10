import { knownOpenRouterError, ModelsNotConfiguredError, ProviderKeyMissingError } from "@/src/core";
import { scanMistakes, stores } from "@/src/server";

export async function POST(req: Request) {
	const text = await req.text();
	let body: unknown = {};
	try { if (text.trim()) body = JSON.parse(text); }
	catch { return Response.json({ error: "Invalid JSON body" }, { status: 400 }); }
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "Expected an object" }, { status: 400 });
	}
	const { sessionId } = body as { sessionId?: unknown };
	if (sessionId !== undefined && (typeof sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(sessionId))) {
		return Response.json({ error: "Invalid sessionId" }, { status: 400 });
	}
	if (sessionId && !stores.chatStore.getChat(sessionId)) {
		return Response.json({ error: "Session not found" }, { status: 404 });
	}
	const ids = sessionId ? [sessionId] : stores.chatStore.listChats().map(({ id }) => id);
	let created = 0;
	try {
		for (const id of ids) created += await scanMistakes(id, { signal: req.signal });
		return Response.json({ created });
	} catch (error) {
		if (error instanceof ModelsNotConfiguredError || error instanceof ProviderKeyMissingError) {
			return Response.json({ ...error.envelope, created }, { status: 503 });
		}
		const openRouter = knownOpenRouterError(error);
		if (openRouter) return Response.json({ error: openRouter.message, created }, { status: openRouter.status });
		console.error("[mistakes] scan failed", error);
		return Response.json({ error: "Mistake scan did not finish", created }, { status: 502 });
	}
}
