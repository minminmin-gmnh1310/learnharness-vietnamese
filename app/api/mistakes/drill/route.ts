import { createMistakeReview, gradeMistakeReview, MistakeReviewError } from "@/src/server";

function failure(error: unknown) {
	if (error instanceof MistakeReviewError) return Response.json({ error: error.message }, { status: error.status });
	return Response.json({ error: "Chưa hoàn tất được câu ôn. Hãy thử lại." }, { status: 502 });
}

export async function POST(request: Request) {
	const body = await request.json().catch(() => null) as { mistakeId?: string; revisit?: boolean } | null;
	if (typeof body?.mistakeId !== "string" || !body.mistakeId.trim()) {
		return Response.json({ error: "Hãy chọn một lỗi để ôn." }, { status: 400 });
	}
	try {
		return Response.json(await createMistakeReview(body.mistakeId, body.revisit === true, request.signal));
	} catch (error) { return failure(error); }
}

export async function PUT(request: Request) {
	const body = await request.json().catch(() => null) as { id?: string; selection?: number } | null;
	const selection = body?.selection;
	if (typeof body?.id !== "string" || typeof selection !== "number" || !Number.isInteger(selection) || selection < 0 || selection > 3) {
		return Response.json({ error: "Hãy chọn một đáp án hợp lệ." }, { status: 400 });
	}
	try { return Response.json(gradeMistakeReview(body.id, selection)); }
	catch (error) { return failure(error); }
}
