import { GitMerge } from "lucide-react";

import { PersonaIcon } from "@/components/persona-icon";
import { cn } from "@/components/ui/cn";
import type { BoardThread } from "@/types/board";

type LanePersonaBadgeVariant = "header" | "tab" | "chip";

interface LanePersonaBadgeProps {
	// The lane this badge identifies. Null when only the id is known (e.g. a lane
	// whose thread record is not loaded); the badge then degrades to the id label.
	thread: BoardThread | null;
	threadId: string;
	variant: LanePersonaBadgeVariant;
	// Render the lane name text. Set false to keep only the leading icon/dot (used by
	// the inline rename editor, where the name input replaces the text).
	showTitle?: boolean;
	// Render the persona tagline as a subtitle. Only honored in the "header" variant
	// (the only surface with room for two lines).
	showTagline?: boolean;
	className?: string;
}

// Icon glyph size shared across variants; matches the review/merge GitMerge size
// the sidebar tab already used.
const ICON_SIZE = 13;

// The single place that decides how a lane presents its identity. Three cases,
// centralized so headers, tabs, and chips stay consistent:
//   1. review/merge lane  → gold GitMerge glyph (its dedicated treatment),
//   2. a resolved persona → the persona's lucide icon tinted with its color,
//   3. a custom lane      → the legacy color dot.
// Only the dynamic persona/lane color is an inline style; everything else is
// design-token classes.
export function LanePersonaBadge({
	thread,
	threadId,
	variant,
	showTitle = true,
	showTagline = false,
	className,
}: LanePersonaBadgeProps): React.ReactElement {
	const isReviewMerge = thread?.role === "review_merge";
	const persona = thread?.persona ?? null;
	const name = thread?.name ?? threadId;
	// Persona title is the most descriptive label; fall back to the lane name.
	const tooltip = persona?.title ?? name;

	let indicator: React.ReactNode;
	if (isReviewMerge) {
		indicator = <GitMerge size={ICON_SIZE} className="shrink-0 text-status-gold" aria-hidden="true" />;
	} else if (persona) {
		indicator = (
			<PersonaIcon name={persona.icon} size={ICON_SIZE} className="shrink-0" style={{ color: persona.color }} />
		);
	} else {
		indicator = (
			<span
				className="size-2 shrink-0 rounded-full"
				style={{ backgroundColor: thread?.color ?? "var(--color-status-blue)" }}
				aria-hidden="true"
			/>
		);
	}

	// Header with a tagline gets a two-line stack (name over tagline subtitle).
	if (variant === "header" && showTagline && persona) {
		return (
			<span className={cn("flex min-w-0 items-center gap-1.5", className)} title={tooltip}>
				{indicator}
				<span className="flex min-w-0 flex-col leading-tight">
					<span className="truncate">{name}</span>
					<span className="truncate text-[10px] font-normal text-text-tertiary">{persona.tagline}</span>
				</span>
			</span>
		);
	}

	return (
		<span className={cn("flex min-w-0 items-center gap-1.5", className)} title={tooltip}>
			{indicator}
			{showTitle ? <span className={cn("truncate", variant === "tab" && "max-w-[8rem]")}>{name}</span> : null}
		</span>
	);
}
