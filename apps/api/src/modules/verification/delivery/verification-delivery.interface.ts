import type { VerificationPurpose } from '../../../generated/prisma/enums.js';

export const VERIFICATION_DELIVERY = Symbol('VERIFICATION_DELIVERY');

export interface VerificationDispatchPayload {
  userId: string;
  purpose: VerificationPurpose;
  target: string;
  tokenOrOtp: string;
  expiresAt: Date;
}

export interface VerificationDeliveryPort {
  dispatch(payload: VerificationDispatchPayload): Promise<void>;
}
