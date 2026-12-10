import { permanentlyDeleteTrashedSession } from "@/src/server";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	return permanentlyDeleteTrashedSession((await params).id)
		? Response.json({ ok: true })
		: Response.json({ error: "Không tìm thấy phiên trong thùng rác." }, { status: 404 });
}
