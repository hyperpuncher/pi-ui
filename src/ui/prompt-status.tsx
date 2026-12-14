import type {
	AppStateSnapshot,
	AppUsage,
	AppUsageLimits,
	AppUsageLimitWindow,
} from "#src/state/app-store.ts";
import { loaderIcon } from "#src/ui/status-icon.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";
import { clamp } from "#src/utils/clamp.ts";
import { formatTokens } from "#src/utils/format.ts";

export function renderPromptStatus(state: AppStateSnapshot): string {
	const activityText = state.extensionWorkingMessage ?? state.activityText;
	const workingText =
		state.extensionWorkingVisible && activityText ? activityText : undefined;
	const statusIndicator = workingText ? state.extensionWorkingIndicator : undefined;
	return syncHtml(
		<span id="prompt-status" class="prompt-status">
			{state.extensionStatuses.map((status) => (
				<span class="extension-status" data-extension-status={status.key} safe>
					{status.text}
				</span>
			))}
			<span
				class="prompt-status-message"
				data-show={workingText ? undefined : "$_promptSubmitting"}
				style={workingText ? undefined : "display: none"}
			>
				{statusIndicator === undefined
					? loaderIcon()
					: statusIndicator && <span safe>{statusIndicator}</span>}
				<span safe>{workingText ?? "Sending…"}</span>
			</span>
			{renderUsageIndicators(state.usage)}
		</span>,
	);
}

function renderUsageIndicators(usage: AppUsage): string {
	const contextPercent = usage.contextPercent ?? 0;
	const limitPercent =
		usage.limits?.windows.reduce(
			(maximum, window) => Math.max(maximum, window.usedPercent),
			0,
		) ?? 0;
	return syncHtml(
		<span class="usage-indicators">
			<button
				type="button"
				class="usage-indicator"
				data-tooltip="Context usage"
				data-on:click="el.focus()"
				aria-label={usage.text}
			>
				{usageRing(contextPercent, usageColor(contextPercent))}
				{renderContextTooltip(usage)}
			</button>
			{usage.limits && (
				<button
					type="button"
					class="usage-indicator"
					data-tooltip={usage.limits.label}
					data-on:click="el.focus()"
					aria-label={formatLimitsAriaLabel(usage.limits)}
				>
					{usageRing(limitPercent, usageColor(limitPercent))}
					{renderLimitsTooltip(usage.limits)}
				</button>
			)}
		</span>,
	);
}

function renderContextTooltip(usage: AppUsage): string {
	const { contextPercent, contextTokens, contextWindow } = usage;
	const compactions =
		usage.compactionCount && usage.compactionCount > 0
			? usage.compactionCount === 1
				? "1 compaction"
				: `${usage.compactionCount} compactions`
			: undefined;
	const cacheHit =
		usage.cacheHitPercent === undefined
			? undefined
			: `${usage.cacheHitPercent.toFixed(1)}% cache hit`;
	const footerLeft =
		[cacheHit, compactions].filter(Boolean).join(" · ") || "cache hit unavailable";
	const fallbackRight = [compactions, usage.costText].filter(Boolean).join(" · ");
	const hasContext =
		contextPercent !== undefined &&
		contextTokens !== undefined &&
		contextWindow !== undefined;

	return syncHtml(
		<span
			role="tooltip"
			data-slot="tooltip-content"
			popover="manual"
			class="usage-tooltip usage-tooltip-context"
		>
			{hasContext ? (
				<>
					<span class="usage-tooltip-heading">
						<strong class="usage-tooltip-title">Context usage</strong>
						<strong class="usage-tooltip-title">
							{Math.round(contextPercent)}% used
						</strong>
					</span>
					<span class="usage-tooltip-row">
						<strong>{formatTokens(contextTokens)} tokens</strong>
						<span class="inverse-fine-print">
							of {formatTokens(contextWindow)}
						</span>
					</span>
					<span class="usage-meter">
						<span
							class="usage-meter-value"
							style={`width: ${clamp(contextPercent, 0, 100)}%`}
						/>
					</span>
					<span class="inverse-fine-print usage-tooltip-footer">
						<span>{footerLeft}</span>
						<span>{usage.costText}</span>
					</span>
				</>
			) : (
				<>
					<span class="usage-tooltip-row">
						<strong class="usage-tooltip-title">Context usage</strong>
						<span class="inverse-fine-print usage-tooltip-small">
							{fallbackRight}
						</span>
					</span>
					<span class="inverse-fine-print usage-tooltip-note">
						Available after next response
					</span>
				</>
			)}
		</span>,
	);
}

function renderLimitsTooltip(limits: AppUsageLimits): string {
	return syncHtml(
		<span
			role="tooltip"
			data-slot="tooltip-content"
			popover="manual"
			class="usage-tooltip usage-tooltip-limits"
		>
			<strong class="usage-tooltip-label">{limits.label}</strong>
			{limits.status && (
				<span class="inverse-fine-print usage-tooltip-note">{limits.status}</span>
			)}
			{limits.windows.map((window, index) => {
				const resetNote = limitResetNote(window);
				return (
					<span
						class={
							index === 0
								? "usage-window"
								: "usage-window usage-window-spaced"
						}
					>
						<span class="usage-window-heading">
							<strong>{window.label}</strong>
							<strong>{window.remainingPercent}% left</strong>
						</span>
						<span class="usage-meter">
							<span
								class="usage-meter-value"
								style={`width: ${clamp(window.remainingPercent, 0, 100)}%`}
							/>
						</span>
						{resetNote && (
							<span class="inverse-fine-print usage-window-reset">
								{resetNote}
							</span>
						)}
					</span>
				);
			})}
		</span>,
	);
}

function limitResetNote(window: AppUsageLimitWindow): string | undefined {
	if (window.resetText !== "?") return `resets in ${window.resetText}`;
	return window.remainingPercent < 100 ? "reset time unavailable" : undefined;
}

function formatLimitsAriaLabel(limits: AppUsageLimits): string {
	if (limits.status) return `${limits.label} • ${limits.status}`;
	return `${limits.label} • ${limits.windows
		.map((window) => {
			const reset =
				window.resetText === "?" ? "" : `, resets in ${window.resetText}`;
			return `${window.label} ${window.remainingPercent}% left${reset}`;
		})
		.join(" • ")}`;
}

function usageRing(percent: number, className: string): string {
	const circumference = 2 * Math.PI * 10;
	return syncHtml(
		<svg class="usage-ring" viewBox="0 0 24 24" aria-hidden="true">
			<circle
				cx="12"
				cy="12"
				r="10"
				fill="none"
				stroke="currentColor"
				stroke-width="3"
				class="usage-ring-track"
			/>
			<circle
				cx="12"
				cy="12"
				r="10"
				fill="none"
				stroke="currentColor"
				stroke-width="3"
				stroke-linecap="round"
				class={`${className} usage-ring-value`}
				stroke-dasharray={circumference}
				stroke-dashoffset={
					circumference - (clamp(percent, 0, 100) / 100) * circumference
				}
			/>
		</svg>,
	);
}

function usageColor(percent: number): string {
	return percent > 90 ? "usage-ring-danger" : "usage-ring-normal";
}
