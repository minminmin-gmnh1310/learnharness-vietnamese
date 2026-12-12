/** Dev shell readiness and the REAL main-process boot path, without a display. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempDisposableSync, promises, readFileSync } from "node:fs";
import * as http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { GET as health } from "../app/api/health/route";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8"), mainRequire = createRequire(mainFile);
type Options = { signal?: AbortSignal; timeoutMs?: number; retryMs?: number };
const waitForDevServer = (url: string, options?: Options): Promise<void> => mainRequire("./dev-server-readiness.cjs").waitForDevServer(url, options);
const short = { timeoutMs: 200, retryMs: 10 };
async function endpoint(reply: http.RequestListener, test: (url: string, idle: () => Promise<void>) => Promise<void>) {
	const server = http.createServer(reply), sockets = new Set<Socket>();
	server.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
	try {
		await test(url, async () => {
			const deadline = Date.now() + 1000;
			while (sockets.size && Date.now() < deadline) await delay(10);
			assert.equal(sockets.size, 0, "readiness left an HTTP connection open");
		});
	} finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

describe("development server readiness", () => {
	it("accepts a running server and stops probing after success", async () => {
		let requests = 0;
		await endpoint((_req, res) => { requests++; res.end("ready"); }, async (url, idle) => {
			await waitForDevServer(url, { ...short, timeoutMs: 2000 }); await idle(); await delay(40);
			assert.equal(requests, 1);
		});
	});
	it("waits for a server that starts after the shell (the cold core-build race)", async () => {
		const server = http.createServer((_req, res) => res.end("ready"));
		await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as AddressInfo).port;
		await new Promise<void>(resolve => server.close(() => resolve()));
		let ready = false;
		const waiting = waitForDevServer(`http://127.0.0.1:${port}/`, { timeoutMs: 2000, retryMs: 10 }).then(() => { ready = true; });
		try {
			await delay(40); assert.equal(ready, false);
			await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve)); await waiting;
		} finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
	});
	it("allows a cold route to compile without repeated requests, and accepts its development error page", async () => {
		let respond!: () => void, started!: () => void, requests = 0;
		const received = new Promise<void>(resolve => { started = resolve; });
		await endpoint((_req, res) => { requests++; respond = () => { res.writeHead(500); res.end("Next development error overlay"); }; started(); }, async (url, idle) => {
			let ready = false;
			const waiting = waitForDevServer(url, { timeoutMs: 2000, retryMs: 10 }).then(() => { ready = true; });
			await received; await delay(40); assert.equal(ready, false); assert.equal(requests, 1);
			respond(); await waiting; await idle();
		});
	});
	it("bounds hung connections by the TOTAL deadline and cleans up without further retries", async () => {
		let requests = 0;
		await endpoint(() => { requests++; }, async (url, idle) => {
			const start = Date.now();
			await assert.rejects(waitForDevServer(url, short), /Development server .* did not respond within 200ms/);
			assert.ok(Date.now() - start < 2000); await idle(); await delay(40); assert.equal(requests, 1);
		});
	});
	it("times out a refused connection with an actionable endpoint and last cause", async () => {
		await endpoint((_req, res) => res.end(), async url => {
			// Use an unbound local port, without assuming any fixed port is free.
			const reserve = http.createServer(); await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve));
			const absent = url.replace(new URL(url).port, String((reserve.address() as AddressInfo).port));
			await new Promise<void>(resolve => reserve.close(() => resolve()));
			await assert.rejects(waitForDevServer(absent, short), (error: Error) => {
				assert.ok(error.message.includes(absent)); assert.match(String(error.cause), /ECONNREFUSED/); return true;
			});
		});
	});
	it("cancels active requests and retry timers when the application quits", async () => {
		const controller = new AbortController(); let started!: () => void, requests = 0;
		const received = new Promise<void>(resolve => { started = resolve; });
		await endpoint(() => { requests++; started(); }, async (url, idle) => {
			const waiting = waitForDevServer(url, { signal: controller.signal, ...short, timeoutMs: 2000 });
			await received; controller.abort(new Error("application quit"));
			await assert.rejects(waiting, /application quit/); await idle(); await delay(40); assert.equal(requests, 1);
		});
	});
	it("cancels a scheduled retry after a connection reset", async () => {
		const controller = new AbortController(); let started!: () => void, requests = 0;
		const received = new Promise<void>(resolve => { started = resolve; });
		await endpoint((_req, res) => { requests++; res.destroy(); started(); }, async (url, idle) => {
			const waiting = waitForDevServer(url, { signal: controller.signal, timeoutMs: 2000, retryMs: 200 });
			await received; await delay(30); controller.abort(new Error("quit during retry"));
			await assert.rejects(waiting, /quit during retry/); await idle(); await delay(250); assert.equal(requests, 1);
		});
	});
	it("does not contact the endpoint after an already-cancelled startup", async () => {
		const controller = new AbortController(); controller.abort(new Error("already quit")); let requests = 0;
		await endpoint(() => { requests++; }, async url => {
			await assert.rejects(waitForDevServer(url, { signal: controller.signal }), /already quit/); await delay(40); assert.equal(requests, 0);
		});
	});
});

function boot(dataDir?: string) {
	let ready!: () => void, fail!: (error: Error) => void;
	const readiness = new Promise<void>((resolve, reject) => { ready = resolve; fail = reject; });
	const windows: string[] = [], exits: number[] = [], logs: string[] = [], probes: { url: string; signal: AbortSignal }[] = [];
	const menu = new Map<string, () => void>();
	const requests = new Map<string, (event: unknown) => Promise<unknown>>();
	const opened: string[] = [];
	const logFiles: string[] = [], logWrites: string[] = [];
	const diskLog = Object.assign(new EventEmitter(), {
		destroyed: false, write: (line: string) => logWrites.push(line),
		end() { diskLog.destroyed = true; diskLog.emit("close"); },
	});
	let quits = 0;
	const allWindows: FakeWindow[] = [];
	let focused: FakeWindow | null = null;
	const app = Object.assign(new EventEmitter(), {
		setName() {}, getPath: () => "/fixture/LearnHarness", setPath() {}, requestSingleInstanceLock: () => false,
		quit() { quits++; }, whenReady: async () => {}, exit: (code: number) => exits.push(code), isPackaged: false,
	});
	class FakeWindow extends EventEmitter {
		zoom = 1;
		webContents = Object.assign(new EventEmitter(), {
			mainFrame: { url: "http://localhost:3000" }, setWindowOpenHandler() {}, send() {},
			getZoomFactor: () => this.zoom, setZoomFactor: (factor: number) => { this.zoom = factor; },
		});
		constructor() { super(); allWindows.push(this); }
		static getFocusedWindow() { return focused; }
		static getAllWindows() { return allWindows; }
		static fromWebContents(sender: unknown) { return allWindows.find(win => win.webContents === sender); }
		loadURL(url: string) { windows.push(url); }
	}
	const electron = {
		app, BrowserWindow: FakeWindow, nativeTheme: { themeSource: "system" },
		ipcMain: Object.assign(new EventEmitter(), { handle: (channel: string, handler: (event: unknown) => Promise<unknown>) => requests.set(channel, handler) }),
		Menu: { buildFromTemplate(template: { submenu?: { label?: string; click?: () => void }[] }[]) {
			for (const item of template.flatMap(item => item.submenu ?? [])) if (item.label && item.click) menu.set(item.label, item.click);
		}, setApplicationMenu() {} },
		shell: { async openPath(folder: string) { assert.ok(existsSync(folder)); opened.push(folder); return ""; } },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
	};
	const context = {
		require: (id: string) => id === "electron" ? electron : id === "node:fs" ? {
			mkdirSync() {}, createWriteStream(file: string) { logFiles.push(file); return diskLog; }, promises,
		}
			: id === "./appearance-chrome.cjs" ? { ...mainRequire(id), readAppearance: () => ({ mode: "dark", background: "#141414" }) }
			: id === "./dev-server-readiness.cjs" ? { waitForDevServer: (url: string, { signal }: { signal: AbortSignal }) => {
				probes.push({ url, signal }); signal.addEventListener("abort", () => fail(signal.reason), { once: true }); return readiness;
			} } : mainRequire(id),
		process: Object.assign(new EventEmitter(), { platform: "darwin", argv: [], env: { LH_DEV_URL: "http://localhost:3000", LH_DATA_DIR: dataDir } }),
		__dirname: dirname(mainFile), AbortController, URL, setTimeout, clearTimeout,
		console: { log: (line: string) => logs.push(line) },
	};
	runInNewContext(mainSource, context, { filename: mainFile });
	const done = runInNewContext("main()", context) as Promise<void>;
	const probeHealth = runInNewContext("(url, secret) => { desktopAPISecret = secret; return waitUntilUp(url, 1000); }", context) as (url: string, secret: string) => Promise<void>;
	return { app, windows, exits, logs, probes, ready, fail, done, allWindows, opened, menu, requests, probeHealth, logFiles, logWrites, diskLog,
		get quits() { return quits; },
		focus: (win: FakeWindow | null) => { focused = win; }, newWindow: () => new FakeWindow() };
}

describe("real Electron main dev startup wiring", () => {
	it("does not create/load the window until readiness, and detaches its temporary quit listener", async () => {
		const f = boot(); await delay(0);
		assert.equal(f.probes.length, 1); assert.equal(f.probes[0]!.url, "http://localhost:3000"); assert.deepEqual(f.windows, []);
		f.ready(); await f.done;
		assert.deepEqual(f.windows, ["http://localhost:3000"]); assert.deepEqual(f.exits, []);
		assert.equal(f.app.listenerCount("before-quit"), 1, "only the existing server cleanup listener should remain");
	});
	it("logs and exits unsuccessfully on readiness failure instead of creating an empty window", async () => {
		const f = boot(); await delay(0); assert.equal(f.probes.length, 1);
		f.fail(new Error("Development server http://localhost:3000 did not respond within 30000ms")); await f.done;
		assert.deepEqual(f.windows, []); assert.deepEqual(f.exits, [1]);
		assert.ok(f.logs.some(line => /dev server startup failed:.*did not respond within 30000ms/.test(line)));
		assert.equal(f.app.listenerCount("before-quit"), 1);
	});
	it("user quit aborts startup without a new window or failure exit", async () => {
		const f = boot(); await delay(0); assert.equal(f.probes.length, 1);
		f.app.emit("before-quit"); await f.done;
		assert.equal(f.probes[0]!.signal.aborted, true); assert.deepEqual(f.windows, []); assert.deepEqual(f.exits, []);
		assert.equal(f.app.listenerCount("before-quit"), 1);
	});
	it("does not open a window if quit races the successful response", async () => {
		const f = boot(); await delay(0); assert.equal(f.probes.length, 1);
		f.ready(); f.app.emit("before-quit"); await f.done;
		assert.deepEqual(f.windows, []); assert.deepEqual(f.exits, []);
	});
	it("creates the missing Plugins folder only for a trusted window", async () => {
		using temp = mkdtempDisposableSync(join(tmpdir(), "lh-test-plugins-folder-"));
		const f = boot(temp.path);
		await delay(0); f.ready(); await f.done;
		const folder = join(temp.path, "plugins");
		const open = f.requests.get("lh:plugins:open-folder")!;
		const sender = f.allWindows[0]!.webContents;
		assert.equal(existsSync(folder), false);
		await assert.rejects(open({ sender, senderFrame: { url: sender.mainFrame.url } }), /Untrusted desktop request/);
		assert.equal(existsSync(folder), false);
		await open({ sender, senderFrame: sender.mainFrame });
		assert.ok((await promises.lstat(folder)).isDirectory());
		assert.deepEqual(f.opened, [folder]);
	});
	it("applies zoom to the focused window, falls back to the first, and does nothing with no windows", async () => {
		const f = boot();
		await delay(0); f.ready(); await f.done;
		const first = f.allWindows[0]!, focused = f.newWindow();
		const actual = f.menu.get("Actual Size")!, up = f.menu.get("Zoom In")!, down = f.menu.get("Zoom Out")!;
		f.focus(focused);
		up();
		assert.ok(focused.zoom > 1);
		assert.equal(first.zoom, 1);
		actual();
		assert.equal(focused.zoom, 1);
		f.focus(null);
		down();
		assert.ok(first.zoom < 1);
		f.allWindows.splice(0);
		for (const action of [actual, up, down]) assert.doesNotThrow(action);
	});
});

it("checks the protected health route and retries a non-200 response without rendering a page", async () => {
	const f = boot(); await delay(0); f.ready(); await f.done;
	const requests: [string | undefined, string | string[] | undefined][] = [];
	await endpoint((req, res) => {
		requests.push([req.url, req.headers["x-learnharness-desktop"]]);
		res.writeHead(requests.length === 1 ? 503 : 200).end();
	}, async url => { await f.probeHealth(url, "test-capability"); });
	assert.deepEqual(requests, [["/api/health", "test-capability"], ["/api/health", "test-capability"]]);
	const response = health();
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
	assert.deepEqual(await response.json(), { ok: true });
});

it("uses one async log stream and closes it on quit", async () => {
	const f = boot(); await delay(0); f.ready(); await f.done;
	assert.equal(f.logFiles.length, 1);
	assert.ok(f.logWrites.length > 0);
	const quitsBeforeClosing = f.quits;
	let delayed = false;
	f.app.emit("will-quit", { preventDefault() { delayed = true; } });
	assert.equal(delayed, true);
	assert.equal(f.diskLog.destroyed, true);
	assert.equal(f.quits, quitsBeforeClosing + 1);
});
