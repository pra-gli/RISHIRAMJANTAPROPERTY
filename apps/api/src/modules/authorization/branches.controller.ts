import { Controller, Get, Inject } from '@nestjs/common';
import { BranchesService } from './branches.service.js';
import { RequirePermissions } from './decorators/require-permissions.decorator.js';

@Controller('admin/branches')
export class BranchesController {
  constructor(
    @Inject(BranchesService) private readonly branchesService: BranchesService,
  ) {}

  @Get()
  @RequirePermissions('branches:read')
  async listBranches() {
    return { items: await this.branchesService.listBranches() };
  }
}
