import { importLoginShellEnvironment } from "#src/login-shell-environment.ts";
import { disableServerAutostart, enableServerAutostart } from "#src/server-autostart.ts";
import { parseServerOptions, serverUsage } from "#src/server-options.ts";
import { MAX_TRANSFER_FILE_BYTES } from "#src/utils/transfer-limits.ts";
import { isVersionRequest, version } from "#src/version.ts";

async function main(): Promise<void> {
	const args = process.argv.slice(2);

	if (isVersionRequest(args)) {
		console.log(version);
	} else if (args[0] === "service" || args[0] === "autostart") {
		const installAction = args[0] === "service" ? "install" : "enable";
		const uninstallAction = args[0] === "service" ? "uninstall" : "disable";
		if (
			args.length !== 2 ||
			(args[1] !== installAction && args[1] !== uninstallAction)
		) {
			throw new Error("usage: pi-ui service install|uninstall");
		}
		if (args[1] === installAction) {
			await enableServerAutostart();
			console.log("pi-ui service installed and started");
		} else {
			await disableServerAutostart();
			console.log("pi-ui service stopped and uninstalled");
		}
	} else {
		await importLoginShellEnvironment();
		const options = parseServerOptions(args, {
			host: process.env.PI_UI_HOST,
			port: process.env.PI_UI_PORT,
		});
		if (options.help) {
			console.log(serverUsage);
		} else {
			const { disposeApp, fallback, routes } =
				await import("#src/server/lazy-app.ts");
			const server = Bun.serve({
				hostname: options.hostname,
				port: options.port,
				idleTimeout: 0,
				maxRequestBodySize: MAX_TRANSFER_FILE_BYTES,
				routes,
				fetch: fallback,
			});
			let stopping = false;
			const stop = async () => {
				if (stopping) return;
				stopping = true;
				// Event streams never finish, so a graceful stop would wait forever
				// and keep open pages on this process. Closing them makes pages
				// reconnect to the next server.
				await server.stop(true);
				await disposeApp();
			};
			process.once("SIGINT", () => void stop());
			process.once("SIGTERM", () => void stop());
			console.log(`pi-ui listening on ${server.url}`);
		}
	}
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
