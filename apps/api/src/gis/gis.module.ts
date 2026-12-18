import { Module } from '@nestjs/common';
import { GisService } from './gis.service.js';

@Module({
  providers: [GisService],
  exports: [GisService],
})
export class GisModule {}
