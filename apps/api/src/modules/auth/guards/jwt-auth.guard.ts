import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { RequestWithUser } from '../../../common/decorators/current-user.decorator.js';
import { IS_PUBLIC_KEY } from '../../../common/decorators/public.decorator.js';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import { AccountStatus } from '../../../generated/prisma/enums.js';
import { TokenService } from '../token.service.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenService) private readonly tokenService: TokenService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    await this.authenticateRequest(request);
    return true;
  }

  async authenticateRequest(request: RequestWithUser): Promise<void> {
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException(
        'Missing or invalid authorization header.',
      );
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedException('Missing access token.');
    }

    let payload;
    try {
      payload = await this.tokenService.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedException('Access token is invalid or expired.');
    }

    if (!payload.sub || !payload.sid) {
      throw new UnauthorizedException('Malformed access token claims.');
    }

    const now = new Date();
    const session = await this.prisma.userSession.findUnique({
      where: { id: payload.sid },
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
        user: {
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
            passwordChangedAt: true,
          },
        },
      },
    });

    if (
      !session ||
      session.userId !== payload.sub ||
      session.revokedAt !== null ||
      session.expiresAt <= now
    ) {
      throw new UnauthorizedException('Session has expired or been revoked.');
    }

    if (
      session.user.deletedAt !== null ||
      session.user.status !== AccountStatus.ACTIVE
    ) {
      throw new ForbiddenException('Account is not active.');
    }

    if (
      session.user.passwordChangedAt &&
      typeof payload.iat === 'number' &&
      payload.iat < Math.floor(session.user.passwordChangedAt.getTime() / 1000)
    ) {
      throw new UnauthorizedException(
        'Credentials have changed; please sign in again.',
      );
    }

    request.user = {
      userId: session.user.id,
      sessionId: session.id,
      userCategory: session.user.userCategory,
    };
  }
}
