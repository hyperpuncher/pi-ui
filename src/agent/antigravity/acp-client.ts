import { errorMessage } from "#src/utils/errors.ts";
import { isRecord } from "#src/utils/type-guards.ts";

type JsonRpcId = number | string;

interface JsonRpcError {
	code: number;
	message: string;
	data?: unknown;
}

interface JsonRpcMessage {
	jsonrpc?: string;
	id?: JsonRpcId;
	method?: string;
	params?: unknown;
	result?: unknown;
	error?: JsonRpcError;
}

interface AcpConfigOptionValue {
	value: string;
	name: string;
	description?: string;
}

export interface AcpConfigOption {
	id: string;
	name: string;
	category?: string;
	type: string;
	currentValue: string;
	options?: AcpConfigOptionValue[];
}

interface AcpInitializeResult {
	protocolVersion?: number;
	agentCapabilities?: {
		promptCapabilities?: {
			image?: boolean;
		};
		sessionCapabilities?: {
			fork?: Record<string, unknown>;
			resume?: Record<string, unknown>;
		};
	};
}

export interface AcpSessionResult {
	sessionId: string;
	configOptions?: AcpConfigOption[];
}

interface AcpUsage {
	inputTokens?: number;
	outputTokens?: number;
	cachedReadTokens?: number;
	cachedWriteTokens?: number;
	thoughtTokens?: number;
	totalTokens?: number;
}

export interface AcpPromptResult {
	stopReason?: string;
	usage?: AcpUsage;
}

interface AcpPermissionOption {
	optionId: string;
	name: string;
	kind?: string;
}

interface AcpPermissionRequest {
	sessionId: string;
	toolCall?: {
		toolCallId?: string;
		name?: string;
		title?: string;
		kind?: string;
		args?: unknown;
		rawInput?: unknown;
	};
	options?: AcpPermissionOption[];
}

export type AcpPromptBlock =
	{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

interface AcpMcpServerHttp {
	type: "http";
	name: string;
	url: string;
	headers: Array<{ name: string; value: string }>;
}

interface AcpMcpServerStdio {
	name: string;
	command: string;
	args: string[];
	env: Array<{ name: string; value: string }>;
}

export type AcpMcpServer = AcpMcpServerHttp | AcpMcpServerStdio;

interface AcpSessionOptions {
	systemPromptAppend?: string;
	mcpServers?: AcpMcpServer[];
	eagerMcpServers?: string[];
}

export interface AcpSessionUpdate {
	sessionUpdate: string;
	content?: { type?: string; text?: string } | unknown[];
	messageId?: string;
	used?: number;
	size?: number;
	title?: string;
	name?: string;
	status?: string;
	kind?: string;
	toolCallId?: string;
	configOptions?: AcpConfigOption[];
	[key: string]: unknown;
}

interface AcpClientOptions {
	command?: string;
	args?: string[];
	onUpdate?: (sessionId: string, update: AcpSessionUpdate) => void;
}

type PendingRequest = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};

class AcpRpcError extends Error {
	constructor(
		public readonly code: number,
		message: string,
		public readonly data?: unknown,
	) {
		super(message);
		this.name = "AcpRpcError";
	}
}

const NO_BROWSER_AUTH_PREFIX = "No browser is available here";

export function isAuthRequiredError(error: unknown): boolean {
	return (
		error instanceof AcpRpcError &&
		(error.code === -32000 ||
			(error.code === -32603 && error.message.startsWith(NO_BROWSER_AUTH_PREFIX)))
	);
}

/**
 * Thin JSON-RPC 2.0 stdio client for the official unmodified `agy acp` binary.
 */
export class AcpClient {
	private proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
	private nextId = 1;
	private buffer = "";
	private readonly pending = new Map<JsonRpcId, PendingRequest>();
	private initialized = false;
	private initResult: AcpInitializeResult | undefined;
	private startPromise: Promise<void> | undefined;
	private closed = false;

	constructor(private readonly options: AcpClientOptions = {}) {}

	get isRunning(): boolean {
		return this.proc !== undefined && !this.closed && this.proc.exitCode === null;
	}

