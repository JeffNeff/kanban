// Presentation-only Voice / Jarvis settings section.
//
// All state and persistence live in use-runtime-settings-jarvis-controller.ts;
// this renders the enable/provider/model/voice controls, the per-provider
// write-only credential affordance (Vertex service-account JSON for gemini-live,
// masked API key for openai-realtime), and the proactivity + destructive action
// toggles. Styling uses design tokens, Radix Switch/Select and lucide.
import * as RadixSelect from "@radix-ui/react-select";
import * as RadixSwitch from "@radix-ui/react-switch";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import {
	JARVIS_PROVIDER_OPTIONS,
	JARVIS_VERTEX_PROJECT_LABEL,
	JARVIS_VERTEX_REGION_DEFAULT_SENTINEL,
	JARVIS_VERTEX_REGION_OPTIONS,
	type JarvisChoiceOption,
} from "@/components/shared/jarvis-options";
import type { UseRuntimeSettingsJarvisControllerResult } from "@/hooks/use-runtime-settings-jarvis-controller";
import type { RuntimeJarvisRealtimeProvider } from "@/runtime/types";

function JarvisSelect({
	value,
	onValueChange,
	options,
	disabled,
	ariaLabel,
	placeholder,
}: {
	value: string;
	onValueChange: (value: string) => void;
	options: readonly JarvisChoiceOption[];
	disabled: boolean;
	ariaLabel: string;
	placeholder: string;
}): ReactElement {
	return (
		<RadixSelect.Root value={value || undefined} onValueChange={onValueChange} disabled={disabled}>
			<RadixSelect.Trigger
				aria-label={ariaLabel}
				className="flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-border-bright bg-surface-2 px-3 text-[13px] text-text-primary outline-none hover:bg-surface-3 hover:border-border-bright focus:border-border-focus focus:outline-none disabled:cursor-default disabled:opacity-40"
			>
				<RadixSelect.Value placeholder={placeholder} />
				<RadixSelect.Icon>
					<ChevronDown size={14} className="text-text-tertiary" />
				</RadixSelect.Icon>
			</RadixSelect.Trigger>
			<RadixSelect.Portal>
				<RadixSelect.Content
					className="z-50 max-h-72 w-(--radix-select-trigger-width) overflow-auto rounded-lg border border-border bg-surface-1 p-1 shadow-xl"
					position="popper"
					sideOffset={4}
					align="start"
				>
					<RadixSelect.Viewport>
						{options.map((option) => (
							<RadixSelect.Item
								key={option.value}
								value={option.value}
								className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-text-secondary outline-none data-highlighted:bg-surface-3 data-highlighted:text-text-primary data-[state=checked]:text-text-primary"
							>
								<RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
								<RadixSelect.ItemIndicator className="ml-auto">
									<Check size={14} className="text-accent" />
								</RadixSelect.ItemIndicator>
							</RadixSelect.Item>
						))}
					</RadixSelect.Viewport>
				</RadixSelect.Content>
			</RadixSelect.Portal>
		</RadixSelect.Root>
	);
}

function JarvisToggleRow({
	label,
	description,
	checked,
	disabled,
	onCheckedChange,
}: {
	label: string;
	description?: ReactNode;
	checked: boolean;
	disabled: boolean;
	onCheckedChange: (checked: boolean) => void;
}): ReactElement {
	return (
		<div>
			<div className="flex items-center gap-2">
				<RadixSwitch.Root
					checked={checked}
					disabled={disabled}
					onCheckedChange={onCheckedChange}
					className="relative h-5 w-9 rounded-full bg-surface-4 data-[state=checked]:bg-accent cursor-pointer disabled:opacity-40"
				>
					<RadixSwitch.Thumb className="block h-4 w-4 rounded-full bg-white shadow-sm transition-transform translate-x-0.5 data-[state=checked]:translate-x-[18px]" />
				</RadixSwitch.Root>
				<span className="text-[13px] text-text-primary">{label}</span>
			</div>
			{description ? <p className="text-text-secondary text-[13px] ml-11 mt-1 mb-0">{description}</p> : null}
		</div>
	);
}

