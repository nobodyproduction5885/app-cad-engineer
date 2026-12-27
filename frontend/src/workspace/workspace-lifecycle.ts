export type WorkspaceLifecycleScheduler = (callback: () => void) => void;

export interface WorkspaceLifecycle {
  setup(): () => void;
}

export function createWorkspaceLifecycle(
  dispose: () => void,
  schedule: WorkspaceLifecycleScheduler = queueMicrotask,
): WorkspaceLifecycle {
  let generation = 0;
  let finalized = false;

  return {
    setup() {
      if (finalized) {
        throw new Error('Workspace lifecycle has already been finalized.');
      }

      const setupGeneration = ++generation;
      let cleaned = false;

      return () => {
        if (cleaned || finalized) return;
        cleaned = true;

        schedule(() => {
          if (finalized || generation !== setupGeneration) return;
          finalized = true;
          dispose();
        });
      };
    },
  };
}
