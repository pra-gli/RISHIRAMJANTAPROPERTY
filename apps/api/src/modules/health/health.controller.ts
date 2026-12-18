import { Controller, Get, Inject } from '@nestjs/common';
import {
  type ApiHealthResponse,
  type DatabaseHealthResponse,
} from './dto/health-response.dto.js';
import { HealthService } from './health.service.js';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(HealthService) private readonly healthService: HealthService,
  ) {}

  @Get()
  getHealth(): ApiHealthResponse {
    return this.healthService.getApiHealth();
  }

  @Get('database')
  async getDatabaseHealth(): Promise<DatabaseHealthResponse> {
    return this.healthService.getDatabaseHealth();
  }
}
