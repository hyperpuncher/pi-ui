import { $, ds, render } from "frag";

import {
	CODE_THEME_PREVIEW,
	type CodeThemeOption,
	codeThemesFor,
} from "#src/code-themes.ts";
import { activeCodeThemes } from "#src/pierre-theme.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";

export function renderCodeThemeGallery(): string {
	const active = activeCodeThemes;
	return render(
		<div
			id="code-theme-gallery"
			class="dialog-body preference-grid"
			data-indicator:_code-theme-saving
			data-attr:inert={() => $._codeThemeSaving}
			data-effect={(el) => {
				const appearance = $._codeThemeAppearance;
				const query = $._codeThemeSearch.trim().toLocaleLowerCase();
				const activeName =
					appearance === "dark" ? $._codeThemeDark : $._codeThemeLight;
				for (const card of el.children) {
					if (!(card instanceof HTMLElement)) continue;
					const matchesAppearance = card.dataset.themeAppearance === appearance;
					card.hidden =
						!matchesAppearance ||
						(query !== "" &&
							!(card.dataset.themeLabel ?? "").includes(query));
					if (matchesAppearance) {
						card.ariaPressed =
							card.dataset.themeName === activeName ? "true" : "false";
					}
				}
			}}
			data-on:click={(evt) => {
				if (!(evt.target instanceof Element)) return;
				const card = evt.target.closest<HTMLButtonElement>(".code-theme-card");
				if (!card) return;
				const label =
					card.querySelector(".code-theme-name")?.textContent ??
					card.dataset.themeName ??
					"";
				$._codeThemeStatus = `Applying ${label}…`;
				ds.post(endpoints.codeTheme, {
					payload: {
						codeThemeAppearance: card.dataset.themeAppearance,
						codeThemeName: card.dataset.themeName,
					},
				});
			}}
		>
			{(["light", "dark"] as const).flatMap((appearance) =>
				codeThemesFor(appearance).map((theme) =>
					renderThemeCard(theme, active[appearance]),
				),
			)}
		</div>,
	);
}

export function renderCodeThemeDialog(): string {
	const themeLabels: Record<"light" | "dark", string[]> = {
		light: codeThemesFor("light").map((theme) => theme.label.toLowerCase()),
		dark: codeThemesFor("dark").map((theme) => theme.label.toLowerCase()),
	};
	return render(
		<dialog
			id="code-theme-dialog"
			class="dialog code-theme-dialog"
			popover="auto"
			aria-labelledby="code-theme-title"
			data-signals__ifmissing={{
				_codeThemeAppearance: "light",
				_codeThemeSearch: "",
				_codeThemeStatus: "",
			}}
			data-on:pi-ui-open-code-theme={{
				window: true,
				run: (_, el) => {
					$._codeThemeAppearance = window.piUiTheme.currentMode();
					$._codeThemeSearch = "";
					$._codeThemeStatus = "";
					el.togglePopover(true);
					if (el.querySelector(".code-theme-card")) {
						window.piUi.codeTheme.loadPreviews();
					} else {
						ds.get(endpoints.codeTheme);
					}
				},
			}}
			data-on:pi-ui-code-theme-changed={{
				window: true,
				run: () => {
					if ($._codeThemeStatus.startsWith("Applying ")) {
						$._codeThemeStatus =
							"Applied " +
							($._codeThemeAppearance === "dark"
								? $._codeThemeDark
								: $._codeThemeLight);
					}
				},
			}}
			data-on:datastar-fetch={(evt) => {
				if (
					(evt.detail.type === "error" ||
						evt.detail.type === "retries-failed") &&
					evt.detail.el?.id === "code-theme-gallery"
				) {
					$._codeThemeStatus = "Could not apply theme. Try again.";
				}
			}}
		>
			<div class="dialog-panel code-theme-dialog-panel" tabindex="-1" autofocus>
				<header>
					<div class="preference-dialog-heading">
						<div>
							<h2 id="code-theme-title">Code themes</h2>
							<p class="preference-dialog-description">
								Choose light and dark syntax themes independently.
							</p>
						</div>
						<div
							class="code-theme-mode segmented-control"
							role="group"
							aria-label="Theme appearance"
						>
							{(["light", "dark"] as const).map((appearance) => (
								<button
									type="button"

									data-code-theme-mode={appearance}
									data-on:click={() => {
										$._codeThemeStatus = "";
										$._codeThemeAppearance = appearance;
									}}
									data-attr:aria-pressed={() =>
										$._codeThemeAppearance === appearance
											? "true"
											: "false"
									}
									aria-pressed={
										appearance === "light" ? "true" : "false"
									}
								>
									{appearance}
								</button>
							))}
						</div>
					</div>
					<label class="sr-only" for="code-theme-search">
						Search code themes
					</label>
					<input
						id="code-theme-search"
						type="search"
						class="input preference-dialog-search"
						placeholder="Search themes…"
						autocomplete="off"
						spellcheck="false"
						data-autofocus-desktop=""
						data-bind:_code-theme-search=""
						data-on:input={() => {
							$._codeThemeStatus = "";
						}}
					/>
				</header>
				<div id="code-theme-gallery" class="dialog-body preference-grid" />
				<footer class="preference-dialog-footer preference-dialog-footer-between">
					<span
						id="code-theme-status"
						role="status"
						data-text={() =>
							$._codeThemeStatus ||
							($._codeThemeSearch
								? themeLabels[$._codeThemeAppearance].filter((label) =>
										label.includes(
											$._codeThemeSearch.trim().toLocaleLowerCase(),
										),
									).length + " matching themes"
								: themeLabels[$._codeThemeAppearance].length +
									" " +
									$._codeThemeAppearance +
									" themes")
						}
					>
						Choose a light theme
					</span>
					<button
						type="button"
						class="btn"
						data-variant="outline"
						commandfor="code-theme-dialog"
						command="hide-popover"
					>
						Done
					</button>
				</footer>
			</div>
		</dialog>,
	);
}

function renderThemeCard(theme: CodeThemeOption, active: string) {
	return (
		<button
			type="button"
			class="code-theme-card"
			data-theme-name={theme.name}
			data-theme-label={theme.label.toLowerCase()}
			data-theme-appearance={theme.appearance}
			aria-pressed={theme.name === active ? "true" : "false"}
		>
			<pre class="code-theme-preview">
				<code>{CODE_THEME_PREVIEW}</code>
			</pre>
			<span class="code-theme-meta">
				<strong class="code-theme-name">{theme.label}</strong>
			</span>
		</button>
	);
}
