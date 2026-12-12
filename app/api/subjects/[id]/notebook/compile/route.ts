import { compileSubjectNotebook, SubjectNotebookError } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = await request.json().catch(() => null) as { force?: unknown } | null;
	try {
		return Response.json({ compiled: await compileSubjectNotebook(id, body?.force === true) });
	} catch (error) {
		if (error instanceof SubjectNotebookError) return Response.json({ error: error.message }, { status: error.status });
		return Response.json({ error: "Không biên soạn được vở ghi. Hãy kiểm tra model chạy nền rồi thử lại." }, { status: 502 });
	}
}
