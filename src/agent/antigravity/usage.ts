import type { AgentSession } from "@earendil-works/pi-coding-agent";

import { ANTIGRAVITY_PROVIDER_ID } from "#src/agent/antigravity/models.ts";
import { describeLimitWindow } from "#src/agent/usage-format.ts";
import type { AppUsageLimitWindow } from "#src/state/app-store.ts";
import { clamp } from "#src/utils/clamp.ts";
import { outputCommand } from "#src/utils/command.ts";

const REQUEST_TIMEOUT_MS = 15_000;
const QUOTA_TTL_MS = 60 * 1000;

interface CliUsageBucket {
	id: string;
	label?: string;
	window?: string;
	remaining_fraction?: number;
	reset_time?: string;
	disabled?: boolean;
}

interface CliUsageResponse {
	status?: string;
	command?: {
		name?: string;
		data?: {
			groups?: Array<{
				name?: string;
				buckets?: CliUsageBucket[];
			}>;
		};
	};
}

interface CachedQuota {
	fetchedAt: number;
	buckets: CliUsageBucket[];
}

let snapshot: CachedQuota | undefined;
let pending: Promise<CachedQuota | undefined> | undefined;

export function isAntigravityModel(model: { provider?: string } | undefined): boolean {
	return model?.provider === ANTIGRAVITY_PROVIDER_ID;
}

export function isAntigravityThirdPartyModel(
	model: { id?: string } | undefined,
): boolean {
	const lower = model?.id?.toLowerCase() ?? "";
	return lower.startsWith("claude-") || lower.startsWith("gpt-");
}

export function parseCliUsageBuckets(response: CliUsageResponse): CliUsageBucket[] {
	const groups = response.command?.data?.groups;
	if (!Array.isArray(groups)) return [];
	return groups.flatMap((group) => (Array.isArray(group.buckets) ? group.buckets : []));
}

async function fetchUsageFromCli(agyBin: string): Promise<CliUsageBucket[] | undefined> {
	try {
		const result = await outputCommand(agyBin, {
			args: ["usage", "--json"],
			timeout: REQUEST_TIMEOUT_MS,
		});
		if (!result.success) return undefined;
		const parsed = JSON.parse(
			new TextDecoder().decode(result.stdout),
		) as CliUsageResponse;
		const buckets = parseCliUsageBuckets(parsed);
		return buckets.length ? buckets : undefined;
	} catch {
		return undefined;
	}
}

async function loadQuota(agyBin: string): Promise<CachedQuota | undefined> {
	if (snapshot && Date.now() - snapshot.fetchedAt < QUOTA_TTL_MS) {
		return snapshot;
	}
	return await (pending ??= fetchUsageFromCli(agyBin)
		.then((buckets) => {
			if (buckets) snapshot = { fetchedAt: Date.now(), buckets };
			return snapshot;
		})
		.finally(() => {
			pending = undefined;
		}));
}

export function expireAntigravityQuota(): void {
	if (snapshot) snapshot.fetchedAt = 0;
}

export function refreshAntigravityQuotaInBackground(agyBin: string): void {
	if (pending || (snapshot && Date.now() - snapshot.fetchedAt < QUOTA_TTL_MS)) {
		return;
	}
	void loadQuota(agyBin);
}

export async function fetchAntigravityUsage(
	_session: AgentSession,
	agyBin = process.env.AGY_BIN || "agy",
): Promise<CliUsageBucket[] | undefined> {
	const current = await loadQuota(agyBin);
	return current?.buckets;
}

const WINDOW_INFO = new Map<string, { label: string; order: number }>([
	["5h", { label: "5-hour", order: 0 }],
	["weekly", { label: "Weekly", order: 1 }],
	["monthly", { label: "Monthly", order: 2 }],
]);

function windowInfo(bucket: CliUsageBucket) {
	return (
		WINDOW_INFO.get(bucket.window ?? "") ?? {
			label: bucket.window ?? bucket.label ?? bucket.id,
			order: 3,
		}
	);
}

export function describeAntigravityUsage(
	buckets: readonly CliUsageBucket[],
	modelId: string,
): AppUsageLimitWindow[] {
	const prefix = isAntigravityThirdPartyModel({ id: modelId }) ? "3p-" : "gemini-";
	return buckets
		.filter(
			(b) =>
				!b.disabled &&
				typeof b.remaining_fraction === "number" &&
				Number.isFinite(b.remaining_fraction) &&
				b.id.startsWith(prefix),
		)
		.map((bucket) => ({ bucket, ...windowInfo(bucket) }))
		.sort((left, right) => left.order - right.order)
		.map(({ bucket, label }) => {
			const remaining = clamp(bucket.remaining_fraction ?? 0, 0, 1);
			const resetsAtMs = bucket.reset_time
				? Date.parse(bucket.reset_time)
				: Number.NaN;
			return describeLimitWindow(
				label,
				(1 - remaining) * 100,
				Number.isFinite(resetsAtMs) && resetsAtMs > 0 ? resetsAtMs : undefined,
			);
		});
}
