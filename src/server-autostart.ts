import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";

import { isHomebrewPath } from "#src/update-check.ts";
import { outputCommand } from "#src/utils/command.ts";
import { isNotFound } from "#src/utils/fs-errors.ts";
import { operatingSystem } from "#src/utils/platform.ts";

const serviceName = "pi-ui";
const launchAgentLabel = "dev.pi.ui";
const windowsRunKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

/** Non-zero exit code that asks systemd/launchd to restart the service immediately. */
export const RESTART_EXIT_CODE = 75;

export type ServerAutostartPlatform = "linux" | "darwin" | "windows";

export type ServerAutostartConfig = {
	platform: ServerAutostartPlatform;
	executable: string;
	args?: readonly string[];
	home: string;
	uid?: number;
	transient?: boolean;
};

type ServerServiceStatus = Readonly<{
	installed: boolean;
	running: boolean;
	manager: "systemd" | "launchd" | "homebrew" | "windows-run";
}>;

type ServerRuntime = Readonly<{
	executable: string;
	script?: string;
	standalone: boolean;
}>;

export function serverAutostartConfig(
	platform = operatingSystem,
	runtime: ServerRuntime = currentServerRuntime(),
): ServerAutostartConfig {
	if (platform !== "linux" && platform !== "darwin" && platform !== "windows") {
		throw new Error(`server autostart is not supported on ${String(platform)}`);
	}
	const home = homedir();
	if (!home) throw new Error("could not determine the user home directory");
	const script = runtime.standalone ? undefined : runtime.script;
	if (!runtime.standalone && !script) {
		throw new Error("could not determine the pi-ui server script");
	}
	return {
		platform,
		executable: runtime.executable,
		args: script ? [script] : [],
		home,
		uid: platform === "darwin" ? process.getuid?.() : undefined,
		transient: script ? isBunxPath(script) : false,
	};
}

export async function enableServerAutostart(
	config = serverAutostartConfig(),
): Promise<void> {
	if (config.transient) {
		throw new Error(
			"bunx cannot install the background service. install pi-ui first with: bun i -g @hyperpuncher/pi-ui",
		);
	}
	switch (config.platform) {
		case "linux":
			await enableSystemdService(config);
			break;
		case "darwin":
			await enableLaunchAgent(config);
			break;
		case "windows":
			await enableWindowsAutostart(config);
			break;
	}
}

export async function disableServerAutostart(
	config = serverAutostartConfig(),
): Promise<void> {
	switch (config.platform) {
		case "linux":
			await disableSystemdService(config);
			await command("systemctl", ["--user", "daemon-reload"]);
			break;
		case "darwin":
			await disableLaunchAgent(config);
			break;
		case "windows":
			await disableWindowsAutostart(config);
			break;
	}
}

/** Restart an installed background service, returning false when none is installed. */
export async function restartServerService(
	config = serverAutostartConfig(),
): Promise<boolean> {
	switch (config.platform) {
		case "linux": {
			if (!(await Bun.file(systemdServicePath(config)).exists())) return false;
			await command("systemctl", ["--user", "restart", `${serviceName}.service`]);
			return true;
		}
		case "darwin":
			return await restartDarwinService(config);
		case "windows": {
			const status = await windowsServiceStatus(config);
			if (!status.installed && !status.running) return false;
			await stopWindowsServer(config);
			spawnDetachedWindowsServer(config);
			return true;
		}
	}
}

export async function serverServiceStatus(
	config = serverAutostartConfig(),
): Promise<ServerServiceStatus> {
	switch (config.platform) {
		case "linux": {
			const [installed, active] = await Promise.all([
				Bun.file(systemdServicePath(config)).exists(),
				outputCommand("systemctl", {
					args: ["--user", "is-active", "--quiet", `${serviceName}.service`],
				}),
			]);
			return { installed, running: active.success, manager: "systemd" };
		}
		case "darwin": {
			if (isHomebrewPath(config.executable)) {
				const list = await outputCommand("brew", { args: ["services", "list"] });
				const stdout = new TextDecoder().decode(list.stdout);
				const line = stdout
					.split("\n")
					.find((entry) => entry.trim().startsWith(`${serviceName} `));
				const running = Boolean(line && /\bstarted\b/i.test(line));
				return { installed: running, running, manager: "homebrew" };
			}
			const [installed, check] = await Promise.all([
				Bun.file(launchAgentPath(config)).exists(),
				outputCommand("launchctl", {
					args: ["print", `${launchDomain(config)}/${launchAgentLabel}`],
				}),
			]);
			const stdout = new TextDecoder().decode(check.stdout);
			const running = check.success && /state = running/i.test(stdout);
			return { installed, running, manager: "launchd" };
		}
		case "windows":
			return await windowsServiceStatus(config);
	}
}

