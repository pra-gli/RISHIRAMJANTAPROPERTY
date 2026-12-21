import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const STAGE34_PROVISIONAL_LIMITS = {
  MAX_REGULAR_IMAGE_BYTES: 15 * 1024 * 1024, // 15 MiB
  MAX_FLOORPLAN_BYTES: 20 * 1024 * 1024, // 20 MiB
  MAX_PDF_BYTES: 20 * 1024 * 1024, // 20 MiB
  MAX_IMAGE_PIXELS: 40_000_000, // 40 MP
  MAX_IMAGE_WIDTH: 10_000,
  MAX_IMAGE_HEIGHT: 10_000,
  MAX_PDF_PAGES: 50,
  MAX_MEDIA_PER_PROPERTY: 30,
  MAX_ACTIVE_DOCUMENTS_PER_PROPERTY: 25,
} as const;

@Injectable()
export class Stage34RetentionPolicyService {
  readonly autoPurgeCompletedTransactionEvidence: boolean;
  readonly unsubmittedDraftRetentionDays: number;
  readonly completedTransactionEvidenceRetentionDays: number;

  constructor(@Inject(ConfigService) configService: ConfigService) {
    this.autoPurgeCompletedTransactionEvidence =
      configService.get<boolean>(
        'mediaDocs.autoPurgeCompletedTransactionEvidence',
      ) ?? false;
    this.unsubmittedDraftRetentionDays =
      configService.get<number>('mediaDocs.unsubmittedDraftRetentionDays') ??
      180;
    this.completedTransactionEvidenceRetentionDays =
      configService.get<number>(
        'mediaDocs.completedTransactionEvidenceRetentionDays',
      ) ?? 2555;
  }

  /**
   * Completed transaction evidence (SOLD / LEASED) never auto-purges while automatic
   * destruction is disabled or while any legal hold protects a covered version.
   */
  canAutomaticallyPurgeTransactionEvidence(params: {
    readonly isCompletedTransaction: boolean;
    readonly hasEffectiveLegalHold: boolean;
  }): boolean {
    if (params.hasEffectiveLegalHold) {
      return false;
    }
    if (params.isCompletedTransaction) {
      return this.autoPurgeCompletedTransactionEvidence;
    }
    return true;
  }
}
