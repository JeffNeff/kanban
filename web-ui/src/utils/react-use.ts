import type { DependencyList, Dispatch, SetStateAction } from "react";
import { useCallback } from "react";
import {
	useCopyToClipboard as useReactUseCopyToClipboard,
	useDebounce as useReactUseDebounce,
	useEvent as useReactUseEvent,
	useInterval as useReactUseInterval,
	useLocalStorage as useReactUseLocalStorage,
	useMeasure as useReactUseMeasure,
	useMedia as useReactUseMedia,
	useTitle as useReactUseTitle,
	useUnmount as useReactUseUnmount,
} from "react-use";

type DomEventOptions = boolean | AddEventListenerOptions;
type StateSetter<T> = Dispatch<SetStateAction<T>>;

function getWindowTarget(): Window | null {
	if (typeof window === "undefined") {
		return null;
	}
	return window;
}

function getDocumentTarget(): Document | null {
	if (typeof document === "undefined") {
		return null;
	}
	return document;
}

export function useWindowEvent<K extends keyof WindowEventMap>(
	name: K,
	handler: ((event: WindowEventMap[K]) => void) | null,
	options?: DomEventOptions,
): void {
	useReactUseEvent(name, handler as ((event?: Event) => void) | null, getWindowTarget(), options);
}

export function useDocumentEvent<K extends keyof DocumentEventMap>(
	name: K,
	handler: ((event: DocumentEventMap[K]) => void) | null,
	options?: DomEventOptions,
): void {
	useReactUseEvent(name, handler as ((event?: Event) => void) | null, getDocumentTarget(), options);
}

export function useInterval(callback: () => void, delayMs: number | null): void {
	useReactUseInterval(callback, delayMs);
}

export function useDebouncedEffect(effect: () => void, delayMs: number, deps: DependencyList): void {
	useReactUseDebounce(effect, delayMs, deps);
}

export function useCopyToClipboard() {
	return useReactUseCopyToClipboard();
}

function resolveNextValue<T>(nextValue: SetStateAction<T>, currentValue: T): T {
	if (typeof nextValue === "function") {
		return (nextValue as (previousValue: T) => T)(currentValue);
	}
	return nextValue;
}

export function useBooleanLocalStorageValue(key: string, initialValue: boolean): [boolean, StateSetter<boolean>] {
	const [storedValue, setStoredValue] = useReactUseLocalStorage<boolean>(key, initialValue, {
		raw: false,
		serializer: (value) => String(value),
		deserializer: (value) => value === "true",
	});
	const value = storedValue ?? initialValue;
	const setValue: StateSetter<boolean> = useCallback(
		(nextValue) => {
			setStoredValue((currentValue) => {
				const resolvedCurrent = currentValue ?? initialValue;
				return resolveNextValue(nextValue, resolvedCurrent);
			});
		},
		[initialValue, setStoredValue],
	);
	return [value, setValue];
}

export function useRawLocalStorageValue<T extends string>(
	key: string,
	initialValue: T,
	normalize: (value: string) => T | null,
): [T, StateSetter<T>] {
	const [storedValue, setStoredValue] = useReactUseLocalStorage<string>(key, initialValue, {
		raw: true,
	});
	const value = storedValue ? (normalize(storedValue) ?? initialValue) : initialValue;
	const setValue: StateSetter<T> = useCallback(
		(nextValue) => {
			setStoredValue((currentValue) => {
				const resolvedCurrent = currentValue ? (normalize(currentValue) ?? initialValue) : initialValue;
				return resolveNextValue(nextValue, resolvedCurrent);
			});
		},
		[initialValue, normalize, setStoredValue],
	);
	return [value, setValue];
}

/**
 * localStorage-backed state for a JSON-serialisable object. `normalize` coerces
 * the parsed (possibly malformed/partial/stale) value into a valid `T`, filling
 * defaults — so reads are always well-formed and writes round-trip through it
 * too. Pass a stable (module-level) `normalize` so the setter identity is stable.
 */
export function useJsonLocalStorageValue<T>(
	key: string,
	initialValue: T,
	normalize: (value: unknown) => T,
): [T, StateSetter<T>] {
	const [storedValue, setStoredValue] = useReactUseLocalStorage<T>(key, initialValue, {
		raw: false,
		serializer: (value) => JSON.stringify(value),
		deserializer: (value) => JSON.parse(value) as T,
	});
	const value = normalize(storedValue ?? initialValue);
	const setValue: StateSetter<T> = useCallback(
		(nextValue) => {
			setStoredValue((currentValue) => {
				const resolvedCurrent = normalize(currentValue ?? initialValue);
				return resolveNextValue(nextValue, resolvedCurrent);
			});
		},
		[initialValue, normalize, setStoredValue],
	);
	return [value, setValue];
}

export function useDocumentTitle(title: string): void {
	useReactUseTitle(title);
}

export function useMeasure<T extends Element = Element>() {
	return useReactUseMeasure<T>();
}

export function useUnmount(fn: () => void): void {
	useReactUseUnmount(fn);
}

export function useMedia(query: string, defaultState?: boolean): boolean {
	return useReactUseMedia(query, defaultState);
}
