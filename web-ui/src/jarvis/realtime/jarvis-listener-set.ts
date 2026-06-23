// A minimal typed listener set shared by the realtime transports. Keeps the
// subscribe/emit/clear boilerplate in one place instead of repeating it for
// every event channel (tool calls, state, levels, transcript, error).
import type { JarvisUnsubscribe } from "./jarvis-realtime-transport";

export interface JarvisListenerSet<T> {
	subscribe: (handler: (value: T) => void) => JarvisUnsubscribe;
	emit: (value: T) => void;
	clear: () => void;
}

export function createListenerSet<T>(): JarvisListenerSet<T> {
	const handlers = new Set<(value: T) => void>();
	return {
		subscribe: (handler) => {
			handlers.add(handler);
			return () => {
				handlers.delete(handler);
			};
		},
		emit: (value) => {
			for (const handler of handlers) {
				handler(value);
			}
		},
		clear: () => {
			handlers.clear();
		},
	};
}
