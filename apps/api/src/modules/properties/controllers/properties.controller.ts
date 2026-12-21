import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  type AuthenticatedUser,
  CurrentUser,
  type RequestWithUser,
} from '../../../common/decorators/current-user.decorator.js';
import { Public } from '../../../common/decorators/public.decorator.js';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import {
  CreatePropertyDraftDto,
  ReplacePropertyAmenitiesDto,
  ReplacePropertyParcelsDto,
  SoftDeletePropertyDto,
  UpdatePropertyDraftDto,
} from '../dto/property-crud.dto.js';
import {
  GrantExactLocationConsentDto,
  OwnerUpsertPropertyLocationDto,
  RevokeExactLocationDisclosureDto,
} from '../dto/property-location.dto.js';
import {
  PropertyHistoryQueryDto,
  PropertyReviewsQueryDto,
  ReasonPropertyActionDto,
  SubmitPropertyDto,
  UpdateSoldShowcasePreferenceDto,
  VersionedPropertyActionDto,
} from '../dto/property-review-history.dto.js';
import {
  AbortUploadSessionDto,
  ArchiveOrDeleteAssetDto,
  CompleteUploadSessionDto,
  CreateUploadSessionDto,
  UpdateMediaMetadataDto,
} from '../dto/media-document.dto.js';
import { PropertiesService } from '../services/properties.service.js';
import { PropertyLifecycleService } from '../services/property-lifecycle.service.js';
import { PropertyLocationService } from '../services/property-location.service.js';
import { PropertyReviewReadService } from '../services/property-review-read.service.js';
import { PropertyUploadMediaService } from '../services/property-upload-media.service.js';
import {
  PRIVATE_NO_STORE_HEADER,
  PUBLIC_CACHE_CONTROL_HEADER,
} from '../services/public-cache-invalidation.service.js';
import { PublicMarketplaceService } from '../services/public-marketplace.service.js';
import { UUID_REGEX } from '../policies/property-readiness.helper.js';

@Controller('properties')
export class PropertiesController {
  constructor(
    @Inject(PropertiesService)
    private readonly propertiesService: PropertiesService,
    @Inject(PropertyLocationService)
    private readonly propertyLocationService: PropertyLocationService,
    @Inject(PropertyReviewReadService)
    private readonly reviewReadService: PropertyReviewReadService,
    @Inject(PropertyLifecycleService)
    private readonly lifecycleService: PropertyLifecycleService,
    @Inject(PropertyUploadMediaService)
    private readonly uploadMediaService: PropertyUploadMediaService,
    @Inject(PublicMarketplaceService)
    private readonly publicMarketplaceService: PublicMarketplaceService,
    @Inject(JwtAuthGuard)
    private readonly jwtAuthGuard: JwtAuthGuard,
  ) {}

  private extractMeta(req: Request) {
    return {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createCustomerDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePropertyDraftDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.createCustomerDraft(
      user.userId,
      dto,
      this.extractMeta(req),
    );
  }

  @Get('my')
  async listOwnProperties(@CurrentUser() user: AuthenticatedUser) {
    return {
      items: await this.propertiesService.listOwnerProperties(user.userId),
    };
  }

  @Public()
  @Get(':idOrSlug')
  async getPropertyByIdOrPublicSlug(
    @Param('idOrSlug') idOrSlug: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (UUID_REGEX.test(idOrSlug)) {
      const requestWithUser = req as RequestWithUser;
      await this.jwtAuthGuard.authenticateRequest(requestWithUser);
      res.setHeader('Cache-Control', PRIVATE_NO_STORE_HEADER);
      return this.propertiesService.getOwnerProperty(
        requestWithUser.user!.userId,
        idOrSlug,
      );
    }

    const result =
      await this.publicMarketplaceService.getPublicPropertyDetail(idOrSlug);
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL_HEADER);
    res.setHeader('Vary', 'Origin, Accept-Language');
    return result;
  }

  @Patch(':id')
  async updateOwnProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpdatePropertyDraftDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.updateOwnerPropertyDraft(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Put(':id/parcels')
  async replaceOwnParcels(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReplacePropertyParcelsDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.replaceOwnerParcels(
      user.userId,
      propertyId,
      dto.expectedVersion,
      dto.parcels,
      this.extractMeta(req),
    );
  }

  @Put(':id/amenities')
  async replaceOwnAmenities(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReplacePropertyAmenitiesDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.replaceOwnerAmenities(
      user.userId,
      propertyId,
      dto.expectedVersion,
      dto.amenities,
      this.extractMeta(req),
    );
  }

  @Delete(':id')
  async softDeleteOwnProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: SoftDeletePropertyDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.softDeleteOwnerProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Put(':id/location')
  async upsertOwnLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: OwnerUpsertPropertyLocationDto,
    @Req() req: Request,
  ) {
    return this.propertyLocationService.upsertOwnerLocation(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
      { notFoundOnNonOwner: true },
    );
  }

