import 'reflect-metadata';
import { BadRequestException, type ArgumentMetadata } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { createGlobalValidationPipe } from '../../../common/pipes/app-validation.pipe.js';
import {
  ListingPurpose,
  MeasurementSystem,
  PriceUnit,
} from '../../../generated/prisma/enums.js';
import {
  CreatePropertyDraftDto,
  InternalCreatePropertyDraftDto,
  ListAdminPropertiesQueryDto,
  ReplacePropertyAmenitiesDto,
  ReplacePropertyParcelsDto,
  RestorePropertyDto,
  SoftDeletePropertyDto,
  UpdatePropertyDraftDto,
} from './property-crud.dto.js';

describe('Property CRUD DTOs & ValidationPipe security rules', () => {
  const pipe = createGlobalValidationPipe();

  function bodyMeta<T>(metatype: new () => T): ArgumentMetadata {
    return { type: 'body', metatype, data: '' };
  }

  function queryMeta<T>(metatype: new () => T): ArgumentMetadata {
    return { type: 'query', metatype, data: '' };
  }

  const PROPERTY_TYPE_ID = '11111111-1111-4111-8111-111111111111';
  const AMENITY_ID = '22222222-2222-4222-8222-222222222222';
  const OWNER_ID = '33333333-3333-4333-8333-333333333333';
  const BRANCH_ID = '44444444-4444-4444-8444-444444444444';

  const validCreatePayload = {
    propertyTypeId: PROPERTY_TYPE_ID,
    title: 'Residential Plot in Punarbas Ward 6',
    description: 'Clean road-facing residential land.',
    purpose: ListingPurpose.SALE,
    askingPriceNpr: '4500000.00',
    priceUnit: PriceUnit.PER_AANA,
    isNegotiable: true,
    parcels: [
      {
        parcelLabel: 'Plot A',
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 1,
        aana: '2.50',
        paisa: '0',
        daam: '0',
      },
    ],
    amenities: [{ amenityId: AMENITY_ID, valueText: '20ft road' }],
  };

  it('accepts valid CreatePropertyDraftDto with decimal strings and nested parcels/amenities', async () => {
    const dto = (await pipe.transform(
      validCreatePayload,
      bodyMeta(CreatePropertyDraftDto),
    )) as CreatePropertyDraftDto;

    expect(dto).toBeInstanceOf(CreatePropertyDraftDto);
    expect(dto.askingPriceNpr).toBe('4500000.00');
    expect(dto.parcels?.[0]?.aana).toBe('2.50');
    expect(dto.amenities?.[0]?.amenityId).toBe(AMENITY_ID);
  });

  it('rejects numeric JS Number inputs on monetary and measurement decimal fields', async () => {
    await expect(
      pipe.transform(
        { ...validCreatePayload, askingPriceNpr: 4500000 },
        bodyMeta(CreatePropertyDraftDto),
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        {
          ...validCreatePayload,
          parcels: [
            {
              parcelLabel: 'Plot A',
              measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
              ropani: 1,
              aana: 2.5,
              paisa: '0',
              daam: '0',
            },
          ],
        },
        bodyMeta(CreatePropertyDraftDto),
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { expectedVersion: 1, roadWidthFeet: 20 },
        bodyMeta(UpdatePropertyDraftDto),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects spoofed ownership, branch, lifecycle, approval, and version fields on customer DTOs', async () => {
    const forbiddenFields: Array<Record<string, unknown>> = [
      { ownerUserId: OWNER_ID },
      { createdByUserId: OWNER_ID },
      { branchId: BRANCH_ID },
      { publicationStatus: 'PUBLISHED' },
      { transactionStatus: 'AVAILABLE' },
      { version: 99 },
      { propertyCode: 'RRJP-FAKE' },
      { slug: 'fake-slug' },
      { deletedAt: new Date().toISOString() },
      { deletedByUserId: OWNER_ID },
      { deletionReason: 'spoofed' },
      { approvedReviewId: OWNER_ID },
      { approvedAt: new Date().toISOString() },
      { approvedByUserId: OWNER_ID },
      { publishedAt: new Date().toISOString() },
      { publishedByUserId: OWNER_ID },
      { isFeatured: true },
      { featuredRank: 1 },
      { hideExactPinPublicly: false },
    ];

    for (const extra of forbiddenFields) {
      await expect(
        pipe.transform(
          { ...validCreatePayload, ...extra },
          bodyMeta(CreatePropertyDraftDto),
        ),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('requires explicit ownerUserId and branchId on InternalCreatePropertyDraftDto while blocking createdByUserId/status', async () => {
    const internalDto = (await pipe.transform(
      {
        ...validCreatePayload,
        ownerUserId: OWNER_ID,
        branchId: BRANCH_ID,
        internalAssistanceNote: 'Assisted landowner at branch desk',
      },
      bodyMeta(InternalCreatePropertyDraftDto),
    )) as InternalCreatePropertyDraftDto;

    expect(internalDto.ownerUserId).toBe(OWNER_ID);
    expect(internalDto.branchId).toBe(BRANCH_ID);

    await expect(
      pipe.transform(
        {
          ...validCreatePayload,
          ownerUserId: OWNER_ID,
          branchId: BRANCH_ID,
          createdByUserId: OWNER_ID,
        },
        bodyMeta(InternalCreatePropertyDraftDto),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('requires expectedVersion on update, replace, soft-delete, and restore DTOs', async () => {
    await expect(
      pipe.transform(
        { title: 'Missing version' },
        bodyMeta(UpdatePropertyDraftDto),
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform({ parcels: [] }, bodyMeta(ReplacePropertyParcelsDto)),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform({ amenities: [] }, bodyMeta(ReplacePropertyAmenitiesDto)),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { deletionReason: 'No longer selling' },
        bodyMeta(SoftDeletePropertyDto),
      ),
    ).rejects.toThrow(BadRequestException);

    const restore = (await pipe.transform(
      { expectedVersion: 3, restorationReason: 'Reviewed cancellation' },
      bodyMeta(RestorePropertyDto),
    )) as RestorePropertyDto;
    expect(restore.expectedVersion).toBe(3);

    await expect(
      pipe.transform(
        { includeDeleted: 'invalid' },
        queryMeta(ListAdminPropertiesQueryDto),
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
