import {
	type FontKind,
	fontLabel,
	fontOptions,
	fontStack,
	getActiveFonts,
} from "#src/fonts.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { syncHtml } from "#src/ui/sync-html.ts";

const codePreview = `type User = { name: string };

const names = users.map(
  ({ name }: User) => name,
);`;

export function renderFontGallery(): string {
	const active = getActiveFonts();
	return syncHtml(
		<div id="font-gallery" class="dialog-body">
			{(["sans", "mono"] as const).map((kind) => (
				<div
					class="preference-grid"
					role="radiogroup"
					aria-label={kind === "sans" ? "Interface font" : "Code font"}
					data-show={`$_fontKind === ${JSON.stringify(kind)}`}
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
	return syncHtml(
		<dialog
			id="font-dialog"
			class="dialog font-dialog"
			popover="auto"
			aria-labelledby="font-dialog-title"
			data-signals__ifmissing={JSON.stringify({
				_fontKind: "sans",
				_fontSearch: "",
			})}
			data-on:pi-ui-open-fonts__window={`
				$_fontKind = 'sans';
				$_fontSearch = '';
				el.togglePopover(true);
				if (el.querySelector('.font-card'))
					window.piUi.codeTheme.loadFontPreviews($_codeThemeLight, $_codeThemeDark);
				else @get('${endpoints.fonts}');
			`}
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
									data-on:click={`$_fontKind = ${JSON.stringify(kind)}`}
									data-attr:aria-pressed={`$_fontKind === ${JSON.stringify(kind)} ? 'true' : 'false'`}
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

function renderFontCard(
	kind: FontKind,
	font: string,
	active: string,
	index: number,
): string {
	const preferenceSignal = kind === "sans" ? "_fontSans" : "_fontMono";
	const label = fontLabel(kind, font);
	const id = `font-${kind}-${index}`;
	return syncHtml(
		<label
			for={id}
			class="font-card"
			style={`font-family: ${fontStack(kind, font)}`}
			data-show={`
				!$_fontSearch.trim() ||
				${JSON.stringify(label.toLowerCase())}.includes(
					$_fontSearch.trim().toLocaleLowerCase()
				)
			`}
		>
			<input
				id={id}
				type="radio"
				name={`font-${kind}`}
				value={font}
				class="sr-only"
				checked={font === active}
				data-bind={preferenceSignal}
				data-on:change={`@post('${endpoints.fonts}', { payload: { fontKind: ${JSON.stringify(kind)}, fontName: ${JSON.stringify(font)} } })`}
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
		</label>,
	);
}
