import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail } from 'class-validator';
import { TripListItemDto } from './trip.dto';

export class InviteTripUserDto {
  @ApiProperty({ example: 'friend@example.com' })
  @IsEmail()
  email: string;
}

export class TripAccessUserDto {
  @ApiProperty() id: number;
  @ApiProperty() email: string;
  @ApiProperty() first_name: string;
  @ApiProperty() last_name: string;
  @ApiPropertyOptional({ nullable: true }) picture?: string | null;
}

export class TripAccessDto {
  @ApiProperty({ description: '0 for the synthetic owner row.' }) id: number;
  @ApiProperty() trip_id: number;
  @ApiProperty({
    description: 'true only for the synthetic first row (the trip creator).',
  })
  is_owner: boolean;
  @ApiProperty({ type: TripAccessUserDto }) user: TripAccessUserDto;
  @ApiPropertyOptional({ type: TripAccessUserDto, nullable: true })
  invited_by: TripAccessUserDto | null;
  @ApiProperty({
    description: 'true = invited, not accepted yet (accepted_at is null).',
  })
  pending: boolean;
  @ApiPropertyOptional({ nullable: true }) accepted_at: Date | null;
  @ApiProperty() created_at: Date;
}

export class SharedTripDto extends TripListItemDto {
  @ApiProperty({ description: 'true = invitation not accepted yet.' })
  pending: boolean;
  @ApiPropertyOptional({ nullable: true }) accepted_at: Date | null;
  @ApiProperty({ description: "Make + model of the trip's car (no plate)." })
  car_label: string;
  @ApiProperty({ type: TripAccessUserDto, description: 'Trip creator.' })
  creator: TripAccessUserDto;
}
