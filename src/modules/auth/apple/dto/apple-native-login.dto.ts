import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class AppleNativeLoginDto {
  @ApiProperty() @IsString() @MaxLength(8000) identityToken: string;
  @ApiProperty() @IsString() @MaxLength(2000) challenge: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  authorizationCode?: string;
  @ApiPropertyOptional({ enum: ['personal', 'business'] })
  @IsOptional()
  @IsIn(['personal', 'business'])
  context?: 'personal' | 'business';
  @ApiPropertyOptional({
    description: 'Sent by Apple on the first authorization only',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  givenName?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  familyName?: string;
}
