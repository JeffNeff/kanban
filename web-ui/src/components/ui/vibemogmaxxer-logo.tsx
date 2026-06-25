/**
 * VibeMogMaxxer brand mark — a glossy Windows Media Player 8/9 style "orb"
 * with a play triangle, aqua→blue gradient and a top specular highlight.
 * Takes the standard `{ size, className }` icon contract used across the UI.
 */
export function VibeMogMaxxerLogo({ size = 20, className }: { size?: number; className?: string }): React.ReactElement {
	return (
		<svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
			<defs>
				<linearGradient id="vmm-orb" x1="16" y1="2" x2="16" y2="30" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#5FE0FF" />
					<stop offset="0.5" stopColor="#2FB7FF" />
					<stop offset="1" stopColor="#1E7FD6" />
				</linearGradient>
				<linearGradient id="vmm-gloss" x1="16" y1="3" x2="16" y2="16" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#FFFFFF" stopOpacity="0.85" />
					<stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
				</linearGradient>
			</defs>
			{/* Orb body */}
			<rect x="2" y="2" width="28" height="28" rx="9" fill="url(#vmm-orb)" stroke="#0A1326" strokeWidth="1.5" />
			{/* Glossy top highlight */}
			<rect x="4.5" y="3.5" width="23" height="11" rx="6" fill="url(#vmm-gloss)" />
			{/* Play triangle */}
			<path d="M12.5 10 L22 16 L12.5 22 Z" fill="#FFFFFF" />
		</svg>
	);
}
