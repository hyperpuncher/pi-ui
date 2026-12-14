import { test } from "bun:test";

import { UpdateController } from "#src/server/update-controller.ts";
import type { AvailableUpdate } from "#src/update-check.ts";
import { assertEquals } from "#testing/assertions";

const sampleStandaloneUpdate: AvailableUpdate = {
	status: "available",
	currentVersion: "0.79.0",
	latestVersion: "0.80.0",
	releaseUrl: "https://github.com/hyperpuncher/pi-ui/releases/tag/v0.80.0",
	channel: "standalone",
	canAutoUpdate: true,
	upgradeCommand: "pi-ui update",
	asset: { name: "pi-ui-windows-x64.tar.zst", sha256: "a".repeat(64) },
};

test("auto mode downloads standalone updates and restarts once idle", async () => {
	const states: string[] = [];
	let activeClients = true;
	let runningSessions = false;
	let restarts = 0;

	const controller = new UpdateController({
		mode: "auto",
		channel: "standalone",
		runningVersion: "0.79.0",
		onUpdate: (update) => states.push(update.status),
		onRestart: async () => {
			restarts += 1;
		},
		hasActiveClients: () => activeClients,
		hasRunningSessions: () => runningSessions,
		checkRemote: async () => sampleStandaloneUpdate,
		installUpdate: async () => {},
		idleGraceMs: 10,
		restartFlushMs: 0,
		autoUpdateDisabled: false,
		updateCheckDisabled: false,
	});

	await controller.checkNow();
	// Wait for background install to finish.
	await Bun.sleep(20);
	assertEquals(states, ["available", "downloading", "ready"]);
	assertEquals(restarts, 0);

	// Still blocked if a session is running when tabs close.
	activeClients = false;
	runningSessions = true;
	controller.notifyAllClientsDisconnected();
	await Bun.sleep(30);
	assertEquals(restarts, 0);

	// Restarts once both tabs and sessions are idle.
	runningSessions = false;
	controller.notifyAllClientsDisconnected();
	await Bun.sleep(30);
	assertEquals(restarts, 1);
	assertEquals(states.at(-1), "restarting");

	controller.dispose();
});

test("check mode notifies without auto-downloading until install is triggered", async () => {
	const states: string[] = [];
	let installs = 0;
	let restarts = 0;

	const controller = new UpdateController({
		mode: "check",
		channel: "standalone",
		runningVersion: "0.79.0",
		onUpdate: (update) => states.push(update.status),
		onRestart: async () => {
			restarts += 1;
		},
		hasActiveClients: () => false,
		hasRunningSessions: () => false,
		checkRemote: async () => sampleStandaloneUpdate,
		installUpdate: async () => {
			installs += 1;
		},
		idleGraceMs: 5,
		restartFlushMs: 0,
		autoUpdateDisabled: false,
		updateCheckDisabled: false,
	});

	await controller.checkNow();
	assertEquals(states, ["available"]);
	assertEquals(installs, 0);

	await controller.install();
	assertEquals(installs, 1);
	assertEquals(states, ["available", "downloading", "ready"]);
	// Check mode never auto-restarts even when idle.
	await Bun.sleep(20);
	assertEquals(restarts, 0);

	await controller.restart();
	assertEquals(restarts, 1);
	controller.dispose();
});

test("package manager installs detect on-disk upgrades and transition to ready", async () => {
	const states: AvailableUpdate[] = [];
	let onDiskVersion: string | undefined;

	const controller = new UpdateController({
		mode: "auto",
		channel: "aur",
		runningVersion: "0.79.0",
		onUpdate: (update) => states.push(update),
		onRestart: async () => {},
		hasActiveClients: () => true,
		hasRunningSessions: () => false,
		checkRemote: async () => ({
			...sampleStandaloneUpdate,
			channel: "aur",
			canAutoUpdate: false,
			upgradeCommand: "paru -S pi-ui-bin",
			asset: undefined,
		}),
		createTracker: async () => ({
			check: async () => onDiskVersion,
		}),
		diskIntervalMs: 15,
		remoteIntervalMs: 60_000,
		autoUpdateDisabled: false,
		updateCheckDisabled: false,
	});

	controller.start();
	await Bun.sleep(25);
	assertEquals(states.at(-1)?.status, "available");

	onDiskVersion = "0.80.0";
	await Bun.sleep(40);
	assertEquals(states.at(-1)?.status, "ready");
	assertEquals(states.at(-1)?.latestVersion, "0.80.0");

	controller.dispose();
});

test("failed standalone install records error state and supports retry", async () => {
	const states: AvailableUpdate[] = [];
	let attempts = 0;

	const controller = new UpdateController({
		mode: "check",
		channel: "standalone",
		runningVersion: "0.79.0",
		onUpdate: (update) => states.push(update),
		onRestart: async () => {},
		hasActiveClients: () => true,
		hasRunningSessions: () => false,
		checkRemote: async () => sampleStandaloneUpdate,
		installUpdate: async () => {
			attempts += 1;
			if (attempts === 1) throw new Error("checksum mismatch");
		},
		autoUpdateDisabled: false,
		updateCheckDisabled: false,
	});

	await controller.checkNow();
	await controller.install();
	assertEquals(states.at(-1)?.status, "error");
	assertEquals(states.at(-1)?.error, "checksum mismatch");

	await controller.install();
	assertEquals(states.at(-1)?.status, "ready");
	controller.dispose();
});
