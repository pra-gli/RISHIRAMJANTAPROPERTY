import { ForbiddenException, Injectable } from '@nestjs/common';

@Injectable()
export class RoleAssignmentPolicy {
  assertCanAssignRole(params: {
    actorUserId: string;
    actorRoleCodes: ReadonlySet<string>;
    targetUserId: string;
    targetRoleCode: string;
  }): void {
    if (params.actorUserId === params.targetUserId) {
      throw new ForbiddenException(
        'Administrators cannot assign roles to themselves.',
      );
    }

    const isSuperAdmin = params.actorRoleCodes.has('SUPER_ADMIN');
    const isAdmin = params.actorRoleCodes.has('ADMIN');

    if (!isSuperAdmin && !isAdmin) {
      throw new ForbiddenException(
        'Insufficient role privileges to assign internal roles.',
      );
    }

    if (
      (params.targetRoleCode === 'ADMIN' ||
        params.targetRoleCode === 'SUPER_ADMIN') &&
      !isSuperAdmin
    ) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN may assign ADMIN or SUPER_ADMIN roles.',
      );
    }
  }

  assertCanRevokeRole(params: {
    actorUserId: string;
    actorRoleCodes: ReadonlySet<string>;
    targetUserId: string;
    targetRoleCode: string;
  }): void {
    if (
      params.actorUserId === params.targetUserId &&
      params.targetRoleCode === 'SUPER_ADMIN'
    ) {
      throw new ForbiddenException(
        'Administrators cannot revoke their own SUPER_ADMIN role.',
      );
    }

    const isSuperAdmin = params.actorRoleCodes.has('SUPER_ADMIN');
    const isAdmin = params.actorRoleCodes.has('ADMIN');

    if (!isSuperAdmin && !isAdmin) {
      throw new ForbiddenException(
        'Insufficient role privileges to revoke internal roles.',
      );
    }

    if (
      (params.targetRoleCode === 'ADMIN' ||
        params.targetRoleCode === 'SUPER_ADMIN') &&
      !isSuperAdmin
    ) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN may revoke ADMIN or SUPER_ADMIN roles.',
      );
    }
  }
}
