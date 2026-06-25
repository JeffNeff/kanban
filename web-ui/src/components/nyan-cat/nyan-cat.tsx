/**
 * Self-contained Nyan Cat sprite (pop-tart cat + rainbow trail) drawn as inline
 * SVG — no external image or network request. The trail sits to the left so the
 * cat reads correctly flying left→right. Bob/gallop/trail wiggle are driven by
 * CSS animations (see `.nyan-*` keyframes in globals.css) targeting the groups
 * below, so the sprite itself stays a pure stateless drawing.
 */
const RAINBOW = ["#FF1A1A", "#FF8C1A", "#FFE61A", "#33D11A", "#1A8CFF", "#6E3AFF"] as const;

export function NyanCat({ className }: { className?: string }): React.ReactElement {
	return (
		<svg
			className={className}
			width="150"
			height="75"
			viewBox="0 0 120 60"
			fill="none"
			shapeRendering="crispEdges"
			xmlns="http://www.w3.org/2000/svg"
			aria-hidden="true"
		>
			{/* Rainbow trail */}
			<g className="nyan-trail">
				{RAINBOW.map((color, i) => (
					<rect key={color} x="0" y={14 + i * 6} width="52" height="6" fill={color} />
				))}
			</g>

			{/* Galloping legs */}
			<g className="nyan-legs" fill="#7E8893">
				<rect x="56" y="48" width="6" height="7" />
				<rect x="67" y="48" width="6" height="7" />
				<rect x="78" y="48" width="6" height="7" />
				<rect x="89" y="48" width="6" height="7" />
			</g>

			{/* Pop-tart body: tan frosting border + pink fill + sprinkles */}
			<rect x="50" y="12" width="46" height="36" rx="3" fill="#E7A977" />
			<rect x="53" y="15" width="40" height="30" rx="2" fill="#FCA5C8" />
			<g fill="#FFD3E8">
				<rect x="58" y="20" width="3" height="3" />
				<rect x="72" y="24" width="3" height="3" />
				<rect x="64" y="34" width="3" height="3" />
				<rect x="82" y="30" width="3" height="3" />
			</g>
			<g fill="#5B2C3F">
				<rect x="68" y="20" width="3" height="3" />
				<rect x="56" y="30" width="3" height="3" />
				<rect x="80" y="20" width="3" height="3" />
				<rect x="76" y="36" width="3" height="3" />
			</g>

			{/* Tail */}
			<rect className="nyan-tail" x="42" y="26" width="9" height="6" fill="#BFC6CF" />

			{/* Cat head */}
			<rect x="92" y="10" width="24" height="30" rx="4" fill="#BFC6CF" />
			{/* Ears */}
			<path d="M95 11 L99 4 L103 11 Z" fill="#BFC6CF" />
			<path d="M106 11 L110 4 L114 11 Z" fill="#BFC6CF" />
			{/* Cheeks */}
			<circle cx="99" cy="28" r="3" fill="#FF8AB3" />
			<circle cx="112" cy="28" r="3" fill="#FF8AB3" />
			{/* Eyes */}
			<rect x="98" y="19" width="4" height="5" fill="#1B1B2E" />
			<rect x="110" y="19" width="4" height="5" fill="#1B1B2E" />
			{/* Mouth */}
			<rect x="103" y="29" width="6" height="2" fill="#1B1B2E" />
			<rect x="104" y="31" width="4" height="2" fill="#1B1B2E" />
		</svg>
	);
}
