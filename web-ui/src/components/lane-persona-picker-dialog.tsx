import { LANE_PERSONA_OPTIONS } from "@runtime-lane-personas";
import { Plus } from "lucide-react";

import { PersonaIcon } from "@/components/persona-icon";
import { Dialog, DialogBody, DialogHeader } from "@/components/ui/dialog";

interface LanePersonaPickerDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	// Called with the chosen persona key, or null to create a free-named custom lane.
	onPick: (personaKey: string | null) => void;
	disabled?: boolean;
}

const OPTION_CLASS =
	"flex w-full items-center gap-3 rounded-md border border-border bg-surface-2 px-3 py-2.5 text-left hover:bg-surface-3 hover:border-border-bright focus:outline-none focus-visible:border-border-focus disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer";

// Lane-creation picker: choose a curated persona (the server derives name, color,
// and icon from the key) or a free-named custom lane. Reuses the shared Dialog and
// the corpus-free `LANE_PERSONA_OPTIONS` so it never pulls the persona registry.
export function LanePersonaPickerDialog({
	open,
	onOpenChange,
	onPick,
	disabled = false,
}: LanePersonaPickerDialogProps): React.ReactElement {
	return (
		<Dialog open={open} onOpenChange={onOpenChange} contentClassName="max-w-md">
			<DialogHeader title="New lane" />
			<DialogBody className="flex flex-col gap-2">
				{LANE_PERSONA_OPTIONS.map((persona) => (
					<button
						key={persona.key}
						type="button"
						disabled={disabled}
						onClick={() => onPick(persona.key)}
						className={OPTION_CLASS}
					>
						<PersonaIcon name={persona.icon} size={18} className="shrink-0" style={{ color: persona.color }} />
						<span className="flex min-w-0 flex-col">
							<span className="truncate text-sm font-medium text-text-primary">{persona.title}</span>
							<span className="truncate text-xs text-text-secondary">{persona.tagline}</span>
						</span>
					</button>
				))}
				<button type="button" disabled={disabled} onClick={() => onPick(null)} className={OPTION_CLASS}>
					<Plus size={18} className="shrink-0 text-text-secondary" aria-hidden="true" />
					<span className="flex min-w-0 flex-col">
						<span className="truncate text-sm font-medium text-text-primary">Custom lane</span>
						<span className="truncate text-xs text-text-secondary">
							A general-purpose lane you name yourself.
						</span>
					</span>
				</button>
			</DialogBody>
		</Dialog>
	);
}
