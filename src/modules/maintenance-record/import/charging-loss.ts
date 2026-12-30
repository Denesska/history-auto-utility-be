export interface ChargingLoss {
  battery_energy_kwh: number | null;
  charging_loss_kwh: number | null;
  charging_loss_pct: number | null;
}

export const NO_CHARGING_LOSS: ChargingLoss = {
  battery_energy_kwh: null,
  charging_loss_kwh: null,
  charging_loss_pct: null,
};

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Splits a charge into energy that reached the battery vs. losses (wall kWh - battery kWh).
 * Needs the car's usable capacity, both SoC readings (delta >= 0.2) and a real (non-estimated) energy value.
 * A negative loss or one above 50% means the inputs are unreliable: only battery_energy_kwh is returned then.
 */
export function computeChargingLoss(input: {
  energy_kwh: number | null | undefined;
  estimated_fields?: string[] | null;
  soc_start: number | null | undefined;
  soc_end: number | null | undefined;
  capacity_kwh: number | null | undefined;
}): ChargingLoss {
  const { energy_kwh, soc_start, soc_end, capacity_kwh } = input;
  if (
    capacity_kwh == null ||
    capacity_kwh <= 0 ||
    soc_start == null ||
    soc_end == null
  )
    return NO_CHARGING_LOSS;
  if (
    energy_kwh == null ||
    energy_kwh <= 0 ||
    (input.estimated_fields ?? []).includes('energy_kwh')
  )
    return NO_CHARGING_LOSS;
  const delta = soc_end - soc_start;
  if (delta < 0.2) return NO_CHARGING_LOSS;

  const battery = round1(delta * capacity_kwh);
  const loss = round1(energy_kwh - battery);
  const pct = Math.round((loss / energy_kwh) * 100);
  if (loss < 0 || pct > 50)
    return {
      battery_energy_kwh: battery,
      charging_loss_kwh: null,
      charging_loss_pct: null,
    };
  return {
    battery_energy_kwh: battery,
    charging_loss_kwh: loss,
    charging_loss_pct: pct,
  };
}
