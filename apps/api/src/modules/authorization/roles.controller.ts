import {
  Body,
  Controller,
  Delete,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator.js';
import { AuthorizationService } from './authorization.service.js';
import { RequirePermissions } from './decorators/require-permissions.decorator.js';
import { AssignRoleDto, RevokeRoleDto } from './dto/role-assignment.dto.js';

@Controller('admin/users/:userId/roles')
export class RolesController {
  constructor(
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
  ) {}

  @Post()
  @RequirePermissions('roles:assign')
  async assignRole(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId', new ParseUUIDPipe()) targetUserId: string,
    @Body() dto: AssignRoleDto,
    @Req() req: Request,
  ) {
    return this.authorizationService.assignRole({
      actorUserId: actor.userId,
      targetUserId,
      dto,
      meta: {
        ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
        userAgent: req.headers['user-agent'] ?? null,
      },
    });
  }

  @Delete(':userRoleId')
  @RequirePermissions('roles:revoke')
  async revokeRole(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId', new ParseUUIDPipe()) targetUserId: string,
    @Param('userRoleId', new ParseUUIDPipe()) userRoleId: string,
    @Body() dto: RevokeRoleDto,
    @Req() req: Request,
  ) {
    return this.authorizationService.revokeRole({
      actorUserId: actor.userId,
      targetUserId,
      userRoleId,
      dto: dto ?? {},
      meta: {
        ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
        userAgent: req.headers['user-agent'] ?? null,
      },
    });
  }
}
