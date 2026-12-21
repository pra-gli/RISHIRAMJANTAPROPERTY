import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  PublicationStatus,
  TransactionStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';
import type { BranchScopedAccess } from '../../authorization/authorization.service.js';

export interface PolicyActorUserRecord {
  readonly id: string;
  readonly userCategory: UserCategory;
  readonly status: AccountStatus;
  readonly deletedAt: Date | null;
}

export interface PolicyBranchRecord {
  readonly id: string;
  readonly isActive: boolean;
}

export interface PolicyPropertyState {
  readonly id: string;
  readonly ownerUserId: string;
  readonly branchId: string;
  readonly publicationStatus: PublicationStatus;
  readonly transactionStatus: TransactionStatus;
  readonly deletedAt: Date | null;
}

const PRE_SUBMISSION_EDITABLE_STATUSES = new Set<PublicationStatus>([
  PublicationStatus.DRAFT,
  PublicationStatus.REJECTED,
]);

const BLOCKED_TRANSACTION_STATUSES = new Set<TransactionStatus>([
  TransactionStatus.IN_NEGOTIATION,
  TransactionStatus.UNDER_OFFER,
  TransactionStatus.SOLD,
  TransactionStatus.LEASED,
]);

const ADMIN_SOFT_DELETABLE_STATES = new Set<string>([
  `${PublicationStatus.DRAFT}:${TransactionStatus.NONE}`,
  `${PublicationStatus.REJECTED}:${TransactionStatus.NONE}`,
  `${PublicationStatus.WITHDRAWN}:${TransactionStatus.OFF_MARKET}`,
  `${PublicationStatus.EXPIRED}:${TransactionStatus.OFF_MARKET}`,
]);

const ELEVATED_DELETE_ROLES = new Set<string>(['ADMIN', 'SUPER_ADMIN']);

@Injectable()
export class PropertyAccessPolicy {
  /**
   * Customer self-service endpoints require an active non-deleted CUSTOMER user.
   * Internal users cannot bypass branch authorization via customer routes,
   * while CUSTOMER users never require SELLER mode or phone verification for DRAFTs.
   */
  assertActiveCustomerActor(user: PolicyActorUserRecord | null): void {
    if (
      !user ||
      user.deletedAt !== null ||
      user.status !== AccountStatus.ACTIVE
    ) {
      throw new ForbiddenException(
        'Customer account must be active to manage property drafts.',
      );
    }

    if (user.userCategory !== UserCategory.CUSTOMER) {
      throw new ForbiddenException(
        'Internal users must use branch-scoped admin property endpoints.',
      );
    }
  }

  /**
   * Assisted property creation requires an active, non-deleted customer target owner.
   */
  assertActiveTargetOwner(owner: PolicyActorUserRecord | null): void {
    if (
      !owner ||
      owner.deletedAt !== null ||
      owner.status !== AccountStatus.ACTIVE ||
      owner.userCategory !== UserCategory.CUSTOMER
    ) {
      throw new ForbiddenException(
        'Target property owner must be an active customer account.',
      );
    }
  }

  /**
   * Verifies customer ownership while masking non-owned or deleted properties as 404 Not Found.
   */
  assertCustomerOwnsActiveProperty(
    property: PolicyPropertyState | null,
    actorUserId: string,
  ): asserts property is PolicyPropertyState {
    if (
      !property ||
      property.deletedAt !== null ||
      property.ownerUserId !== actorUserId
    ) {
      throw new NotFoundException('Property not found.');
    }
  }

  /**
   * Enforces same-assignment branch-scoped permission AND active target branch
   * validation (including for global SUPER_ADMIN).
   */
  assertInternalBranchPermission(
    access: BranchScopedAccess,
    permissionCode: string,
    targetBranchId: string,
    branch: PolicyBranchRecord | null,
  ): void {
    if (access.userCategory !== UserCategory.INTERNAL) {
      throw new ForbiddenException('Internal account access required.');
    }

    const hasAssignment = this.hasSameAssignmentPermission(
      access,
      permissionCode,
      targetBranchId,
    );
    if (!hasAssignment) {
      throw new ForbiddenException(
        `Insufficient branch-scoped permission (${permissionCode}) for target branch.`,
      );
    }

    if (!branch) {
      throw new NotFoundException('Target property branch not found.');
    }

    if (!branch.isActive) {
      throw new ForbiddenException(
        'Target property branch is inactive for this operation.',
      );
    }
  }

  /**
   * Returns whether a single non-expired active assignment authorizes the given
   * permission against targetBranchId (preserving SUPER_ADMIN global scope).
   */
  hasSameAssignmentPermission(
    access: BranchScopedAccess,
    permissionCode: string,
    targetBranchId: string,
  ): boolean {
    if (access.userCategory !== UserCategory.INTERNAL) {
      return false;
    }

    return access.assignments.some((assignment) => {
      if (!assignment.permissionCodes.has(permissionCode)) {
        return false;
      }
      if (assignment.isGlobal) {
        return true;
      }
      return (
        assignment.branchId === targetBranchId &&
        assignment.branchIsActive === true
      );
    });
  }

