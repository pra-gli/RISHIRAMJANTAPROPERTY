import { Module } from '@nestjs/common';
import { DevVerificationDeliveryService } from './delivery/dev-verification-delivery.service.js';
import { VERIFICATION_DELIVERY } from './delivery/verification-delivery.interface.js';
import { VerificationService } from './verification.service.js';

@Module({
  providers: [
    DevVerificationDeliveryService,
    {
      provide: VERIFICATION_DELIVERY,
      useExisting: DevVerificationDeliveryService,
    },
    VerificationService,
  ],
  exports: [VerificationService, VERIFICATION_DELIVERY],
})
export class VerificationModule {}
