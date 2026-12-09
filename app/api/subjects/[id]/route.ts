import { saveSubject, stores } from "@/src/server";

type Context = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: Context) {
	const { id } = await params;
	const subject = stores.subjectStore.get(id);
	return subject ? Response.json({ subject }) : Response.json({ error: "Subject not found" }, { status: 404 });
}

export async function PATCH(req: Request, { params }: Context) {
	const [{ id }, body] = await Promise.all([params, req.json().catch(() => null)]);
	const current = stores.subjectStore.get(id);
	if (!current) return Response.json({ error: "Subject not found" }, { status: 404 });
	const result = saveSubject(body, current);
	return result.ok
		? Response.json({ subject: result.value })
		: Response.json({ error: result.error }, { status: result.status });
}

export async function DELETE(_req: Request, { params }: Context) {
	const { id } = await params;
	if (!stores.subjectStore.get(id)) return Response.json({ error: "Subject not found" }, { status: 404 });
	// Unassign first. If a chat write fails, the subject remains available for retry.
	const unassignedSessions = stores.chatStore.unassignSubject(id);
	stores.subjectStore.delete(id);
	return Response.json({ ok: true, unassignedSessions });
}
