import { Module } from '@nestjs/common';
import {
  COOKIE_ACCESS,
  COOKIE_CSRF,
  COOKIE_REFRESH,
  clearAuthCookies,
  hashToken,
  requireAuth,
  requireRead,
  requireWrite,
  setAuthCookies,
  signAccess,
  verifyAccessToken,
  type WebAuth,
  type WebRequest,
} from '../domain/web/auth';
import { hasReadScope, hasWriteScope, parseScopes } from '../domain/web/auth-helpers';

/** Re-export domain auth for Nest injection / future guards. */
export const AuthTokens = {
  COOKIE_ACCESS,
  COOKIE_CSRF,
  COOKIE_REFRESH,
  clearAuthCookies,
  hashToken,
  requireAuth,
  requireRead,
  requireWrite,
  setAuthCookies,
  signAccess,
  verifyAccessToken,
  hasReadScope,
  hasWriteScope,
  parseScopes,
};

export type { WebAuth, WebRequest };

@Module({
  providers: [
    {
      provide: 'AUTH',
      useValue: AuthTokens,
    },
  ],
  exports: ['AUTH'],
})
export class AuthModule {}
