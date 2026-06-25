// Settings panel for the embedded code-server editor. Self-contained: it loads
// and persists its own settings via the dedicated codeServer TRPC procedures
// (these are intentionally not part of the shared runtime config — see
// src/code-server/code-server-config.ts).
import * as RadixSwitch from "@radix-ui/react-switch";
import type { RuntimeCodeServerSettings, RuntimeCodeServerSettingsUpdate } from "@runtime-trpc";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { fetchCodeServerSettings, saveCodeServerSettings } from "@/runtime/code-server-query";

const inputClassName =
	"w-full rounded-md border border-border bg-surface-2 px-2.5 py-1.5 font-mono text-[13px] text-text-primary outline-none focus:border-border-focus disabled:opacity-40";

export function CodeServerSettingsSection({ controlsDisabled }: { controlsDisabled?: boolean }): React.ReactElement {
	const [settings, setSettings] = useState<RuntimeCodeServerSettings | null>(null);
	const [binaryPathDraft, setBinaryPathDraft] = useState("");
	const [versionDraft, setVersionDraft] = useState("");
	const [isSaving, setIsSaving] = useState(false);

	useEffect(() => {
		let active = true;
		void fetchCodeServerSettings()
			.then((loaded) => {
				if (!active) {
					return;
				}
				setSettings(loaded);
				setBinaryPathDraft(loaded.binaryPath);
				setVersionDraft(loaded.version);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, []);

	const persist = async (updates: RuntimeCodeServerSettingsUpdate): Promise<void> => {
		setIsSaving(true);
		try {
			const next = await saveCodeServerSettings(updates);
			setSettings(next);
			setBinaryPathDraft(next.binaryPath);
			setVersionDraft(next.version);
		} catch {
			toast.error("Could not save editor settings.");
		} finally {
			setIsSaving(false);
		}
	};

	const disabled = Boolean(controlsDisabled) || isSaving || settings === null;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<RadixSwitch.Root
					checked={settings?.enabled ?? false}
					disabled={disabled}
					onCheckedChange={(checked) => void persist({ enabled: checked })}
					className="relative h-5 w-9 rounded-full bg-surface-4 data-[state=checked]:bg-accent cursor-pointer disabled:opacity-40"
				>
					<RadixSwitch.Thumb className="block h-4 w-4 rounded-full bg-white shadow-sm transition-transform translate-x-0.5 data-[state=checked]:translate-x-[18px]" />
				</RadixSwitch.Root>
				<span className="text-[13px] text-text-primary">Enable the embedded VS Code editor tab</span>
			</div>
			<p className="m-0 text-[13px] text-text-secondary">
				Runs code-server on this machine and opens every open project as a multi-root workspace. The first launch
				downloads code-server if it is not already installed.
			</p>

			<label className="flex flex-col gap-1">
				<span className="text-[13px] text-text-primary">code-server binary path</span>
				<input
					type="text"
					className={inputClassName}
					placeholder="Auto (PATH, then download)"
					value={binaryPathDraft}
					disabled={disabled}
					onChange={(event) => setBinaryPathDraft(event.target.value)}
					onBlur={() => {
						if ((settings?.binaryPath ?? "") !== binaryPathDraft) {
							void persist({ binaryPath: binaryPathDraft });
						}
					}}
				/>
				<span className="text-xs text-text-tertiary">
					Leave empty to resolve code-server from PATH and otherwise auto-download the pinned version.
				</span>
			</label>

			<label className="flex flex-col gap-1">
				<span className="text-[13px] text-text-primary">code-server version</span>
				<input
					type="text"
					className={inputClassName}
					value={versionDraft}
					disabled={disabled}
					onChange={(event) => setVersionDraft(event.target.value)}
					onBlur={() => {
						const trimmed = versionDraft.trim();
						if (trimmed.length > 0 && trimmed !== settings?.version) {
							void persist({ version: trimmed });
						} else {
							setVersionDraft(settings?.version ?? "");
						}
					}}
				/>
				<span className="text-xs text-text-tertiary">Release used for auto-download (e.g. 4.126.0).</span>
			</label>
		</div>
	);
}
