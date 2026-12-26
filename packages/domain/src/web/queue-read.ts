/** A failed Redis read must not be reported as an empty queue. */
export function queueReadStatus(failed: boolean): 'ok' | 'unknown' {
  return failed ? 'unknown' : 'ok';
}
