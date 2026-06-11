/** Shared auth helpers for the web dashboard (unit-tested). */

export function parseScopes(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((s): s is string => typeof s === 'string');
  return [];
}

export function hasWriteScope(scopes: string[]): boolean {
  return scopes.includes('*') || scopes.includes('write') || scopes.includes('write:*');
}

export function hasReadScope(scopes: string[]): boolean {
  return scopes.includes('*') || scopes.includes('read') || scopes.includes('read:*') || hasWriteScope(scopes);
}

/** Allows sending notifications: notify:send, write, write:*, or * */
export function hasNotifySendScope(scopes: string[]): boolean {
  return scopes.includes('*') || scopes.includes('notify:send') || hasWriteScope(scopes);
}

/** Allows reading notifications: any notify or read scope */
export function hasNotifyReadScope(scopes: string[]): boolean {
  return hasNotifySendScope(scopes) || scopes.includes('read') || scopes.includes('read:*');
}
