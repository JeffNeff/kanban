import { useSyncExternalStore } from "react";

import type { RuntimeReviewEscalation } from "@/runtime/types";

// Tracks the review/merge agent's outstanding escalations, keyed by the reviewed
// task id, plus the most recent one (for proactive narration). An escalation is
// cleared when its task merges, leaves the review column, or the user resolves it.
interface ReviewEscalationState {
	escalationByTaskId: Record<string, RuntimeReviewEscalation>;
	latestReviewEscalation: RuntimeReviewEscalation | null;
}

const reviewEscalationState: ReviewEscalationState = {
	escalationByTaskId: {},
	latestReviewEscalation: null,
};

const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) {
		listener();
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function applyReviewEscalation(escalation: RuntimeReviewEscalation): void {
	reviewEscalationState.escalationByTaskId = {
		...reviewEscalationState.escalationByTaskId,
		[escalation.taskId]: escalation,
	};
	reviewEscalationState.latestReviewEscalation = escalation;
	emit();
}

export function clearReviewEscalation(taskId: string): void {
	const hasEscalation = taskId in reviewEscalationState.escalationByTaskId;
	const isLatest = reviewEscalationState.latestReviewEscalation?.taskId === taskId;
	if (!hasEscalation && !isLatest) {
		return;
	}
	if (hasEscalation) {
		const { [taskId]: _removed, ...rest } = reviewEscalationState.escalationByTaskId;
		reviewEscalationState.escalationByTaskId = rest;
	}
	if (isLatest) {
		reviewEscalationState.latestReviewEscalation = null;
	}
	emit();
}

// Drop escalations whose task is no longer awaiting review (merged externally,
// moved out of review, or deleted).
export function reconcileReviewEscalations(activeReviewTaskIds: Iterable<string>): void {
	const active = new Set(activeReviewTaskIds);
	let didChange = false;
	const next: Record<string, RuntimeReviewEscalation> = {};
	for (const [taskId, escalation] of Object.entries(reviewEscalationState.escalationByTaskId)) {
		if (active.has(taskId)) {
			next[taskId] = escalation;
		} else {
			didChange = true;
		}
	}
	if (!didChange) {
		return;
	}
	reviewEscalationState.escalationByTaskId = next;
	if (
		reviewEscalationState.latestReviewEscalation &&
		!active.has(reviewEscalationState.latestReviewEscalation.taskId)
	) {
		reviewEscalationState.latestReviewEscalation = null;
	}
	emit();
}

export function resetReviewEscalationStore(): void {
	if (
		Object.keys(reviewEscalationState.escalationByTaskId).length === 0 &&
		reviewEscalationState.latestReviewEscalation === null
	) {
		return;
	}
	reviewEscalationState.escalationByTaskId = {};
	reviewEscalationState.latestReviewEscalation = null;
	emit();
}

export function getEscalatedTaskIds(): string[] {
	return Object.keys(reviewEscalationState.escalationByTaskId);
}

export function getReviewEscalationByTaskId(): Record<string, RuntimeReviewEscalation> {
	return reviewEscalationState.escalationByTaskId;
}

export function getLatestReviewEscalation(): RuntimeReviewEscalation | null {
	return reviewEscalationState.latestReviewEscalation;
}

export function useReviewEscalationByTaskId(): Record<string, RuntimeReviewEscalation> {
	return useSyncExternalStore(subscribe, getReviewEscalationByTaskId);
}

// Per-task subscription: a card only re-renders when its own escalation flips.
export function useIsTaskEscalated(taskId: string): boolean {
	return useSyncExternalStore(subscribe, () => taskId in reviewEscalationState.escalationByTaskId);
}

export function useLatestReviewEscalation(): RuntimeReviewEscalation | null {
	return useSyncExternalStore(subscribe, getLatestReviewEscalation);
}
