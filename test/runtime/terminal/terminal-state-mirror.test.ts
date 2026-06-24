import { afterEach, describe, expect, it, vi } from "vitest";

import { TerminalStateMirror } from "../../../src/terminal/terminal-state-mirror";

const mirrors: TerminalStateMirror[] = [];

function createMirror(cols = 80, rows = 24): TerminalStateMirror {
	const mirror = new TerminalStateMirror(cols, rows);
	mirrors.push(mirror);
	return mirror;
}

afterEach(() => {
	while (mirrors.length > 0) {
		mirrors.pop()?.dispose();
	}
});

describe("TerminalStateMirror", () => {
	it("serializes inline terminal content and dimensions", async () => {
		const mirror = createMirror(100, 30);

		mirror.applyOutput(Buffer.from("hello\r\nworld", "utf8"));

		const snapshot = await mirror.getSnapshot();

		expect(snapshot.cols).toBe(100);
		expect(snapshot.rows).toBe(30);
		expect(snapshot.snapshot).toContain("hello");
		expect(snapshot.snapshot).toContain("world");
	});

	it("preserves alternate-screen state when the active buffer is alternate", async () => {
		const mirror = createMirror();

		mirror.applyOutput(Buffer.from("\u001b[?1049h\u001b[Hfullscreen", "utf8"));

		const snapshot = await mirror.getSnapshot();

		expect(snapshot.snapshot).toContain("\u001b[?1049h");
		expect(snapshot.snapshot).toContain("fullscreen");
	});

	it("applies queued resizes before generating a snapshot", async () => {
		const mirror = createMirror(80, 24);

		mirror.applyOutput(Buffer.from("before resize", "utf8"));
		mirror.resize(120, 40);
		mirror.applyOutput(Buffer.from("\r\nafter resize", "utf8"));

		const snapshot = await mirror.getSnapshot();

		expect(snapshot.cols).toBe(120);
		expect(snapshot.rows).toBe(40);
		expect(snapshot.snapshot).toContain("after resize");
	});

	it("reads back recent output as plain text without ANSI escapes", async () => {
		const mirror = createMirror(80, 24);

		mirror.applyOutput(Buffer.from("[31mred line[0m\r\nplain line", "utf8"));

		const output = await mirror.getRecentOutput();

		expect(output).toContain("red line");
		expect(output).toContain("plain line");
		// The escape sequences are decoded away — only the visible text remains.
		expect(output).not.toContain("[31m");
		expect(output).not.toContain("");
	});

	it("keeps only the newest lines when bounded by maxLines", async () => {
		const mirror = createMirror(80, 24);

		const lines = Array.from({ length: 10 }, (_, index) => `line${index}`);
		mirror.applyOutput(Buffer.from(lines.join("\r\n"), "utf8"));

		const output = await mirror.getRecentOutput({ maxLines: 3 });

		expect(output).toBe("line7\nline8\nline9");
		expect(output).not.toContain("line6");
	});

	it("bounds output to maxChars, dropping the oldest characters", async () => {
		const mirror = createMirror(200, 24);

		mirror.applyOutput(Buffer.from("OLDEST-START middle-content NEWEST-END", "utf8"));

		const output = await mirror.getRecentOutput({ maxChars: 10 });

		expect(output.length).toBeLessThanOrEqual(10);
		expect(output).toContain("NEWEST-END");
		expect(output).not.toContain("OLDEST-START");
	});

	it("returns an empty string when nothing has been written", async () => {
		const mirror = createMirror(80, 24);

		expect(await mirror.getRecentOutput()).toBe("");
	});

	it("emits terminal query responses through the optional callback", async () => {
		const onInputResponse = vi.fn();
		const mirror = new TerminalStateMirror(80, 24, {
			onInputResponse,
		});
		mirrors.push(mirror);

		mirror.applyOutput(Buffer.from("\u001b[6n", "utf8"));
		await mirror.getSnapshot();

		expect(onInputResponse).toHaveBeenCalledWith("\u001b[1;1R");
	});
});
