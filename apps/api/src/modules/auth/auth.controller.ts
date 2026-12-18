import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../common/decorators/public.decorator.js';
import { AuthService, type RequestMeta } from './auth.service.js';
import { LoginDto } from './dto/login.dto.js';
import {
  ForgotPasswordDto,
  ResetPasswordDto,
} from './dto/password-reset.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import {
  ResendVerificationDto,
  VerifyEmailDto,
  VerifyPhoneDto,
} from './dto/verification.dto.js';
import {
  CSRF_COOKIE_NAME,
  CsrfGuard,
  REFRESH_COOKIE_NAME,
} from './guards/csrf.guard.js';
import type { IssuedAuthTokens } from './token.service.js';

const AUTH_COOKIE_PATH = '/api/v1/auth';

@Controller('auth')
export class AuthController {
  private readonly cookieSecure: boolean;

  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(ConfigService) configService: ConfigService,
  ) {
    this.cookieSecure =
      configService.get<boolean>('auth.cookieSecure') ?? false;
  }

  private extractMeta(req: Request): RequestMeta {
    return {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    };
  }

  private setAuthCookies(res: Response, tokens: IssuedAuthTokens): void {
    res.cookie(REFRESH_COOKIE_NAME, tokens.rawRefreshToken, {
      httpOnly: true,
      secure: this.cookieSecure,
      sameSite: 'lax',
      path: AUTH_COOKIE_PATH,
      expires: tokens.refreshExpiresAt,
    });

    res.cookie(CSRF_COOKIE_NAME, tokens.csrfToken, {
      httpOnly: false,
      secure: this.cookieSecure,
      sameSite: 'lax',
      path: AUTH_COOKIE_PATH,
      expires: tokens.refreshExpiresAt,
    });
  }

  private clearAuthCookies(res: Response): void {
    res.clearCookie(REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: this.cookieSecure,
      sameSite: 'lax',
      path: AUTH_COOKIE_PATH,
    });

    res.clearCookie(CSRF_COOKIE_NAME, {
      httpOnly: false,
      secure: this.cookieSecure,
      sameSite: 'lax',
      path: AUTH_COOKIE_PATH,
    });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request) {
    return this.authService.register(dto, this.extractMeta(req));
  }

  @Public()
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { tokens, user } = await this.authService.login(
      dto,
      this.extractMeta(req),
    );
    this.setAuthCookies(res, tokens);

    return {
      accessToken: tokens.accessToken,
      expiresIn: tokens.expiresIn,
      tokenType: tokens.tokenType,
      user,
    };
  }

  @Public()
  @UseGuards(CsrfGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('refresh')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    const rawRefresh =
      typeof cookies[REFRESH_COOKIE_NAME] === 'string'
        ? cookies[REFRESH_COOKIE_NAME]
        : undefined;

    try {
      const tokens = await this.authService.refresh(
        rawRefresh,
        this.extractMeta(req),
      );
      this.setAuthCookies(res, tokens);

      return {
        accessToken: tokens.accessToken,
        expiresIn: tokens.expiresIn,
        tokenType: tokens.tokenType,
      };
    } catch (error) {
      this.clearAuthCookies(res);
      throw error;
    }
  }

  @Public()
  @UseGuards(CsrfGuard)
  @HttpCode(HttpStatus.OK)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    const rawRefresh =
      typeof cookies[REFRESH_COOKIE_NAME] === 'string'
        ? cookies[REFRESH_COOKIE_NAME]
        : undefined;

    await this.authService.logout(rawRefresh, this.extractMeta(req));
    this.clearAuthCookies(res);

    return { message: 'Logged out successfully.' };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('verify-email')
  async verifyEmail(@Body() dto: VerifyEmailDto, @Req() req: Request) {
    return this.authService.verifyEmail(dto, this.extractMeta(req));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('verify-phone')
  async verifyPhone(@Body() dto: VerifyPhoneDto, @Req() req: Request) {
    return this.authService.verifyPhone(dto, this.extractMeta(req));
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('resend-verification')
  async resendVerification(@Body() dto: ResendVerificationDto) {
    return this.authService.resendVerification(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('forgot-password')
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('reset-password')
  async resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.authService.resetPassword(dto, this.extractMeta(req));
  }
}
