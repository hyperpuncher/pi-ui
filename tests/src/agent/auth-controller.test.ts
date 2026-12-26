import { test } from "bun:test";

import type { AuthInteraction } from "@earendil-works/pi-ai";

import { AuthController } from "#src/agent/auth-controller.ts";
import { AppStore } from "#src/state/app-store.ts";
import { assertEquals } from "#testing/assertions";
import { agentSessionRuntimeStub } from "#tests/src/agent/test-fixtures.ts";

function nextTurn(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

test("OAuth login preserves account metadata and supplies a stable device ID", async () => {
	let loginDeviceId: string | undefined;
	let loginInteraction: AuthInteraction | undefined;
	const login = Promise.withResolvers<void>();
	const providers = [
		{
			id: "openai",
			name: "OpenAI",
			auth: {
				oauth: {
					name: "Sign in with ChatGPT",
					isSubscription: true,
					signedInLabel: "ChatGPT connected",
				},
			},
		},
		{
			id: "radius",
			name: "Radius",
			auth: { oauth: { name: "Radius", isSubscription: false } },
		},
	];
	const modelRuntime = {
		getProviders: () => providers,
		getProvider: (id: string) => providers.find((provider) => provider.id === id),
		getAvailableSnapshot: () => [],
		refresh: () => Promise.resolve({ aborted: false, errors: new Map() }),
		login: async (
			_providerId: string,
			_type: string,
			interaction: AuthInteraction,
			options: { getDeviceId?: () => string },
		) => {
			loginDeviceId = options.getDeviceId?.();
			loginInteraction = interaction;
			await login.promise;
		},
	};
	const runtime = agentSessionRuntimeStub({
		services: {
			modelRuntime,
			settingsManager: {
				getOrCreateDeviceId: () => "0199a00a-1234-7000-8000-123456789abc",
			},
		},
	});
	const state = new AppStore();
	const controller = new AuthController(
		() => runtime,
		state,
		() => {},
	);

	controller.openLogin();
	assertEquals(
		state.authDialog?.providers.map(({ id, subscription }) => ({
			id,
			subscription,
		})),
		[
			{ id: "openai", subscription: true },
			{ id: "radius", subscription: false },
		],
	);
	assertEquals(controller.startLogin("openai", "oauth"), true);
	const interaction = loginInteraction!;
	interaction.notify({
		type: "device_code",
		userCode: "ABCD",
		verificationUri: "https://example.com/device",
	});
	assertEquals(state.authDialog?.openBrowserOnConfirm, true);
	assertEquals(state.authDialog?.copyCodeOnConfirm, true);
	interaction.notify({
		type: "device_code",
		userCode: "ABCD",
		verificationUri: "https://example.com/device",
		verificationUriComplete: "https://example.com/device?code=ABCD",
		openBrowserOnConfirm: false,
		copyCodeOnConfirm: false,
	});
	assertEquals(state.authDialog?.url, "https://example.com/device?code=ABCD");
	assertEquals(state.authDialog?.openBrowserOnConfirm, false);
	assertEquals(state.authDialog?.copyCodeOnConfirm, false);
	interaction.notify({
		type: "device_code",
		userCode: "ABCD",
		verificationUri: "https://example.com/device",
		verificationUriComplete: "javascript:alert(1)",
	});
	assertEquals(state.authDialog?.url, "https://example.com/device");
	for (const url of ["javascript:alert(1)", "file:///tmp/sign-in"]) {
		interaction.notify({ type: "auth_url", url });
		assertEquals(state.authDialog?.url, undefined);
		interaction.notify({
			type: "device_code",
			userCode: "ABCD",
			verificationUri: url,
		});
		assertEquals(state.authDialog?.url, undefined);
		interaction.notify({
			type: "info",
			message: "Sign in",
			links: [{ url }],
		});
		assertEquals(state.authDialog?.url, undefined);
	}
	login.resolve();
	await nextTurn();
	assertEquals(loginDeviceId, "0199a00a-1234-7000-8000-123456789abc");
	assertEquals(state.authDialog?.status, "ChatGPT connected. Select a model to begin.");
});

test("provider-owned API key login can request multiple fields and accept empty values", async () => {
	const submitted: string[] = [];
	const provider = {
		id: "custom-cloud",
		name: "Custom Cloud",
		auth: {
			apiKey: {
				name: "Custom Cloud credentials",
				login: async (interaction: {
					prompt(prompt: {
						type: "secret" | "text";
						message: string;
					}): Promise<string>;
				}) => {
					submitted.push(
						await interaction.prompt({
							type: "secret",
							message: "Enter API key",
						}),
					);
					submitted.push(
						await interaction.prompt({
							type: "text",
							message: "Enter account ID",
						}),
					);
					return { type: "api_key" as const, key: submitted[0] };
				},
			},
		},
	};
	const modelRuntime = {
		getProviders: () => [provider],
		getProvider: () => provider,
		getAvailableSnapshot: () => [],
		refresh: () => Promise.resolve({ aborted: false, errors: new Map() }),
		login: async (
			_providerId: string,
			_type: string,
			interaction: Parameters<NonNullable<typeof provider.auth.apiKey.login>>[0],
		) => await provider.auth.apiKey.login(interaction),
	};
	const runtime = agentSessionRuntimeStub({
		services: { modelRuntime },
	});
	const state = new AppStore();
	let changed = 0;
	const controller = new AuthController(
		() => runtime,
		state,
		() => changed++,
	);

	controller.openLogin();
	assertEquals(state.authDialog?.providers, [
		{
			id: "custom-cloud",
			name: "Custom Cloud",
			authType: "api_key",
		},
	]);
	assertEquals(controller.startLogin("custom-cloud", "api_key"), true);
	const firstPromptId = state.authDialog!.prompt!.id;
	assertEquals(state.authDialog?.prompt, {
		id: firstPromptId,
		message: "Enter API key",
		placeholder: undefined,
		secret: true,
		options: undefined,
	});

	assertEquals(controller.submitInput("secret"), true);
	await nextTurn();
	assertEquals(state.authDialog?.prompt?.message, "Enter account ID");
	assertEquals(state.authDialog?.prompt?.secret, false);
	assertEquals(state.authDialog?.prompt?.id !== firstPromptId, true);

	assertEquals(controller.submitInput(""), true);
	await nextTurn();
	assertEquals(submitted, ["secret", ""]);
	assertEquals(changed, 1);
	assertEquals(state.authDialog?.phase, "result");
	assertEquals(
		state.authDialog?.status,
		"Saved credentials for Custom Cloud. Select a model to begin.",
	);
});

test("post-login refresh updates llama.cpp guidance and tolerates refresh errors", async () => {
	const refreshedProviders: string[][] = [];
	let available: Array<{ provider: string; id: string }> = [];
	let refreshResult = { aborted: false, errors: new Map<string, Error>() };
	let refreshGate = Promise.withResolvers<void>();
	const provider = {
		id: "llama.cpp",
		name: "llama.cpp",
		auth: { apiKey: { name: "llama.cpp server", login: async () => {} } },
	};
	const runtime = agentSessionRuntimeStub({
		services: {
			modelRuntime: {
				getProviders: () => [provider],
				getProvider: () => provider,
				getAvailableSnapshot: () => available,
				login: async () => {},
				refresh: async (options: { providers?: string[] }) => {
					refreshedProviders.push(options.providers ?? []);
					await refreshGate.promise;
					return refreshResult;
				},
			},
			settingsManager: { getOrCreateDeviceId: () => "dev" },
		},
	});
	const state = new AppStore();
	let changed = 0;
	const controller = new AuthController(
		() => runtime,
		state,
		() => changed++,
	);

	assertEquals(controller.startLogin("llama.cpp", "api_key"), true);
	await nextTurn();
	assertEquals(state.authDialog?.phase, "api-key");
	assertEquals(state.authDialog?.status, "Refreshing model catalog…");
	assertEquals(refreshedProviders, [["llama.cpp"]]);

	available = [{ provider: "llama.cpp", id: "gemma-4" }];
	refreshGate.resolve();
	await nextTurn();
	assertEquals(changed, 1);
	assertEquals(state.authDialog?.phase, "result");
	assertEquals(
		state.authDialog?.status,
		"Saved credentials for llama.cpp. Select a model to begin.",
	);

	available = [];
	refreshGate = Promise.withResolvers<void>();
	assertEquals(controller.startLogin("llama.cpp", "api_key"), true);
	await nextTurn();
	refreshGate.resolve();
	await nextTurn();
	assertEquals(
		state.authDialog?.status,
		"Saved credentials for llama.cpp. No llama.cpp models are available. Use /llama to load a model, then select it.",
	);

	refreshResult = {
		aborted: false,
		errors: new Map([["llama.cpp", new Error("offline")]]),
	};
	refreshGate = Promise.withResolvers<void>();
	assertEquals(controller.startLogin("llama.cpp", "api_key"), true);
	await nextTurn();
	refreshGate.resolve();
	await nextTurn();
	assertEquals(changed, 3);
	assertEquals(state.authDialog?.phase, "result");
	assertEquals(state.authDialog?.error, undefined);
	assertEquals(
		state.authDialog?.status,
		"Saved credentials for llama.cpp. Model catalog refresh failed; using cached models.",
	);
});
