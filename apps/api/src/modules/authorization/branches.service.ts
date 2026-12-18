import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service.js';

@Injectable()
export class BranchesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async listBranches() {
    return this.prisma.branch.findMany({
      orderBy: [{ isHeadquarters: 'desc' }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        name: true,
        nameNepali: true,
        province: true,
        district: true,
        municipality: true,
        wardNumber: true,
        addressLine: true,
        phoneE164: true,
        isHeadquarters: true,
        isActive: true,
        createdAt: true,
      },
    });
  }
}
