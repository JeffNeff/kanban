import { AlertCircle, Clock, Timer } from "lucide-react";
import type { ReactNode } from "react";

import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import type { LaneStatus } from "@/state/lane-health";

// Glyph size shared with the card status markers so the lane and its cards read at
// the same scale.
const ICON_SIZE = 12;

interface LaneStatusIndicatorProps {
	status: LaneStatus | undefined;
	// Tab strip variant: render only the single highest-priority glyph (plus the
	// escalation pill) so the horizontally-scrolling strip never crowds.
	compact?: boolean;
}

interface LaneIndicatorGlyph {
	key: string;
	node: ReactNode;
	isEscalation?: boolean;
}

// The escalation count pill — the same red pill the sidebar tab used before this
// rollup folded it in. The most actionable signal, so it is always shown.
function EscalationPill({ count }: { count: number }): React.ReactElement {
	return (
		<span className="inline-flex min-w-4 items-center justify-center rounded-full bg-status-red px-1 text-[10px] font-semibold text-white">
			{count}
		</span>
	);
}

// Build the priority-ordered glyphs for a lane. The order mirrors the per-card
// status marker (board-card.tsx): busy spinner, then escalation, then the health
// states (api_error → stuck → rate_limited), then ready-for-review last.
function buildIndicatorGlyphs(status: LaneStatus): LaneIndicatorGlyph[] {
	const glyphs: LaneIndicatorGlyph[] = [];
	if (status.running > 0) {
		glyphs.push({ key: "running", node: <Spinner size={ICON_SIZE} /> });
	}
	if (status.escalated > 0) {
		glyphs.push({ key: "escalated", node: <EscalationPill count={status.escalated} />, isEscalation: true });
	}
	if (status.apiError > 0) {
		glyphs.push({ key: "api_error", node: <AlertCircle size={ICON_SIZE} className="text-status-red" /> });
	}
	if (status.stuck > 0) {
		glyphs.push({ key: "stuck", node: <Clock size={ICON_SIZE} className="text-status-orange" /> });
	}
	if (status.rateLimited > 0) {
		glyphs.push({ key: "rate_limited", node: <Timer size={ICON_SIZE} className="text-status-gold" /> });
	}
	if (status.readyForReview > 0) {
		glyphs.push({
			key: "ready",
			node: (
				<span className="text-[10px] font-semibold text-status-green tabular-nums">{status.readyForReview}</span>
			),
		});
	}
	return glyphs;
}

// One-line tooltip summarizing every non-zero count (the visible glyphs may be a
// subset in compact mode, so the tooltip always carries the full picture).
function summarizeLaneStatus(status: LaneStatus): string {
	const parts: string[] = [];
	if (status.running > 0) {
		parts.push(`${status.running} running`);
	}
	if (status.escalated > 0) {
		parts.push(`${status.escalated} flagged for review`);
	}
	if (status.apiError > 0) {
		parts.push(`${status.apiError} API error${status.apiError === 1 ? "" : "s"}`);
	}
	if (status.stuck > 0) {
		parts.push(`${status.stuck} stuck`);
	}
	if (status.rateLimited > 0) {
		parts.push(`${status.rateLimited} rate limited`);
	}
	if (status.readyForReview > 0) {
		parts.push(`${status.readyForReview} ready for review`);
	}
	return parts.join(" · ");
}

// Presentational rollup of a lane's live status, shown on lane headers (full) and
// sidebar tabs (compact). Priority-ordered; the escalation pill is always kept while
// the other glyphs collapse to the single highest-priority one in compact mode.
export function LaneStatusIndicator({ status, compact = false }: LaneStatusIndicatorProps): React.ReactElement | null {
	if (!status) {
		return null;
	}
	const glyphs = buildIndicatorGlyphs(status);
	if (glyphs.length === 0) {
		return null;
	}

	let shownPrimary = 0;
	const visibleGlyphs = glyphs.filter((glyph) => {
		if (glyph.isEscalation) {
			return true;
		}
		if (!compact) {
			return true;
		}
		if (shownPrimary === 0) {
			shownPrimary += 1;
			return true;
		}
		return false;
	});

	return (
		<Tooltip content={summarizeLaneStatus(status)}>
			<span className="inline-flex shrink-0 items-center gap-1">
				{visibleGlyphs.map((glyph) => (
					<span key={glyph.key} className="inline-flex items-center">
						{glyph.node}
					</span>
				))}
			</span>
		</Tooltip>
	);
}
