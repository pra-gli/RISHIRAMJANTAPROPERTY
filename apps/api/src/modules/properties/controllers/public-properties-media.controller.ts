import {
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../../common/decorators/public.decorator.js';
import { PUBLIC_CACHE_CONTROL_HEADER } from '../services/public-cache-invalidation.service.js';
import { PropertyUploadMediaService } from '../services/property-upload-media.service.js';

@Public()
@Controller('public/properties')
export class PublicPropertiesMediaController {
  constructor(
    @Inject(PropertyUploadMediaService)
    private readonly uploadMediaService: PropertyUploadMediaService,
  ) {}

  @Get(':id/media/:mediaId/access')
  async getPublicMediaAccess(
    @Param('id', new ParseUUIDPipe()) propertyId: string,
    @Param('mediaId', new ParseUUIDPipe()) mediaId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.uploadMediaService.getPublicMediaAccessUrl({
      propertyId,
      mediaId,
    });
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL_HEADER);
    res.setHeader('Vary', 'Origin');
    return result;
  }
}
