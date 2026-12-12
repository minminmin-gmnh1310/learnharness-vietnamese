import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createPackage } = require("@electron/asar");
const { verifyWindowsPayload, verifyTree } = require("../scripts/verify-windows-payload.cjs");
const yaml = require("js-yaml");

test("Windows release verifies its app payload and ASAR and tolerates bundled library data", async () => {
	using temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "lh-windows-release-"));
	const app = path.join(temp.path, "win-unpacked");
	const shell = path.join(temp.path, "shell");
	function write(file: string, text = "fixture") {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, text);
	}
	write(path.join(app, "Elnope Harness.exe"));
	write(path.join(app, "resources/server/standalone/server.js"));
	write(path.join(app, "resources/server/standalone/node_modules/library/data/locale.js"));
	write(path.join(shell, "electron/main.cjs"));
	const archive = path.join(app, "resources", "app.asar");
	await createPackage(shell, archive);
	assert.doesNotThrow(() => verifyWindowsPayload(app));
	for (const relative of ["resources/server/standalone/data/chats/fixture.json", "resources/server/standalone/profile/nested/file",
		"resources/server/standalone/.env.production.local", "resources/auth.json", "resources/subscriptions-credentials.json.bak",
		"elnope-portable.json"]) {
		const fixture = path.join(app, relative);
		write(fixture);
		assert.throws(() => verifyTree(app), /sensitive path/);
		fs.unlinkSync(fixture);
		if (relative.includes("/data/")) {
			fs.rmdirSync(path.dirname(fixture));
			fs.rmdirSync(path.dirname(path.dirname(fixture)));
		}
		if (relative.includes("/profile/")) {
			fs.rmdirSync(path.dirname(fixture));
			fs.rmdirSync(path.dirname(path.dirname(fixture)));
		}
	}
	const link = path.join(app, "alias");
	fs.symlinkSync(shell, link, process.platform === "win32" ? "junction" : "dir");
	assert.throws(() => verifyTree(app), /links or junctions/);
	fs.unlinkSync(link);
	write(path.join(shell, "nested", "xai-credentials.json"));
	await createPackage(shell, archive);
	assert.throws(() => verifyWindowsPayload(app), /xai-credentials\.json/);
});

test("Windows-only workflow builds on tags or manual runs and only publishes the personal release assets", async () => {
	const read = (file: string) => yaml.load(fs.readFileSync(new URL(file, import.meta.url), "utf8"));
	const workflow = read("../.github/workflows/release-windows.yml");
	const existing = read("../.github/workflows/release.yml");
	const { getConfig } = require("app-builder-lib/out/util/config/config.js");
	const config = await getConfig(process.cwd(), "electron-builder.windows.yml");
	assert.deepEqual(workflow.on.push.tags, ["v*"]);
	assert.equal(workflow.on.workflow_dispatch.inputs.tag.required, false);
	assert.equal(workflow.jobs.release["runs-on"], "windows-latest");
	assert.equal(workflow.jobs.release.permissions.contents, "write");
	assert.match(workflow.jobs.release.if, /minminmin-gmnh1310\/learnharness-vietnamese/);
	assert.match(existing.jobs.quality.if, /amosblomqvist\/learnharness/);
	assert.equal(config.win.publish[0].owner, "minminmin-gmnh1310");
	assert.equal(config.win.publish[0].repo, "learnharness-vietnamese");
	assert.equal(config.win.artifactName, "Elnope-Harness-Setup-${version}.${ext}");
	assert.deepEqual(config.win.target, [{ target: "nsis", arch: ["x64"] }]);
	assert.equal(config.nsis.oneClick, true);
	const steps = workflow.jobs.release.steps as Array<{ run?: string }>;
	const buildStep = steps.findIndex(step => step.run === "npm run dist:win:exe");
	const verifyStep = steps.findIndex(step => step.run?.includes("verify-windows-installer.ps1"));
	const publishStep = steps.findIndex(step => step.run?.includes("gh release create"));
	assert.ok(buildStep >= 0 && verifyStep > buildStep && publishStep > verifyStep);
});
