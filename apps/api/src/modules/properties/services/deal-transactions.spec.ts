import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../../../database/prisma/prisma.service.js';
import {
  CommissionRuleType,
  DealCaseStatus,
} from '../../../generated/prisma/enums.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthorizationService } from '../../authorization/authorization.service.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PublicVisibilityPolicy } from '../policies/public-visibility.policy.js';
import {
  DealTransactionsService,
  VALID_DEAL_TRANSITIONS,
} from './deal-transactions.service.js';
import { LandMeasurementService } from './land-measurement.service.js';

describe('Stage 3.7 DealTransactionsService (Unit)', () => {
  const service = new DealTransactionsService(
    {} as PrismaService,
    {} as AuthorizationService,
    {} as AuditService,
    new PropertyAccessPolicy(),
    new PublicVisibilityPolicy(),
    new LandMeasurementService(),
  );

  it('computes exact FIXED_NPR and PERCENTAGE commission amounts using PropertyDecimal', () => {
    const fixed = service.calculateCommissionAmountNpr({
      ruleType: CommissionRuleType.FIXED_NPR,
      agreedTransactionAmountNpr: '15000000.00',
      fixedAmountNpr: '250000.00',
    });
    expect(fixed.calculatedAmountNpr).toBe('250000.00');
    expect(fixed.ratePercent).toBeNull();

    const pct = service.calculateCommissionAmountNpr({
      ruleType: CommissionRuleType.PERCENTAGE,
      agreedTransactionAmountNpr: '12345678.90',
      ratePercent: '2.50',
    });
    expect(pct.calculatedAmountNpr).toBe('308641.97');
    expect(pct.fixedAmountNpr).toBeNull();

    expect(() =>
      service.calculateCommissionAmountNpr({
        ruleType: CommissionRuleType.PERCENTAGE,
        agreedTransactionAmountNpr: '1000000.00',
        ratePercent: '101.00',
      }),
    ).toThrow(BadRequestException);
  });

  it('defines terminal CLOSED and CANCELLED states in VALID_DEAL_TRANSITIONS', () => {
    expect(VALID_DEAL_TRANSITIONS[DealCaseStatus.CLOSED]).toEqual([]);
    expect(VALID_DEAL_TRANSITIONS[DealCaseStatus.CANCELLED]).toEqual([]);
    expect(VALID_DEAL_TRANSITIONS[DealCaseStatus.INITIATED]).toContain(
      DealCaseStatus.OFFER_PENDING,
    );
    expect(VALID_DEAL_TRANSITIONS[DealCaseStatus.DISPUTED]).toContain(
      DealCaseStatus.DUE_DILIGENCE,
    );
  });

  it('rejects missing commission parameters for FIXED_NPR and PERCENTAGE rules', () => {
    expect(() =>
      service.calculateCommissionAmountNpr({
        ruleType: CommissionRuleType.FIXED_NPR,
        agreedTransactionAmountNpr: '1000000.00',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateCommissionAmountNpr({
        ruleType: CommissionRuleType.PERCENTAGE,
        agreedTransactionAmountNpr: '1000000.00',
      }),
    ).toThrow(BadRequestException);
  });
});