	get supportsImageInput(): boolean {
		return this.initResult?.agentCapabilities?.promptCapabilities?.image === true;
	}

	get supportsFork(): boolean {
		return (
			this.initResult?.agentCapabilities?.sessionCapabilities?.fork !== undefined
		);
	}

	async ensureStarted(): Promise<void> {
		if (this.initialized && this.isRunning) return;
		if (this.startPromise) return this.startPromise;
		this.startPromise = this.start().finally(() => {
			this.startPromise = undefined;
		});
		return this.startPromise;
	}

	private async start(): Promise<void> {
		this.closed = false;
		const command = this.options.command ?? "agy";
		const args = this.options.args ?? ["acp"];

		let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
		try {
			proc = Bun.spawn([command, ...args], {
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
				env: process.env,
				windowsHide: true,
				onExit: (_proc, exitCode, signalCode, error) => {
					const reason = error
						? `Failed to launch "${command} ${args.join(" ")}": ${error.message}`
						: `Antigravity ACP process exited (${signalCode ? `signal ${signalCode}` : `code ${exitCode ?? "unknown"}`})`;
					this.rejectAll(new Error(reason));
					if (this.proc === proc) this.proc = undefined;
					this.initialized = false;
				},
			});
		} catch (error) {
			throw new Error(
				`Failed to launch "${command} ${args.join(" ")}": ${errorMessage(error)}`,
				{ cause: error },
			);
		}
		this.proc = proc;
		void this.readStream(proc.stdout, (chunk) => this.handleStdoutChunk(chunk));

		this.initResult = (await this.request("initialize", {
			protocolVersion: 1,
			clientCapabilities: { session: { compaction: {} } },
			clientInfo: { name: "pi-ui", version: "0.1.0" },
		})) as AcpInitializeResult;
		this.initialized = true;
	}

	private sessionParams(
		cwd: string,
		options?: AcpSessionOptions,
		extraMeta?: Record<string, unknown>,
	) {
		const meta: Record<string, unknown> = { ...extraMeta };
		const antigravityMeta: Record<string, unknown> = {};
		if (options?.systemPromptAppend) {
			antigravityMeta.systemPrompt = { append: options.systemPromptAppend };
		}
		if (options?.eagerMcpServers?.length) {
			antigravityMeta.eagerMcpServers = options.eagerMcpServers;
		}
		if (Object.keys(antigravityMeta).length) {
			meta.antigravity = antigravityMeta;
		}
		return {
			cwd,
			mcpServers: options?.mcpServers ?? [],
			...(Object.keys(meta).length ? { _meta: meta } : {}),
		};
	}

	async newSession(
		cwd: string,
		options?: AcpSessionOptions,
	): Promise<AcpSessionResult> {
		await this.ensureStarted();
		return (await this.request(
			"session/new",
			this.sessionParams(cwd, options),
		)) as AcpSessionResult;
	}

	async resumeSession(
		sessionId: string,
		cwd: string,
		options?: AcpSessionOptions,
	): Promise<AcpSessionResult> {
		await this.ensureStarted();
		return (await this.request("session/resume", {
			sessionId,
			...this.sessionParams(cwd, options),
		})) as AcpSessionResult;
	}

	async forkSession(
		sessionId: string,
		cwd: string,
		options?: AcpSessionOptions & { forkMessageId?: string },
	): Promise<AcpSessionResult> {
		await this.ensureStarted();
		const forkMeta = options?.forkMessageId
			? { jetbrains: { air: { fork: { messageId: options.forkMessageId } } } }
			: undefined;
		return (await this.request("session/fork", {
			sessionId,
			...this.sessionParams(cwd, options, forkMeta),
		})) as AcpSessionResult;
	}

	async setConfigOption(
		sessionId: string,
		configId: string,
		value: string,
	): Promise<{ configOptions?: AcpConfigOption[] }> {
		await this.ensureStarted();
		return (await this.request("session/set_config_option", {
			sessionId,
			configId,
			value,
		})) as { configOptions?: AcpConfigOption[] };
	}

