import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CarAccessRole } from '@prisma/client';

export class CarAccessUserDto {
  @ApiProperty() id: number;
  @ApiProperty() email: string;
  @ApiProperty() first_name: string;
  @ApiProperty() last_name: string;
  @ApiPropertyOptional() picture?: string;
}

/** Minimal public profile of a share candidate / car owner — display fields only. */
export class ShareUserSearchResultDto {
  @ApiProperty() id: number;
  @ApiProperty() email: string;
  @ApiProperty() first_name: string;
  @ApiProperty() last_name: string;
  @ApiPropertyOptional() picture?: string;
}

export class CarAccessDto {
  @ApiProperty() id: number;
  @ApiProperty() car_id: number;
  @ApiProperty({ enum: CarAccessRole }) role: CarAccessRole;
  @ApiProperty({ type: CarAccessUserDto }) user: CarAccessUserDto;
  @ApiProperty({ type: CarAccessUserDto }) invited_by: CarAccessUserDto;
  @ApiPropertyOptional() accepted_at: Date | null;
  @ApiProperty() created_at: Date;
}

export class SharedCarDto {
  @ApiProperty() id: number;
  @ApiProperty() make: string;
  @ApiProperty() model: string;
  @ApiPropertyOptional() variant: string | null;
  @ApiProperty() year: number;
  @ApiProperty() license_plate: string;
  @ApiProperty({ enum: CarAccessRole }) shared_role: CarAccessRole;
  @ApiPropertyOptional() accepted_at: Date | null;
  /** Null = shared with you personally. Set = you see this car through an organization, not a personal share. */
  @ApiPropertyOptional({ nullable: true }) organization_id: number | null;
  @ApiPropertyOptional({ nullable: true }) organization_name: string | null;
  /** Who owns the car (first/last name + email only). Null if it can't be resolved. */
  @ApiPropertyOptional({ type: ShareUserSearchResultDto, nullable: true })
  owner: ShareUserSearchResultDto | null;
}

/** What a pending invitee may see of a car before accepting — nothing more. */
export class CarInvitationDto {
  @ApiProperty() car_id: number;
  @ApiProperty() make: string;
  @ApiProperty() model: string;
  @ApiPropertyOptional({ nullable: true }) variant: string | null;
  @ApiProperty() year: number;
  @ApiProperty() license_plate: string;
  @ApiProperty({ enum: CarAccessRole }) role: CarAccessRole;
  @ApiProperty() invited_by_name: string;
  @ApiPropertyOptional({ nullable: true }) photo_url: string | null;
}
