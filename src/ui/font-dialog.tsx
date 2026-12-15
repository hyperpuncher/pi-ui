import { $, ds, render } from "frag";

import {
	type FontKind,
	fontLabel,
	fontOptions,
	fontStack,
	getActiveFonts,
} from "#src/fonts.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";

const codePreview = `type User = { name: string };

const names = users.map(
  ({ name }: User) => name,
);`;

export function renderFontGallery(): string {
	const active = getActiveFonts();
	return render(
		<div id="font-gallery" class="dialog-body">
			{(["sans", "mono"] as const).map((kind) => (
				<div
					class="preference-grid"
					role="radiogroup"
					aria-label={kind === "sans" ? "Interface font" : "Code font"}
					data-show={() => $._fontKind === kind}
				>
					{fontOptions(kind).map((font, index) =>
						renderFontCard(kind, font, active[kind], index),
					)}
				</div>
			))}
		</div>,
	);
}

export function renderFontDialog(): string {
	return render(
		<dialog
			id="font-dialog"
			class="dialog font-dialog"
			popover="auto"
			aria-labelledby="font-dialog-title"
			data-signals__ifmissing={{
				_fontKind: "sans",
				_fontSearch: "",
			}}
			data-on:pi-ui-open-fonts={{
				window: true,
				run: (_, el) => {
					$._fontKind = "sans";
					$._fontSearch = "";
					el.togglePopover(true);
					if (el.querySelector(".font-card")) {
						window.piUi.codeTheme.loadFontPreviews(
							$._codeThemeLight,
							$._codeThemeDark,
						);
					} else {
						ds.get(endpoints.fonts);
					}
				},
			}}
		>
			<div class="dialog-panel font-dialog-panel" tabindex="-1" autofocus>
				<header>
					<div class="preference-dialog-heading">
						<div>
							<h2 id="font-dialog-title">Fonts</h2>
							<p class="preference-dialog-description">
								Local fonts are preferred, with a cached web fallback.
							</p>
						</div>
						<div
							class="font-kind segmented-control"
							role="group"
							aria-label="Font use"
						>
							{(["sans", "mono"] as const).map((kind) => (
								<button
									type="button"
									data-on:click={() => {
										$._fontKind = kind;
									}}
									data-attr:aria-pressed={() =>
										$._fontKind === kind ? "true" : "false"
									}
									aria-pressed={kind === "sans" ? "true" : "false"}
								>
									{kind === "sans" ? "Interface" : "Code"}
								</button>
							))}
						</div>
					</div>
					<input
						id="font-search"
						type="search"
						class="input preference-dialog-search"
						placeholder="Search fonts…"
						aria-label="Search fonts"
						autocomplete="off"
						spellcheck="false"
						data-autofocus-desktop=""
						data-bind:_font-search=""
					/>
				</header>
				<div id="font-gallery" class="dialog-body" />
				<footer class="preference-dialog-footer">
					<button
						type="button"
						class="btn"
						data-variant="outline"
						commandfor="font-dialog"
						command="hide-popover"
					>
						Done
					</button>
				</footer>
			</div>
		</dialog>,
	);
}

function renderFontCard(kind: FontKind, font: string, active: string, index: number) {
	const preferenceSignal = kind === "sans" ? "_fontSans" : "_fontMono";
	const label = fontLabel(kind, font);
	const id = `font-${kind}-${index}`;
	return (
		<label
			for={id}
			class="font-card"
			style={`font-family: ${fontStack(kind, font)}`}
			data-show={() =>
				!$._fontSearch.trim() ||
				label.toLowerCase().includes($._fontSearch.trim().toLocaleLowerCase())
			}
		>
			<input
				id={id}
				type="radio"
				name={`font-${kind}`}
				value={font}
				class="sr-only"
				checked={font === active}
				data-bind={preferenceSignal}
				data-on:change={() => {
					ds.post(endpoints.fonts, {
						payload: { fontKind: kind, fontName: font },
					});
				}}
			/>
			<strong class="font-card-title">{label}</strong>
			{kind === "mono" ? (
				<pre data-font-code-preview class="font-card-code">
					<code>{codePreview}</code>
				</pre>
			) : (
				<>
					<span class="font-card-sample">
						The quick brown fox jumps over the lazy dog.
					</span>
					<span class="font-card-glyphs">Aa Bb Cc 0123456789</span>
				</>
			)}
		</label>
	);
}
