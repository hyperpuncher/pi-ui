import { prepareFileTreeInput } from "@pierre/trees/input";

export function sortWorkspaceReviewEntries<T extends Readonly<{ path: string }>>(
	entries: readonly T[],
): T[] {
	const entriesByPath = new Map(entries.map((entry) => [entry.path, entry]));
	return prepareFileTreeInput(entries.map((entry) => entry.path)).paths.map((path) =>
		entriesByPath.get(path)!,
	);
}

export const workspaceTreeStyle = [
	"--trees-bg-override: var(--surface-pane)",
	"--trees-bg-muted-override: var(--surface-muted)",
	"--trees-border-color-override: transparent",
	"--trees-fg-override: var(--text)",
	"--trees-font-family-override: var(--font-sans)",
	"--trees-focus-ring-color-override: var(--focus-ring)",
	"--trees-padding-inline-override: 8px",
	"--trees-scrollbar-gutter-override: 4px",
	"--trees-search-bg-override: transparent",
	"--trees-selected-bg-override: var(--selection)",
	"--trees-selected-focused-border-color-override: var(--text-muted)",
	"--trees-status-added-override: var(--status-success)",
	"--trees-status-deleted-override: var(--git-deleted, var(--status-error))",
	"--trees-status-modified-override: var(--git-modified, var(--chart-1))",
	"--trees-status-renamed-override: var(--git-modified, var(--chart-1))",
	"--trees-status-untracked-override: var(--status-success)",
].join("; ");

// Pierre has no host variables for neutral labels beside colored Git badges
// or for disabling sticky-row layer promotion, which blurs text in this panel.
export const workspaceTreeUnsafeCss = `
	[data-item-git-status] > [data-item-section='content'] { color: var(--trees-fg); }
	[data-item-git-status]:not([data-item-git-status='ignored']) > [data-item-section='git'] > span {
		font-size: 0;
	}
	[data-item-git-status]:not([data-item-git-status='ignored']) > [data-item-section='git'] > span::after {
		font-family: var(--font-mono);
		font-size: 0.8125rem;
		line-height: 1;
	}
	[data-item-git-status='modified'] > [data-item-section='git'] > span::after { content: "~"; }
	[data-item-git-status='added'] > [data-item-section='git'] > span::after { content: "+"; }
	[data-item-git-status='deleted'] > [data-item-section='git'] > span::after { content: "−"; }
	[data-item-git-status='renamed'] > [data-item-section='git'] > span::after { content: "→"; }
	[data-item-git-status='untracked'] > [data-item-section='git'] > span::after { content: "?"; }
	[data-item-section='git'] [data-icon-name='file-tree-icon-dot'] {
		width: 4px;
		height: 4px;
		transform: none;
	}
	[data-file-tree-virtualized-sticky='true'] { will-change: auto; }
	[data-file-tree-search-input] {
		border-radius: var(--radius-md);
		box-shadow: inset 0 0 0 1px var(--border);
		transition: box-shadow 130ms ease;
	}
	[data-file-tree-search-input]:hover {
		box-shadow: inset 0 0 0 1px var(--border-hover);
	}
	[data-file-tree-search-input]:is(:focus-visible, [data-file-tree-search-input-fake-focus='true']) {
		box-shadow: inset 0 0 0 1px var(--focus-ring);
		outline: 2px solid transparent;
		outline-offset: 1px;
	}
`;

export const workspaceReviewTreeOptions = {
	density: "compact" as const,
	fileTreeSearchMode: "hide-non-matches" as const,
	flattenEmptyDirectories: true,
	id: "review-file-tree",
	initialExpansion: "open" as const,
	initialVisibleRowCount: 20,
	labels: { searchAriaLabel: "Search changed files" },
	search: true,
	searchBlurBehavior: "keep" as const,
	stickyFolders: false,
	unsafeCSS: workspaceTreeUnsafeCss,
};
