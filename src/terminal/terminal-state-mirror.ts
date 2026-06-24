import serializeAddonModule from "@xterm/addon-serialize";
import headlessTerminalModule from "@xterm/headless";

const { SerializeAddon } = serializeAddonModule as typeof import("@xterm/addon-serialize");
const { Terminal } = headlessTerminalModule as typeof import("@xterm/headless");

const TERMINAL_SCROLLBACK = 10_000;

// Defaults for getRecentOutput: enough recent lines to capture a plan-mode plan
// or the last several agent turns, while staying small enough for a
// token-budgeted summary. The newest output is kept; the oldest is dropped.
const DEFAULT_RECENT_OUTPUT_MAX_LINES = 200;
const DEFAULT_RECENT_OUTPUT_MAX_CHARS = 8_000;

export interface TerminalRestoreSnapshot {
	snapshot: string;
	cols: number;
	rows: number;
}

export interface RecentOutputOptions {
	maxLines?: number;
	maxChars?: number;
}

interface TerminalStateMirrorOptions {
	onInputResponse?: (data: string) => void;
}

export class TerminalStateMirror {
	private readonly terminal: InstanceType<typeof Terminal>;
	private readonly serializeAddon = new SerializeAddon();
	private operationQueue: Promise<void> = Promise.resolve();

	constructor(cols: number, rows: number, options: TerminalStateMirrorOptions = {}) {
		this.terminal = new Terminal({
			allowProposedApi: true,
			cols,
			rows,
			scrollback: TERMINAL_SCROLLBACK,
		});
		this.terminal.loadAddon(this.serializeAddon);
		this.terminal.onData((data) => {
			options.onInputResponse?.(data);
		});
	}

	applyOutput(chunk: Buffer): void {
		const chunkCopy = new Uint8Array(chunk);
		this.enqueueOperation(
			() =>
				new Promise<void>((resolve) => {
					this.terminal.write(chunkCopy, () => {
						resolve();
					});
				}),
		);
	}

	resize(cols: number, rows: number): void {
		if (cols === this.terminal.cols && rows === this.terminal.rows) {
			return;
		}
		this.enqueueOperation(() => {
			this.terminal.resize(cols, rows);
		});
	}

	async getSnapshot(): Promise<TerminalRestoreSnapshot> {
		await this.operationQueue;
		return {
			snapshot: this.serializeAddon.serialize(),
			cols: this.terminal.cols,
			rows: this.terminal.rows,
		};
	}

	/**
	 * Returns the most recent terminal content as plain text (no ANSI), read from
	 * the live xterm buffer this mirror already maintains for session restore.
	 * Used to surface what a terminal-backed (non-Cline) agent is doing — e.g. a
	 * plan-mode plan or its latest turns — so Jarvis can summarize it. Bounded by
	 * `maxLines`/`maxChars`, keeping the newest output and dropping the oldest.
	 */
	async getRecentOutput(options: RecentOutputOptions = {}): Promise<string> {
		await this.operationQueue;
		const maxLines = options.maxLines ?? DEFAULT_RECENT_OUTPUT_MAX_LINES;
		const maxChars = options.maxChars ?? DEFAULT_RECENT_OUTPUT_MAX_CHARS;
		const buffer = this.terminal.buffer.active;
		// Anchor on the last non-empty row so a partially-filled screen (cursor
		// mid-screen, blank rows below it) still yields its real tail of content,
		// not the empty padding rows at the bottom of the viewport.
		let lastContentRow = -1;
		for (let row = buffer.length - 1; row >= 0; row -= 1) {
			if ((buffer.getLine(row)?.translateToString(true) ?? "").length > 0) {
				lastContentRow = row;
				break;
			}
		}
		if (lastContentRow < 0) {
			return "";
		}
		const start = Math.max(0, lastContentRow + 1 - maxLines);
		const lines: string[] = [];
		for (let row = start; row <= lastContentRow; row += 1) {
			// translateToString(true) right-trims each row to plain text (no ANSI).
			lines.push(buffer.getLine(row)?.translateToString(true) ?? "");
		}
		// Collapse long runs of blank lines (TUI redraw padding) and outer
		// whitespace, then keep only the newest `maxChars`.
		const text = lines
			.join("\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim();
		return text.length > maxChars ? text.slice(text.length - maxChars) : text;
	}

	dispose(): void {
		this.terminal.dispose();
	}

	private enqueueOperation(operation: () => void | Promise<void>): void {
		this.operationQueue = this.operationQueue
			.catch(() => undefined)
			.then(async () => {
				await operation();
			});
	}
}
