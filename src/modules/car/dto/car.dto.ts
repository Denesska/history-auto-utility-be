import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import {
  CarStatus,
  DrivetrainType,
  FuelType,
  TransmissionType,
} from '@prisma/client';

export class CarPhotoDto {
  @ApiProperty({ example: 1 })
  id: number;

  @ApiProperty({ example: '/uploads/cars/photo.jpg' })
  url: string;

  @ApiProperty({ example: false })
  is_default: boolean;
}

export class CarDto {
  @ApiProperty({ example: 1 })
  id: number;

  @ApiProperty({ example: 123 })
  user_id: number;

  @ApiProperty({ example: '1HGCM82633A123456' })
  @IsOptional()
  vin?: string | null;

  @ApiProperty({ example: 'Blue Beast' })
  @IsOptional()
  nickname?: string | null;

  @ApiProperty({ example: 'BMW' })
  make: string;

  @ApiProperty({ example: '530iA' })
  model: string;

  @ApiProperty({ example: 'M Sport' })
  @IsOptional()
  variant?: string | null;

  @ApiProperty({ example: 1992 })
  year: number;

  @ApiProperty({ example: 'IS49WAU' })
  license_plate: string;

  @ApiProperty({ example: 'PETROL', enum: FuelType })
  @IsOptional()
  fuel_type?: FuelType | null;

  @ApiProperty({
    example: 18.8,
    required: false,
    nullable: true,
    description: 'Usable (net) battery capacity in kWh',
  })
  @IsOptional()
  battery_capacity_kwh?: number | null;

  @ApiProperty({ example: 'MANUAL', enum: TransmissionType })
  @IsOptional()
  transmission?: TransmissionType | null;

  @ApiProperty({
    example: 'FRONT',
    enum: DrivetrainType,
    enumName: 'DrivetrainType',
    required: false,
    nullable: true,
  })
  @IsOptional()
  drivetrain?: DrivetrainType | null;

  @ApiProperty({ example: '5W-30', required: false, nullable: true })
  @IsOptional()
  engine_oil_viscosity?: string | null;

  @ApiProperty({ example: '2.0L Turbo' })
  @IsOptional()
  engine?: string | null;

  @ApiProperty({ example: '#1A2B3C' })
  @IsOptional()
  color?: string | null;

  @ApiProperty({ example: 184200, required: false })
  current_mileage: number | null;

  @ApiProperty({ example: 184200, required: false })
  @IsOptional()
  actual_mileage?: number | null;

  @ApiProperty({ example: '2026-08-14T12:00:00.000Z', required: false })
  @IsOptional()
  actual_mileage_updated_at?: Date | null;

  @ApiProperty({ example: 25000.5, required: false })
  @IsOptional()
  purchase_price?: number | null;

  @ApiProperty({ example: 'EUR', required: false })
  @IsOptional()
  purchase_price_currency?: string | null;

  @ApiProperty({ example: '2024-05-12T00:00:00.000Z' })
  @IsOptional()
  ownership_start_date?: Date | null;

  @ApiProperty({ example: '2026-03-10T00:00:00.000Z' })
  @IsOptional()
  rca_expiry_date?: Date | null;

  @ApiProperty({ example: '2026-04-20T00:00:00.000Z' })
  @IsOptional()
  itp_expiry_date?: Date | null;

  @ApiProperty({ example: '2026-05-15T00:00:00.000Z' })
  @IsOptional()
  rov_expiry_date?: Date | null;

  @ApiProperty({ example: '2026-03-12T00:00:00.000Z' })
  @IsOptional()
  last_oil_service_date?: Date | null;

  @ApiProperty({ example: 180000 })
  @IsOptional()
  last_oil_service_mileage?: number | null;

  @ApiProperty({ example: 'ACTIVE', enum: CarStatus })
  status: CarStatus;

  @ApiProperty({ example: '2025-06-01T00:00:00.000Z', required: false })
  @IsOptional()
  sold_at?: Date | null;

  @ApiProperty({ type: [CarPhotoDto] })
  photos: CarPhotoDto[];
}
