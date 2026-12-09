import { parseMistakePatch, stores } from "@/src/server";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Context) {
	const patch = parseMistakePatch(await req.json().catch(() => null));
	if (!patch) return Response.json({ error: "Expected status (open or resolved) or a positive integer repeatCount" }, { status: 400 });
	const { id } = await params;
	const mistake = stores.mistakeStore.update(id, patch);
	return mistake ? Response.json({ mistake }) : Response.json({ error: "Mistake not found" }, { status: 404 });
}

export async function DELETE(_req: Request, { params }: Context) {
	const { id } = await params;
	return stores.mistakeStore.delete(id) ? Response.json({ ok: true }) : Response.json({ error: "Mistake not found" }, { status: 404 });
}
