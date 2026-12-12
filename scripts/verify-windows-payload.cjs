const fs = require("node:fs");
const path = require("node:path");
const asar = require("@electron/asar");

function sensitivePath(relativePath) {
	const parts = relativePath.toLowerCase().split(/[\\/]+/);
	return parts.some((name, index) =>
		(name === "data" && !parts.slice(0, index).includes("node_modules")) ||
		name === "profile" ||
		/^(?:\.env(?:\.|$)|auth\.json(?:\.|$)|.*-credentials\.json(?:\.|$)|(?:api-keys|elnope-portable)\.json(?:\.|$))/.test(name) ||
		/^(?:mistakes\.jsonl|subjects\.json|settings\.json|graph\.json)(?:\.|$)/.test(name) && !parts.includes("node_modules")
	);
}

function assertSafe(relative) {
	if (sensitivePath(relative)) throw new Error(`Refusing to ship sensitive path: ${relative}`);
}

function verifyTree(root) {
	function walk(directory, relative = "") {
		for (const name of fs.readdirSync(directory)) {
			const child = path.join(directory, name);
			const label = path.join(relative, name);
			assertSafe(label);
			const stat = fs.lstatSync(child);
			if (stat.isSymbolicLink()) throw new Error(`Refusing to ship links or junctions: ${label}`);
			if (stat.isDirectory()) walk(child, label);
			else if (!stat.isFile()) throw new Error(`Unexpected payload entry: ${label}`);
		}
	}
	const rootStat = fs.lstatSync(root);
	if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("The payload root must be a real directory.");
	walk(root);
}

function verifyWindowsPayload(root) {
	verifyTree(root);
	const archive = path.join(root, "resources", "app.asar");
	for (const relative of ["Elnope Harness.exe", "resources/server/standalone/server.js"]) {
		if (!fs.statSync(path.join(root, relative)).isFile()) throw new Error(`Missing Windows payload file: ${relative}`);
	}
	asar.uncache(archive);
	const entries = asar.listPackage(archive).map(entry => entry.replace(/^[\\/]+/, ""));
	if (!entries.some(entry => entry.replaceAll("\\", "/") === "electron/main.cjs")) throw new Error("Missing Electron entry in app.asar.");
	for (const entry of entries) {
		assertSafe(entry);
		if (asar.statFile(archive, entry, false).link) throw new Error(`Refusing to ship a link in app.asar: ${entry}`);
	}
	console.log("[verify-windows] staged app and app.asar passed data, credentials and junction checks.");
}

if (require.main === module) verifyWindowsPayload(path.resolve(process.argv[2] ?? "release/windows/win-unpacked"));
module.exports = { verifyWindowsPayload, verifyTree, sensitivePath };
