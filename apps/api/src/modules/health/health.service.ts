import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma/prisma.service.js';
import {
  type ApiHealthResponse,
  type DatabaseHealthResponse,
} from './dto/health-response.dto.js';

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(PrismaService) private readonly prismaService: PrismaService,
  ) {}

  getApiHealth(): ApiHealthResponse {
    return {
      status: 'ok',
      application:
        this.configService.get<string>('app.name') ??
        'Rishi Ram Janta Property API',
      version: this.configService.get<string>('app.version') ?? '0.1.0',
      environment: this.configService.get<string>('app.env') ?? 'development',
      timestamp: new Date().toISOString(),
    };
  }

  async getDatabaseHealth(): Promise<DatabaseHealthResponse> {
    try {
      const meta = await this.prismaService.verifyDatabaseConnection();

      return {
        status: 'up',
        database: meta.database_name,
        postgresqlVersion: meta.postgres_version,
        postgisVersion: meta.postgis_version,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown database error';
      this.logger.error(`Database health check failed: ${message}`);

      throw new ServiceUnavailableException(
        'Database connection check failed.',
      );
    }
  }
}
