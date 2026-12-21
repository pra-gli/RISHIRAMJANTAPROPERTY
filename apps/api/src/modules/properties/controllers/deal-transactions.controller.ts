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
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../authorization/decorators/require-permissions.decorator.js';
import {
  AddDueDiligenceItemDto,
  AdjustCommissionDto,
  CancelBookingDto,
  ClaimBookingPaymentDto,
  CounterOfferDto,
  CreateBookingDto,
  CreateCommissionDto,
  CreateDealCaseDto,
  CreateSiteVisitDto,
  DecideOfferDto,
  FinalizeCommissionDto,
  SettleCommissionDto,
  SubmitOfferDto,
  TransitionDealCaseDto,
  UpdateOwnershipTransferDto,
  UpdateSiteVisitDto,
  VerifyBookingPaymentDto,
  VerifyDueDiligenceItemDto,
} from '../dto/deal-transaction.dto.js';
import { DealTransactionsService } from '../services/deal-transactions.service.js';

function meta(req: Request) {
  return {
    ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
    userAgent: req.headers['user-agent'] ?? null,
  };
}

@Controller('deals')
export class DealsController {
  constructor(
    @Inject(DealTransactionsService)
    private readonly dealService: DealTransactionsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createDeal(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDealCaseDto,
    @Req() req: Request,
  ) {
    return this.dealService.createCustomerDealCase(user.userId, dto, meta(req));
  }

  @Get(':id')
  async getDeal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) dealCaseId: string,
  ) {
    return this.dealService.getCustomerDealCase(user.userId, dealCaseId);
  }

  @Post(':id/offers')
  @HttpCode(HttpStatus.CREATED)
  async submitOffer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) dealCaseId: string,
    @Body() dto: SubmitOfferDto,
    @Req() req: Request,
  ) {
    return this.dealService.submitOffer(
      user.userId,
      dealCaseId,
      dto,
      meta(req),
    );
  }

  @Post('offers/:offerId/counter')
  @HttpCode(HttpStatus.CREATED)
  async counterOffer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @Body() dto: CounterOfferDto,
    @Req() req: Request,
  ) {
    return this.dealService.counterOffer(user.userId, offerId, dto, meta(req));
  }

  @Post('offers/:offerId/decide')
  @HttpCode(HttpStatus.OK)
  async decideOffer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('offerId', new ParseUUIDPipe()) offerId: string,
    @Body() dto: DecideOfferDto,
    @Req() req: Request,
  ) {
    return this.dealService.decideOffer(user.userId, offerId, dto, meta(req));
  }

  @Post(':id/bookings')
  @HttpCode(HttpStatus.CREATED)
  async createBooking(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) dealCaseId: string,
    @Body() dto: CreateBookingDto,
    @Req() req: Request,
  ) {
    return this.dealService.createBookingFromAcceptedOffer(
      user.userId,
      dealCaseId,
      dto,
      meta(req),
    );
  }

  @Post('bookings/:bookingId/claim-payment')
  @HttpCode(HttpStatus.OK)
  async claimPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: ClaimBookingPaymentDto,
    @Req() req: Request,
  ) {
    return this.dealService.claimBookingPayment(
      user.userId,
      bookingId,
      dto,
      meta(req),
    );
  }
}

@Controller('site-visits')
export class SiteVisitsController {
  constructor(
    @Inject(DealTransactionsService)
    private readonly dealService: DealTransactionsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async requestVisit(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSiteVisitDto,
    @Req() req: Request,
  ) {
    return this.dealService.requestSiteVisit(user.userId, dto, meta(req));
  }

  @Get(':id')
  async getVisit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) visitId: string,
  ) {
    return this.dealService.getCustomerSiteVisit(user.userId, visitId);
  }
}

@Controller('admin/deals')
export class AdminDealsController {
  constructor(
    @Inject(DealTransactionsService)
    private readonly dealService: DealTransactionsService,
  ) {}

