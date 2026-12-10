import { restoreTrashedSession } from "@/src/server";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	return restoreTrashedSession((await params).id)
		? Response.json({ ok: true })
		: Response.json({ error: "Không tìm thấy phiên trong thùng rác." }, { status: 404 });
}