  /**
   * Stage 3.2.4 permits edits to DRAFT and REJECTED (which reverts to DRAFT),
   * while rejecting active deals, SOLD/LEASED, and SUBMITTED+ lifecycle states.
   */
  assertEditablePreSubmissionState(property: PolicyPropertyState): void {
    if (property.deletedAt !== null) {
      throw new ConflictException('Soft-deleted property cannot be modified.');
    }

    if (BLOCKED_TRANSACTION_STATUSES.has(property.transactionStatus)) {
      throw new ConflictException(
        `Property cannot be modified while transaction status is ${property.transactionStatus}.`,
      );
    }

    if (!PRE_SUBMISSION_EDITABLE_STATUSES.has(property.publicationStatus)) {
      throw new ConflictException(
        `Property in publication status ${property.publicationStatus} cannot be edited through Stage 3.2.4 DRAFT endpoints.`,
      );
    }
  }

  /**
   * Checks soft-delete eligibility for either customer owner or internal user.
   * STAFF may soft-delete DRAFT only; ADMIN/SUPER_ADMIN may soft-delete DRAFT,
   * REJECTED, WITHDRAWN(OFF_MARKET), and EXPIRED(OFF_MARKET).
   */
  assertSoftDeleteAuthorizedAndEligible(params: {
    readonly property: PolicyPropertyState;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly actorUserId: string;
    readonly access?: BranchScopedAccess;
    readonly branch?: PolicyBranchRecord | null;
  }): void {
    const { property, mode, actorUserId, access, branch } = params;

    if (mode === 'OWNER') {
      this.assertCustomerOwnsActiveProperty(property, actorUserId);
    } else {
      if (!access) {
        throw new ForbiddenException('Internal access context required.');
      }
      this.assertInternalBranchPermission(
        access,
        'property:delete',
        property.branchId,
        branch ?? null,
      );
      if (property.deletedAt !== null) {
        throw new ConflictException('Property is already soft-deleted.');
      }
    }

    if (BLOCKED_TRANSACTION_STATUSES.has(property.transactionStatus)) {
      throw new ConflictException(
        `Cannot soft-delete property while transaction status is ${property.transactionStatus}.`,
      );
    }

    const stateKey = `${property.publicationStatus}:${property.transactionStatus}`;
    if (!ADMIN_SOFT_DELETABLE_STATES.has(stateKey)) {
      throw new ConflictException(
        `Cannot soft-delete property in state ${property.publicationStatus}/${property.transactionStatus}.`,
      );
    }

    if (
      mode === 'INTERNAL' &&
      property.publicationStatus !== PublicationStatus.DRAFT
    ) {
      const hasElevatedRole = access!.assignments.some((assignment) => {
        if (!assignment.permissionCodes.has('property:delete')) {
          return false;
        }
        const branchMatches =
          assignment.isGlobal ||
          (assignment.branchId === property.branchId &&
            assignment.branchIsActive === true);
        return branchMatches && ELEVATED_DELETE_ROLES.has(assignment.roleCode);
      });

      if (!hasElevatedRole) {
        throw new ForbiddenException(
          'Only ADMIN or SUPER_ADMIN may soft-delete REJECTED, WITHDRAWN, or EXPIRED listings.',
        );
      }
    }
  }

  /**
   * Only branch-scoped ADMIN or global SUPER_ADMIN with property:restore on an
   * active target branch may restore soft-deleted listings from eligible states.
   */
  assertRestoreAuthorizedAndEligible(params: {
    readonly property: PolicyPropertyState | null;
    readonly access: BranchScopedAccess;
    readonly branch: PolicyBranchRecord | null;
  }): asserts params is {
    readonly property: PolicyPropertyState;
    readonly access: BranchScopedAccess;
    readonly branch: PolicyBranchRecord;
  } {
    const { property, access, branch } = params;
    if (!property) {
      throw new NotFoundException('Property not found.');
    }

    this.assertInternalBranchPermission(
      access,
      'property:restore',
      property.branchId,
      branch,
    );

    const hasElevatedRestore = access.assignments.some((assignment) => {
      if (!assignment.permissionCodes.has('property:restore')) {
        return false;
      }
      const branchMatches =
        assignment.isGlobal ||
        (assignment.branchId === property.branchId &&
          assignment.branchIsActive === true);
      return branchMatches && ELEVATED_DELETE_ROLES.has(assignment.roleCode);
    });

    if (!hasElevatedRestore) {
      throw new ForbiddenException(
        'Only ADMIN or SUPER_ADMIN may restore soft-deleted properties.',
      );
    }

    if (property.deletedAt === null) {
      throw new ConflictException('Property is not soft-deleted.');
    }

    if (BLOCKED_TRANSACTION_STATUSES.has(property.transactionStatus)) {
      throw new ConflictException(
        `Properties in transaction status ${property.transactionStatus} cannot be restored.`,
      );
    }

    const stateKey = `${property.publicationStatus}:${property.transactionStatus}`;
    if (!ADMIN_SOFT_DELETABLE_STATES.has(stateKey)) {
      throw new ConflictException(
        `Soft-deleted property in state ${property.publicationStatus}/${property.transactionStatus} cannot be restored.`,
      );
    }
  }

