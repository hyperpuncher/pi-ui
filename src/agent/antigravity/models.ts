import { existsSync, readFileSync } from "node:fs";

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

import { appCachePath } from "#src/utils/app-dirs.ts";

import type { AcpConfigOption, AcpSessionResult } from "./acp-client.ts";

type AntigravityChatModelConfig = Extract<ProviderModelConfig, { type?: "chat" }>;

export const ANTIGRAVITY_PROVIDER_ID = "antigravity";
export const ANTIGRAVITY_API = "antigravity-acp";

const MODEL_CACHE_TTL_MS = 4 * 60 * 60 * 1000;
const MODEL_CACHE_PATH = appCachePath("antigravity-models.json");

interface CachedModelCatalog {
	fetchedAt: number;
	models: AntigravityChatModelConfig[];
}

let memoryCache: CachedModelCatalog | undefined;

export function readCachedModels(
	allowStale = false,
): AntigravityChatModelConfig[] | undefined {
	const now = Date.now();
	if (memoryCache && (allowStale || now - memoryCache.fetchedAt < MODEL_CACHE_TTL_MS)) {
		return memoryCache.models;
	}
	try {
		if (!existsSync(MODEL_CACHE_PATH)) return undefined;
		const parsed = JSON.parse(
			readFileSync(MODEL_CACHE_PATH, "utf8"),
		) as Partial<CachedModelCatalog>;
		if (
			typeof parsed.fetchedAt !== "number" ||
			!Array.isArray(parsed.models) ||
			parsed.models.length === 0
		) {
			return undefined;
		}
		memoryCache = { fetchedAt: parsed.fetchedAt, models: parsed.models };
		if (allowStale || now - parsed.fetchedAt < MODEL_CACHE_TTL_MS) {
			return parsed.models;
		}
	} catch {
		// ignore corrupt cache
	}
	return undefined;
}

export function writeCachedModels(models: AntigravityChatModelConfig[]): void {
	if (!models.length) return;
	const entry: CachedModelCatalog = { fetchedAt: Date.now(), models };
	memoryCache = entry;
	void Bun.write(MODEL_CACHE_PATH, JSON.stringify(entry)).catch(() => {
		// ignore cache write failures
	});
}

// ACP does not report per-model context/output limits in session/new,
// so these are initial schema placeholders required by pi's model catalog.
// contextWindow is updated at runtime whenever ACP sends usage_update.size.
const PLACEHOLDER_CONTEXT_WINDOW = 1_048_576;
const PLACEHOLDER_MAX_TOKENS = 65_536;

export function extractThoughtLevels(
	configOptions: readonly AcpConfigOption[] | undefined,
): string[] {
	return (
		configOptions
			?.find(
				(option) =>
					option.id === "thought_level" || option.category === "thought_level",
			)
			?.options?.map((o) => o.value) ?? []
	);
}

export function modelsFromSession(
	session: AcpSessionResult,
	supportsImageInput: boolean,
	observedThoughtLevels?: ReadonlyMap<string, readonly string[]>,
): AntigravityChatModelConfig[] {
	const modelOption = session.configOptions?.find(
		(option) => option.id === "model" || option.category === "model",
	);
	const options = modelOption?.options;
	if (!options?.length) return [];

	const currentThoughtLevels = extractThoughtLevels(session.configOptions);
	const seen = new Set<string>();
	const result: AntigravityChatModelConfig[] = [];
	for (const opt of options) {
		if (!opt.value || seen.has(opt.value)) continue;
		seen.add(opt.value);
		const levels =
			observedThoughtLevels?.get(opt.value) ??
			(opt.value === modelOption?.currentValue ? currentThoughtLevels : []);
		result.push(createChatModel(opt.value, opt.name, levels, supportsImageInput));
	}
	return result;
}

function createChatModel(
	id: string,
	name: string,
	supportedLevels: readonly string[],
	supportsImageInput: boolean,
): AntigravityChatModelConfig {
	const hasLevels = supportedLevels.length > 0;
	const levelSet = new Set(supportedLevels);
	return {
		type: "chat",
		id,
		name,
		reasoning: hasLevels,
		...(hasLevels && {
			thinkingLevelMap: {
				off: levelSet.has("off") ? "off" : null,
				minimal: levelSet.has("minimal") ? "minimal" : null,
				low: levelSet.has("low") ? "low" : null,
				medium: levelSet.has("medium") ? "medium" : null,
				high: levelSet.has("high") ? "high" : null,
				xhigh: levelSet.has("xhigh") ? "xhigh" : null,
			},
		}),
		input: supportsImageInput ? ["text", "image"] : ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: PLACEHOLDER_CONTEXT_WINDOW,
		maxTokens: PLACEHOLDER_MAX_TOKENS,
	};
}

export function mapThinkingLevelToAcp(
	reasoning: string | undefined,
	availableLevels: readonly string[],
): string | undefined {
	if (!reasoning || !availableLevels.length) return undefined;
	return availableLevels.includes(reasoning) ? reasoning : undefined;
}
