import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from '../../generated/prisma/client.js';

export interface DatabaseMetadataRow {
  database_name: string;
  postgres_version: string;
  postgis_version: string;
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(@Inject(ConfigService) configService: ConfigService) {
    const databaseUrl = configService.get<string>('database.url');
    if (!databaseUrl) {
      throw new Error('database.url is not configured');
    }

    const pool = new pg.Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });

    pool.on('error', (err) => {
      // Log only error message to prevent leaking connection details.
      this.logger.error(`Unexpected PostgreSQL pool error: ${err.message}`);
    });

    const adapter = new PrismaPg(pool, { disposeExternalPool: true });
    super({ adapter });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Connected to PostgreSQL via PrismaPg adapter');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Disconnected from PostgreSQL');
  }

  async verifyDatabaseConnection(): Promise<DatabaseMetadataRow> {
    const rows = await this.$queryRaw<DatabaseMetadataRow[]>`
      SELECT
        current_database() AS database_name,
        version() AS postgres_version,
        PostGIS_Version() AS postgis_version
    `;

    const result = rows[0];
    if (!result) {
      throw new Error('Database metadata query returned no rows');
    }

    return result;
  }
}