/** True when systemd or launchd supervises the current server and will restart it on exit. */
export function isSupervisedService(
	platform: string = process.platform,
	env: Readonly<Record<string, string | undefined>> = process.env,
	cgroup?: string,
	pid: number = process.pid,
): boolean {
	if (platform === "darwin") {
		const job = env.XPC_SERVICE_NAME;
		return (
			job === launchAgentLabel ||
			job === "homebrew.mxcl.pi-ui" ||
			job === "sh.brew.pi-ui"
		);
	}
	if (platform === "linux") {
		if (env.SYSTEMD_EXEC_PID) {
			return env.SYSTEMD_EXEC_PID === String(pid);
		}
		const text = cgroup ?? readLinuxCgroup();
		return (
			text.includes(`/${serviceName}.service`) ||
			text.includes(`/homebrew.${serviceName}.service`)
		);
	}
	return false;
}

export function systemdService(config: ServerAutostartConfig): string {
	return `[Unit]
Description=pi-ui server
After=graphical-session.target
PartOf=graphical-session.target

[Service]
ExecStart=${serverCommand(config).map(systemdArgument).join(" ")}
Restart=on-failure
RestartSec=1

[Install]
WantedBy=graphical-session.target
`;
}

export function launchAgent(config: ServerAutostartConfig): string {
	const logs = `${config.home}/Library/Logs`;
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${launchAgentLabel}</string>
	<key>ProgramArguments</key>
	<array>
${serverCommand(config)
	.map((argument) => `\t\t<string>${Bun.escapeHTML(argument)}</string>`)
	.join("\n")}
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>StandardOutPath</key>
	<string>${Bun.escapeHTML(`${logs}/pi-ui.log`)}</string>
	<key>StandardErrorPath</key>
	<string>${Bun.escapeHTML(`${logs}/pi-ui.log`)}</string>
</dict>
</plist>
`;
}

export function windowsRunCommand(config: ServerAutostartConfig): string {
	const executable = powershellString(config.executable);
	const args = config.args ?? [];
	const argumentList = args.length
		? ` -ArgumentList @(${args.map((argument) => `'${powershellString(argument)}'`).join(", ")})`
		: "";
	return `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -FilePath '${executable}'${argumentList}"`;
}

async function enableSystemdService(config: ServerAutostartConfig): Promise<void> {
	const path = systemdServicePath(config);
	await writeConfig(path, systemdService(config));
	await command("systemctl", ["--user", "daemon-reload"]);
	await command("systemctl", ["--user", "reenable", `${serviceName}.service`]);
	await command("systemctl", ["--user", "restart", `${serviceName}.service`]);
}

async function disableSystemdService(config: ServerAutostartConfig): Promise<void> {
	await command(
		"systemctl",
		["--user", "disable", "--now", `${serviceName}.service`],
		true,
	);
	await removeIfPresent(systemdServicePath(config));
}

async function enableLaunchAgent(config: ServerAutostartConfig): Promise<void> {
	const path = launchAgentPath(config);
	await writeConfig(path, launchAgent(config));
	await command("launchctl", ["bootout", launchDomain(config), path], true);
	await command("launchctl", ["bootstrap", launchDomain(config), path]);
}

async function disableLaunchAgent(config: ServerAutostartConfig): Promise<void> {
	const path = launchAgentPath(config);
	await command("launchctl", ["bootout", launchDomain(config), path], true);
	await removeIfPresent(path);
}

async function restartDarwinService(config: ServerAutostartConfig): Promise<boolean> {
	if (isHomebrewPath(config.executable)) {
		await command("brew", ["services", "restart", serviceName]);
		return true;
	}
	const path = launchAgentPath(config);
	if (!(await Bun.file(path).exists())) return false;
	const domain = launchDomain(config);
	const kick = await outputCommand("launchctl", {
		args: ["kickstart", "-k", `${domain}/${launchAgentLabel}`],
	});
	if (!kick.success) {
		await command("launchctl", ["bootout", domain, path], true);
		await command("launchctl", ["bootstrap", domain, path]);
	}
	return true;
}

