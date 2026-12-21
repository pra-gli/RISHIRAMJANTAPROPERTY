import { Module } from '@nestjs/common';
import { GisModule } from '../../gis/gis.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AdminPropertiesController } from './controllers/admin-properties.controller.js';
import {
  AdminDealsController,
  AdminSiteVisitsController,
  DealsController,
  SiteVisitsController,
} from './controllers/deal-transactions.controller.js';
import {
  AdminBrokerAssignmentsController,
  AdminInquiriesController,
  InquiriesController,
} from './controllers/inquiries.controller.js';
import { PropertiesController } from './controllers/properties.controller.js';
import {
  PublicCatalogController,
  PublicMarketplaceController,
} from './controllers/public-marketplace.controller.js';
import { PublicPropertiesMediaController } from './controllers/public-properties-media.controller.js';
import { PropertyAccessPolicy } from './policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from './policies/property-lifecycle.policy.js';
import { PublicVisibilityPolicy } from './policies/public-visibility.policy.js';
import { DocumentProcessorService } from './processing/document-processor.service.js';
import { MediaProcessorService } from './processing/media-processor.service.js';
import { Stage34RetentionPolicyService } from './processing/retention-policy.js';
import { ListingExpirySchedulerService } from './schedulers/listing-expiry.scheduler.js';
import { MediaDocLifecycleSchedulerService } from './schedulers/media-doc-lifecycle.scheduler.js';
import { LandMeasurementService } from './services/land-measurement.service.js';
import { BrokerAssignmentsService } from './services/broker-assignments.service.js';
import { DealTransactionsService } from './services/deal-transactions.service.js';
import { InquiriesService } from './services/inquiries.service.js';
import { LegalHoldService } from './services/legal-hold.service.js';
import { NepalAdminCatalogService } from './services/nepal-admin-catalog.service.js';
import { NotificationOutboxService } from './services/notification-outbox.service.js';
import { ObjectDeletionService } from './services/object-deletion.service.js';
import { PropertiesService } from './services/properties.service.js';
import { PropertyExpiryService } from './services/property-expiry.service.js';
import { PropertyLifecycleService } from './services/property-lifecycle.service.js';
import { PropertyLocationService } from './services/property-location.service.js';
import { PropertyReviewReadService } from './services/property-review-read.service.js';
import { PropertyReviewService } from './services/property-review.service.js';
import { PropertyUploadMediaService } from './services/property-upload-media.service.js';
import { PublicCacheInvalidationService } from './services/public-cache-invalidation.service.js';
import { PublicMarketplaceService } from './services/public-marketplace.service.js';
import { ClamAvScannerService } from './storage/clamav-scanner.service.js';
import { OBJECT_STORAGE_PORT } from './storage/object-storage.port.js';
import { S3ObjectStorageAdapter } from './storage/s3-object-storage.adapter.js';

@Module({
  imports: [GisModule, AuthModule],
  controllers: [
    PublicCatalogController,
    PublicMarketplaceController,
    PropertiesController,
    AdminPropertiesController,
    PublicPropertiesMediaController,
    InquiriesController,
    AdminInquiriesController,
    AdminBrokerAssignmentsController,
    DealsController,
    SiteVisitsController,
    AdminDealsController,
    AdminSiteVisitsController,
  ],
  providers: [
    LandMeasurementService,
    NepalAdminCatalogService,
    PropertyLocationService,
    PropertyAccessPolicy,
    PropertyLifecyclePolicy,
    PublicVisibilityPolicy,
    PublicCacheInvalidationService,
    PublicMarketplaceService,
    InquiriesService,
    BrokerAssignmentsService,
    DealTransactionsService,
    PropertiesService,
    PropertyReviewReadService,
    PropertyLifecycleService,
    PropertyReviewService,
    NotificationOutboxService,
    PropertyExpiryService,
    ListingExpirySchedulerService,
    S3ObjectStorageAdapter,
    {
      provide: OBJECT_STORAGE_PORT,
      useExisting: S3ObjectStorageAdapter,
    },
    ClamAvScannerService,
    Stage34RetentionPolicyService,
    MediaProcessorService,
    DocumentProcessorService,
    PropertyUploadMediaService,
    LegalHoldService,
    ObjectDeletionService,
    MediaDocLifecycleSchedulerService,
  ],
  exports: [
    LandMeasurementService,
    NepalAdminCatalogService,
    PropertyLocationService,
    PropertyAccessPolicy,
    PropertyLifecyclePolicy,
    PublicVisibilityPolicy,
    PublicCacheInvalidationService,
    PublicMarketplaceService,
    InquiriesService,
    BrokerAssignmentsService,
    DealTransactionsService,
    PropertiesService,
    PropertyReviewReadService,
    PropertyLifecycleService,
    PropertyReviewService,
    NotificationOutboxService,
    PropertyExpiryService,
    ListingExpirySchedulerService,
    OBJECT_STORAGE_PORT,
    S3ObjectStorageAdapter,
    ClamAvScannerService,
    Stage34RetentionPolicyService,
    MediaProcessorService,
    DocumentProcessorService,
    PropertyUploadMediaService,
    LegalHoldService,
    ObjectDeletionService,
    MediaDocLifecycleSchedulerService,
  ],
})
export class PropertiesModule {}
