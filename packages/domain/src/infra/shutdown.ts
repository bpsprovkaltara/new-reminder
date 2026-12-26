import { logger } from '../logger';

export type ShutdownStep = { label: string; run: () => Promise<void> | void };

/**
 * Runs shutdown steps in order. A failing step is logged and skipped so the
 * remaining resources still close; the whole run is capped by `deadlineMs`.
 * Resolves with true when every step finished before the deadline.
 */
export async function runShutdown(steps: ShutdownStep[], deadlineMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), deadlineMs);
    timer.unref();
  });
  const all = (async () => {
    for (const step of steps) {
      try {
        await step.run();
      } catch (error) {
        logger.error({ error, step: step.label }, '[Shutdown] Step failed');
      }
    }
    return true as const;
  })();
  const finished = await Promise.race([all, deadline]);
  clearTimeout(timer);
  if (!finished) logger.error({ deadlineMs }, '[Shutdown] Deadline exceeded');
  return finished;
}
