import { $, ds, render } from "frag";

import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppLlamaDialog, AppLlamaModel } from "#src/state/app-store.ts";

export function renderLlamaDialog(dialog: AppLlamaDialog | undefined): string {
	return render(
		<dialog
			id="llama-dialog"
			class="dialog"
			aria-labelledby="llama-dialog-title"
			closedby="any"
			data-preserve-attr="open"
			data-effect={
				dialog
					? (el) => {
							if (!el.open) el.showModal();
						}
					: (el) => {
							if (el.open) el.close();
						}
			}
			data-on:close={
				dialog &&
				((_, el) => {
					if (!el.open) ds.post(endpoints.llamaClose, { payload: {} });
				})
			}
		>
			{renderLlamaDialogContent(dialog)}
		</dialog>,
	);
}

function renderLlamaDialogContent(dialog: AppLlamaDialog | undefined) {
	const haystacks = dialog?.models.map(llamaSearchText) ?? [];
	return (
		<div id="llama-dialog-content" class="dialog-extra-wide">
			{dialog ? (
				<>
					<header>
						<h2 id="llama-dialog-title">llama.cpp models</h2>
						<p>{dialog.serverUrl ?? "Manage models loaded by the router."}</p>
					</header>
					{dialog.models.length > 0 && (
						<div>
							<label class="sr-only" for="llama-model-search">
								Search models
							</label>
							<input
								id="llama-model-search"
								type="search"
								class="input"
								placeholder="Search models…"
								autocomplete="off"
								autocorrect="off"
								spellcheck="false"
								data-bind:_llama-search
								autofocus
							/>
						</div>
					)}
					<div class="dialog-option-list">
						{dialog.models.length === 0 ? (
							<p class="dialog-empty">
								{dialog.error ?? dialog.status ?? "No models found."}
							</p>
						) : (
							<>
								{dialog.models.map((model) => renderModel(model, dialog))}
								<p
									class="dialog-empty"
									style="display: none"
									data-show={() =>
										!haystacks.some((model) =>
											model.includes(
												$._llamaSearch.trim().toLowerCase(),
											),
										)
									}
								>
									No models found.
								</p>
							</>
						)}
					</div>
					{dialog.progress && (
						<div class="dialog-flow-compact">
							<div class="dialog-progress-heading">
								<span>{dialog.progress.label}</span>
								{dialog.progress.ratio !== undefined && (
									<span>
										{Math.round(dialog.progress.ratio * 100)}%
									</span>
								)}
							</div>
							<div
								class="dialog-progress-track"
								role="progressbar"
								aria-label={dialog.progress.label}
								aria-valuemin="0"
								aria-valuemax="100"
								aria-valuenow={
									dialog.progress.ratio === undefined
										? undefined
										: Math.round(dialog.progress.ratio * 100)
								}
							>
								<div
									class="dialog-progress-value"
									style={`transform: scaleX(${dialog.progress.ratio ?? 0})`}
								/>
							</div>
						</div>
					)}
					{(dialog.status || dialog.error) && dialog.models.length > 0 && (
						<p class={["dialog-message", dialog.error && "error-foreground"]}>
							{dialog.error ?? dialog.status}
						</p>
					)}
					<footer>
						<button
							type="button"
							class="btn"
							data-variant="outline"
							commandfor="llama-dialog"
							command="close"
						>
							Close
						</button>
					</footer>
				</>
			) : (
				<div />
			)}
		</div>
	);
}

function renderModel(model: AppLlamaModel, dialog: AppLlamaDialog) {
	const active = model.status === "loaded" || model.status === "sleeping";
	const busy = Boolean(dialog.busyModel);
	return (
		<button
			type="button"
			class="btn dialog-option dialog-option-between"
			data-variant="ghost"
			disabled={busy}
			data-show={() =>
				llamaSearchText(model).includes($._llamaSearch.trim().toLowerCase())
			}
			data-on:click={() => {
				ds.post(endpoints.llamaToggle, {
					payload: { llamaModel: model.id },
					retry: "never",
				});
			}}
		>
			<span class="dialog-option-text">
				<span class="dialog-model-name">{model.id}</span>
				{model.label && (
					<span class="dialog-option-description">{model.label}</span>
				)}
			</span>
			<span class="badge" data-variant={active ? "default" : "secondary"}>
				{dialog.busyModel === model.id
					? active
						? "unloading"
						: "loading"
					: model.status}
			</span>
		</button>
	);
}

function llamaSearchText(model: AppLlamaModel): string {
	return model.label
		? `${model.id} ${model.label}`.toLowerCase()
		: model.id.toLowerCase();
}