function VertexCredentialRow({ configured, known }: { configured: boolean; known: boolean }): ReactElement {
	if (!known) {
		return (
			<div className="flex items-center gap-2 rounded-md border border-border bg-surface-1 px-3 py-2">
				<ShieldQuestion size={16} className="text-text-tertiary shrink-0" />
				<span className="text-[13px] text-text-secondary">Vertex credential: save to verify</span>
			</div>
		);
	}
	if (configured) {
		return (
			<div className="flex items-center gap-2 rounded-md border border-status-green/30 bg-status-green/5 px-3 py-2">
				<ShieldCheck size={16} className="text-status-green shrink-0" />
				<span className="text-[13px] text-text-primary">
					Vertex credential: configured (<span className="font-mono">{JARVIS_VERTEX_PROJECT_LABEL}</span>)
				</span>
			</div>
		);
	}
	return (
		<div className="flex items-center gap-2 rounded-md border border-status-orange/30 bg-status-orange/5 px-3 py-2">
			<AlertTriangle size={16} className="text-status-orange shrink-0" />
			<span className="text-[13px] text-text-primary">
				Vertex credential: not configured — paste the service-account JSON below.
			</span>
		</div>
	);
}

// The openai-realtime provider is implemented but UNTESTED against the live
// OpenAI Realtime API (see openai-webrtc-transport.ts and the mint OpenAI branch
// in jarvis-realtime-service.ts). Surface that prominently so the picker is not
// mistaken for a verified path.
function OpenAiExperimentalNote(): ReactElement {
	return (
		<div className="flex items-start gap-2 rounded-md border border-status-orange/30 bg-status-orange/5 px-3 py-2">
			<AlertTriangle size={16} className="text-status-orange shrink-0 mt-0.5" />
			<span className="text-[13px] text-text-primary">
				<span className="font-medium">Experimental.</span> The OpenAI Realtime path is implemented but has not been
				verified against the live OpenAI Realtime API. Prefer Gemini Live (Vertex AI) for a tested experience.
			</span>
		</div>
	);
}

function OpenAiKeyField({
	apiKey,
	onApiKeyChange,
	configured,
	known,
	disabled,
}: {
	apiKey: string;
	onApiKeyChange: (value: string) => void;
	configured: boolean;
	known: boolean;
	disabled: boolean;
}): ReactElement {
	const showConfigured = known && configured;
	return (
		<div className="min-w-0">
			<div className="mb-1 flex items-center justify-between gap-2">
				<p className="text-text-secondary text-[12px] m-0">OpenAI Realtime API key</p>
				{!known ? (
					<span className="inline-flex items-center gap-1 text-[12px] text-text-tertiary">Save to verify</span>
				) : showConfigured ? (
					<span className="inline-flex items-center gap-1 text-[12px] text-status-green">
						<CheckCircle2 size={13} /> Configured
					</span>
				) : (
					<span className="inline-flex items-center gap-1 text-[12px] text-text-tertiary">
						<AlertTriangle size={13} className="text-status-orange" /> Not set
					</span>
				)}
			</div>
			<input
				type="password"
				value={apiKey}
				onChange={(event) => onApiKeyChange(event.target.value)}
				placeholder={showConfigured ? "Saved — enter a new key to replace" : "Enter API key"}
				disabled={disabled}
				autoComplete="off"
				className="h-8 w-full rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text-primary placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40"
			/>
			<p className="text-text-tertiary text-[11px] mt-1 mb-0">
				Stored server-side (never returned to the browser). The key is write-only and clears after saving.
			</p>
		</div>
	);
}

function VertexServiceAccountKeyField({
	serviceAccountKey,
	onServiceAccountKeyChange,
	configured,
	known,
	disabled,
}: {
	serviceAccountKey: string;
	onServiceAccountKeyChange: (value: string) => void;
	configured: boolean;
	known: boolean;
	disabled: boolean;
}): ReactElement {
	const showConfigured = known && configured;
	return (
		<div className="min-w-0">
			<div className="mb-1 flex items-center justify-between gap-2">
				<p className="text-text-secondary text-[12px] m-0">Vertex service-account key</p>
				{!known ? (
					<span className="inline-flex items-center gap-1 text-[12px] text-text-tertiary">Save to verify</span>
				) : showConfigured ? (
					<span className="inline-flex items-center gap-1 text-[12px] text-status-green">
						<CheckCircle2 size={13} /> Configured
					</span>
				) : (
					<span className="inline-flex items-center gap-1 text-[12px] text-text-tertiary">
						<AlertTriangle size={13} className="text-status-orange" /> Not set
					</span>
				)}
			</div>
			<textarea
				value={serviceAccountKey}
				onChange={(event) => onServiceAccountKeyChange(event.target.value)}
				placeholder={showConfigured ? "Saved — paste a new key to replace" : "Paste service-account JSON"}
				disabled={disabled}
				autoComplete="off"
				spellCheck={false}
				rows={4}
				className="w-full resize-y rounded-md border border-border bg-surface-2 px-2 py-1.5 font-mono text-[12px] text-text-primary placeholder:text-text-tertiary focus:border-border-focus focus:outline-none disabled:opacity-40"
			/>
			<p className="text-text-tertiary text-[11px] mt-1 mb-0">
				Stored server-side (never returned to the browser). Write-only and clears after saving.
			</p>
		</div>
	);
}

