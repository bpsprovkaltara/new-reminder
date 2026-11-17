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
