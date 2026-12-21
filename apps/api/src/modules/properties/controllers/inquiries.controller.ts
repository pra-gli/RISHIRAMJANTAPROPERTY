import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../authorization/decorators/require-permissions.decorator.js';
import {
  AssignBrokerDto,
  CreateInquiryDto,
  ListAdminInquiriesQueryDto,
  ListBrokerAssignmentsQueryDto,
  ListMyInquiriesQueryDto,
  ReassignBrokerDto,
  UpdateInquiryStatusDto,
} from '../dto/inquiry-assignment.dto.js';
import { BrokerAssignmentsService } from '../services/broker-assignments.service.js';
import { InquiriesService } from '../services/inquiries.service.js';

@Controller('inquiries')
export class InquiriesController {
  constructor(
    @Inject(InquiriesService)
    private readonly inquiriesService: InquiriesService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createInquiry(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateInquiryDto,
    @Req() req: Request,
  ) {
    return this.inquiriesService.createCustomerInquiry(user.userId, dto, {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }

  @Get('my')
  async listMyInquiries(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListMyInquiriesQueryDto,
  ) {
    return this.inquiriesService.listCustomerInquiries(user.userId, query);
  }

  @Get(':id')
  async getMyInquiry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) inquiryId: string,
  ) {
    return this.inquiriesService.getCustomerInquiry(user.userId, inquiryId);
  }
}

@Controller('admin/inquiries')
export class AdminInquiriesController {
  constructor(
    @Inject(InquiriesService)
    private readonly inquiriesService: InquiriesService,
  ) {}

  @Get()
  @RequirePermissions('inquiry:read:internal')
  async listInternalInquiries(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListAdminInquiriesQueryDto,
  ) {
    return this.inquiriesService.listInternalInquiries(user.userId, query);
  }

  @Get(':id')
  @RequirePermissions('inquiry:read:internal')
  async getInternalInquiry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) inquiryId: string,
  ) {
    return this.inquiriesService.getInternalInquiry(user.userId, inquiryId);
  }

  @Patch(':id/status')
  @RequirePermissions('inquiry:manage')
  async updateInquiryStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) inquiryId: string,
    @Body() dto: UpdateInquiryStatusDto,
    @Req() req: Request,
  ) {
    return this.inquiriesService.updateInquiryStatus(
      user.userId,
      inquiryId,
      dto,
      {
        ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
        userAgent: req.headers['user-agent'] ?? null,
      },
    );
  }
}

@Controller('admin/broker-assignments')
export class AdminBrokerAssignmentsController {
  constructor(
    @Inject(BrokerAssignmentsService)
    private readonly brokerAssignmentsService: BrokerAssignmentsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('property:assign_broker')
  async assignBroker(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AssignBrokerDto,
    @Req() req: Request,
  ) {
    return this.brokerAssignmentsService.assignBroker(user.userId, dto, {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }

  @Post(':id/reassign')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('property:assign_broker')
  async reassignBroker(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) assignmentId: string,
    @Body() dto: ReassignBrokerDto,
    @Req() req: Request,
  ) {
    return this.brokerAssignmentsService.reassignBroker(
      user.userId,
      assignmentId,
      dto,
      {
        ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
        userAgent: req.headers['user-agent'] ?? null,
      },
    );
  }

  @Get()
  @RequirePermissions('property:read:internal')
  async listAssignments(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListBrokerAssignmentsQueryDto,
  ) {
    return this.brokerAssignmentsService.listAssignments(user.userId, query);
  }
}
