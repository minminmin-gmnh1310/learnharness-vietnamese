import { syncSubjectGraph } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const result = await syncSubjectGraph(id);
	if (result.status === "completed") return Response.json({ summary: result.summary });
	if (result.status === "not_found") return Response.json({ error: "Không tìm thấy môn học." }, { status: 404 });
	return Response.json({ error: "Môn học đang đồng bộ Graph." }, { status: 409 });
}