export function JarvisSettingsSection({
	controller,
	controlsDisabled,
}: {
	controller: UseRuntimeSettingsJarvisControllerResult;
	controlsDisabled: boolean;
}): ReactElement {
	const isOpenAi = controller.provider === "openai-realtime";
	const credentialKnownForProvider = controller.credentialStatusProvider === controller.provider;
	const selectedProviderOption = JARVIS_PROVIDER_OPTIONS.find((option) => option.value === controller.provider);

	return (
		<div className="flex flex-col gap-4">
			<JarvisToggleRow
				label="Enable Jarvis voice mode"
				description="Adds a browser voice widget so you can talk to your board and have it talk back."
				checked={controller.enabled}
				disabled={controlsDisabled}
				onCheckedChange={controller.setEnabled}
			/>

			<div className="min-w-0">
				<p className="text-text-secondary text-[12px] mt-0 mb-1">Realtime provider</p>
				<JarvisSelect
					value={controller.provider}
					onValueChange={(value) => controller.setProvider(value as RuntimeJarvisRealtimeProvider)}
					options={JARVIS_PROVIDER_OPTIONS}
					disabled={controlsDisabled}
					ariaLabel="Realtime provider"
					placeholder="Select provider"
				/>
				{selectedProviderOption ? (
					<p className="text-text-tertiary text-[11px] mt-1 mb-0">{selectedProviderOption.description}</p>
				) : null}
			</div>

			{isOpenAi ? (
				<>
					<OpenAiExperimentalNote />
					<OpenAiKeyField
						apiKey={controller.apiKey}
						onApiKeyChange={controller.setApiKey}
						configured={controller.credentialConfigured}
						known={credentialKnownForProvider}
						disabled={controlsDisabled}
					/>
				</>
			) : (
				<>
					<VertexCredentialRow configured={controller.credentialConfigured} known={credentialKnownForProvider} />
					<VertexServiceAccountKeyField
						serviceAccountKey={controller.vertexServiceAccountKey}
						onServiceAccountKeyChange={controller.setVertexServiceAccountKey}
						configured={controller.credentialConfigured}
						known={credentialKnownForProvider}
						disabled={controlsDisabled}
					/>
					<div className="min-w-0">
						<p className="text-text-secondary text-[12px] mt-0 mb-1">Vertex region</p>
						<JarvisSelect
							value={controller.region || JARVIS_VERTEX_REGION_DEFAULT_SENTINEL}
							onValueChange={(value) =>
								controller.setRegion(value === JARVIS_VERTEX_REGION_DEFAULT_SENTINEL ? "" : value)
							}
							options={JARVIS_VERTEX_REGION_OPTIONS}
							disabled={controlsDisabled}
							ariaLabel="Vertex region"
							placeholder="Select region"
						/>
						<p className="text-text-tertiary text-[11px] mt-1 mb-0">
							Region for the Gemini Live socket. Leave on Default unless the model is enabled in a specific
							region for this project.
						</p>
					</div>
				</>
			)}

			<div className="grid gap-2" style={{ gridTemplateColumns: "1fr 1fr" }}>
				<div className="min-w-0">
					<p className="text-text-secondary text-[12px] mt-0 mb-1">Model</p>
					<JarvisSelect
						value={controller.model}
						onValueChange={controller.setModel}
						options={controller.modelOptions}
						disabled={controlsDisabled}
						ariaLabel="Jarvis model"
						placeholder="Select model"
					/>
				</div>
				<div className="min-w-0">
					<p className="text-text-secondary text-[12px] mt-0 mb-1">Voice</p>
					<JarvisSelect
						value={controller.voice}
						onValueChange={controller.setVoice}
						options={controller.voiceOptions}
						disabled={controlsDisabled}
						ariaLabel="Jarvis voice"
						placeholder="Select voice"
					/>
				</div>
			</div>

			<JarvisToggleRow
				label="Proactive narration"
				description="Lets Jarvis speak up on its own — e.g. when a task is ready for review or an agent gets stuck."
				checked={controller.proactiveEnabled}
				disabled={controlsDisabled}
				onCheckedChange={controller.setProactiveEnabled}
			/>

			<JarvisToggleRow
				label="Allow destructive voice actions"
				description={
					<>
						On by default: Jarvis can delete, trash, or stop tasks, but only after it announces the action and you
						confirm out loud. Turn this off as a kill switch to make Jarvis refuse all destructive voice commands.
					</>
				}
				checked={controller.allowDestructiveActions}
				disabled={controlsDisabled}
				onCheckedChange={controller.setAllowDestructiveActions}
			/>
		</div>
	);
}
