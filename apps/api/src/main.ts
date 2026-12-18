import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);
  configureApp(app);

  const configService = app.get(ConfigService);
  const port = configService.get<number>('app.port') ?? 3000;
  const host = configService.get<string>('app.host') ?? '127.0.0.1';
  const appName =
    configService.get<string>('app.name') ?? 'Rishi Ram Janta Property API';
  const env = configService.get<string>('app.env') ?? 'development';

  await app.listen(port, host);
  logger.log(`${appName} (${env}) listening on http://${host}:${port}/api/v1`);
}

await bootstrap();
