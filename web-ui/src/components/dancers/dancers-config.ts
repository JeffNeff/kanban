// Single source of truth for the "Disco Dancers" easter egg. Shared by the
// overlay (which renders the dancers) and the settings dialog (which renders the
// controls), so the two can never drift. Tasteful, SFW silhouette dancers — the
// spiritual successor to the old desktop "dancers" toys, minus the NSFW part.

export type DanceSpeed = "chill" | "groovy" | "hyper";

/** User-tunable look and behaviour of the dancer overlay. */
export interface DancersConfig {
	/** Master on/off. Off behaves exactly like reduced motion — nothing renders. */
	readonly enabled: boolean;
	/** How many dancers stand on the board. */
	readonly count: number;
	/** Scale multiplier applied to every dancer (1 = native size). */
	readonly size: number;
	/** Silhouette colour as a `#rrggbb` (or `#rgb`) hex string. */
	readonly color: string;
	/** Dance tempo preset (drives the CSS animation duration). */
	readonly speed: DanceSpeed;
}

export const DANCERS_MIN_COUNT = 1;
export const DANCERS_MAX_COUNT = 12;

export const DANCERS_MIN_SIZE = 0.5;
export const DANCERS_MAX_SIZE = 2.5;
export const DANCERS_SIZE_STEP = 0.1;

/** Tempo presets in display order, slowest → fastest. `durationMs` is the base
 *  sway cycle length the overlay hands the CSS animation. */
export const DANCE_SPEEDS: readonly {
	id: DanceSpeed;
	label: string;
	description: string;
	durationMs: number;
}[] = [
	{ id: "chill", label: "Chill", description: "Slow, mellow sway", durationMs: 1400 },
	{ id: "groovy", label: "Groovy", description: "Steady disco groove", durationMs: 850 },
	{ id: "hyper", label: "Hyper", description: "Full rave mode", durationMs: 480 },
] as const;

/** A few quick-pick disco swatches for the colour control. */
export const DANCERS_COLOR_PRESETS = [
	"#FF3DA5",
	"#A371F7",
	"#4C9AFF",
	"#3FB950",
	"#D4A72C",
	"#F85149",
] as const;

export const DEFAULT_DANCERS_CONFIG: DancersConfig = {
	// Opt-in by default: a board full of dancing silhouettes shouldn't surprise
	// anyone (or sneak into a screenshot) until they flip it on in Settings.
	enabled: false,
	count: 4,
	size: 1,
	color: "#FF3DA5",
	speed: "groovy",
};

const DANCE_SPEED_IDS = new Set<string>(DANCE_SPEEDS.map((preset) => preset.id));

export function isDanceSpeed(value: unknown): value is DanceSpeed {
	return typeof value === "string" && DANCE_SPEED_IDS.has(value);
}

export function danceSpeedDurationMs(speed: DanceSpeed): number {
	return DANCE_SPEEDS.find((preset) => preset.id === speed)?.durationMs ?? 850;
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isHexColor(value: unknown): value is string {
	return typeof value === "string" && HEX_COLOR.test(value);
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/**
 * Coerce arbitrary (possibly malformed / partial / stale) persisted input into a
 * valid {@link DancersConfig}, filling every field from {@link
 * DEFAULT_DANCERS_CONFIG} and clamping numerics into range. Pure and total so it
 * can back both the localStorage hook and the settings draft without throwing.
 */
export function normalizeDancersConfig(value: unknown): DancersConfig {
	const raw = (typeof value === "object" && value !== null ? value : {}) as Partial<Record<keyof DancersConfig, unknown>>;

	const countRaw = typeof raw.count === "number" && Number.isFinite(raw.count) ? raw.count : DEFAULT_DANCERS_CONFIG.count;
	const sizeRaw = typeof raw.size === "number" && Number.isFinite(raw.size) ? raw.size : DEFAULT_DANCERS_CONFIG.size;

	return {
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_DANCERS_CONFIG.enabled,
		count: clamp(Math.round(countRaw), DANCERS_MIN_COUNT, DANCERS_MAX_COUNT),
		size: clamp(sizeRaw, DANCERS_MIN_SIZE, DANCERS_MAX_SIZE),
		color: isHexColor(raw.color) ? raw.color : DEFAULT_DANCERS_CONFIG.color,
		speed: isDanceSpeed(raw.speed) ? raw.speed : DEFAULT_DANCERS_CONFIG.speed,
	};
}

export function areDancersConfigsEqual(a: DancersConfig, b: DancersConfig): boolean {
	return (
		a.enabled === b.enabled &&
		a.count === b.count &&
		a.size === b.size &&
		a.color === b.color &&
		a.speed === b.speed
	);
}