  @Get(':id/location')
  async getOwnLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
  ) {
    return {
      location: await this.propertyLocationService.getOwnerLocation(
        user.userId,
        propertyId,
        { notFoundOnNonOwner: true },
      ),
    };
  }

  @Post(':id/location/consent')
  @HttpCode(HttpStatus.OK)
  async grantLocationConsent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: GrantExactLocationConsentDto,
    @Req() req: Request,
  ) {
    return this.propertyLocationService.grantExactLocationDisclosureConsent(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
      { notFoundOnNonOwner: true },
    );
  }

  @Post(':id/location/revoke')
  @HttpCode(HttpStatus.OK)
  async revokeOwnLocationConsent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: RevokeExactLocationDisclosureDto,
    @Req() req: Request,
  ) {
    return this.propertyLocationService.revokeExactLocationDisclosure(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
      { notFoundOnNonOwner: true },
    );
  }

  @Get(':id/reviews')
  async listOwnReviews(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Query() query: PropertyReviewsQueryDto,
  ) {
    return this.reviewReadService.listOwnerPropertyReviews(
      user.userId,
      propertyId,
      query,
    );
  }

  @Get(':id/history')
  async listOwnHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Query() query: PropertyHistoryQueryDto,
  ) {
    return this.reviewReadService.listOwnerPropertyHistory(
      user.userId,
      propertyId,
      query,
    );
  }

  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  async submitOwnProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: SubmitPropertyDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.submitCustomerProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/reopen')
  @HttpCode(HttpStatus.OK)
  async reopenOwnProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: VersionedPropertyActionDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.reopenOwnerProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/pause')
  @HttpCode(HttpStatus.OK)
  async pauseOwnProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: VersionedPropertyActionDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.pauseOwnerProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/withdraw')
  @HttpCode(HttpStatus.OK)
  async withdrawOwnProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReasonPropertyActionDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.withdrawOwnerProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Patch(':id/sold-showcase-preference')
  async updateOwnSoldShowcasePreference(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpdateSoldShowcasePreferenceDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.updateOwnerSoldShowcasePreference(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/uploads')
  @HttpCode(HttpStatus.CREATED)
  async createUploadSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: CreateUploadSessionDto,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.createUploadSession({
      actorUserId: user.userId,
      propertyId,
      dto,
      mode: 'OWNER',
      requestMeta: this.extractMeta(req),
    });
  }

  @Post(':id/uploads/:sessionId/complete')
  async completeUploadSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Body() dto: CompleteUploadSessionDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.uploadMediaService.completeUploadSession({
      actorUserId: user.userId,
      propertyId,
      uploadSessionId: sessionId,
      dto,
      mode: 'OWNER',
      requestMeta: this.extractMeta(req),
    });
    res.status(
      result.status === 'COMPLETED' ? HttpStatus.OK : HttpStatus.ACCEPTED,
    );
    return result;
  }

  @Post(':id/uploads/:sessionId/abort')
  @HttpCode(HttpStatus.OK)
  async abortUploadSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Body() dto: AbortUploadSessionDto,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.abortUploadSession({
      actorUserId: user.userId,
      propertyId,
      uploadSessionId: sessionId,
      dto,
      mode: 'OWNER',
      requestMeta: this.extractMeta(req),
    });
  }

  @Get(':id/uploads/:sessionId')
  async getUploadSessionStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ) {
    return this.uploadMediaService.getUploadSessionStatus({
      actorUserId: user.userId,
      propertyId,
      uploadSessionId: sessionId,
      mode: 'OWNER',
    });
  }

  @Get(':id/media')
  async listOwnMedia(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.uploadMediaService.listPropertyMedia({
      actorUserId: user.userId,
      propertyId,
      mode: 'OWNER',
    });
  }

  @Patch(':id/media/:mediaId')
  async updateOwnMediaMetadata(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('mediaId', new ParseUUIDPipe()) mediaId: string,
    @Body() dto: UpdateMediaMetadataDto,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.updateMediaMetadata({
      actorUserId: user.userId,
      propertyId,
      mediaId,
      dto,
      mode: 'OWNER',
      requestMeta: this.extractMeta(req),
    });
  }

  @Delete(':id/media/:mediaId')
  async deleteOwnMedia(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('mediaId', new ParseUUIDPipe()) mediaId: string,
    @Body() dto: ArchiveOrDeleteAssetDto,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.softDeleteMedia({
      actorUserId: user.userId,
      propertyId,
      mediaId,
      dto,
      mode: 'OWNER',
      requestMeta: this.extractMeta(req),
    });
  }

  @Get(':id/media/:mediaId/access')
  async getOwnMediaAccessUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('mediaId', new ParseUUIDPipe()) mediaId: string,
  ) {
    return this.uploadMediaService.getOwnerOrInternalMediaAccessUrl({
      actorUserId: user.userId,
      propertyId,
      mediaId,
      mode: 'OWNER',
    });
  }

  @Get(':id/documents')
  async listOwnDocuments(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.uploadMediaService.listPropertyDocuments({
      actorUserId: user.userId,
      propertyId,
      mode: 'OWNER',
    });
  }

  @Delete(':id/documents/:documentId')
  async archiveOwnDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Body() dto: ArchiveOrDeleteAssetDto,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.archiveDocument({
      actorUserId: user.userId,
      propertyId,
      documentId,
      dto,
      mode: 'OWNER',
      requestMeta: this.extractMeta(req),
    });
  }

  @Get(':id/documents/:documentId/download')
  async getOwnDocumentDownloadUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.getSanitizedDocumentDownloadUrl({
      actorUserId: user.userId,
      propertyId,
      documentId,
      mode: 'OWNER',
      requestMeta: this.extractMeta(req),
    });
  }
}