  /**
   * Owner read contract for sanitized property review cycles.
   */
  assertCanReadOwnPropertyReviews(
    user: PolicyActorUserRecord | null,
    property: PolicyPropertyState | null,
    actorUserId: string,
  ): asserts property is PolicyPropertyState {
    this.assertActiveCustomerActor(user);
    this.assertCustomerOwnsActiveProperty(property, actorUserId);
  }

  /**
   * Owner read contract for sanitized property status history.
   */
  assertCanReadOwnPropertyHistory(
    user: PolicyActorUserRecord | null,
    property: PolicyPropertyState | null,
    actorUserId: string,
  ): asserts property is PolicyPropertyState {
    this.assertActiveCustomerActor(user);
    this.assertCustomerOwnsActiveProperty(property, actorUserId);
  }

  /**
   * Internal read contract for branch-scoped property review inspection.
   * Masks soft-deleted properties as 404 for BROKER/STAFF, matching getInternalProperty.
   */
  assertCanReadInternalPropertyReviews(
    access: BranchScopedAccess,
    property: PolicyPropertyState | null,
    branch: PolicyBranchRecord | null,
  ): asserts property is PolicyPropertyState {
    this.assertCanReadInternalPropertyRecord(access, property, branch);
  }

  /**
   * Internal read contract for branch-scoped property status history inspection.
   */
  assertCanReadInternalPropertyHistory(
    access: BranchScopedAccess,
    property: PolicyPropertyState | null,
    branch: PolicyBranchRecord | null,
  ): asserts property is PolicyPropertyState {
    this.assertCanReadInternalPropertyRecord(access, property, branch);
  }

  /**
   * Resolves permitted active branches for internal review queue access (`property:read:internal`).
   * Rejects customers, wrong-branch filters, and inactive target branches (including SUPER_ADMIN).
   */
  resolveReadableQueueBranchScope(params: {
    readonly access: BranchScopedAccess;
    readonly requestedBranchId?: string;
    readonly requestedBranch?: PolicyBranchRecord | null;
  }): { readonly hasGlobalRead: boolean; readonly allowedBranchIds: string[] } {
    const { access, requestedBranchId, requestedBranch } = params;

    if (access.userCategory !== UserCategory.INTERNAL) {
      throw new ForbiddenException('Internal account access required.');
    }

    if (requestedBranchId) {
      this.assertInternalBranchPermission(
        access,
        'property:read:internal',
        requestedBranchId,
        requestedBranch ?? null,
      );
      return { hasGlobalRead: false, allowedBranchIds: [requestedBranchId] };
    }

    const hasGlobalRead = access.assignments.some(
      (a) => a.isGlobal && a.permissionCodes.has('property:read:internal'),
    );

    const allowedBranchIds = [
      ...new Set(
        access.assignments
          .filter(
            (a) =>
              a.permissionCodes.has('property:read:internal') &&
              a.branchId !== null &&
              a.branchIsActive === true,
          )
          .map((a) => a.branchId!),
      ),
    ];

    if (!hasGlobalRead && allowedBranchIds.length === 0) {
      throw new ForbiddenException(
        'Insufficient branch-scoped permission (property:read:internal).',
      );
    }

    return { hasGlobalRead, allowedBranchIds };
  }

  private assertCanReadInternalPropertyRecord(
    access: BranchScopedAccess,
    property: PolicyPropertyState | null,
    branch: PolicyBranchRecord | null,
  ): asserts property is PolicyPropertyState {
    if (!property) {
      throw new NotFoundException('Property not found.');
    }

    this.assertInternalBranchPermission(
      access,
      'property:read:internal',
      property.branchId,
      branch,
    );

    if (property.deletedAt !== null) {
      const canViewDeleted = access.assignments.some(
        (a) =>
          (a.roleCode === 'ADMIN' || a.roleCode === 'SUPER_ADMIN') &&
          a.permissionCodes.has('property:read:internal') &&
          (a.isGlobal ||
            (a.branchId === property.branchId && a.branchIsActive === true)),
      );
      if (!canViewDeleted) {
        throw new NotFoundException('Property not found.');
      }
    }
  }
}
