import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../authorization/decorators/require-permissions.decorator.js';
import {
  AdminUpdateUserStatusDto,
  QueryUsersDto,
} from './dto/admin-users.dto.js';
import { UsersService } from './users.service.js';

@Controller('admin/users')
export class AdminUsersController {
  constructor(
    @Inject(UsersService) private readonly usersService: UsersService,
  ) {}

  @Get()
  @RequirePermissions('users:read')
  async listUsers(@Query() query: QueryUsersDto) {
    return this.usersService.listUsersForAdmin(query);
  }

  @Get(':userId')
  @RequirePermissions('users:read')
  async getUserDetails(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.usersService.getUserDetailsForAdmin(userId);
  }

  @Patch(':userId/status')
  @RequirePermissions('users:manage_status')
  async updateUserStatus(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId', new ParseUUIDPipe()) targetUserId: string,
    @Body() dto: AdminUpdateUserStatusDto,
    @Req() req: Request,
  ) {
    return this.usersService.updateUserStatusForAdmin({
      actorUserId: actor.userId,
      targetUserId,
      dto,
      meta: {
        ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
        userAgent: req.headers['user-agent'] ?? null,
      },
    });
  }
}
