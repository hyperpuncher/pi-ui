import type { AuthEvent, AuthPrompt, AuthType } from "@earendil-works/pi-ai";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";

import { LLAMA_PROVIDER_ID } from "#pi/extensions/llama/provider.js";
import { openBrowser } from "#pi/utils/open-browser.js";
import type { AppAuthDialog, AppAuthProvider, AppStore } from "#src/state/app-store.ts";
import { errorMessage } from "#src/utils/errors.ts";
import { withAgentHttpProxy } from "#src/utils/http-proxy.ts";

type AuthInputResolver = (value: string | undefined) => void;

type AuthLoginRun = {
	id: number;
	abortController: AbortController;
	inputResolver?: AuthInputResolver;
};

export class AuthController {
	private disposed = false;
	private loginRun: AuthLoginRun | undefined;
	private loginSequence = 0;

	constructor(
		private readonly getRuntime: () => AgentSessionRuntime,
		private readonly state: AppStore,
		private readonly onAuthChanged: () => void,
	) {}

	openLogin(providerRef?: string): void {
		this.cancelLogin();
		let providers = this.getLoginProviders();
		if (providerRef) {
			const normalized = providerRef.toLowerCase();
			providers = providers.filter(
				(provider) =>
					provider.id.toLowerCase() === normalized ||
					provider.name.toLowerCase() === normalized,
			);
		}
		const dialog: AppAuthDialog = {
			mode: "login",
			phase: "providers",
			providers,
			progress: [],
		};
		if (providerRef && providers.length === 0) {
			dialog.error = `Provider not found: ${providerRef}`;
		}
		this.state.setAuthDialog(dialog);
	}

	openLogout(): void {
		this.cancelLogin();
		const runtime = this.getRuntime();
		this.state.setAuthDialog({
			mode: "logout",
			phase: "providers",
			providers: [],
			status: "Loading stored credentials…",
			progress: [],
		});
		void runtime.services.modelRuntime
			.listCredentials()
			.then((credentials) => {
				const dialog = this.state.authDialog;
				if (!dialog || dialog.mode !== "logout") return;
				const providers = credentials
					.map(({ providerId, type }): AppAuthProvider => {
						const provider =
							runtime.services.modelRuntime.getProvider(providerId);
						return {
							id: providerId,
							name: provider?.name ?? providerId,
							authType: type,
							subscription:
								type === "oauth"
									? provider?.auth.oauth?.isSubscription === true
									: undefined,
						};
					})
					.sort(compareAuthProviders);
				this.state.setAuthDialog({
					...dialog,
					providers,
					status: undefined,
				});
			})
			.catch((error: ErrorOptions["cause"]) => {
				const dialog = this.state.authDialog;
				if (!dialog || dialog.mode !== "logout") return;
				this.state.setAuthDialog({
					...dialog,
					status: undefined,
					error: errorMessage(error),
				});
			});
	}

	startLogin(providerId: string, authType: string): boolean {
		if (!isAuthType(authType)) return false;
		const provider = this.getLoginProviders().find(
			(candidate) => candidate.id === providerId && candidate.authType === authType,
		);
		if (!provider) return false;

		const registered = this.getRuntime().services.modelRuntime.getProvider(
			provider.id,
		);
		const method =
			provider.authType === "oauth"
				? registered?.auth.oauth
				: registered?.auth.apiKey;
		if (!method) return false;

		this.cancelLogin();
		if (provider.authType === "api_key" && !method.login) {
			this.state.setAuthDialog({
				mode: "login",
				phase: "result",
				providers: [],
				providerId: provider.id,
				providerName: provider.name,
				status: `${method.name} is configured outside pi-ui.`,
				progress: [],
			});
			return true;
		}

		this.startProviderLogin(provider);
		return true;
	}

	submitInput(value: string): boolean {
		const dialog = this.state.authDialog;
		const run = this.loginRun;
		if (
			!dialog ||
			!run?.inputResolver ||
			(dialog.phase !== "api-key" && dialog.phase !== "oauth")
		) {
			return false;
		}
		const resolve = run.inputResolver;
		resolve(value);
		this.state.setAuthDialog({
			...dialog,
			prompt: undefined,
			error: undefined,
			status: "Waiting for authentication…",
		});
		return true;
	}