async function enableWindowsAutostart(config: ServerAutostartConfig): Promise<void> {
	await stopWindowsServer(config);
	await command("reg.exe", [
		"ADD",
		windowsRunKey,
		"/V",
		serviceName,
		"/T",
		"REG_SZ",
		"/D",
		windowsRunCommand(config),
		"/F",
	]);
	spawnDetachedWindowsServer(config);
}

function spawnDetachedWindowsServer(config: ServerAutostartConfig): void {
	const child = Bun.spawn(serverCommand(config), {
		stdin: "ignore",
		stdout: "ignore",
		stderr: "ignore",
		detached: true,
		windowsHide: true,
	});
	child.unref();
}

async function windowsServiceStatus(
	config: ServerAutostartConfig,
): Promise<ServerServiceStatus> {
	const [reg, proc] = await Promise.all([
		outputCommand("reg.exe", {
			args: ["QUERY", windowsRunKey, "/V", serviceName],
		}),
		outputCommand("powershell.exe", {
			args: [
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				`@(${windowsProcessFilter(config)}).Count`,
			],
		}),
	]);
	const count = Number.parseInt(new TextDecoder().decode(proc.stdout).trim(), 10);
	return {
		installed: reg.success,
		running: proc.success && Number.isFinite(count) && count > 0,
		manager: "windows-run",
	};
}

function readLinuxCgroup(): string {
	try {
		return readFileSync("/proc/self/cgroup", "utf8");
	} catch {
		return "";
	}
}

async function disableWindowsAutostart(config: ServerAutostartConfig): Promise<void> {
	await command("reg.exe", ["DELETE", windowsRunKey, "/V", serviceName, "/F"], true);
	await stopWindowsServer(config);
}

async function stopWindowsServer(config: ServerAutostartConfig): Promise<void> {
	await command("powershell.exe", [
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		`${windowsProcessFilter(config)} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
	]);
}

function windowsProcessFilter(config: ServerAutostartConfig): string {
	const executable = powershellString(config.executable);
	const scriptPath = config.args?.[0];
	const commandMatch = scriptPath
		? ` -and $_.CommandLine -and $_.CommandLine.Contains('${powershellString(scriptPath)}')`
		: "";
	return `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.ExecutablePath -eq '${executable}'${commandMatch} }`;
}

function currentServerRuntime(): ServerRuntime {
	return {
		executable: process.execPath,
		script: process.argv[1],
		standalone: Bun.isStandaloneExecutable,
	};
}

function isBunxPath(path: string): boolean {
	const normalized = path.replaceAll("\\", "/");
	return (
		normalized.includes("/.bun/install/cache/") ||
		/(?:^|\/)bunx-[^/]+\//.test(normalized)
	);
}

function serverCommand(config: ServerAutostartConfig): string[] {
	return [config.executable, ...(config.args ?? [])];
}

function systemdServicePath(config: ServerAutostartConfig): string {
	return `${config.home}/.config/systemd/user/${serviceName}.service`;
}

function launchAgentPath(config: ServerAutostartConfig): string {
	return `${config.home}/Library/LaunchAgents/${launchAgentLabel}.plist`;
}

function launchDomain(config: ServerAutostartConfig): string {
	if (config.uid === undefined) throw new Error("could not determine the user id");
	return `gui/${config.uid}`;
}

async function writeConfig(path: string, contents: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await Bun.write(path, contents);
}

async function removeIfPresent(path: string): Promise<void> {
	try {
		await Bun.file(path).delete();
	} catch (error) {
		if (!isNotFound(error)) throw error;
	}
}

async function command(
	name: string,
	args: string[],
	allowFailure = false,
): Promise<void> {
	const output = await outputCommand(name, { args });
	if (output.success || allowFailure) return;
	const message = new TextDecoder().decode(output.stderr).trim();
	throw new Error(`${name} failed${message ? `: ${message}` : ""}`);
}

function systemdArgument(value: string): string {
	let result = "";
	for (const byte of new TextEncoder().encode(value)) {
		const character = String.fromCharCode(byte);
		result += /[A-Za-z0-9/_.-]/.test(character)
			? character
			: `\\x${byte.toString(16).padStart(2, "0")}`;
	}
	return result;
}

function powershellString(value: string): string {
	return value.replaceAll("'", "''");
}
