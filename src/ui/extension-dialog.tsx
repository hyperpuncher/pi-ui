import { $, ds, render } from "frag";

import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppExtensionDialog } from "#src/state/app-store.ts";

export function renderExtensionDialog(dialog: AppExtensionDialog | undefined): string {
	return render(
		<dialog
			id="extension-dialog"
			class="dialog"
			aria-labelledby="extension-dialog-title"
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
					if (!el.open) {
						ds.post(endpoints.extensionUiResponse, {
							payload: {
								extensionRequestId: dialog.id,
								extensionResponse: "",
								extensionCancelled: true,
							},
							retry: "never",
						});
					}
				})
			}
			data-signals:_extension-response__ifmissing="''"
		>
			{renderExtensionDialogContent(dialog)}
		</dialog>,
	);
}

function renderExtensionDialogContent(dialog: AppExtensionDialog | undefined) {
	return (
		<div
			id="extension-dialog-content"
			class="dialog-wide"
			data-effect={
				!dialog &&
				(() => {
					$._extensionResponse = "";
				})
			}
		>
			{dialog ? renderContent(dialog) : <div />}
		</div>
	);
}

function renderContent(dialog: AppExtensionDialog) {
	if (dialog.kind === "select") return renderSelect(dialog);
	if (dialog.kind === "confirm") return renderConfirm(dialog);
	return renderText(dialog);
}

function renderSelect(dialog: Extract<AppExtensionDialog, { kind: "select" }>) {
	return (
		<>
			<header>
				<h2 id="extension-dialog-title">{dialog.title}</h2>
			</header>
			<div class="dialog-option-list">
				{dialog.options.map((option) => (
					<button
						type="button"
						class="btn dialog-option"
						data-variant="ghost"
						data-on:click={(_, el) => {
							ds.post(endpoints.extensionUiResponse, {
								payload: {
									extensionRequestId: dialog.id,
									extensionResponse: el.textContent ?? "",
									extensionCancelled: false,
								},
								retry: "never",
							});
						}}
					>
						{option}
					</button>
				))}
			</div>
			{cancelFooter()}
		</>
	);
}

function renderConfirm(dialog: Extract<AppExtensionDialog, { kind: "confirm" }>) {
	return (
		<>
			<header>
				<h2 id="extension-dialog-title">{dialog.title}</h2>
				<p>{dialog.message}</p>
			</header>
			<footer>
				<button
					type="button"
					class="btn"
					data-variant="outline"
					commandfor="extension-dialog"
					command="close"
				>
					Cancel
				</button>
				<button
					type="button"
					class="btn"
					data-on:click={() => {
						ds.post(endpoints.extensionUiResponse, {
							payload: {
								extensionRequestId: dialog.id,
								extensionResponse: "confirm",
								extensionCancelled: false,
							},
							retry: "never",
						});
					}}
					autofocus
				>
					Confirm
				</button>
			</footer>
		</>
	);
}

function renderText(dialog: Extract<AppExtensionDialog, { kind: "input" | "editor" }>) {
	const submit = ds(() => {
		ds.post(endpoints.extensionUiResponse, {
			payload: {
				extensionRequestId: dialog.id,
				extensionResponse: $._extensionResponse,
				extensionCancelled: false,
			},
			retry: "never",
		});
	});
	return (
		<>
			<header>
				<h2 id="extension-dialog-title">{dialog.title}</h2>
			</header>
			<div
				id={`extension-input-${dialog.id}`}
				class="field"
				data-prefill={dialog.prefill ?? ""}
				data-init={(el) => {
					$._extensionResponse = el.dataset.prefill ?? "";
				}}
			>
				<label class="sr-only" for="extension-dialog-input">
					{dialog.title}
				</label>
				{dialog.kind === "editor" ? (
					<textarea
						id="extension-dialog-input"
						class="dialog-editor"
						placeholder={dialog.placeholder}
						data-bind:_extension-response
						autofocus
					/>
				) : (
					<input
						id="extension-dialog-input"
						type="text"
						placeholder={dialog.placeholder}
						data-bind:_extension-response
						autocomplete="off"
						data-on:keydown={(evt) => {
							if (evt.key === "Enter" && !evt.isComposing) {
								evt.preventDefault();
								ds.post(endpoints.extensionUiResponse, {
									payload: {
										extensionRequestId: dialog.id,
										extensionResponse: $._extensionResponse,
										extensionCancelled: false,
									},
									retry: "never",
								});
							}
						}}
						autofocus
					/>
				)}
			</div>
			<footer>
				<button
					type="button"
					class="btn"
					data-variant="outline"
					commandfor="extension-dialog"
					command="close"
				>
					Cancel
				</button>
				<button type="button" class="btn" data-on:click={submit}>
					Continue
				</button>
			</footer>
		</>
	);
}

function cancelFooter() {
	return (
		<footer>
			<button
				type="button"
				class="btn"
				data-variant="outline"
				commandfor="extension-dialog"
				command="close"
			>
				Cancel
			</button>
		</footer>
	);
}
