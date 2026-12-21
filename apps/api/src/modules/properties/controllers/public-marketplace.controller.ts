import { Controller, Get, Inject, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../../common/decorators/public.decorator.js';
import {
  PublicAmenityCatalogQueryDto,
  PublicCatalogQueryDto,
  PublicFeaturedQueryDto,
  PublicPropertyMapQueryDto,
  PublicPropertySearchQueryDto,
  PublicSoldShowcaseQueryDto,
} from '../dto/public-marketplace.dto.js';
import { PUBLIC_CACHE_CONTROL_HEADER } from '../services/public-cache-invalidation.service.js';
import { PublicMarketplaceService } from '../services/public-marketplace.service.js';

@Public()
@Controller()
export class PublicCatalogController {
  constructor(
    @Inject(PublicMarketplaceService)
    private readonly publicMarketplaceService: PublicMarketplaceService,
  ) {}

  @Get('property-types')
  async listPropertyTypes(
    @Query() query: PublicCatalogQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.publicMarketplaceService.listPublicPropertyTypes(
      query.category,
    );
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL_HEADER);
    res.setHeader('Vary', 'Origin, Accept-Language');
    return result;
  }

  @Get('amenities')
  async listAmenities(
    @Query() query: PublicAmenityCatalogQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.publicMarketplaceService.listPublicAmenities(
      query.category,
    );
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL_HEADER);
    res.setHeader('Vary', 'Origin, Accept-Language');
    return result;
  }
}

@Public()
@Controller('properties')
export class PublicMarketplaceController {
  constructor(
    @Inject(PublicMarketplaceService)
    private readonly publicMarketplaceService: PublicMarketplaceService,
  ) {}

  @Get()
  async searchPublicListings(
    @Query() query: PublicPropertySearchQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result =
      await this.publicMarketplaceService.searchPublicListings(query);
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL_HEADER);
    res.setHeader('Vary', 'Origin, Accept-Language');
    return result;
  }

  @Get('featured')
  async listFeaturedListings(
    @Query() query: PublicFeaturedQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result =
      await this.publicMarketplaceService.listFeaturedListings(query);
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL_HEADER);
    res.setHeader('Vary', 'Origin, Accept-Language');
    return result;
  }

  @Get('sold-showcase')
  async listSoldShowcaseListings(
    @Query() query: PublicSoldShowcaseQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result =
      await this.publicMarketplaceService.listSoldShowcaseListings(query);
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL_HEADER);
    res.setHeader('Vary', 'Origin, Accept-Language');
    return result;
  }

  @Get('map')
  async getPublicMapGeoJson(
    @Query() query: PublicPropertyMapQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result =
      await this.publicMarketplaceService.getPublicMapGeoJson(query);
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL_HEADER);
    res.setHeader('Vary', 'Origin, Accept-Language');
    return result;
  }
}