	logout(providerId: string): boolean {
		const dialog = this.state.authDialog;
		if (dialog?.mode !== "logout") return false;
		const provider = dialog.providers.find(
			(candidate) => candidate.id === providerId,
		);
		if (!provider) return false;

		const runtime = this.getRuntime();
		void runtime.services.modelRuntime
			.logout(provider.id)
			.then(() => {
				if (this.state.authDialog?.mode !== "logout") return;
				this.completeAuthentication(
					provider.authType === "oauth"
						? `Logged out of ${provider.name}.`
						: `Removed the stored API key for ${provider.name}.`,
				);
			})
			.catch((error: ErrorOptions["cause"]) => {
				const current = this.state.authDialog;
				if (!current || current.mode !== "logout") return;
				this.state.setAuthDialog({
					...current,
					phase: "result",
					error: errorMessage(error),
				});
			});
		return true;
	}

	close(): void {
		this.cancelLogin();
		this.state.setAuthDialog(undefined);
	}

	dispose(): void {
		this.disposed = true;
		this.cancelLogin();
	}

	private getLoginProviders(): AppAuthProvider[] {
		const providers: AppAuthProvider[] = [];
		for (const provider of this.getRuntime().services.modelRuntime.getProviders()) {
			if (provider.auth.oauth) {
				providers.push({
					id: provider.id,
					name: provider.name,
					authType: "oauth",
					subscription: provider.auth.oauth.isSubscription === true,
				});
			}
			if (provider.auth.apiKey) {
				providers.push({
					id: provider.id,
					name: provider.name,
					authType: "api_key",
				});
			}
		}
		return providers.sort(compareAuthProviders);
	}

	private startProviderLogin(provider: AppAuthProvider): void {
		const run: AuthLoginRun = {
			id: ++this.loginSequence,
			abortController: new AbortController(),
		};
		this.loginRun = run;
		this.state.setAuthDialog({
			mode: "login",
			phase: provider.authType === "api_key" ? "api-key" : "oauth",
			providers: [],
			providerId: provider.id,
			providerName: provider.name,
			status: "Starting authentication…",
			progress: [],
		});

		const { modelRuntime, settingsManager } = this.getRuntime().services;
		void this.runProviderLogin(run, provider, modelRuntime, settingsManager);
	}

	private async runProviderLogin(
		run: AuthLoginRun,
		provider: AppAuthProvider,
		modelRuntime: AgentSessionRuntime["services"]["modelRuntime"],
		settingsManager: AgentSessionRuntime["services"]["settingsManager"],
	): Promise<void> {
		try {
			await withAgentHttpProxy(modelRuntime, () =>
				modelRuntime.login(
					provider.id,
					provider.authType,
					{
						signal: run.abortController.signal,
						prompt: (prompt) => this.promptForInput(run, prompt),
						notify: (event) => this.notifyAuthentication(run, event),
					},
					{ getDeviceId: () => settingsManager.getOrCreateDeviceId() },
				),
			);
		} catch (error) {
			if (!this.isCurrentRun(run)) return;
			this.loginRun = undefined;
			this.patchAuthenticationDialog({
				phase: "result",
				error: `Login failed: ${errorMessage(error)}`,
				prompt: undefined,
			});
			return;
		}
		if (!this.isCurrentRun(run)) {
			if (!this.disposed) this.onAuthChanged();
			return;
		}
		this.patchAuthenticationDialog({
			prompt: undefined,
			url: undefined,
			deviceCode: undefined,
			instructions: undefined,
			error: undefined,
			status: "Refreshing model catalog…",
		});
		const refreshed = await refreshProviderCatalog(
			modelRuntime,
			provider.id,
			AbortSignal.any([run.abortController.signal, AbortSignal.timeout(15_000)]),
		);
		if (!this.isCurrentRun(run)) {
			if (!this.disposed) this.onAuthChanged();
			return;
		}
		this.loginRun = undefined;
		this.completeAuthentication(
			loginCompletionStatus(provider, modelRuntime, refreshed),
		);
	}

	private promptForInput(run: AuthLoginRun, prompt: AuthPrompt): Promise<string> {
		if (!this.isCurrentRun(run)) return Promise.reject(new Error("Login cancelled"));
		if (prompt.signal?.aborted) return Promise.reject(new Error("Login cancelled"));

		this.patchAuthenticationDialog({
			prompt: {
				id: crypto.randomUUID(),
				message: prompt.message,
				placeholder: "placeholder" in prompt ? prompt.placeholder : undefined,
				secret: prompt.type === "secret",
				options:
					prompt.type === "select"
						? prompt.options.map(({ id, label }) => ({ id, label }))
						: undefined,
			},
			status: undefined,
			error: undefined,
		});

		const { promise, resolve, reject } = Promise.withResolvers<string>();
		const finish: AuthInputResolver = (value) => {
			if (run.inputResolver !== finish) return;
			run.inputResolver = undefined;
			prompt.signal?.removeEventListener("abort", cancel);
			if (value === undefined) reject(new Error("Login cancelled"));
			else resolve(value);
		};
		const cancel = () => finish(undefined);
		run.inputResolver = finish;
		prompt.signal?.addEventListener("abort", cancel, { once: true });
		return promise;
	}

