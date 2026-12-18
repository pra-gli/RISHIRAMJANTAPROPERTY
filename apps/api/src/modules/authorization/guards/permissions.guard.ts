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
import { UserCategory } from '../../../generated/prisma/enums.js';
import { AuthorizationService } from '../authorization.service.js';
import { REQUIRE_PERMISSIONS_KEY } from '../decorators/require-permissions.decorator.js';
import { REQUIRE_ROLES_KEY } from '../decorators/require-roles.decorator.js';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions =
      this.reflector.getAllAndOverride<string[]>(REQUIRE_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    const requiredRoles =
      this.reflector.getAllAndOverride<string[]>(REQUIRE_ROLES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (requiredPermissions.length === 0 && requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const currentUser = request.user;
    if (!currentUser) {
      throw new UnauthorizedException('Authentication required.');
    }

    const access = await this.authorizationService.getEffectiveAccessForUser(
      currentUser.userId,
    );

    if (access.userCategory !== UserCategory.INTERNAL) {
      throw new ForbiddenException('Internal staff access required.');
    }

    const hasAllRoles = requiredRoles.every((role) =>
      access.roleCodes.has(role),
    );
    if (!hasAllRoles) {
      throw new ForbiddenException(
        'Required internal role missing or expired.',
      );
    }

    const hasAllPermissions = requiredPermissions.every((perm) =>
      access.permissionCodes.has(perm),
    );
    if (!hasAllPermissions) {
      throw new ForbiddenException(
        'Insufficient permissions for this operation.',
      );
    }

    return true;
  }
}
