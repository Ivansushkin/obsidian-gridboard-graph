export const GRIDBOARD_ICON_ID = "gridboard-linked-levels";

// Scale the 24-unit drawing to the 100-unit view box used by Obsidian.
export const GRIDBOARD_ICON_SVG = `
<g transform="scale(${100 / 24})" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
	<path d="M10.75 7v3.25m5 3.5V17"/>
	<rect x="3" y="3.5" width="18" height="3.5" rx="1.15"/>
	<rect x="8" y="10.25" width="13" height="3.5" rx="1.15"/>
	<rect x="13" y="17" width="8" height="3.5" rx="1.15"/>
</g>`;
