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
} from '../../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../authorization/decorators/require-permissions.decorator.js';
import {
  InternalCreatePropertyDraftDto,
  InternalUpdatePropertyDraftDto,
  ListAdminPropertiesQueryDto,
  ReplacePropertyAmenitiesDto,
  ReplacePropertyParcelsDto,
  RestorePropertyDto,
  SoftDeletePropertyDto,
} from '../dto/property-crud.dto.js';
import {
  ApproveExactLocationDisclosureDto,
  InternalUpsertPropertyLocationDto,
  RevokeExactLocationDisclosureDto,
} from '../dto/property-location.dto.js';
import {
  ApprovePropertyReviewDto,
  AssignPropertyReviewDto,
  AssistedSubmitPropertyDto,
  ClosePropertyDealDto,
  ListReviewQueueQueryDto,
  PropertyHistoryQueryDto,
  PropertyReviewsQueryDto,
  PublishPropertyDto,
  ReasonPropertyActionDto,
  ReviewDecisionWithOwnerMessageDto,
  StartPropertyReviewDto,
  UpdateFeaturedStatusDto,
  UpdateReviewNotesDto,
  UpdateSoldShowcasePreferenceDto,
  UpdateTransactionStatusDto,
  VersionedPropertyActionDto,
} from '../dto/property-review-history.dto.js';
import {
  AbortUploadSessionDto,
  ApplyLegalHoldDto,
  ArchiveOrDeleteAssetDto,
  CancelLegalHoldReleaseDto,
  ClearCircuitBreakerDto,
  CompleteUploadSessionDto,
  CreateUploadSessionDto,
  ModerateMediaDto,
  ReleaseLegalHoldDto,
  UpdateMediaMetadataDto,
  VerifyDocumentDto,
} from '../dto/media-document.dto.js';
import { LegalHoldService } from '../services/legal-hold.service.js';
import { ObjectDeletionService } from '../services/object-deletion.service.js';
import { PropertiesService } from '../services/properties.service.js';
import { PropertyLifecycleService } from '../services/property-lifecycle.service.js';
import { PropertyLocationService } from '../services/property-location.service.js';
import { PropertyReviewReadService } from '../services/property-review-read.service.js';
import { PropertyReviewService } from '../services/property-review.service.js';
import { PropertyUploadMediaService } from '../services/property-upload-media.service.js';

@Controller('admin/properties')
export class AdminPropertiesController {
  constructor(
    @Inject(PropertiesService)
    private readonly propertiesService: PropertiesService,
    @Inject(PropertyLocationService)
    private readonly propertyLocationService: PropertyLocationService,
    @Inject(PropertyReviewReadService)
    private readonly reviewReadService: PropertyReviewReadService,
    @Inject(PropertyLifecycleService)
    private readonly lifecycleService: PropertyLifecycleService,
    @Inject(PropertyReviewService)
    private readonly reviewService: PropertyReviewService,
    @Inject(PropertyUploadMediaService)
    private readonly uploadMediaService: PropertyUploadMediaService,
    @Inject(LegalHoldService)
    private readonly legalHoldService: LegalHoldService,
    @Inject(ObjectDeletionService)
    private readonly objectDeletionService: ObjectDeletionService,
  ) {}

  private extractMeta(req: Request) {
    return {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    };
  }

