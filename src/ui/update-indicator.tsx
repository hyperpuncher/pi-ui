import { endpoints } from "#src/server/routes/endpoints.ts";
import { Icon, type IconName } from "#src/ui/icon.tsx";
import { ShortcutTooltip } from "#src/ui/keyboard.tsx";
import { loaderIcon } from "#src/ui/status-icon.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";
import type { AvailableUpdate, UpdateProgress } from "#src/update-check.ts";
import { clamp } from "#src/utils/clamp.ts";

export function renderUpdateBadge(update: AvailableUpdate): string {
	const { icon, label, tooltip } = describeBadge(update);
	return syncHtml(
		<button
			id="update-badge"
			type="button"
			class="btn prompt-context-button update-badge"
			data-variant="ghost"
			data-size="sm"
			popovertarget="update-popover"
			aria-haspopup="dialog"
			aria-label={tooltip}
			data-tooltip={tooltip}
			data-tooltip-delay
		>
			<Icon name={icon} />
			<span class="prompt-context-label">{label}</span>
			<ShortcutTooltip label={tooltip} />
		</button>,
	);
}

export function renderUpdatePopover(
	update: AvailableUpdate,
	hasRunningSessions = false,
): string {
	const title = popoverTitle(update);
	return syncHtml(
		<div
			id="update-popover"
			popover="auto"
			data-popover
			data-side="top"
			data-align="start"
			class="update-popover"
			role="dialog"
			aria-label={title}
		>
			<div class="update-popover-heading">
				<strong class="update-popover-title">{title}</strong>
				<span class="update-popover-versions">
					<span safe>{update.currentVersion}</span>
					<span aria-hidden="true">→</span>
					<strong safe>{update.latestVersion}</strong>
				</span>
			</div>
			{renderPopoverBody(update, hasRunningSessions)}
			<a
				class="update-release-link"
				href={update.releaseUrl}
				target="_blank"
				rel="noreferrer noopener"
			>
				Release notes
			</a>
		</div>,
	);
}

function renderPopoverBody(update: AvailableUpdate, hasRunningSessions: boolean): string {
	switch (update.status) {
		case "downloading":
			return renderDownloadProgress(update.progress);
		case "restarting":
			return syncHtml(
				<div class="update-actions">
					<button
						type="button"
						class="btn"
						data-variant="secondary"
						data-size="sm"
						disabled
					>
						{loaderIcon("Restarting")}
						<span>Restarting…</span>
					</button>
				</div>,
			);
		case "ready":
			return syncHtml(
				<div class="update-actions">
					{hasRunningSessions && (
						<p class="update-status-note">A session is currently running.</p>
					)}
					{renderActionButton(
						endpoints.updateRestart,
						"rotate-ccw",
						"Restart to update",
					)}
				</div>,
			);
		case "error":
			return renderErrorBody(update);
		case "available":
			return update.canAutoUpdate
				? syncHtml(
						<div class="update-actions">
							{renderActionButton(
								endpoints.updateInstall,
								"arrow-up",
								"Update now",
							)}
						</div>,
					)
				: renderUpgradeCommand(update.upgradeCommand);
	}
}

function renderErrorBody(update: AvailableUpdate): string {
	return syncHtml(
		<div class="update-actions">
			{update.error && (
				<p class="update-error" safe>
					{update.error}
				</p>
			)}
			{update.canAutoUpdate
				? renderActionButton(endpoints.updateInstall, "arrow-up", "Retry update")
				: renderUpgradeCommand(update.upgradeCommand)}
		</div>,
	);
}

function renderActionButton(endpoint: string, icon: IconName, label: string): string {
	return syncHtml(
		<button
			type="button"
			class="btn"
			data-variant="primary"
			data-size="sm"
			autofocus
			data-on:click={`@post('${endpoint}', { payload: {}, retry: 'never' })`}
		>
			<Icon name={icon} />
			<span>{label}</span>
		</button>,
	);
}

