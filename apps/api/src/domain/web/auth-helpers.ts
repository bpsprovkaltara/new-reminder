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
