import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { FinishTripDto } from './dto/trip.dto';

const parse = (end_mileage: unknown) => {
  const dto = plainToInstance(FinishTripDto, { end_mileage });
  return { value: dto.end_mileage, valid: validateSync(dto).length === 0 };
};

describe('FinishTripDto.end_mileage', () => {
  it('accepts numbers and the numeric text older apps send', () => {
    expect(parse(53100)).toEqual({ value: 53100, valid: true });
    expect(parse('53100')).toEqual({ value: 53100, valid: true });
  });

  it('treats empty text as not given, never as 0', () => {
    expect(parse('')).toEqual({ value: null, valid: true });
    expect(parse(undefined)).toEqual({ value: undefined, valid: true });
  });

  it('still rejects invalid values', () => {
    for (const v of ['abc', '-5', '10.5', -5])
      expect(parse(v).valid).toBe(false);
  });
});