function renderDownloadProgress(progress: UpdateProgress | undefined): string {
	const verifying = progress?.phase === "verifying";
	const ratio = progressRatio(progress);
	const percent = ratio === undefined ? undefined : Math.round(ratio * 100);
	return syncHtml(
		<div class="update-progress">
			<div class="update-progress-meta">
				{renderProgressLabel(verifying, progress)}
				{!verifying && percent !== undefined && (
					<span class="update-progress-percent">{percent}%</span>
				)}
			</div>
			<progress
				id="update-progress-bar"
				class="update-progress-bar"
				aria-label={verifying ? "Verifying update" : "Downloading update"}
				max="100"
				value={verifying ? 100 : percent}
			/>
		</div>,
	);
}

function renderProgressLabel(
	verifying: boolean,
	progress: UpdateProgress | undefined,
): string {
	if (verifying) {
		return syncHtml(
			<span class="update-progress-label">
				{loaderIcon("Verifying")}
				<span>Verifying…</span>
			</span>,
		);
	}
	return syncHtml(
		<span class="update-progress-label" safe>
			{formatProgressBytes(progress)}
		</span>,
	);
}

function renderUpgradeCommand(command: string): string {
	return syncHtml(
		<div class="update-command" data-code-block data-code-source={command}>
			<code safe>{command}</code>
			<button
				class="btn code-copy-button"
				data-variant="ghost"
				data-size="icon-xs"
				type="button"
				data-copy-code
				autofocus
				aria-label="Copy upgrade command"
			>
				<Icon name="copy" />
				<Icon name="check" />
			</button>
		</div>,
	);
}

function progressRatio(progress: UpdateProgress | undefined): number | undefined {
	if (!progress || !progress.totalBytes || progress.totalBytes <= 0) return undefined;
	return clamp(progress.receivedBytes / progress.totalBytes, 0, 1);
}

function formatProgressBytes(progress: UpdateProgress | undefined): string {
	if (!progress || (progress.receivedBytes === 0 && !progress.totalBytes)) {
		return "Connecting…";
	}
	const received = formatMegabytes(progress.receivedBytes);
	return progress.totalBytes && progress.totalBytes > 0
		? `${received} / ${formatMegabytes(progress.totalBytes)} MB`
		: `${received} MB`;
}

function formatMegabytes(bytes: number): string {
	return (bytes / 1_000_000).toFixed(1);
}

function describeBadge(update: AvailableUpdate) {
	switch (update.status) {
		case "downloading": {
			if (update.progress?.phase === "verifying") {
				return {
					icon: "arrow-up" as const,
					label: "Verifying…",
					tooltip: `Verifying pi-ui ${update.latestVersion}`,
				};
			}
			const ratio = progressRatio(update.progress);
			const percent = ratio === undefined ? undefined : Math.round(ratio * 100);
			return {
				icon: "arrow-up" as const,
				label: percent !== undefined ? `Updating ${percent}%` : "Updating…",
				tooltip:
					percent !== undefined
						? `Downloading pi-ui ${update.latestVersion} (${percent}%)`
						: `Downloading pi-ui ${update.latestVersion}`,
			};
		}
		case "ready":
			return {
				icon: "rotate-ccw" as const,
				label: "Restart",
				tooltip: `Restart to update to ${update.latestVersion}`,
			};
		case "restarting":
			return {
				icon: "rotate-ccw" as const,
				label: "Restarting…",
				tooltip: "Restarting pi-ui",
			};
		case "error":
			return {
				icon: "arrow-up" as const,
				label: "Update",
				tooltip: "Update failed",
			};
		case "available":
			return {
				icon: "arrow-up" as const,
				label: "Update",
				tooltip: `Update pi-ui to ${update.latestVersion}`,
			};
	}
}

function popoverTitle(update: AvailableUpdate): string {
	switch (update.status) {
		case "downloading":
			return update.progress?.phase === "verifying"
				? "Verifying update"
				: "Downloading update";
		case "ready":
			return "Update ready";
		case "restarting":
			return "Updating";
		case "error":
			return "Update failed";
		case "available":
			return "Update available";
	}
}
