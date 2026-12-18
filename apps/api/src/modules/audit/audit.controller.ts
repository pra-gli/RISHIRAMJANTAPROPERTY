import { Controller, Get, Inject, Query } from '@nestjs/common';
import { RequirePermissions } from '../authorization/decorators/require-permissions.decorator.js';
import { AuditService } from './audit.service.js';
import {
  QueryAuditLogsDto,
  QuerySecurityEventsDto,
} from './dto/query-audit.dto.js';

@Controller('admin')
export class AuditController {
  constructor(
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  @Get('audit-logs')
  @RequirePermissions('audit:read')
  async getAuditLogs(@Query() query: QueryAuditLogsDto) {
    return this.auditService.queryAuditLogs(query);
  }

  @Get('security-events')
  @RequirePermissions('security_events:read')
  async getSecurityEvents(@Query() query: QuerySecurityEventsDto) {
    return this.auditService.querySecurityEvents(query);
  }
}
