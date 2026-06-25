// Full-pane view that hosts the embedded code-server (browser VS Code) in a
// same-origin iframe served via the Kanban server proxy at /api/code-server.
// Shows the download/start/error lifecycle until the editor is ready.

import type { RuntimeCodeServerStatus } from "@runtime-trpc";
import { Code2, RotateCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ensureCodeServer, fetchCodeServerStatus } from "@/runtime/code-server-query";

const DEFAULT_IFRAME_PATH = "/api/code-server/";

function formatBytes(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	const mb = bytes / (1024 * 1024);
	if (mb >= 1) {
		return `${mb.toFixed(1)} MB`;
	}
	return `${(bytes / 1024).toFixed(0)} KB`;
}

function CenteredState({ children }: { children: React.ReactNode }): React.ReactElement {
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-text-secondary">
			{children}
		</div>
	);
}

export function CodeServerView({ onOpenSettings }: { onOpenSettings?: () => void }): React.ReactElement {
	const [status, setStatus] = useState<RuntimeCodeServerStatus | null>(null);

	const start = useCallback(() => {
		setStatus((current) => (current ? { ...current, status: "starting", error: null } : current));
		void ensureCodeServer()
			.then(setStatus)
			.catch(() => {
				setStatus({
					status: "error",
					iframePath: null,
					error: "Could not start the editor.",
					downloadProgress: null,
					version: null,
				});
			});
	}, []);

	// Kick off the editor on mount.
	useEffect(() => {
		start();
	}, [start]);

	// Poll for progress while the editor is downloading / starting; stop once it
	// reaches a terminal state.
	const phase = status?.status ?? "starting";
	useEffect(() => {
		if (phase === "ready" || phase === "disabled" || phase === "error") {
			return;
		}
		let cancelled = false;
		const interval = window.setInterval(() => {
			void fetchCodeServerStatus()
				.then((next) => {
					if (!cancelled) {
						setStatus(next);
					}
				})
				.catch(() => {});
		}, 1000);
		return () => {
			cancelled = true;
			window.clearInterval(interval);
		};
	}, [phase]);

	if (status?.status === "ready") {
		return (
			<div className="flex flex-1 flex-col min-h-0 min-w-0 bg-surface-0">
				<iframe
					title="VS Code"
					src={status.iframePath ?? DEFAULT_IFRAME_PATH}
					className="flex-1 min-h-0 w-full border-0 bg-surface-0"
					allow="clipboard-read; clipboard-write; fullscreen"
				/>
			</div>
		);
	}

	let body: React.ReactNode;
	if (status?.status === "disabled") {
		body = (
			<CenteredState>
				<Code2 size={40} className="text-text-tertiary" />
				<div className="text-sm text-text-primary">The embedded editor is disabled.</div>
				{onOpenSettings ? (
					<Button variant="primary" size="sm" onClick={onOpenSettings}>
						Enable in Settings
					</Button>
				) : null}
			</CenteredState>
		);
	} else if (status?.status === "error") {
		body = (
			<CenteredState>
				<TriangleAlert size={40} className="text-status-red" />
				<div className="text-sm text-text-primary">Could not start the editor.</div>
				{status.error ? <div className="max-w-md font-mono text-xs text-text-tertiary">{status.error}</div> : null}
				<div className="flex items-center gap-2">
					<Button variant="default" size="sm" icon={<RotateCw size={14} />} onClick={start}>
						Retry
					</Button>
					{onOpenSettings ? (
						<Button variant="ghost" size="sm" onClick={onOpenSettings}>
							Settings
						</Button>
					) : null}
				</div>
			</CenteredState>
		);
	} else if (status?.status === "downloading") {
		const progress = status.downloadProgress;
		const percent = progress?.totalBytes ? Math.floor((progress.receivedBytes / progress.totalBytes) * 100) : null;
		body = (
			<CenteredState>
				<Spinner size={28} />
				<div className="text-sm text-text-primary">Downloading code-server…</div>
				<div className="font-mono text-xs text-text-tertiary">
					{progress
						? `${formatBytes(progress.receivedBytes)}${
								progress.totalBytes ? ` / ${formatBytes(progress.totalBytes)}` : ""
							}${percent !== null ? ` (${percent}%)` : ""}`
						: "Starting download…"}
				</div>
			</CenteredState>
		);
	} else {
		body = (
			<CenteredState>
				<Spinner size={28} />
				<div className="text-sm text-text-primary">Starting the editor…</div>
			</CenteredState>
		);
	}

	return <div className="flex flex-1 flex-col min-h-0 min-w-0 bg-surface-0">{body}</div>;
}
