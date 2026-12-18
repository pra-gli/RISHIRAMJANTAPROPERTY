import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  VerificationDeliveryPort,
  VerificationDispatchPayload,
} from './verification-delivery.interface.js';

@Injectable()
export class DevVerificationDeliveryService implements VerificationDeliveryPort {
  private readonly logger = new Logger(DevVerificationDeliveryService.name);
  private readonly recentDispatches = new Map<
    string,
    VerificationDispatchPayload
  >();

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  async dispatch(payload: VerificationDispatchPayload): Promise<void> {
    const env = this.configService.get<string>('app.env') ?? 'development';

    if (env !== 'production') {
      this.recentDispatches.set(
        `${payload.purpose}:${payload.target}`,
        payload,
      );
    }

    // Never log raw OTP/reset tokens in logs.
    this.logger.log(
      `Dispatched ${payload.purpose} notification for user ${payload.userId}`,
    );
    await Promise.resolve();
  }

  /**
   * Test-only helper for E2E verification when NODE_ENV !== 'production'.
   */
  getLatestDispatchForTest(
    purpose: VerificationDispatchPayload['purpose'],
    target: string,
  ): VerificationDispatchPayload | undefined {
    const env = this.configService.get<string>('app.env') ?? 'development';
    if (env === 'production') {
      return undefined;
    }
    return this.recentDispatches.get(`${purpose}:${target}`);
  }
}
