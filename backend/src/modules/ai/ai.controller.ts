import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';
import { Roles } from '../../common/roles.decorator';
import { WEATHER_SCENARIOS } from '../automation/outdoor-weather';
import { AiService } from './ai.service';

export class WeatherScenarioDto {
  @ApiProperty({ enum: WEATHER_SCENARIOS }) @IsIn([...WEATHER_SCENARIOS]) mode!: string;
}

export class ChatDto {
  @ApiProperty({ example: 'Phòng hơi nóng, bật quạt mạnh lên' })
  @IsString() @IsNotEmpty() @MaxLength(500) message!: string;
}

export class ForecastInsightDto {
  @ApiProperty({ enum: ['AI', 'RULE'] }) @IsIn(['AI', 'RULE']) source!: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(80) model?: string;
  @ApiProperty() @IsString() @MaxLength(2000) summary!: string;
  @ApiProperty({ required: false }) @IsOptional() @IsNumber() confidence?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsNumber() indoor_now?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(200) fallback_reason?: string;
  @ApiProperty({ type: [Object] }) @IsArray() indoor_forecast!: unknown[];
  @ApiProperty({ type: [Object] }) @IsArray() risks!: unknown[];
  @ApiProperty({ type: [Object] }) @IsArray() recommendations!: unknown[];
}

@ApiTags('AI — dự báo thời tiết & trợ lý')
@ApiBearerAuth()
@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get('weather/scenario') @Roles('VIEWER')
  scenario() { return this.ai.scenario(); }

  @Post('weather/scenario') @Roles('OPERATOR')
  setScenario(@Body() b: WeatherScenarioDto) { return this.ai.setScenario(b.mode); }

  /** Context used by n8n WF13 (forecast) and WF14 (assistant). */
  @Get('context/:room') @Roles('VIEWER')
  context(@Param('room') room: string) { return this.ai.context(room); }

  @Get('forecast/:room') @Roles('VIEWER')
  forecast(@Param('room') room: string) { return this.ai.latestForecast(room); }

  /** WF13 saves its result here. */
  @Post('forecast/:room') @Roles('OPERATOR')
  saveForecast(@Param('room') room: string, @Body() b: ForecastInsightDto) { return this.ai.saveForecast(room, b); }

  /** Dashboard button "Phân tích ngay" → WF13 webhook. */
  @Post('forecast/:room/run') @Roles('OPERATOR')
  runForecast(@Param('room') room: string) { return this.ai.runForecast(room); }

  @Get('assistant/:room') @Roles('VIEWER')
  chatHistory(@Param('room') room: string) { return this.ai.chatHistory(room); }

  @Post('assistant/:room') @Roles('OPERATOR')
  chat(@Param('room') room: string, @Body() b: ChatDto) { return this.ai.chat(room, b.message); }
}
