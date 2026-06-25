// Tiny pub/sub so deeply-nested surfaces (changed-files tree, diff panel, chat
// links) can ask the app shell to switch to the Editor tab without threading a
// callback down the whole tree. App subscribes; the open-in-editor hook emits.
type Listener = () => void;

const listeners = new Set<Listener>();

export function requestEditorTab(): void {
	for (const listener of listeners) {
		listener();
	}
}

export function subscribeEditorTab(listener: Listener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
