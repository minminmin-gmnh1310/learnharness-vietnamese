import { cleanupDocumentOnlyGraph } from "@/src/server";

export async function POST(request: Request) {
	const body = await request.json().catch(() => null);
	if (typeof body?.revision !== "string" || !/^[a-f0-9]{64}$/.test(body.revision)) {
		return Response.json({ error: "Hãy xác nhận danh sách mục cần dọn." }, { status: 400 });
	}
	const result = cleanupDocumentOnlyGraph(body.revision);
	return Response.json(result, { status: result.ok ? 200 : 409 });
}
