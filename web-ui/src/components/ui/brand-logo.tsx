/**
 * VibeMoggingMaxxer5000 brand mark — a glossy 90's acid-house smiley face
 * ("Have a Nice Day"): a yellow gradient orb with a specular top highlight,
 * two eyes and a big grin. Transparent background so it sits on the navbar
 * chrome. Takes the standard `{ size, className }` icon contract used across
 * the UI.
 */
export function BrandLogo({ size = 20, className }: { size?: number; className?: string }): React.ReactElement {
	return (
		<svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
			<defs>
				<linearGradient id="vmm-face" x1="16" y1="2.5" x2="16" y2="29.5" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#FFE96B" />
					<stop offset="0.55" stopColor="#FFD23D" />
					<stop offset="1" stopColor="#F4B400" />
				</linearGradient>
				<linearGradient id="vmm-face-gloss" x1="16" y1="4" x2="16" y2="13" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#FFFFFF" stopOpacity="0.7" />
					<stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
				</linearGradient>
			</defs>
			{/* Face orb */}
			<circle cx="16" cy="16" r="13.5" fill="url(#vmm-face)" stroke="#C98A00" strokeWidth="1" />
			{/* Glossy top highlight */}
			<ellipse cx="16" cy="9.4" rx="8" ry="3.3" fill="url(#vmm-face-gloss)" />
			{/* Eyes */}
			<ellipse cx="11.6" cy="13" rx="1.7" ry="2.5" fill="#1A1205" />
			<ellipse cx="20.4" cy="13" rx="1.7" ry="2.5" fill="#1A1205" />
			{/* Grin */}
			<path d="M9.6 18.4 Q16 25 22.4 18.4" fill="none" stroke="#1A1205" strokeWidth="2.1" strokeLinecap="round" />
		</svg>
	);
}
