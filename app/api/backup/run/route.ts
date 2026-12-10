import { backupHttp } from "@/src/server";

export function POST() {
	return backupHttp.run();
}
