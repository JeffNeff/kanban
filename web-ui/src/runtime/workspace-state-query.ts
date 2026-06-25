import { TRPCClientError } from "@trpc/client";
import { createWorkspaceTrpcClient, readTrpcConflictRevision } from "@/runtime/trpc-client";
import type {
	RuntimeBoardThreadCreateRequest,
	RuntimeBoardThreadMutationResponse,
	RuntimeWorkspaceStateResponse,
	RuntimeWorkspaceStateSaveRequest,
} from "@/runtime/types";

export class WorkspaceStateConflictError extends Error {
	readonly currentRevision: number;

	constructor(currentRevision: number, message = "Workspace state revision conflict.") {
		super(message);
		this.name = "WorkspaceStateConflictError";
		this.currentRevision = currentRevision;
	}
}

export async function fetchWorkspaceState(workspaceId: string): Promise<RuntimeWorkspaceStateResponse> {
	const trpcClient = createWorkspaceTrpcClient(workspaceId);
	return await trpcClient.workspace.getState.query();
}

export async function saveWorkspaceState(
	workspaceId: string,
	payload: RuntimeWorkspaceStateSaveRequest,
): Promise<RuntimeWorkspaceStateResponse> {
	const trpcClient = createWorkspaceTrpcClient(workspaceId);
	try {
		return await trpcClient.workspace.saveState.mutate(payload);
	} catch (error) {
		if (error instanceof TRPCClientError) {
			const conflictRevision = readTrpcConflictRevision(error);
			if (typeof conflictRevision === "number") {
				throw new WorkspaceStateConflictError(conflictRevision, error.message);
			}
		}
		throw error;
	}
}

// Board-thread (sprint lane) mutations. Each runs atomically on the runtime,
// broadcasts the new board state, and returns the freshly-saved state.
export async function createBoardThread(
	workspaceId: string,
	input: RuntimeBoardThreadCreateRequest,
): Promise<RuntimeBoardThreadMutationResponse> {
	const trpcClient = createWorkspaceTrpcClient(workspaceId);
	return await trpcClient.workspace.createBoardThread.mutate(input);
}

export async function renameBoardThread(
	workspaceId: string,
	input: { threadId: string; name: string },
): Promise<RuntimeBoardThreadMutationResponse> {
	const trpcClient = createWorkspaceTrpcClient(workspaceId);
	return await trpcClient.workspace.renameBoardThread.mutate(input);
}

export async function deleteBoardThread(
	workspaceId: string,
	// `reassignCardsToThreadId` moves the lane's cards to another lane (the default
	// sprint lane) before deletion, so a non-empty lane can be removed losslessly.
	input: { threadId: string; reassignCardsToThreadId?: string },
): Promise<RuntimeBoardThreadMutationResponse> {
	const trpcClient = createWorkspaceTrpcClient(workspaceId);
	return await trpcClient.workspace.deleteBoardThread.mutate(input);
}

export async function reorderBoardThreads(
	workspaceId: string,
	input: { orderedThreadIds: string[] },
): Promise<RuntimeBoardThreadMutationResponse> {
	const trpcClient = createWorkspaceTrpcClient(workspaceId);
	return await trpcClient.workspace.reorderBoardThreads.mutate(input);
}

export async function setCardThread(
	workspaceId: string,
	input: { taskId: string; threadId: string },
): Promise<RuntimeBoardThreadMutationResponse> {
	const trpcClient = createWorkspaceTrpcClient(workspaceId);
	return await trpcClient.workspace.setCardThread.mutate(input);
}
