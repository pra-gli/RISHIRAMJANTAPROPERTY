import 'reflect-metadata';
import { BadRequestException, type ArgumentMetadata } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { createGlobalValidationPipe } from '../../../common/pipes/app-validation.pipe.js';
import {
  ApproveExactLocationDisclosureDto,
  GrantExactLocationConsentDto,
  InternalUpsertPropertyLocationDto,
  OwnerUpsertPropertyLocationDto,
} from './property-location.dto.js';

describe('PropertyLocation DTOs & ValidationPipe security rules', () => {
  const pipe = createGlobalValidationPipe();

  function metadataFor<T>(metatype: new () => T): ArgumentMetadata {
    return {
      type: 'body',
      metatype,
      data: '',
    };
  }

  const validOwnerPayload = {
    expectedVersion: 1,
    provinceCode: '7',
    districtCode: '709',
    localLevelCode: '70907',
    wardNumber: 6,
    toleLocality: 'Tribhuvan Basti',
    landmark: 'Near Municipality Office',
    privateStreetNote: 'Second gate left',
    exactLatitude: '28.5812345',
    exactLongitude: '80.4123456',
  };

  it('accepts a valid OwnerUpsertPropertyLocationDto payload with decimal-string coordinates', async () => {
    const transformed = (await pipe.transform(
      validOwnerPayload,
      metadataFor(OwnerUpsertPropertyLocationDto),
    )) as OwnerUpsertPropertyLocationDto;

    expect(transformed).toBeInstanceOf(OwnerUpsertPropertyLocationDto);
    expect(transformed.expectedVersion).toBe(1);
    expect(transformed.wardNumber).toBe(6);
    expect(transformed.exactLatitude).toBe('28.5812345');
    expect(transformed.exactLongitude).toBe('80.4123456');
  });

  it('rejects numeric JS Number coordinates even under enableImplicitConversion', async () => {
    await expect(
      pipe.transform(
        {
          ...validOwnerPayload,
          exactLatitude: 28.5812345,
        },
        metadataFor(OwnerUpsertPropertyLocationDto),
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        {
          expectedVersion: 2,
          expectedExactLatitude: '28.5812345',
          expectedExactLongitude: 80.4123456,
        },
        metadataFor(GrantExactLocationConsentDto),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects client-supplied administrative names, SRID, consent/approval fields, and publicPrecision on OwnerUpsertPropertyLocationDto', async () => {
    const forbiddenFields: Array<Record<string, unknown>> = [
      { province: 'Sudurpashchim Province' },
      { district: 'Kanchanpur' },
      { municipality: 'Punarbas Municipality' },
      { srid: 4326 },
      { publicPrecision: 'EXACT_OPTED_IN' },
      { hideExactPinPublicly: false },
      { exactLocationDisclosureConsentAt: new Date().toISOString() },
      {
        exactLocationDisclosureConsentByUserId:
          '11111111-1111-4111-8111-111111111111',
      },
      { exactLocationDisclosureApprovedAt: new Date().toISOString() },
      {
        exactLocationDisclosureApprovedByUserId:
          '11111111-1111-4111-8111-111111111111',
      },
      { internalAssistanceNote: 'owner cannot send internal note' },
    ];

    for (const extra of forbiddenFields) {
      await expect(
        pipe.transform(
          { ...validOwnerPayload, ...extra },
          metadataFor(OwnerUpsertPropertyLocationDto),
        ),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('allows internalAssistanceNote on InternalUpsertPropertyLocationDto while still blocking approval/precision spoofing', async () => {
    const validInternal = (await pipe.transform(
      {
        ...validOwnerPayload,
        internalAssistanceNote: 'Assisted landowner at Punarbas HQ.',
      },
      metadataFor(InternalUpsertPropertyLocationDto),
    )) as InternalUpsertPropertyLocationDto;

    expect(validInternal.internalAssistanceNote).toBe(
      'Assisted landowner at Punarbas HQ.',
    );

    await expect(
      pipe.transform(
        {
          ...validOwnerPayload,
          publicPrecision: 'EXACT_OPTED_IN',
        },
        metadataFor(InternalUpsertPropertyLocationDto),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('validates GrantExactLocationConsentDto and ApproveExactLocationDisclosureDto', async () => {
    const consent = (await pipe.transform(
      {
        expectedVersion: 2,
        expectedExactLatitude: '28.5812345',
        expectedExactLongitude: '80.4123456',
      },
      metadataFor(GrantExactLocationConsentDto),
    )) as GrantExactLocationConsentDto;

    expect(consent.expectedExactLatitude).toBe('28.5812345');

    const approve = (await pipe.transform(
      {
        expectedVersion: 3,
        expectedExactLatitude: '28.5812345',
        expectedExactLongitude: '80.4123456',
        approvalNote: 'Verified site visit pin with owner.',
      },
      metadataFor(ApproveExactLocationDisclosureDto),
    )) as ApproveExactLocationDisclosureDto;

    expect(approve.approvalNote).toBe('Verified site visit pin with owner.');
  });
});
