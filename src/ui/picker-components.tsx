import { Icon, type IconName } from "#src/ui/icon.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";

const fileIconGroups: ReadonlyArray<readonly [IconName, readonly string[]]> = [
	["file-json", ["json", "jsonc", "toml", "xml", "yaml", "yml"]],
	[
		"file-code",
		[
			"astro",
			"bash",
			"c",
			"cjs",
			"cpp",
			"cs",
			"css",
			"fish",
			"go",
			"h",
			"hpp",
			"htm",
			"html",
			"java",
			"js",
			"jsx",
			"kt",
			"lua",
			"mjs",
			"nix",
			"php",
			"py",
			"rb",
			"rs",
			"scss",
			"sh",
			"sql",
			"svelte",
			"swift",
			"ts",
			"tsx",
			"vue",
			"zig",
			"zsh",
		],
	],
	[
		"file-text",
		["cfg", "conf", "csv", "env", "ini", "log", "md", "mdx", "rst", "tsv", "txt"],
	],
	["file-image", ["avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp"]],
	["file-archive", ["7z", "bz2", "gz", "rar", "tar", "tgz", "xz", "zip"]],
	["file-audio", ["aac", "flac", "m4a", "mp3", "ogg", "wav"]],
	["file-video-camera", ["avi", "m4v", "mkv", "mov", "mp4", "mpeg", "mpg", "webm"]],
];

const fileIconByExtension = new Map<string, IconName>(
	fileIconGroups.flatMap(([icon, extensions]) =>
		extensions.map((ext) => [ext, icon] as const),
	),
);

function filePickerIconName(label: string): IconName {
	if (label.endsWith("/")) return "folder";
	const dot = label.lastIndexOf(".");
	if (dot <= 0 || dot === label.length - 1) return "file";
	return fileIconByExtension.get(label.slice(dot + 1).toLowerCase()) ?? "file";
}

function filePickerDirectory(label: string, description: string): string {
	const path = description.trim().replace(/\/+$/, "");
	if (!path) return "";
	const cleanLabel = label.replace(/\/+$/, "");
	if (path === cleanLabel) return "";
	const lastSlash = path.lastIndexOf("/");
	return lastSlash <= 0 ? path : path.slice(0, lastSlash);
}

export function PickerList(props: {
	id: string;
	label: string;
	children: JSX.Element | JSX.Element[] | string[];
	class?: string;
	role?: "listbox" | "menu";
}): string {
	return syncHtml(
		<ul
			id={props.id}
			aria-label={props.label}
			role={props.role ?? "listbox"}
			class={props.class ?? "picker-list"}
		>
			{props.children}
		</ul>,
	);
}

export function PickerRow(props: {
	kind: "file" | "slash";
	value: string;
	label: string;
	description: string;
	selected?: boolean;
}): string {
	const directory = filePickerDirectory(props.label, props.description);
	return syncHtml(
		<li
			id={`file-option-${encodeURIComponent(props.value)}`}
			role="option"
			data-picker-kind={props.kind}
			data-picker-value={props.value}
			class="picker-row"
			aria-selected={props.selected ? "true" : "false"}
			data-file-row
		>
			<div class="picker-row-button picker-row-file-button">
				<Icon
					name={filePickerIconName(props.label)}
					class="picker-row-file-icon"
				/>
				<span class="picker-row-file-name" safe>
					{props.label}
				</span>
				{directory && (
					<span class="picker-row-file-path" safe>
						{directory}
					</span>
				)}
			</div>
		</li>,
	);
}

export function PickerMetadata(props: { text: string }): string {
	return syncHtml(
		<span class="badge" data-variant="secondary" safe>
			{props.text}
		</span>,
	);
}
