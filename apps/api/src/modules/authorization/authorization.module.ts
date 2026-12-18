import { Global, Module } from '@nestjs/common';
import { AuthorizationService } from './authorization.service.js';
import { BranchesController } from './branches.controller.js';
import { BranchesService } from './branches.service.js';
import { PermissionsGuard } from './guards/permissions.guard.js';
import { RoleAssignmentPolicy } from './policies/role-assignment.policy.js';
import { RoleExpirySchedulerService } from './role-expiry.scheduler.js';
import { RolesController } from './roles.controller.js';

@Global()
@Module({
  controllers: [RolesController, BranchesController],
  providers: [
    RoleAssignmentPolicy,
    AuthorizationService,
    BranchesService,
    PermissionsGuard,
    RoleExpirySchedulerService,
  ],
  exports: [
    AuthorizationService,
    BranchesService,
    PermissionsGuard,
    RoleExpirySchedulerService,
  ],
})
export class AuthorizationModule {}
