export type SendFailureClass =
  | 'transient'
  | 'restriction'
  | 'capping'
  | 'auth'
  | 'window_closed'
  | 'fatal'
  | 'unknown';

export function classifySendFailure(
  code: string | number | undefined,
  opts?: { cappingProven?: boolean },
): SendFailureClass {
  if (code === 463 || code === '463') return 'restriction';
  if (code === 401 || code === '401' || code === 'loggedOut') return 'auth';
  if (code === 475 || code === '475') {
    return opts?.cappingProven === true ? 'capping' : 'unknown';
  }
  return 'unknown';
}

/** Classes that are known not worth retrying inside the SLA budget. */
const NON_RETRYABLE: ReadonlySet<SendFailureClass> = new Set([
  'restriction',
  'auth',
  'window_closed',
  'fatal',
  'capping',
]);

export function isRetryableSendFailure(sendClass: SendFailureClass): boolean {
  return !NON_RETRYABLE.has(sendClass);
}

/**
 * Baileys/Boom errors carry an HTTP-like status at `error.output.statusCode`.
 * Plain network errors (timeout, socket closed) have none and classify as
 * `unknown`, which stays retryable — this only fast-stops *known* bad codes.
 */
export function extractSendFailureStatusCode(error: unknown): number | string | undefined {
  if (error && typeof error === 'object' && 'output' in error) {
    const output = (error as { output?: { statusCode?: number } }).output;
    if (output && typeof output.statusCode === 'number') return output.statusCode;
  }
  return undefined;
}
