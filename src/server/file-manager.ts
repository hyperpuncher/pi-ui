import { spawn } from "node:child_process";
import { win32 } from "node:path";
import { pathToFileURL } from "node:url";

import { openBrowser } from "#pi/utils/open-browser.js";
import { outputCommand } from "#src/utils/command.ts";
import { type OperatingSystem, operatingSystem } from "#src/utils/platform.ts";

function isLoopback(address: string): boolean {
	return (
		address === "localhost" ||
		address === "::1" ||
		address === "[::1]" ||
		address === "::ffff:127.0.0.1" ||
		/^127(?:\.\d{1,3}){3}$/.test(address)
	);
}

/** A loopback connection is local unless it is tunneled or proxied. */
export function canRevealFiles(
	request: Request,
	clientAddress: string | undefined,
): boolean {
	if (
		!clientAddress ||
		!isLoopback(clientAddress) ||
		!isLoopback(new URL(request.url).hostname)
	)
		return false;
	if (request.headers.has("forwarded") || request.headers.has("x-forwarded-for"))
		return false;
	if (operatingSystem === "linux") {
		return Boolean(
			(process.env.DISPLAY || process.env.WAYLAND_DISPLAY) && Bun.which("gdbus"),
		);
	}
	return true;
}

export function revealFileCommand(
	path: string,
	platform: OperatingSystem = operatingSystem,
	directory = false,
): [string, ...string[]] {
	if (platform === "darwin") return directory ? ["open", path] : ["open", "-R", path];
	if (platform === "windows") {
		const target = win32.normalize(path);
		return directory
			? ["explorer.exe", `"${target}"`]
			: ["explorer.exe", `/select,"${target}"`];
	}
	return [
		"gdbus",
		"call",
		"--session",
		"--dest",
		"org.freedesktop.FileManager1",
		"--object-path",
		"/org/freedesktop/FileManager1",
		"--method",
		"org.freedesktop.FileManager1.ShowItems",
		JSON.stringify([pathToFileURL(path).href]),
		"",
	];
}

export async function revealFile(path: string, directory: boolean): Promise<void> {
	if (operatingSystem === "windows") {
		// explorer.exe requires /select,"<path>" verbatim (no space after comma,
		// quotes only around the path), delegates to the running shell and exits
		// with code 1 even on success, and needs windowsHide: false for its GUI.
		const [command, ...args] = revealFileCommand(path, "windows", directory);
		await new Promise<void>((resolve, reject) => {
			const child = spawn(command, args, {
				stdio: "ignore",
				detached: true,
				windowsHide: false,
				windowsVerbatimArguments: true,
			});
			child.once("error", reject);
			child.once("spawn", () => {
				child.unref();
				resolve();
			});
		});
		return;
	}
	if (directory) {
		openBrowser(path);
		return;
	}
	const [command, ...args] = revealFileCommand(path);
	const output = await outputCommand(command, { args, timeout: 5_000 });
	if (!output.success) throw new Error("Could not open the file manager.");
}