  @Post(':id/transition')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('property:transaction:manage')
  async transitionDeal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) dealCaseId: string,
    @Body() dto: TransitionDealCaseDto,
    @Req() req: Request,
  ) {
    return this.dealService.transitionDealCaseInternal(
      user.userId,
      dealCaseId,
      dto,
      meta(req),
    );
  }

  @Post('bookings/:bookingId/verify-payment')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('property:transaction:manage')
  async verifyBookingPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: VerifyBookingPaymentDto,
    @Req() req: Request,
  ) {
    return this.dealService.verifyBookingPayment(
      user.userId,
      bookingId,
      dto,
      meta(req),
    );
  }

  @Post('bookings/:bookingId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('property:transaction:manage')
  async cancelBooking(
    @CurrentUser() user: AuthenticatedUser,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
    @Body() dto: CancelBookingDto,
    @Req() req: Request,
  ) {
    return this.dealService.cancelBooking(
      user.userId,
      bookingId,
      dto,
      meta(req),
    );
  }

  @Post(':id/due-diligence')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('property:transaction:manage')
  async addDueDiligence(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) dealCaseId: string,
    @Body() dto: AddDueDiligenceItemDto,
  ) {
    return this.dealService.addDueDiligenceItem(user.userId, dealCaseId, dto);
  }

  @Patch('due-diligence/:itemId')
  @RequirePermissions('property:transaction:manage')
  async verifyDueDiligence(
    @CurrentUser() user: AuthenticatedUser,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() dto: VerifyDueDiligenceItemDto,
    @Req() req: Request,
  ) {
    return this.dealService.verifyDueDiligenceItem(
      user.userId,
      itemId,
      dto,
      meta(req),
    );
  }

  @Patch(':id/ownership-transfer')
  @RequirePermissions('property:transaction:manage')
  async updateOwnershipTransfer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) dealCaseId: string,
    @Body() dto: UpdateOwnershipTransferDto,
    @Req() req: Request,
  ) {
    return this.dealService.updateOwnershipTransferCoordination(
      user.userId,
      dealCaseId,
      dto,
      meta(req),
    );
  }

  @Post(':id/commissions')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('property:transaction:manage')
  async createCommission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) dealCaseId: string,
    @Body() dto: CreateCommissionDto,
    @Req() req: Request,
  ) {
    return this.dealService.createCommissionRecord(
      user.userId,
      dealCaseId,
      dto,
      meta(req),
    );
  }

  @Post('commissions/:commissionId/finalize')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('property:transaction:close')
  async finalizeCommission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('commissionId', new ParseUUIDPipe()) commissionId: string,
    @Body() dto: FinalizeCommissionDto,
    @Req() req: Request,
  ) {
    return this.dealService.finalizeCommission(
      user.userId,
      commissionId,
      dto,
      meta(req),
    );
  }

  @Post('commissions/:commissionId/settle')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('property:transaction:close')
  async settleCommission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('commissionId', new ParseUUIDPipe()) commissionId: string,
    @Body() dto: SettleCommissionDto,
    @Req() req: Request,
  ) {
    return this.dealService.settleCommission(
      user.userId,
      commissionId,
      dto,
      meta(req),
    );
  }

  @Post('commissions/:commissionId/adjust')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('property:transaction:close')
  async adjustCommission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('commissionId', new ParseUUIDPipe()) commissionId: string,
    @Body() dto: AdjustCommissionDto,
    @Req() req: Request,
  ) {
    return this.dealService.adjustFinalizedCommission(
      user.userId,
      commissionId,
      dto,
      meta(req),
    );
  }
}

@Controller('admin/site-visits')
export class AdminSiteVisitsController {
  constructor(
    @Inject(DealTransactionsService)
    private readonly dealService: DealTransactionsService,
  ) {}

  @Patch(':id')
  @RequirePermissions('property:transaction:manage')
  async updateVisit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) visitId: string,
    @Body() dto: UpdateSiteVisitDto,
    @Req() req: Request,
  ) {
    return this.dealService.updateSiteVisitInternal(
      user.userId,
      visitId,
      dto,
      meta(req),
    );
  }
}
