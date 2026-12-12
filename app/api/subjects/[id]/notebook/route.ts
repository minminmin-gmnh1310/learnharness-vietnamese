import { isAgentModelRef } from "@/src/core";
import { readSubjectNotebook, saveSubjectNotebookModel } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const snapshot = readSubjectNotebook((await params).id);
	return snapshot ? Response.json(snapshot) : Response.json({ error: "Không tìm thấy môn học." }, { status: 404 });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const body = await request.json().catch(() => null) as { model?: unknown } | null;
	const model = body?.model;
	if (model !== null && !isAgentModelRef(model)) return Response.json({ error: "Hãy chọn đúng nhà cung cấp và model biên soạn." }, { status: 400 });
	return saveSubjectNotebookModel((await params).id, model ?? undefined)
		? Response.json({ model }) : Response.json({ error: "Không tìm thấy môn học." }, { status: 404 });
}