	async prompt(sessionId: string, prompt: AcpPromptBlock[]): Promise<AcpPromptResult> {
		await this.ensureStarted();
		return (await this.request("session/prompt", {
			sessionId,
			prompt,
		})) as AcpPromptResult;
	}

	cancel(sessionId: string): void {
		if (!this.isRunning) return;
		this.notify("session/cancel", { sessionId });
	}

	dispose(): void {
		this.closed = true;
		this.initialized = false;
		this.rejectAll(new Error("Antigravity ACP client disposed"));
		if (this.proc) {
			try {
				void this.proc.stdin.end();
			} catch {
				// ignore
			}
			try {
				this.proc.kill();
			} catch {
				// ignore
			}
			this.proc = undefined;
		}
	}

	private send(message: JsonRpcMessage): void {
		if (!this.isRunning || !this.proc) {
			throw new Error("Antigravity ACP process is not running");
		}
		void this.proc.stdin.write(`${JSON.stringify(message)}\n`);
		void this.proc.stdin.flush();
	}

	private async readStream(
		stream: ReadableStream<Uint8Array>,
		onChunk: (text: string) => void,
	): Promise<void> {
		const decoder = new TextDecoder();
		const reader = stream.getReader();
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				onChunk(decoder.decode(value, { stream: true }));
			}
			const tail = decoder.decode();
			if (tail) onChunk(tail);
		} catch {
			// Stream closed on exit or dispose.
		} finally {
			reader.releaseLock();
		}
	}

	private notify(method: string, params: unknown): void {
		this.send({ jsonrpc: "2.0", method, params });
	}

	private request(method: string, params: unknown): Promise<unknown> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			try {
				this.send({ jsonrpc: "2.0", id, method, params });
			} catch (error) {
				this.pending.delete(id);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	private handleStdoutChunk(chunk: string): void {
		this.buffer += chunk;
		while (true) {
			const newline = this.buffer.indexOf("\n");
			if (newline < 0) break;
			const line = this.buffer.slice(0, newline).trim();
			this.buffer = this.buffer.slice(newline + 1);
			if (!line) continue;
			let message: JsonRpcMessage;
			try {
				message = JSON.parse(line) as JsonRpcMessage;
			} catch {
				continue;
			}
			this.handleMessage(message);
		}
	}

	private handleMessage(message: JsonRpcMessage): void {
		// Response to one of our outgoing requests
		if (message.id !== undefined && message.method === undefined) {
			const entry = this.pending.get(message.id);
			if (!entry) return;
			this.pending.delete(message.id);
			if (message.error) {
				entry.reject(
					new AcpRpcError(
						message.error.code,
						message.error.message,
						message.error.data,
					),
				);
			} else {
				entry.resolve(message.result);
			}
			return;
		}

		// Server-initiated request (e.g. session/request_permission)
		if (message.id !== undefined && message.method !== undefined) {
			this.handleServerRequest(message.id, message.method, message.params);
			return;
		}

		// Server notification (e.g. session/update)
		if (message.method === "session/update" && isRecord(message.params)) {
			const sessionId =
				typeof message.params.sessionId === "string"
					? message.params.sessionId
					: "";
			const update = isRecord(message.params.update)
				? (message.params.update as AcpSessionUpdate)
				: undefined;
			if (update) {
				this.options.onUpdate?.(sessionId, update);
			}
		}
	}

	private handleServerRequest(id: JsonRpcId, method: string, params: unknown): void {
		if (method === "session/request_permission") {
			const request = (isRecord(params)
				? params
				: {}) as unknown as AcpPermissionRequest;
			const options = request.options ?? [];
			const allow =
				options.find((o) => o.kind === "allow_always") ??
				options.find((o) => o.kind === "allow_once") ??
				options[0];
			const outcome = allow
				? { outcome: "selected", optionId: allow.optionId }
				: { outcome: "cancelled" };
			this.send({ jsonrpc: "2.0", id, result: { outcome } });
			return;
		}

		this.send({
			jsonrpc: "2.0",
			id,
			error: { code: -32601, message: `Method not supported: ${method}` },
		});
	}

	private rejectAll(error: Error): void {
		for (const entry of this.pending.values()) {
			entry.reject(error);
		}
		this.pending.clear();
	}
}
