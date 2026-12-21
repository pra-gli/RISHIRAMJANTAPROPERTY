import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const PUBLIC_CACHE_CONTROL_HEADER =
  'public, max-age=60, s-maxage=60, must-revalidate';
export const PRIVATE_NO_STORE_HEADER = 'private, no-store';

export interface PublicCachePurgeResult {
  readonly mode: 'LOCAL_ORIGIN_ONLY' | 'WEBHOOK_DISPATCHED' | 'WEBHOOK_FAILED';
  readonly surrogateKeys: readonly string[];
  readonly dispatchedAt: string;
}

@Injectable()
export class PublicCacheInvalidationService {
  private readonly logger = new Logger(PublicCacheInvalidationService.name);
  private readonly cdnPurgeEnabled: boolean;
  private readonly cdnPurgeWebhookUrl: string | null;

  constructor(
    @Optional()
    @Inject(ConfigService)
    configService?: ConfigService,
  ) {
    this.cdnPurgeEnabled =
      configService?.get<boolean>('cdn.purgeEnabled') ?? false;
    const rawUrl = configService?.get<string | null>('cdn.purgeWebhookUrl');
    this.cdnPurgeWebhookUrl = rawUrl && rawUrl.trim() ? rawUrl.trim() : null;
  }

  buildPropertySurrogateKeys(params: {
    readonly propertyId: string;
    readonly slug?: string | null;
    readonly propertyCode?: string | null;
  }): readonly string[] {
    const keys = [
      `property:${params.propertyId}`,
      `property:${params.propertyId}:media`,
      'marketplace:listings',
      'marketplace:sold-showcase',
      'marketplace:featured',
      'marketplace:map',
    ];
    if (params.slug) {
      keys.push(`property:slug:${params.slug}`);
    }
    if (params.propertyCode) {
      keys.push(`property:code:${params.propertyCode}`);
    }
    return keys;
  }

  /**
   * Executes post-commit invalidation notification after visibility revocation
   * (sold-showcase opt-out, pause, withdraw, soft-delete, deal close, etc.).
   * Local environment revokes origin eligibility instantaneously and falls back
   * cleanly when an external CDN purge webhook is not configured.
   */
  async invalidatePropertyPublicCaches(params: {
    readonly propertyId: string;
    readonly slug?: string | null;
    readonly propertyCode?: string | null;
    readonly reason: string;
  }): Promise<PublicCachePurgeResult> {
    const surrogateKeys = this.buildPropertySurrogateKeys(params);
    const dispatchedAt = new Date().toISOString();

    if (!this.cdnPurgeEnabled || !this.cdnPurgeWebhookUrl) {
      this.logger.debug(
        `Origin visibility revoked for ${params.propertyId} (${params.reason}); external CDN purge webhook is not configured locally.`,
      );
      return {
        mode: 'LOCAL_ORIGIN_ONLY',
        surrogateKeys,
        dispatchedAt,
      };
    }

    try {
      const response = await fetch(this.cdnPurgeWebhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          reason: params.reason,
          surrogateKeys,
          dispatchedAt,
        }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        this.logger.warn(
          `CDN purge webhook returned HTTP ${response.status} for property ${params.propertyId}; origin 60s max-age bounds staleness.`,
        );
        return {
          mode: 'WEBHOOK_FAILED',
          surrogateKeys,
          dispatchedAt,
        };
      }
      return {
        mode: 'WEBHOOK_DISPATCHED',
        surrogateKeys,
        dispatchedAt,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `CDN purge webhook failed for property ${params.propertyId}: ${message}; origin 60s max-age bounds staleness.`,
      );
      return {
        mode: 'WEBHOOK_FAILED',
        surrogateKeys,
        dispatchedAt,
      };
    }
  }
}
