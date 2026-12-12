import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { BACKUP_DEFAULTS } from "../src/core/backup-settings.ts";
import { resolveAgentRoute } from "../src/core/agent-routing.ts";
import { STUDY_AGENT_ROLES, STUDY_MODES, STUDY_ROLE_EFFORTS, type StudyModelsSettings } from "../src/core/settings.ts";

const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "elnope-backup-test-"));
after(() => temp.remove());
const data = path.join(temp.path, "data");
const profile = path.join(temp.path, "profile");
const archiveDir = path.join(temp.path, "synced");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(profile, "auth.json");
for (const dir of [data, profile, archiveDir]) fs.mkdirSync(dir);

const { backups } = await import("../src/server/backup-runtime.ts");
const { createBackupService, isBackupDue } = await import("../src/server/backup.ts");
const { encodeBackupZip, decodeBackupZip } = await import("../src/server/backup-zip.ts");
const { createFileCache } = await import("../src/store/file-cache.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const statusRoute = await import("../app/api/backup/status/route.ts");
const runRoute = await import("../app/api/backup/run/route.ts");
const restoreRoute = await import("../app/api/backup/restore/route.ts");

const postRestore = (body: BodyInit, type: string, origin = "http://localhost") => restoreRoute.POST(new Request(
	"http://localhost/api/backup/restore", { method: "POST", body, headers: { "Content-Type": type, Origin: origin } }
));

test("writes managed ZIPs atomically, prunes only managed snapshots, omits credentials and honors the schedule", async () => {
	const clock = Date.UTC(2026, 11, 9, 9);
	let now = clock;
	const service = createBackupService({ dataDir: data, protectedPaths: [profile], readSettings, writeSettings, busy: () => false, now: () => now });
	assert.equal((await statusRoute.GET()).status, 200);
	assert.deepEqual((await backups.status()).settings, BACKUP_DEFAULTS);
	const chat = chatStore.createChat("Giải tích");
	const trashed = chatStore.createChat("Bài cũ");
	assert.ok(chatStore.trashChat(trashed.id));
	fs.writeFileSync(path.join(profile, "auth.json"), '{"EXAMPLE_API_KEY":"fixture-profile-only"}');
	fs.writeFileSync(path.join(data, ".env"), "EXAMPLE_API_KEY=fixture-data-env");
	fs.writeFileSync(path.join(data, "graph.json.tmp"), "fixture-temp");
	writeSettings({ version: 1, customProvider: { baseUrl: "https://example.invalid/v1", apiKey: "fixture-settings-key" },
		OPENAI_API_KEY: "fixture-settings-legacy" });
	const settings = service.configure({ enabled: true, directory: archiveDir, intervalHours: 24, maxSnapshots: 2 });
	assert.equal(isBackupDue(settings, now), true);
	assert.equal(await service.checkSchedule(), true);
	assert.equal(await service.checkSchedule(), false);
	const first = (await service.status()).snapshots[0]!;
	assert.match(first, /^elnope-backup-20261209-090000\.zip$/);
	const contents = await decodeBackupZip(fs.readFileSync(path.join(archiveDir, first)));
	assert.deepEqual([...contents.keys()].sort(), [
		`chats/${chat.id}.json`, "manifest.json", "settings.json",
		[...contents.keys()].find((name) => name.startsWith("trash/chats/"))!,
	].sort());
	const archivedSettings = contents.get("settings.json")!.toString();
	assert.match(archivedSettings, /example\.invalid/);
	assert.doesNotMatch(archivedSettings, /fixture-settings|backup.*synced/);
	const unrelated = ["other.zip", "elnope-backup-20000101-000000.zip", "elnope-backup-20261209-090000.zip.tmp"];
	for (const name of unrelated) fs.writeFileSync(path.join(archiveDir, name), "unrelated");
	now += 24 * 3_600_000;
	const [firstRun, secondRun] = await Promise.allSettled([service.run(), service.run()]);
	assert.equal(firstRun.status, "fulfilled");
	assert.equal(secondRun.status, "rejected");
	now += 1000;
	await service.run();
	const snapshots = (await service.status()).snapshots;
	assert.equal(snapshots.length, 2);
	assert.ok(!fs.existsSync(path.join(archiveDir, first)));
	assert.deepEqual(fs.readdirSync(archiveDir).sort(), [...snapshots, ...unrelated].sort());

	service.configure({ enabled: true, directory: path.join(temp.path, "not-mounted"), intervalHours: 24, maxSnapshots: 2 });
	assert.equal(await service.checkSchedule(), false);
	assert.match((await service.status()).settings.lastBackupError ?? "", /Không thể truy cập/);
	assert.throws(() => service.configure({ enabled: true, directory: profile, intervalHours: 24, maxSnapshots: 2 }), /thư mục riêng/);
});

test("validates both restore inputs before writing, rejects busy and cross-origin requests, and refreshes the store", async () => {
	const configured = await statusRoute.PUT(new Request("http://localhost/api/backup/status", {
		method: "PUT", body: JSON.stringify({ enabled: false, directory: archiveDir, intervalHours: 24, maxSnapshots: 7 }),
	}));
	assert.equal(configured.status, 200);
	assert.equal((await statusRoute.PUT(new Request("http://localhost", { method: "PUT", body: "{}" }))).status, 400);
	const chat = chatStore.createChat("Vở cũ");
	const created = await runRoute.POST();
	assert.equal(created.status, 200);
	const { snapshot } = await created.json() as { snapshot: string };
	const zip = fs.readFileSync(path.join(archiveDir, snapshot));
	const safety = path.join(temp.path, ".elnope-restore-safety");

	const manifestOnly = await encodeBackupZip(new Map([["manifest.json", (await decodeBackupZip(zip)).get("manifest.json")!]]));
	assert.equal((await postRestore(new Uint8Array(manifestOnly), "application/zip")).status, 400);
	const invalidSettings = await encodeBackupZip(new Map([
		["manifest.json", (await decodeBackupZip(zip)).get("manifest.json")!], ["settings.json", Buffer.from("[]")],
	]));
	assert.equal((await postRestore(new Uint8Array(invalidSettings), "application/zip")).status, 400);
	const traversal = await encodeBackupZip(new Map([["aaa/evil.json", Buffer.from("safe")]]));
	for (let at = traversal.indexOf("aaa/evil.json"); at >= 0; at = traversal.indexOf("aaa/evil.json", at + 1)) {
		traversal.write("../xevil.json", at);
	}
	assert.equal((await postRestore(new Uint8Array(traversal), "application/zip")).status, 400);
	assert.equal((await postRestore(JSON.stringify({ snapshot: "../outside.zip" }), "application/json")).status, 400);
	assert.equal((await postRestore(new Uint8Array(zip), "application/zip", "https://other.invalid")).status, 403);
	assert.ok(beginTurn(chat.id));
	try { assert.equal((await postRestore(new Uint8Array(zip), "application/zip")).status, 409); }
	finally { endTurn(chat.id); }
	assert.equal(fs.existsSync(safety), false);

	chatStore.renameChat(chat.id, "Vở mới");
	const extra = chatStore.createChat("Sẽ có trong bản cứu hộ");
	const cached = createFileCache<string>();
	const existing = path.join(data, ".env");
	assert.equal(cached.read(existing, () => "old cache"), "old cache");
	const result = await postRestore(JSON.stringify({ snapshot }), "application/json");
	assert.equal(result.status, 200, await result.clone().text());
	const { safetySnapshot } = await result.json() as { safetySnapshot: string };
	assert.equal(path.dirname(safetySnapshot), safety);
	const rescue = await decodeBackupZip(fs.readFileSync(safetySnapshot));
	assert.equal(JSON.parse(rescue.get(`chats/${extra.id}.json`)!.toString()).title, "Sẽ có trong bản cứu hộ");
	assert.equal(chatStore.getChat(chat.id)?.title, "Vở cũ");
	assert.equal(chatStore.getChat(extra.id), null);
	assert.equal(cached.read(existing, () => "new cache"), "new cache");
	assert.equal(fs.readFileSync(existing, "utf8"), "EXAMPLE_API_KEY=fixture-data-env");
	assert.equal(fs.readFileSync(path.join(profile, "auth.json"), "utf8"), '{"EXAMPLE_API_KEY":"fixture-profile-only"}');
	assert.equal(readSettings()?.backup?.directory, archiveDir);
	assert.equal((await postRestore(new Uint8Array(zip), "application/zip")).status, 200);
	assert.equal(fs.readdirSync(safety).length, 2);
});

test("backup and restore keep all study routes and GenZ Shop IDs without credentials", async () => {
	const service = createBackupService({ dataDir: data, protectedPaths: [profile], readSettings, writeSettings,
		busy: () => false, now: () => Date.UTC(2026, 11, 10, 9) });
	const studyModels: StudyModelsSettings = {};
	for (const mode of STUDY_MODES) {
		studyModels[mode] = Object.fromEntries(STUDY_AGENT_ROLES.map(role => [role, {
			provider: role === "background" ? "openrouter" : "genzshop",
			model: role === "background" ? `fixture/${mode}:free` : `genz-${mode}-${role}`,
			reasoningEffort: STUDY_ROLE_EFFORTS[mode][role],
		}]));
	}
	const genzshop = { manualModels: STUDY_MODES.flatMap(mode =>
		STUDY_AGENT_ROLES.filter(role => role !== "background").map(role => studyModels[mode]![role]!.model)) };
	writeSettings({ version: 1, studyModels, genzshop: { ...genzshop, apiKey: "secret-genzshop" },
		GENZSHOP_API_KEY: "secret-legacy", customProvider: { baseUrl: "https://example.invalid/v1", apiKey: "secret-custom" } });
	fs.writeFileSync(path.join(profile, "auth.json"), '{"GENZSHOP_API_KEY":"secret-profile"}');
	service.configure({ enabled: true, directory: archiveDir, intervalHours: 24, maxSnapshots: 5 });
	const { snapshots: before } = await service.status();
	await service.run();
	const { snapshots } = await service.status();
	const zip = fs.readFileSync(path.join(archiveDir, snapshots.find(name => !before.includes(name))!));
	const entries = await decodeBackupZip(zip);
	assert.ok([...entries.keys()].every(name => !name.startsWith("profile/")));
	assert.doesNotMatch([...entries.values()].map(entry => entry.toString()).join("\n"), /secret-(genzshop|legacy|custom|profile)/);
	const archived = JSON.parse(entries.get("settings.json")!.toString());
	assert.deepEqual(archived.studyModels, studyModels);
	assert.deepEqual(archived.genzshop, genzshop);
	writeSettings({ version: 1 });
	const restored = await postRestore(new Uint8Array(zip), "application/zip");
	assert.equal(restored.status, 200, await restored.clone().text());
	const settings = readSettings();
	assert.deepEqual(settings?.studyModels, studyModels);
	assert.deepEqual(settings?.genzshop, genzshop);
	assert.equal(fs.readFileSync(path.join(profile, "auth.json"), "utf8"), '{"GENZSHOP_API_KEY":"secret-profile"}');
	const { POST } = await import("../app/api/chats/route.ts");
	for (const mode of STUDY_MODES) {
		const response = await POST(new Request("http://localhost/api/chats", { method: "POST",
			body: JSON.stringify({ studyMode: mode, title: `Phiên ${mode}` }) }));
		assert.equal(response.status, 200);
		const session = chatStore.getChat((await response.json()).id);
		assert.equal(session?.settings?.studyMode, mode);
		for (const role of STUDY_AGENT_ROLES) {
			const slot = studyModels[mode]![role]!;
			assert.deepEqual(resolveAgentRoute({ role, studyMode: mode, settings }), {
				role, studyMode: mode, model: { provider: slot.provider, id: slot.model }, thinkingLevel: slot.reasoningEffort,
			});
		}
	}
});
