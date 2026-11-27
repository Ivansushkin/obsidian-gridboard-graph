import type { Translate } from "../i18n";
import { GraphDom } from "./dom";
import {
	EMPTY_COLOR_OVERRIDES,
	PALETTE_SLOTS,
	PALETTE_THEMES,
	isHexColor,
	type ColorOverrides,
	type PaletteSlot,
	type PaletteTheme,
} from "../settings/palette";

interface PaletteActions {
	setColor(theme: PaletteTheme, slot: PaletteSlot, value: string): void;
	reset(theme: PaletteTheme): void;
}

/** Keep color inputs and CSS overrides in sync in either settings surface. */
export class PaletteControls {
	private readonly abort = new AbortController();
	private readonly themeObserver = new MutationObserver(() =>
		this.refreshTheme(true),
	);
	private readonly inputs = new Map<
		PaletteSlot,
		{ input: HTMLInputElement; confirmed: string }
	>();
	private resetButton?: HTMLButtonElement;
	private context?: CanvasRenderingContext2D;
	private document: Document;
	private theme: PaletteTheme;
	private overrides?: ColorOverrides;
	private editable = true;
	private scopeRevision = 0;
	private editRevision = 0;

	constructor(
		private readonly root: HTMLElement,
		private readonly actions: PaletteActions,
		private readonly t: Translate,
		private readonly showTheme: (text: string) => void,
	) {
		root.classList.add("gg-palette");
		this.document = root.ownerDocument;
		this.theme = this.activeTheme();
		this.observeTheme();
	}

	private activeTheme(): PaletteTheme {
		return this.root
			.closest(".theme-light, .theme-dark")
			?.classList.contains("theme-light")
			? "light"
			: "dark";
	}

	/** Watch theme and snippet classes, including late changes in popout documents. */
	private observeTheme(): void {
		this.themeObserver.disconnect();
		this.themeObserver.observe(this.document.documentElement, {
			attributeFilter: ["class"],
		});
		if (this.document.body) {
			this.themeObserver.observe(this.document.body, {
				attributeFilter: ["class"],
			});
		}
	}

	bindColor(input: HTMLInputElement, slot: PaletteSlot): void {
		input.style.color = `var(--gg-color-${slot})`;
		const picker = { input, confirmed: "" };
		this.inputs.set(slot, picker);
		const { signal } = this.abort;
		let openedAt = this.editRevision;
		input.addEventListener(
			"click",
			() => {
				this.refreshTheme();
				openedAt = this.editRevision;
			},
			{ signal },
		);
		input.addEventListener(
			"change",
			() => {
				const value = input.value;
				this.refreshTheme();
				input.value = picker.confirmed;
				if (
					this.editable &&
					openedAt === this.editRevision &&
					isHexColor(value) &&
					value !== picker.confirmed
				) {
					this.actions.setColor(this.theme, slot, value);
				}
			},
			{ signal },
		);
	}

	bindReset(button: HTMLButtonElement): void {
		this.resetButton = button;
		button.classList.add("gg-reset-palette");
		button.addEventListener(
			"click",
			() => {
				this.refreshTheme();
				if (button.getAttribute("aria-disabled") !== "true") {
					this.actions.reset(this.theme);
				}
			},
			{ signal: this.abort.signal },
		);
	}

	/** Invalidate an open native picker before it can write to the new scope. */
	sync(
		overrides: ColorOverrides,
		editable: boolean,
		scopeRevision: number,
	): void {
		if (scopeRevision !== this.scopeRevision) {
			this.editRevision++;
		}
		this.scopeRevision = scopeRevision;
		this.editable = editable;
		const changed = overrides !== this.overrides;
		if (changed) {
			for (const slot of PALETTE_SLOTS) {
				for (const theme of PALETTE_THEMES) {
					this.root.style.setProperty(
						`--gg-${theme}-${slot}`,
						overrides[theme][slot] ?? "",
					);
				}
				this.root.style.setProperty(
					`--gg-color-${slot}`,
					`var(--gg-override-${slot}, color-mix(in srgb, var(--gg-${slot}-source) var(--gg-default-color-weight), var(--gg-text)))`,
				);
			}
			this.overrides = overrides;
		}
		this.refreshTheme(changed);
	}

	/** Re-read the active document and refresh CSS-derived swatches when needed. */
	refreshTheme(force = false): void {
		const theme = this.activeTheme();
		const document = this.root.ownerDocument;
		const moved = document !== this.document;
		const changed = theme !== this.theme || moved;
		if (moved) {
			this.document = document;
			this.context = undefined;
			this.observeTheme();
		}
		if (changed) {
			this.theme = theme;
			this.editRevision++;
		}
		const refresh = changed || force;
		const overrides = (this.overrides ?? EMPTY_COLOR_OVERRIDES)[theme];
		if (refresh) {
			this.showTheme(
				this.t(theme === "light" ? "paletteLight" : "paletteDark"),
			);
		}
		for (const [slot, picker] of this.inputs) {
			if (refresh || !picker.confirmed) {
				const value =
					overrides[slot]?.toLowerCase() ??
					this.readColor(picker.input);
				if (value !== picker.confirmed) {
					picker.confirmed = value;
					picker.input.value = value;
				}
			}
			picker.input.disabled = !this.editable;
		}
		if (this.resetButton) {
			const disabled =
				!this.editable || Object.keys(overrides).length === 0;
			this.resetButton.setAttribute("aria-disabled", String(disabled));
		}
	}

	localize(): void {
		this.showTheme(
			this.t(this.theme === "light" ? "paletteLight" : "paletteDark"),
		);
		if (this.resetButton) {
			this.resetButton.textContent = this.t("resetPalette");
		}
	}

	/** Convert the CSS resolved color to sRGB hex for native inputs. */
	private readColor(input: HTMLInputElement): string {
		if (!this.context) {
			const canvas = GraphDom.canvas(this.root);
			canvas.width = canvas.height = 1;
			this.context =
				canvas.getContext("2d", { willReadFrequently: true }) ??
				undefined;
		}
		const context = this.context;
		const window = this.document.defaultView;
		if (!context || !window) {
			return "#000000";
		}
		context.clearRect(0, 0, 1, 1);
		context.fillStyle = window.getComputedStyle(input).color;
		context.fillRect(0, 0, 1, 1);
		return (
			"#" +
			[...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]
				.map((channel) => channel.toString(16).padStart(2, "0"))
				.join("")
		);
	}

	dispose(): void {
		this.abort.abort();
		this.themeObserver.disconnect();
		for (const slot of PALETTE_SLOTS) {
			this.root.style.removeProperty(`--gg-color-${slot}`);
			for (const theme of PALETTE_THEMES) {
				this.root.style.removeProperty(`--gg-${theme}-${slot}`);
			}
		}
		this.root.classList.remove("gg-palette");
	}
}
