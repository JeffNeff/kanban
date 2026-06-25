import type { CSSProperties } from "react";

/**
 * Self-contained dancing-silhouette sprite drawn as inline SVG — no external
 * image or network request, in the spirit of the iconic single-colour "dancer"
 * silhouettes. Every shape fills `currentColor`, so the overlay tints the whole
 * figure by setting `color` (the `--dancer-color` var). The hair, arms, hips and
 * legs are grouped so the CSS animations (`.dancer-*` keyframes in globals.css)
 * can move them independently; the sprite itself stays a pure drawing.
 */
export function Dancer({ className, style }: { className?: string; style?: CSSProperties }): React.ReactElement {
	return (
		<svg
			className={className}
			style={style}
			width="80"
			height="170"
			viewBox="0 0 80 170"
			fill="currentColor"
			xmlns="http://www.w3.org/2000/svg"
			aria-hidden="true"
		>
			{/* Ponytail (swings behind the head) */}
			<g className="dancer-hair">
				<path d="M34 10 Q16 16 20 44 Q26 30 36 26 Z" />
			</g>

			{/* Head */}
			<circle cx="40" cy="20" r="11" />

			{/* Raised, waving arms */}
			<g className="dancer-arms">
				<path d="M31 40 L9 19 L13 13 L37 33 Z" />
				<path d="M49 40 L71 19 L67 13 L43 33 Z" />
			</g>

			{/* Torso + flared skirt (the "hips" sway around this group) */}
			<g className="dancer-hips">
				<path d="M32 32 L48 32 L63 98 L17 98 Z" />
			</g>

			{/* Legs (subtle side-step) */}
			<g className="dancer-legs">
				<path d="M30 96 L25 152 L34 152 L39 100 Z" />
				<path d="M50 96 L55 152 L46 152 L41 100 Z" />
			</g>
		</svg>
	);
}
