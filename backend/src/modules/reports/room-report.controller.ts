import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { Roles } from '../../common/roles.decorator';
import { REPORT_TYPES, RoomReportService } from './room-report.service';

export class ReportRunDto {
  @ApiProperty({ enum: REPORT_TYPES }) @IsIn(REPORT_TYPES) type!: string;
  @ApiProperty({ required: false, example: '2026-12-24' }) @IsOptional() @IsString() @MaxLength(10) date?: string;
}
export class ReportInsightDto {
  @ApiProperty({ enum: REPORT_TYPES }) @IsIn(REPORT_TYPES) type!: string;
  @ApiProperty({ example: '2026-12-24' }) @IsString() @MaxLength(10) date!: string;
  @ApiProperty({ enum: ['AI', 'RULE'] }) @IsIn(['AI', 'RULE']) source!: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() model?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() fallback_reason?: string;
  @ApiProperty() @IsString() headline!: string;
  @ApiProperty() @IsString() summary!: string;
  @ApiProperty({ type: [Object] }) @IsArray() highlights!: unknown[];
  @ApiProperty({ type: [Object] }) @IsArray() recommendations!: unknown[];
  @ApiProperty({ type: [Object] }) @IsArray() policy_changes!: unknown[];
}
export class ReportApprovalDto {
  @ApiProperty() @IsUUID() report_id!: string;
  @ApiProperty({ enum: ['APPROVED', 'REJECTED'] }) @IsIn(['APPROVED', 'REJECTED']) status!: string;
}
export class PolicyRollbackDto {
  @ApiProperty({ example: 1 }) @IsInt() @Min(1) version!: number;
}

@ApiTags('Báo cáo phòng — AI nhận xét & duyệt ngưỡng')
@ApiBearerAuth()
@Controller('room-reports/:room')
export class RoomReportController {
  constructor(private readonly reports: RoomReportService) {}

  @Get() @Roles('VIEWER')
  view(@Param('room') room: string, @Query('type') type = 'DAILY', @Query('date') date?: string) { return this.reports.view(room, type, date); }

  @Get('history') @Roles('VIEWER')
  history(@Param('room') room: string) { return this.reports.history(room); }

  /** Input for n8n WF11/WF12. `previous=true` selects the last completed day/week. */
  @Get('context') @Roles('VIEWER')
  context(@Param('room') room: string, @Query('type') type = 'DAILY', @Query('date') date?: string, @Query('previous') previous?: string) {
    return this.reports.context(room, type, date, previous === 'true');
  }

  /** WF11/WF12 save their insight here. */
  @Post() @Roles('OPERATOR')
  save(@Param('room') room: string, @Body() b: ReportInsightDto) { return this.reports.save(room, b.type, b.date, b); }

  @Post('run') @Roles('OPERATOR')
  run(@Param('room') room: string, @Body() b: ReportRunDto) { return this.reports.run(room, b.type, b.date); }

  @Post('decision') @Roles('OPERATOR')
  decide(@Param('room') room: string, @Body() b: ReportApprovalDto) { return this.reports.decide(room, b.report_id, b.status); }

  @Post('rollback') @Roles('OPERATOR')
  rollback(@Param('room') room: string, @Body() b: PolicyRollbackDto) { return this.reports.rollback(room, b.version); }
}
