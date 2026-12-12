import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import yaml from "js-yaml";
import payloadVerifier from "./verify-windows-payload.cjs";

const root = fs.realpathSync(path.join(import.meta.dirname, ".."));
const output = path.join(root, "release", "windows");
const scratchParent = fs.realpathSync(os.tmpdir());
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
if (process.platform !== "win32") throw new Error("Run this Windows installer build on Windows.");
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error("package.json has an invalid release version.");
if (fs.readdirSync(root).some(name => /^\.env(?:\.|$)/i.test(name) && !/\.example$/i.test(name))) {
	throw new Error("A private .env file is present. Build the installer from a clean checkout.");
}
for (const directory of [path.join(root, ".next"), path.dirname(output)]) {
	if (fs.existsSync(directory) && (fs.realpathSync(directory) !== directory || !fs.lstatSync(directory).isDirectory())) {
		throw new Error("Build directories must be real project directories.");
	}
}
if (fs.existsSync(output)) throw new Error("Move aside the previous release/windows output before building a new installer.");
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run this through npm run dist:win:exe.");
const installer = `Elnope-Harness-Setup-${version}.exe`;
const scratch = fs.mkdtempSync(path.join(scratchParent, "elnope-windows-build-"));

// Do not expose local provider keys, publishing tokens, or NEXT_PUBLIC_*
// overrides to the compiler. Keep only the Windows/tool discovery environment.
const systemNames = new Set("PATH PATHEXT SYSTEMROOT WINDIR SYSTEMDRIVE COMSPEC LOCALAPPDATA APPDATA USERPROFILE HOMEDRIVE HOMEPATH COMPUTERNAME USERNAME PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 PROGRAMDATA CI NPM_CONFIG_CACHE".split(" "));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => systemNames.has(key.toUpperCase())));
Object.assign(env, {
	TEMP: scratch, TMP: scratch, NEXT_TELEMETRY_DISABLED: "1", LH_DISABLE_SCHEDULED_BACKUP: "1",
	LH_DATA_DIR: path.join(scratch, "data"), LH_AUTH_FILE: path.join(scratch, "profile", "auth.json"),
	NODE_OPTIONS: "--max-old-space-size=8192", CSC_IDENTITY_AUTO_DISCOVERY: "false",
});

function run(script, ...args) {
	const child = spawnSync(process.execPath, [script, ...args], { cwd: root, env, stdio: "inherit" });
	if (child.error) throw child.error;
	if (child.status !== 0) throw new Error(`${script} exited with ${child.status ?? child.signal}`);
}

try {
	run(npm, "run", "build");
	run("scripts/build-server.mjs");
	payloadVerifier.verifyTree(path.join(root, ".next", "standalone"));
	run("scripts/smoke-server.mjs");
	run("node_modules/electron-builder/out/cli/cli.js", "--config", "electron-builder.windows.yml", "--win", "nsis", "--x64", "--publish", "never");
	payloadVerifier.verifyWindowsPayload(path.join(output, "win-unpacked"));
	const updater = yaml.load(fs.readFileSync(path.join(output, "win-unpacked", "resources", "app-update.yml"), "utf8"));
	if (updater.provider !== "github" || updater.owner !== "minminmin-gmnh1310" || updater.repo !== "learnharness-vietnamese") {
		throw new Error("The packaged updater must use the personal release repository.");
	}
	const sha256 = createHash("sha256"), sha512 = createHash("sha512");
	const executable = path.join(output, installer);
	for await (const chunk of fs.createReadStream(executable)) { sha256.update(chunk); sha512.update(chunk); }
	const digest = sha512.digest("base64");
	const feed = yaml.load(fs.readFileSync(path.join(output, "latest.yml"), "utf8"));
	if (feed.version !== version || feed.path !== installer || feed.sha512 !== digest ||
		!feed.files?.some(file => file.url === installer && file.sha512 === digest)) {
		throw new Error("Windows update metadata does not match the verified installer.");
	}
	if (!fs.statSync(path.join(output, installer + ".blockmap")).isFile()) throw new Error("Missing installer blockmap.");
	fs.writeFileSync(path.join(output, "SHA256SUMS.txt"), `${sha256.digest("hex")}  ${installer}\n`);
	console.log(`[dist:win:exe] ${executable}`);
} finally {
	if (fs.realpathSync(scratch) !== scratch || path.dirname(scratch) !== scratchParent) throw new Error("Unsafe build temp path.");
	fs.rmSync(scratch, { recursive: true, force: true });
}
