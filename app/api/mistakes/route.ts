import { mistakeList } from "@/src/server";

export function GET() {
	return Response.json(mistakeList());
}
