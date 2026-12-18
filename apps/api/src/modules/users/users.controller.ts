import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator.js';
import { AuthService } from '../auth/auth.service.js';
import { ChangePasswordDto } from '../auth/dto/verification.dto.js';
import { UpdateAccountModeDto, UpdateProfileDto } from './dto/profile.dto.js';
import { SessionsService } from './sessions.service.js';
import { UsersService } from './users.service.js';

@Controller('users/me')
export class UsersController {
  constructor(
    @Inject(UsersService) private readonly usersService: UsersService,
    @Inject(SessionsService) private readonly sessionsService: SessionsService,
    @Inject(AuthService) private readonly authService: AuthService,
  ) {}

  private extractMeta(req: Request) {
    return {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    };
  }

  @Get()
  async getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.getOwnProfile(user.userId);
  }

  @Patch('profile')
  async updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
    @Req() req: Request,
  ) {
    return this.usersService.updateOwnProfile(
      user.userId,
      dto,
      this.extractMeta(req),
    );
  }

  @Patch('account-mode')
  async updateAccountMode(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateAccountModeDto,
    @Req() req: Request,
  ) {
    return this.usersService.updateAccountMode(
      user.userId,
      dto,
      this.extractMeta(req),
    );
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Patch('password')
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
    @Req() req: Request,
  ) {
    return this.authService.changePassword(
      user.userId,
      dto,
      this.extractMeta(req),
    );
  }

  @Get('sessions')
  async listSessions(@CurrentUser() user: AuthenticatedUser) {
    return {
      items: await this.sessionsService.listOwnSessions(
        user.userId,
        user.sessionId,
      ),
    };
  }

  @Delete('sessions/:sessionId')
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Req() req: Request,
  ) {
    return this.sessionsService.revokeOwnSession(
      user.userId,
      sessionId,
      this.extractMeta(req),
    );
  }
}
