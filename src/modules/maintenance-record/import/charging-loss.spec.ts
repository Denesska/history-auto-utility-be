import { computeChargingLoss } from './charging-loss';

const base = {
  energy_kwh: 16,
  estimated_fields: [] as string[],
  soc_start: 0.14,
  soc_end: 1,
  capacity_kwh: 18.8,
};

describe('computeChargingLoss', () => {
  it('splits wall energy into battery energy and loss', () => {
    expect(computeChargingLoss(base)).toEqual({
      battery_energy_kwh: 16.2,
      charging_loss_kwh: null,
      charging_loss_pct: null,
    });
    expect(computeChargingLoss({ ...base, energy_kwh: 19 })).toEqual({
      battery_energy_kwh: 16.2,
      charging_loss_kwh: 2.8,
      charging_loss_pct: 15,
    });
  });
  it('needs capacity, both SoC, delta >= 0.2 and real energy', () => {
    const none = {
      battery_energy_kwh: null,
      charging_loss_kwh: null,
      charging_loss_pct: null,
    };
    expect(computeChargingLoss({ ...base, capacity_kwh: null })).toEqual(none);
    expect(computeChargingLoss({ ...base, soc_end: null })).toEqual(none);
    expect(computeChargingLoss({ ...base, soc_end: 0.3 })).toEqual(none);
    expect(computeChargingLoss({ ...base, energy_kwh: null })).toEqual(none);
    expect(
      computeChargingLoss({ ...base, estimated_fields: ['energy_kwh'] }),
    ).toEqual(none);
  });
  it('keeps battery energy but drops an implausible loss (>50%)', () => {
    expect(computeChargingLoss({ ...base, energy_kwh: 40 })).toEqual({
      battery_energy_kwh: 16.2,
      charging_loss_kwh: null,
      charging_loss_pct: null,
    });
  });
});
