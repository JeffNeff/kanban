import { useCallback, useEffect, useRef, useState } from "react";

interface ThreadTabNameEditorProps {
	initialName: string;
	onCommit: (name: string) => void;
	onCancel: () => void;
	// Fires on every keystroke with the current (untrimmed) value, so the parent can
	// preview which persona the typed name would bind to.
	onValueChange?: (value: string) => void;
	className?: string;
}

// Inline text field for renaming a thread tab. Auto-focuses and selects its text on
// mount, commits the trimmed value on Enter or blur (an empty value is rejected and
// falls back to a cancel), and reverts on Escape. A single committed/cancelled guard
// keeps the trailing blur from firing a second callback once the field is torn down.
export function ThreadTabNameEditor({
	initialName,
	onCommit,
	onCancel,
	onValueChange,
	className,
}: ThreadTabNameEditorProps): React.ReactElement {
	const [value, setValue] = useState(initialName);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const settledRef = useRef(false);

	useEffect(() => {
		const input = inputRef.current;
		if (!input) {
			return;
		}
		input.focus();
		input.select();
	}, []);

	const commit = useCallback(() => {
		if (settledRef.current) {
			return;
		}
		settledRef.current = true;
		const trimmed = value.trim();
		if (!trimmed) {
			onCancel();
			return;
		}
		onCommit(trimmed);
	}, [value, onCommit, onCancel]);

	const cancel = useCallback(() => {
		if (settledRef.current) {
			return;
		}
		settledRef.current = true;
		onCancel();
	}, [onCancel]);

	return (
		<input
			ref={inputRef}
			value={value}
			aria-label="Thread name"
			onChange={(event) => {
				const next = event.currentTarget.value;
				setValue(next);
				onValueChange?.(next);
			}}
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					commit();
				} else if (event.key === "Escape") {
					event.preventDefault();
					cancel();
				}
			}}
			onBlur={commit}
			// The tab is a click/double-click target; keep editor interactions local.
			onClick={(event) => event.stopPropagation()}
			onDoubleClick={(event) => event.stopPropagation()}
			className={className}
		/>
	);
}
