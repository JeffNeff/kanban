import { BookText, FlaskConical, type LucideIcon, Server, ShieldCheck, Tag } from "lucide-react";
import type { CSSProperties } from "react";

// Static allowlist mapping a persona's lucide icon NAME (the canonical set stored
// in the registry `icon` field — see `LANE_PERSONAS`) to its lucide component.
// These are named imports on purpose: they tree-shake. Do NOT swap this for
// `lucide-react/dynamic`, which pulls the entire icon set into the bundle. A unit
// test asserts every registered persona icon name has an entry here.
const PERSONA_ICON_BY_NAME: Record<string, LucideIcon> = {
	Server,
	FlaskConical,
	BookText,
	ShieldCheck,
};

// Stable fallback for an unrecognized icon name (e.g. a newly added persona whose
// icon has not yet been added to the allowlist), so a lane never renders icon-less.
const FALLBACK_PERSONA_ICON: LucideIcon = Tag;

// Resolve a persona icon name to its lucide component, falling back to a stable
// neutral icon when the name is missing or unknown.
export function personaIcon(name: string | null | undefined): LucideIcon {
	if (!name) {
		return FALLBACK_PERSONA_ICON;
	}
	return PERSONA_ICON_BY_NAME[name] ?? FALLBACK_PERSONA_ICON;
}

interface PersonaIconProps {
	name: string | null | undefined;
	size?: number;
	style?: CSSProperties;
	className?: string;
}

// Thin renderer for a persona icon. The persona's color is dynamic, so callers pass
// it via `style` (the one place inline style is warranted); everything else is
// design-token classes on the caller side.
export function PersonaIcon({ name, size = 14, style, className }: PersonaIconProps): React.ReactElement {
	const Icon = personaIcon(name);
	return <Icon size={size} style={style} className={className} aria-hidden="true" />;
}
