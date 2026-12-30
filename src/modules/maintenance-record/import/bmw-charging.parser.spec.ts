import * as ExcelJS from 'exceljs';
import * as fs from 'fs';
import {
  parseBmwChargingFile,
  parseBmwDateTime,
  estimateBatteryCapacity,
  estimateRows,
  isNoEnergySession,
  BMW_IMPORT_NO_ROWS,
} from './bmw-charging.parser';

async function buildFile(dataRows: unknown[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('BMW charging');
  ws.getCell('B1').value = 'ISTORIC ÎNCĂRCARE BMW';
  ws.getCell('B2').value = 'decembrie 2026';
  ws.getCell('B4').value = 'I3 (+ REX) (*************1160)';
  ws.getRow(7).values = ['Cuplat', 'Km'];
  dataRows.forEach((r, i) => {
    ws.getRow(8 + i).values = r as any;
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const row = (
  a: unknown,
  km: unknown,
  s0: unknown,
  s1: unknown,
  cost: unknown,
  kwh: unknown,
  tariff: unknown = '1,40 RON/kWh \n (Toată ziua)',
) => [
  a,
  km,
  s0,
  '10.12.2026 07:14 a.m.',
  s1,
  'Strada Nucului',
  'Adresa',
  '--',
  cost,
  kwh,
  null,
  tariff,
  '--',
  '7h 00min',
];

describe('parseBmwDateTime', () => {
  it('handles 12h and 24h, both separators (Bucharest winter = UTC+2)', () => {
    expect(parseBmwDateTime('09.12.2026 09:08 p.m.')!.toISOString()).toBe(
      '2026-12-09T19:08:00.000Z',
    );
    expect(parseBmwDateTime('10.12.2026 12:05 a.m.')!.toISOString()).toBe(
      '2026-12-09T22:05:00.000Z',
    );
    expect(parseBmwDateTime('09/12/2026 21:08')!.toISOString()).toBe(
      '2026-12-09T19:08:00.000Z',
    );
    expect(parseBmwDateTime('09.12.2026 9:08 PM')!.toISOString()).toBe(
      '2026-12-09T19:08:00.000Z',
    );
    expect(parseBmwDateTime('Foarte lung text')).toBeNull();
  });
  it('uses summer time in July (UTC+3)', () => {
    expect(parseBmwDateTime('01.07.2026 10:00 a.m.')!.toISOString()).toBe(
      '2026-07-01T07:00:00.000Z',
    );
  });
});

describe('parseBmwChargingFile', () => {
  it('parses values, missing tokens and skips the footer', async () => {
    const buf = await buildFile([
      row('09.12.2026 09:08 p.m.', '129.636 km', 0.14, 1, '19 RON', '~ 16 kWh'),
      row('07.12.2026 07:46 p.m.', '129.536 km', 0.12, 1, '-- RON', '-- kWh'),
      row(
        '08.12.2026 06:11 p.m.',
        129560,
        '0,51',
        1,
        '~ 18,17 EUR',
        '~ 13,5 kWh',
      ),
      ['( * ) Costurile de încărcare calculate de funcția ... disclaimer'],
    ]);
    const f = await parseBmwChargingFile(buf);
    expect(f.file_vin_suffix).toBe('1160');
    expect(f.file_car_label).toBe('I3 (+ REX)');
    expect(f.period_label).toBe('decembrie 2026');
    expect(f.rows).toHaveLength(3);
    expect(f.rows[0]).toMatchObject({
      mileage: 129636,
      soc_start: 0.14,
      energy_kwh: 16,
      cost: 19,
      currency: 'RON',
      tariff_per_kwh: 1.4,
      duration_minutes: 420,
    });
    expect(f.rows[1]).toMatchObject({ energy_kwh: null, cost: null });
    expect(f.rows[2]).toMatchObject({
      mileage: 129560,
      soc_start: 0.51,
      energy_kwh: 13.5,
      cost: 18.17,
      currency: 'EUR',
    });
  });

  it('estimates capacity, energy and cost for missing rows', async () => {
    const buf = await buildFile([
      row('09.12.2026 09:08 p.m.', '129.636 km', 0.14, 1, '19 RON', '~ 16 kWh'),
      row('07.12.2026 07:46 p.m.', '129.536 km', 0.12, 1, '-- RON', '-- kWh'),
    ]);
    const f = await parseBmwChargingFile(buf);
    const cap = estimateBatteryCapacity(f.rows);
    expect(cap).toBeCloseTo(18.6, 1);
    const [, miss] = estimateRows(f.rows, cap);
    expect(miss.missing).toEqual(['energy_kwh', 'cost']);
    expect(miss.estimated_energy_kwh).toBeCloseTo(16.4, 1);
    expect(miss.estimated_cost).toBeCloseTo(22.96, 1);
  });

  it('flags zero-charge sessions', async () => {
    const f = await parseBmwChargingFile(
      await buildFile([
        row(
          '09.12.2026 09:08 p.m.',
          '129.636 km',
          0.14,
          1,
          '19 RON',
          '~ 16 kWh',
        ),
        row(
          '08.12.2026 09:08 p.m.',
          '129.600 km',
          0.32,
          0.32,
          '0 RON',
          '0 kWh',
        ),
        row(
          '07.12.2026 09:08 p.m.',
          '129.500 km',
          0.32,
          0.33,
          '-- RON',
          '-- kWh',
        ),
        row(
          '06.12.2026 09:08 p.m.',
          '129.400 km',
          0.1,
          0.9,
          '-- RON',
          '-- kWh',
        ),
      ]),
    );
    expect(f.rows.map(isNoEnergySession)).toEqual([false, true, true, false]);
  });

  it('rejects a sheet without data rows', async () => {
    await expect(
      parseBmwChargingFile(await buildFile([])),
    ).rejects.toMatchObject({ response: { code: BMW_IMPORT_NO_ROWS } });
  });

  const sample = process.env.BMW_SAMPLE;
  (sample ? it : it.skip)('parses the real sample (BMW_SAMPLE)', async () => {
    const f = await parseBmwChargingFile(fs.readFileSync(sample!));
    const cap = estimateBatteryCapacity(f.rows);
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({ ...f, rows: undefined, count: f.rows.length, cap }),
      '\n',
      estimateRows(f.rows, cap)
        .map((r) =>
          JSON.stringify([
            r.plugged_at.toISOString(),
            r.mileage,
            r.soc_start,
            r.soc_end,
            r.energy_kwh,
            r.cost,
            r.currency,
            r.tariff_per_kwh,
            r.duration_minutes,
            r.estimated_energy_kwh,
            r.estimated_cost,
            r.missing,
          ]),
        )
        .join('\n'),
    );
  });
});
