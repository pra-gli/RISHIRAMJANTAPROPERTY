import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { AuthorizationService } from './authorization.service.js';

export const ROLE_EXPIRY_INTERVAL_NAME = 'expire-stale-roles';

@Injectable()
export class RoleExpirySchedulerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(RoleExpirySchedulerService.name);
  private readonly intervalMs: number;
  private readonly enabled: boolean;
  private isSweeping = false;

  constructor(
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(ConfigService) configService: ConfigService,
    @Inject(SchedulerRegistry)
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {
    this.intervalMs =
      configService.get<number>('auth.roleExpirySweepIntervalMs') ?? 60_000;
    this.enabled =
      configService.get<boolean>('auth.roleExpirySchedulerEnabled') ?? true;
  }

  onModuleInit(): void {
    if (!this.enabled) {
      return;
    }

    const interval = setInterval(() => {
      void this.handleScheduledSweep();
    }, this.intervalMs);

    this.schedulerRegistry.addInterval(ROLE_EXPIRY_INTERVAL_NAME, interval);
    this.logger.log(
      `Registered ${ROLE_EXPIRY_INTERVAL_NAME} scheduler every ${this.intervalMs}ms`,
    );
  }

  onModuleDestroy(): void {
    if (
      this.schedulerRegistry.doesExist('interval', ROLE_EXPIRY_INTERVAL_NAME)
    ) {
      this.schedulerRegistry.deleteInterval(ROLE_EXPIRY_INTERVAL_NAME);
    }
  }

  async handleScheduledSweep(): Promise<void> {
    if (this.isSweeping) {
      return;
    }

    this.isSweeping = true;
    try {
      const result = await this.authorizationService.expireStaleRoles();
      if (result.expiredRoles > 0) {
        this.logger.log(
          `Expired ${result.expiredRoles} stale role(s); demoted ${result.demotedUsers} user(s).`,
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Role expiry sweep failed: ${msg}`);
    } finally {
      this.isSweeping = false;
    }
  }
}