  @Post()
  @RequirePermissions('property:create:on_behalf')
  @HttpCode(HttpStatus.CREATED)
  async createAssistedDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: InternalCreatePropertyDraftDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.createAssistedDraft(
      user.userId,
      dto,
      this.extractMeta(req),
    );
  }

  @Get()
  @RequirePermissions('property:read:internal')
  async listInternalProperties(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListAdminPropertiesQueryDto,
  ) {
    return {
      items: await this.propertiesService.listInternalProperties(
        user.userId,
        query,
      ),
    };
  }

  // Static queue route MUST precede @Get(':id') so "reviews" is never parsed as UUID.
  @Get('reviews/queue')
  @RequirePermissions('property:read:internal')
  async listReviewQueue(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListReviewQueueQueryDto,
  ) {
    return this.reviewReadService.listInternalReviewQueue(user.userId, query);
  }

  // Static deletion/reconciliation admin routes MUST precede @Get(':id').
  @Get('deletion/circuit-breaker')
  @RequirePermissions('property:legal_hold:manage')
  async getDeletionCircuitBreaker(@CurrentUser() user: AuthenticatedUser) {
    return this.objectDeletionService.getCircuitBreakerStatus(user.userId);
  }

  @Post('deletion/circuit-breaker/clear')
  @RequirePermissions('property:legal_hold:manage')
  @HttpCode(HttpStatus.OK)
  async clearDeletionCircuitBreaker(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ClearCircuitBreakerDto,
    @Req() req: Request,
  ) {
    return this.objectDeletionService.clearCircuitBreaker({
      actorUserId: user.userId,
      dto,
      requestMeta: this.extractMeta(req),
    });
  }

  @Post('deletion/reconcile')
  @RequirePermissions('property:legal_hold:manage')
  @HttpCode(HttpStatus.OK)
  async triggerReconciliation(@CurrentUser() user: AuthenticatedUser) {
    return this.objectDeletionService.runExclusiveReconciliation(user.userId);
  }

  @Get(':id')
  @RequirePermissions('property:read:internal')
  async getInternalProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.propertiesService.getInternalProperty(user.userId, propertyId);
  }

  @Patch(':id')
  @RequirePermissions('property:create:on_behalf')
  async updateInternalDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: InternalUpdatePropertyDraftDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.updateInternalPropertyDraft(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Put(':id/parcels')
  @RequirePermissions('property:create:on_behalf')
  async replaceInternalParcels(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReplacePropertyParcelsDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.replaceInternalParcels(
      user.userId,
      propertyId,
      dto.expectedVersion,
      dto.parcels,
      this.extractMeta(req),
    );
  }

  @Put(':id/amenities')
  @RequirePermissions('property:create:on_behalf')
  async replaceInternalAmenities(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReplacePropertyAmenitiesDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.replaceInternalAmenities(
      user.userId,
      propertyId,
      dto.expectedVersion,
      dto.amenities,
      this.extractMeta(req),
    );
  }

  @Delete(':id')
  @RequirePermissions('property:delete')
  async softDeleteInternalProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: SoftDeletePropertyDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.softDeleteInternalProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/restore')
  @RequirePermissions('property:restore')
  @HttpCode(HttpStatus.OK)
  async restoreProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: RestorePropertyDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.restoreProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Put(':id/location')
  @RequirePermissions('property:create:on_behalf')
  async upsertInternalLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: InternalUpsertPropertyLocationDto,
    @Req() req: Request,
  ) {
    return this.propertyLocationService.upsertInternalAssistedLocation(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Get(':id/location')
  @RequirePermissions('property:read:internal')
  async getInternalLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
  ) {
    return {
      location: await this.propertyLocationService.getInternalLocation(
        user.userId,
        propertyId,
      ),
    };
  }

  @Post(':id/location/approve')
  @RequirePermissions('property:location:disclose_exact')
  @HttpCode(HttpStatus.OK)
  async approveInternalLocationDisclosure(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ApproveExactLocationDisclosureDto,
    @Req() req: Request,
  ) {
    return this.propertyLocationService.approveExactLocationDisclosure(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/location/revoke')
  @RequirePermissions('property:location:disclose_exact')
  @HttpCode(HttpStatus.OK)
  async revokeInternalLocationDisclosure(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: RevokeExactLocationDisclosureDto,
    @Req() req: Request,
  ) {
    return this.propertyLocationService.revokeExactLocationDisclosureAsAdmin(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Get(':id/reviews')
  @RequirePermissions('property:read:internal')
  async listInternalPropertyReviews(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Query() query: PropertyReviewsQueryDto,
  ) {
    return this.reviewReadService.listInternalPropertyReviews(
      user.userId,
      propertyId,
      query,
    );
  }

  @Get(':id/history')
  @RequirePermissions('property:read:internal')
  async listInternalPropertyHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Query() query: PropertyHistoryQueryDto,
  ) {
    return this.reviewReadService.listInternalPropertyHistory(
      user.userId,
      propertyId,
      query,
    );
  }

  @Post(':id/submit')
  @RequirePermissions('property:submit:on_behalf')
  @HttpCode(HttpStatus.OK)
  async submitAssistedProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: AssistedSubmitPropertyDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.submitAssistedProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/reopen')
  @RequirePermissions('property:create:on_behalf')
  @HttpCode(HttpStatus.OK)
  async reopenInternalProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: VersionedPropertyActionDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.reopenInternalProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/reviews/start')
  @RequirePermissions('property:review:start')
  @HttpCode(HttpStatus.OK)
  async startPropertyReview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: StartPropertyReviewDto,
    @Req() req: Request,
  ) {
    return this.reviewService.startReview(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Patch(':id/reviews/assign')
  @RequirePermissions('property:review:assign')
  async assignPropertyReviewer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: AssignPropertyReviewDto,
    @Req() req: Request,
  ) {
    return this.reviewService.assignReviewer(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Patch(':id/reviews/notes')
  @RequirePermissions('property:review:notes')
  async updateInternalReviewNotes(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpdateReviewNotesDto,
    @Req() req: Request,
  ) {
    return this.reviewService.updateInternalNotes(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/reviews/request-changes')
  @RequirePermissions('property:review:request_changes')
  @HttpCode(HttpStatus.OK)
  async requestPropertyChanges(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReviewDecisionWithOwnerMessageDto,
    @Req() req: Request,
  ) {
    return this.reviewService.requestChanges(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/reviews/approve')
  @RequirePermissions('property:approve')
  @HttpCode(HttpStatus.OK)
  async approvePropertyReview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ApprovePropertyReviewDto,
    @Req() req: Request,
  ) {
    return this.reviewService.approveProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/reviews/reject')
  @RequirePermissions('property:reject')
  @HttpCode(HttpStatus.OK)
  async rejectPropertyReview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReviewDecisionWithOwnerMessageDto,
    @Req() req: Request,
  ) {
    return this.reviewService.rejectProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/publish')
  @RequirePermissions('property:publish')
  @HttpCode(HttpStatus.OK)
  async publishProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: PublishPropertyDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.publishProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/pause')
  @RequirePermissions('property:withdraw:any')
  @HttpCode(HttpStatus.OK)
  async pauseInternalProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReasonPropertyActionDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.pauseInternalProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/unpause')
  @RequirePermissions('property:publish')
  @HttpCode(HttpStatus.OK)
  async unpauseProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: VersionedPropertyActionDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.unpauseProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/withdraw')
  @RequirePermissions('property:withdraw:any')
  @HttpCode(HttpStatus.OK)
  async withdrawInternalProperty(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ReasonPropertyActionDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.withdrawInternalProperty(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Patch(':id/featured')
  @RequirePermissions('property:feature')
  async updateFeaturedStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpdateFeaturedStatusDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.updateFeaturedStatus(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Patch(':id/transaction-status')
  @RequirePermissions('property:transaction:manage')
  async updateTransactionStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpdateTransactionStatusDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.updateTransactionStatus(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/close-deal')
  @RequirePermissions('property:transaction:close')
  @HttpCode(HttpStatus.OK)
  async closePropertyDeal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ClosePropertyDealDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.closePropertyDeal(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Patch(':id/sold-showcase-preference')
  @RequirePermissions('property:withdraw:any')
  async updateInternalSoldShowcasePreference(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpdateSoldShowcasePreferenceDto,
    @Req() req: Request,
  ) {
    return this.lifecycleService.updateInternalSoldShowcasePreference(
      user.userId,
      propertyId,
      dto,
      this.extractMeta(req),
    );
  }

  @Post(':id/uploads')
  @RequirePermissions('property:create:on_behalf')
  @HttpCode(HttpStatus.CREATED)
  async createInternalUploadSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: CreateUploadSessionDto,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.createUploadSession({
      actorUserId: user.userId,
      propertyId,
      dto,
      mode: 'INTERNAL',
      requestMeta: this.extractMeta(req),
    });
  }

  @Post(':id/uploads/:sessionId/complete')
  @RequirePermissions('property:create:on_behalf')
  async completeInternalUploadSession(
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
      mode: 'INTERNAL',
      requestMeta: this.extractMeta(req),
    });
    res.status(
      result.status === 'COMPLETED' ? HttpStatus.OK : HttpStatus.ACCEPTED,
    );
    return result;
  }

  @Post(':id/uploads/:sessionId/abort')
  @RequirePermissions('property:create:on_behalf')
  @HttpCode(HttpStatus.OK)
  async abortInternalUploadSession(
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
      mode: 'INTERNAL',
      requestMeta: this.extractMeta(req),
    });
  }

  @Get(':id/uploads/:sessionId')
  @RequirePermissions('property:read:internal')
  async getInternalUploadSessionStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ) {
    return this.uploadMediaService.getUploadSessionStatus({
      actorUserId: user.userId,
      propertyId,
      uploadSessionId: sessionId,
      mode: 'INTERNAL',
    });
  }

  @Get(':id/media')
  @RequirePermissions('property:read:internal')
  async listInternalMedia(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.uploadMediaService.listPropertyMedia({
      actorUserId: user.userId,
      propertyId,
      mode: 'INTERNAL',
    });
  }

  @Patch(':id/media/:mediaId')
  @RequirePermissions('property:create:on_behalf')
  async updateInternalMediaMetadata(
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
      mode: 'INTERNAL',
      requestMeta: this.extractMeta(req),
    });
  }

  @Post(':id/media/:mediaId/moderate')
  @RequirePermissions('property:media:moderate')
  @HttpCode(HttpStatus.OK)
  async moderateMedia(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('mediaId', new ParseUUIDPipe()) mediaId: string,
    @Body() dto: ModerateMediaDto,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.moderateMedia({
      actorUserId: user.userId,
      propertyId,
      mediaId,
      dto,
      requestMeta: this.extractMeta(req),
    });
  }

  @Delete(':id/media/:mediaId')
  @RequirePermissions('property:create:on_behalf')
  async deleteInternalMedia(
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
      mode: 'INTERNAL',
      requestMeta: this.extractMeta(req),
    });
  }

  @Get(':id/media/:mediaId/access')
  @RequirePermissions('property:read:internal')
  async getInternalMediaAccessUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('mediaId', new ParseUUIDPipe()) mediaId: string,
  ) {
    return this.uploadMediaService.getOwnerOrInternalMediaAccessUrl({
      actorUserId: user.userId,
      propertyId,
      mediaId,
      mode: 'INTERNAL',
    });
  }

  @Get(':id/documents')
  @RequirePermissions('property:document:read')
  async listInternalDocuments(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.uploadMediaService.listPropertyDocuments({
      actorUserId: user.userId,
      propertyId,
      mode: 'INTERNAL',
    });
  }

  @Post(':id/documents/:documentId/verify')
  @RequirePermissions('property:document:verify')
  @HttpCode(HttpStatus.OK)
  async verifyDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Body() dto: VerifyDocumentDto,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.verifyDocument({
      actorUserId: user.userId,
      propertyId,
      documentId,
      dto,
      requestMeta: this.extractMeta(req),
    });
  }

  @Delete(':id/documents/:documentId')
  @RequirePermissions('property:create:on_behalf')
  async archiveInternalDocument(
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
      mode: 'INTERNAL',
      requestMeta: this.extractMeta(req),
    });
  }

  @Get(':id/documents/:documentId/download')
  @RequirePermissions('property:document:download')
  async downloadSanitizedDocument(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.getSanitizedDocumentDownloadUrl({
      actorUserId: user.userId,
      propertyId,
      documentId,
      mode: 'INTERNAL',
      requestMeta: this.extractMeta(req),
    });
  }

  @Get(':id/documents/:documentId/raw-evidence')
  @RequirePermissions('property:document:read_raw_evidence')
  async downloadRawEvidence(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
    @Req() req: Request,
  ) {
    return this.uploadMediaService.getRawEvidenceDownloadUrl({
      actorUserId: user.userId,
      propertyId,
      documentId,
      requestMeta: this.extractMeta(req),
    });
  }

  @Get(':id/legal-holds')
  @RequirePermissions('property:legal_hold:manage')
  async listPropertyLegalHolds(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.legalHoldService.listPropertyLegalHolds({
      actorUserId: user.userId,
      propertyId,
    });
  }

  @Post(':id/legal-holds')
  @RequirePermissions('property:legal_hold:manage')
  @HttpCode(HttpStatus.CREATED)
  async applyLegalHold(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: ApplyLegalHoldDto,
    @Req() req: Request,
  ) {
    return this.legalHoldService.applyLegalHold({
      actorUserId: user.userId,
      propertyId,
      dto,
      requestMeta: this.extractMeta(req),
    });
  }

  @Post(':id/legal-holds/:holdId/release')
  @RequirePermissions('property:legal_hold:manage')
  @HttpCode(HttpStatus.OK)
  async releaseLegalHold(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('holdId', new ParseUUIDPipe()) holdId: string,
    @Body() dto: ReleaseLegalHoldDto,
    @Req() req: Request,
  ) {
    return this.legalHoldService.requestLegalHoldRelease({
      actorUserId: user.userId,
      propertyId,
      holdId,
      dto,
      requestMeta: this.extractMeta(req),
    });
  }

  @Post(':id/legal-holds/:holdId/cancel-release')
  @RequirePermissions('property:legal_hold:manage')
  @HttpCode(HttpStatus.OK)
  async cancelLegalHoldRelease(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('holdId', new ParseUUIDPipe()) holdId: string,
    @Body() dto: CancelLegalHoldReleaseDto,
    @Req() req: Request,
  ) {
    return this.legalHoldService.cancelLegalHoldRelease({
      actorUserId: user.userId,
      propertyId,
      holdId,
      dto,
      requestMeta: this.extractMeta(req),
    });
  }

  @Post(':id/legal-holds/:holdId/retry')
  @RequirePermissions('property:legal_hold:manage')
  @HttpCode(HttpStatus.OK)
  async retryLegalHoldSync(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('holdId', new ParseUUIDPipe()) holdId: string,
  ) {
    return this.legalHoldService.retryLegalHoldSync({
      actorUserId: user.userId,
      propertyId,
      holdId,
    });
  }
}
