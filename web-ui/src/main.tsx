import ReactDOM from "react-dom/client";
import { Toaster } from "sonner";

import App from "@/App";
import { AppErrorBoundary } from "@/components/app-error-boundary";
import { PasscodeGateProvider } from "@/components/passcode-gate";
import { TooltipProvider } from "@/components/ui/tooltip";
import { isThemeId } from "@/hooks/use-theme";
import { TelemetryProvider } from "@/telemetry/posthog-provider";
import { initializeSentry } from "@/telemetry/sentry";
import "@/styles/globals.css";

initializeSentry();

// Apply the persisted theme synchronously before first paint to prevent a flash.
// A fresh install (nothing saved) resolves to the VibeMoggingMaxxer5000 default look.
try {
	const _savedTheme = localStorage.getItem("kanban.theme");
	const _theme = isThemeId(_savedTheme) ? _savedTheme : "vibemogmaxxer";
	if (_theme !== "default") {
		document.documentElement.setAttribute("data-theme", _theme);
	} else {
		document.documentElement.removeAttribute("data-theme");
	}
} catch {
	// Storage unreadable (sandboxed iframe / privacy mode): apply the
	// VibeMoggingMaxxer5000 default explicitly so the DOM matches the theme store,
	// which also resolves to "vibemogmaxxer" when storage can't be read.
	document.documentElement.setAttribute("data-theme", "vibemogmaxxer");
}

const root = document.getElementById("root");
if (!root) {
	throw new Error("Root element was not found.");
}

ReactDOM.createRoot(root).render(
	<PasscodeGateProvider>
		<TelemetryProvider>
			<AppErrorBoundary>
				<TooltipProvider>
					<App />
					<Toaster
						theme="dark"
						position="bottom-right"
						toastOptions={{
							style: {
								background: "var(--color-surface-1)",
								border: "1px solid var(--color-border)",
								color: "var(--color-text-primary)",
								fontSize: "13px",
								whiteSpace: "pre-line",
							},
						}}
					/>
				</TooltipProvider>
			</AppErrorBoundary>
		</TelemetryProvider>
	</PasscodeGateProvider>,
);
