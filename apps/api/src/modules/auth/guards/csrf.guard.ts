import { timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

export const REFRESH_COOKIE_NAME = 'rrjp_refresh_token';
export const CSRF_COOKIE_NAME = 'rrjp_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly allowedOrigins: Set<string>;

  constructor(@Inject(ConfigService) configService: ConfigService) {
    const origins = configService.get<string[]>('app.corsOrigins') ?? [
      'http://localhost:3000',
    ];
    this.allowedOrigins = new Set(origins);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();

    // Validate Origin or Referer against CORS allowlist whenever present.
    const originHeader = request.headers.origin;
    if (typeof originHeader === 'string' && originHeader.length > 0) {
      if (!this.allowedOrigins.has(originHeader)) {
        throw new ForbiddenException(
          'Origin not allowed for CSRF-protected route.',
        );
      }
    } else if (typeof request.headers.referer === 'string') {
      try {
        const refOrigin = new URL(request.headers.referer).origin;
        if (!this.allowedOrigins.has(refOrigin)) {
          throw new ForbiddenException(
            'Referer origin not allowed for CSRF-protected route.',
          );
        }
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
        throw new ForbiddenException('Invalid Referer header.');
      }
    }

    const cookies = (request.cookies ?? {}) as Record<string, unknown>;
    const refreshCookie = cookies[REFRESH_COOKIE_NAME];
    const csrfCookie = cookies[CSRF_COOKIE_NAME];
    const csrfHeader = request.headers[CSRF_HEADER_NAME];

    // If a refresh cookie is attached, enforce double-submit CSRF verification.
    if (typeof refreshCookie === 'string' && refreshCookie.length > 0) {
      if (
        typeof csrfCookie !== 'string' ||
        typeof csrfHeader !== 'string' ||
        csrfCookie.length === 0 ||
        csrfHeader.length === 0
      ) {
        throw new ForbiddenException('Missing CSRF token.');
      }

      const bufCookie = Buffer.from(csrfCookie);
      const bufHeader = Buffer.from(csrfHeader);
      if (
        bufCookie.length !== bufHeader.length ||
        !timingSafeEqual(bufCookie, bufHeader)
      ) {
        throw new ForbiddenException('Invalid CSRF token.');
      }
    }

    return true;
  }
}
