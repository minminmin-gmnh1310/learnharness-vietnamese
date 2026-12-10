import { emptyChatTrash, listTrashedSessions } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return Response.json({ chats: listTrashedSessions() });
}

export function DELETE() {
	return Response.json({ removed: emptyChatTrash() });
}
