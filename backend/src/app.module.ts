import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { DatabaseModule } from './database/database.module';
import { LocalGuard } from './common/local.guard';

import { DuongMonitoringModule } from './modules/duong-monitoring/monitoring.module';
import { AutomationModule } from './modules/automation/automation.module';

import { ApiController } from './modules/api.controller';
import { DeviceService } from './modules/device.service';
import { TelemetryService } from './modules/telemetry.service';
import { CommandsService } from './modules/commands.service';
import { DashboardService } from './modules/dashboard.service';
import { IncidentReportService } from './modules/incident-report.service';
import { AuthService } from './modules/auth.service';
import { AiController } from './modules/ai/ai.controller';
import { AiService } from './modules/ai/ai.service';
import { RoomReportController } from './modules/reports/room-report.controller';
import { RoomReportService } from './modules/reports/room-report.service';

@Module({
  imports: [DuongMonitoringModule, AutomationModule, DatabaseModule],
  controllers: [ApiController, AiController, RoomReportController],
  providers: [DeviceService, TelemetryService, CommandsService, DashboardService,
    IncidentReportService, AuthService, AiService, RoomReportService, {provide: APP_GUARD, useClass: LocalGuard}]
})
export class AppModule {}
