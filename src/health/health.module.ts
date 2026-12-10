import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/app-config.module';
import { DependencyHealthService } from './dependency-health.service';
import { HealthController } from './health.controller';
import { ServiceInfoController } from './service-info.controller';

@Module({
  imports: [AppConfigModule],
  controllers: [HealthController, ServiceInfoController],
  providers: [DependencyHealthService],
})
export class HealthModule {}
