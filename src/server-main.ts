import { runUpdateCommand } from "#src/cli-update.ts";
import { importLoginShellEnvironment } from "#src/login-shell-environment.ts";
import { cleanupOldExecutable } from "#src/self-update.ts";
import {
	disableServerAutostart,
	enableServerAutostart,
	isSupervisedService,
	RESTART_EXIT_CODE,
	restartServerService,
	serverServiceStatus,
} from "#src/server-autostart.ts";
import { parseServerOptions, serverUsage } from "#src/server-options.ts";
import { MAX_TRANSFER_FILE_BYTES } from "#src/utils/transfer-limits.ts";
import { isVersionRequest, version } from "#src/version.ts";

const restartBindRetries = 20;
const restartBindDelayMs = 150;

async function main(): Promise<void> {
	const args = process.argv.slice(2);

	if (isVersionRequest(args)) {
		console.log(version);
		return;
	}

	if (Bun.isStandaloneExecutable) {
		void cleanupOldExecutable();
	}

	if (args[0] === "update") {
		await runUpdateCommand(args.slice(1));
		return;
	}

	if (args[0] === "service" || args[0] === "autostart") {
		await runServiceCommand(args);
		return;
	}

	await startServer(args);
}

async function startServer(args: readonly string[]): Promise<void> {
	await importLoginShellEnvironment();
	const options = parseServerOptions(args, {
		host: process.env.PI_UI_HOST,
		port: process.env.PI_UI_PORT,
	});
	if (options.help) {
		console.log(serverUsage);
		return;
	}

	const { disposeApp, fallback, routes, setServerRestartHandler } =
		await import("#src/server/lazy-app.ts");
	const restarting = process.env.PI_UI_RESTARTING === "1";
	delete process.env.PI_UI_RESTARTING;

	const server = await serveWithRestartRetry(
		{
			hostname: options.hostname,
			port: options.port,
			idleTimeout: 0,
			maxRequestBodySize: MAX_TRANSFER_FILE_BYTES,
			routes,
			fetch: fallback,
		},
		restarting,
	);
	let stopping = false;
	const shutdown = async (): Promise<boolean> => {
		if (stopping) return false;
		stopping = true;
		// Event streams never finish, so a graceful stop would wait forever
		// and keep open pages on this process. Closing them makes pages
		// reconnect to the next server.
		await server.stop(true);
		await disposeApp();
		return true;
	};
	setServerRestartHandler(async () => {
		if (!(await shutdown())) return;
		if (isSupervisedService()) {
			process.exit(RESTART_EXIT_CODE);
		}
		spawnReplacementProcess(args);
		process.exit(0);
	});
	process.once("SIGINT", () => void shutdown());
	process.once("SIGTERM", () => void shutdown());
	console.log(`pi-ui listening on ${server.url}`);
}

const serviceUsage = "usage: pi-ui service install|uninstall|restart|status";

function resolveServiceAction(args: readonly string[]): string | undefined {
	if (args.length !== 2) return undefined;
	if (args[0] !== "autostart") return args[1];
	if (args[1] === "enable") return "install";
	if (args[1] === "disable") return "uninstall";
	return undefined;
}

async function runServiceCommand(args: readonly string[]): Promise<void> {
	switch (resolveServiceAction(args)) {
		case "install":
			await enableServerAutostart();
			console.log("pi-ui service installed and started");
			return;
		case "uninstall":
			await disableServerAutostart();
			console.log("pi-ui service stopped and uninstalled");
			return;
		case "restart": {
			if (!(await restartServerService())) {
				throw new Error(
					"pi-ui service is not installed. run `pi-ui service install` first",
				);
			}
			console.log("pi-ui service restarted");
			return;
		}
		case "status": {
			const status = await serverServiceStatus();
			const state = status.running
				? "running"
				: status.installed
					? "stopped"
					: "not installed";
			console.log(`pi-ui service (${status.manager}): ${state}`);
			return;
		}
		default:
			throw new Error(serviceUsage);
	}
}

async function serveWithRestartRetry<T extends Parameters<typeof Bun.serve>[0]>(
	config: T,
	restarting: boolean,
): Promise<ReturnType<typeof Bun.serve>> {
	const attempts = restarting ? restartBindRetries : 1;
	for (let attempt = 1; ; attempt += 1) {
		try {
			return Bun.serve(config);
		} catch (error) {
			if (attempt >= attempts || !isAddressInUse(error)) throw error;
			await Bun.sleep(restartBindDelayMs);
		}
	}
}

function isAddressInUse(error: ErrorOptions["cause"]): boolean {
	if (!(error instanceof Error)) return false;
	const code = "code" in error ? error.code : undefined;
	return code === "EADDRINUSE" || error.message.includes("EADDRINUSE");
}

function spawnReplacementProcess(args: readonly string[]): void {
	const entry = process.argv[1];
	const cmd =
		Bun.isStandaloneExecutable || !entry
			? [process.execPath, ...args]
			: [process.execPath, entry, ...args];
	const inheritStdio = process.platform !== "win32" && Boolean(process.stdout.isTTY);
	const child = Bun.spawn(cmd, {
		env: { ...process.env, PI_UI_RESTARTING: "1" },
		stdin: "ignore",
		stdout: inheritStdio ? "inherit" : "ignore",
		stderr: inheritStdio ? "inherit" : "ignore",
		detached: true,
		windowsHide: true,
	});
	child.unref();
}

process.on("unhandledRejection", (error) => {
	console.error("Unhandled rejection", error);
});
process.on("uncaughtException", (error) => {
	console.error("Unhandled error", error);
});

main().catch((cause) => {
	console.error(cause);
	process.exitCode = 1;
});
