import { compileSubjectNotebook, SubjectNotebookError } from "@/src/server";
import { isAgentModelRef } from "@/src/core";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = await request.json().catch(() => null) as { force?: unknown; model?: unknown } | null;
	const model = body?.model;
	if (model !== undefined && !isAgentModelRef(model)) return Response.json({ error: "Hãy chọn đúng nhà cung cấp và model biên soạn." }, { status: 400 });
	try {
		return Response.json({ compiled: await compileSubjectNotebook(id, { force: body?.force === true, model }) });
	} catch (error) {
		if (error instanceof SubjectNotebookError) return Response.json({ error: error.message }, { status: error.status });
		return Response.json({ error: "Không biên soạn được vở ghi. Hãy kiểm tra model đã chọn rồi thử lại." }, { status: 502 });
	}
}