	private notifyAuthentication(run: AuthLoginRun, event: AuthEvent): void {
		if (!this.isCurrentRun(run)) return;
		if (event.type === "auth_url") {
			const url = authWebUrl(event.url);
			if (url) openBrowser(url);
			this.patchAuthenticationDialog({
				url,
				deviceCode: undefined,
				instructions: event.instructions,
				status: "Complete authentication in your browser.",
				error: url ? undefined : "Invalid sign-in URL.",
			});
			return;
		}
		if (event.type === "device_code") {
			const url =
				(event.verificationUriComplete
					? authWebUrl(event.verificationUriComplete)
					: undefined) ?? authWebUrl(event.verificationUri);
			this.patchAuthenticationDialog({
				url,
				deviceCode: event.userCode,
				openBrowserOnConfirm: event.openBrowserOnConfirm ?? true,
				copyCodeOnConfirm: event.copyCodeOnConfirm ?? true,
				status: "Waiting for authentication…",
				error: url ? undefined : "Invalid sign-in URL.",
			});
			return;
		}
		if (event.type === "info") {
			this.patchAuthenticationDialog({
				status: event.message,
				url: event.links?.[0] ? authWebUrl(event.links[0].url) : undefined,
			});
			return;
		}
		const dialog = this.state.authDialog;
		this.patchAuthenticationDialog({
			progress: [...(dialog?.progress ?? []), event.message].slice(-6),
		});
	}

	private completeAuthentication(status: string): void {
		this.onAuthChanged();
		const dialog = this.state.authDialog;
		this.state.setAuthDialog({
			mode: dialog?.mode ?? "login",
			phase: "result",
			providers: [],
			providerId: dialog?.providerId,
			providerName: dialog?.providerName,
			status,
			progress: [],
		});
	}

	private patchAuthenticationDialog(patch: Partial<AppAuthDialog>): void {
		const dialog = this.state.authDialog;
		if (!dialog || (dialog.phase !== "api-key" && dialog.phase !== "oauth")) {
			return;
		}
		this.state.setAuthDialog({ ...dialog, ...patch });
	}

	private isCurrentRun(run: AuthLoginRun): boolean {
		return this.loginRun?.id === run.id;
	}

	private cancelLogin(): void {
		const run = this.loginRun;
		if (!run) return;
		this.loginRun = undefined;
		run.abortController.abort();
		run.inputResolver?.(undefined);
	}
}

async function refreshProviderCatalog(
	modelRuntime: AgentSessionRuntime["services"]["modelRuntime"],
	providerId: string,
	signal: AbortSignal,
): Promise<boolean> {
	try {
		const result = await withAgentHttpProxy(modelRuntime, () =>
			modelRuntime.refresh({ providers: [providerId], signal }),
		);
		return !result.aborted && result.errors.size === 0;
	} catch {
		return false;
	}
}

function loginCompletionStatus(
	provider: AppAuthProvider,
	modelRuntime: AgentSessionRuntime["services"]["modelRuntime"],
	refreshed: boolean,
): string {
	const signedInLabel =
		provider.authType === "oauth"
			? (modelRuntime.getProvider(provider.id)?.auth.oauth?.signedInLabel ??
				`Logged in to ${provider.name}`)
			: `Saved credentials for ${provider.name}`;
	const actionLabel = signedInLabel.endsWith(".") ? signedInLabel : `${signedInLabel}.`;
	if (!refreshed) {
		return `${actionLabel} Model catalog refresh failed; using cached models.`;
	}
	if (
		provider.id === LLAMA_PROVIDER_ID &&
		!modelRuntime
			.getAvailableSnapshot()
			.some((model) => model.provider === LLAMA_PROVIDER_ID)
	) {
		return `${actionLabel} No llama.cpp models are available. Use /llama to load a model, then select it.`;
	}
	return `${actionLabel} Select a model to begin.`;
}

function isAuthType(value: string): value is AuthType {
	return value === "oauth" || value === "api_key";
}

function compareAuthProviders(a: AppAuthProvider, b: AppAuthProvider): number {
	const nameComparison = a.name.localeCompare(b.name);
	if (nameComparison !== 0) return nameComparison;
	return a.authType.localeCompare(b.authType);
}

function authWebUrl(value: string): string | undefined {
	const url = URL.parse(value);
	return url && (url.protocol === "http:" || url.protocol === "https:")
		? url.href
		: undefined;
}
