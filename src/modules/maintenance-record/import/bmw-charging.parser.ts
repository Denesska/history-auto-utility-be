import { BadRequestException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
// jszip is exceljs's own dependency; used only to normalise the package before loading (see normalizePackage).
import JSZip = require('jszip');

export const BMW_IMPORT_INVALID_FILE = 'BMW_IMPORT_INVALID_FILE';
export const BMW_IMPORT_NO_ROWS = 'BMW_IMPORT_NO_ROWS';
export const BMW_IMPORT_FILE_TOO_LARGE = 'BMW_IMPORT_FILE_TOO_LARGE';
export const BMW_IMPORT_MAX_ROWS = 500;
const TIME_ZONE = 'Europe/Bucharest';

export type BmwMissingField = 'energy_kwh' | 'cost';

export interface BmwParsedRow {
  plugged_at: Date;
  unplugged_at: Date | null;
  mileage: number | null;
  soc_start: number | null;
  soc_end: number | null;
  location_name: string | null;
  address: string | null;
  energy_kwh: number | null;
  cost: number | null;
  currency: string;
  tariff_per_kwh: number | null;
  duration_minutes: number | null;
}

export interface BmwParsedFile {
  file_vin_suffix: string | null;
  file_car_label: string | null;
  period_label: string | null;
  rows: BmwParsedRow[];
  skipped_rows: number;
}

export function bmwError(code: string): BadRequestException {
  return new BadRequestException({ statusCode: 400, code, message: code });
}

// ---------------------------------------------------------------- cell helpers

/** Cell value -> trimmed string ('' when empty). Handles rich text, formulas, hyperlinks, native dates/numbers. */
function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    const o = v as any;
    if (Array.isArray(o.richText))
      return o.richText
        .map((r: any) => r.text ?? '')
        .join('')
        .trim();
    if (o.result !== undefined) return cellText(o.result);
    if (o.text !== undefined) return cellText(o.text);
    return '';
  }
  return String(v).trim();
}

function isMissingToken(s: string): boolean {
  return s === '' || /^[-–—]+$/.test(s);
}

/** First number in a string; comma or dot decimals; "~" prefix and unit ignored. Thousands: "129.636" (3 digits after dot, no comma) handled by `parseIntegerKm`. */
function firstNumber(s: string): number | null {
  const m = s.replace(/\s/g, '').match(/-?\d+(?:[.,]\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Odometer: dot / comma / space are thousands separators ("129.636 km"). */
function parseOdometer(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  const s = cellText(v);
  if (isMissingToken(s)) return null;
  const digits = s.replace(/[^\d]/g, '');
  return digits ? parseInt(digits, 10) : null;
}

/** SoC as a 0..1 fraction; also accepts "14%" / 14 style (>1 treated as percent). */
function parseSoc(v: unknown): number | null {
  const s = cellText(v);
  if (isMissingToken(s)) return null;
  let n = typeof v === 'number' ? v : firstNumber(s);
  if (n == null) return null;
  if (s.includes('%') || n > 1) n /= 100;
  return n >= 0 && n <= 1 ? Math.round(n * 1000) / 1000 : null;
}

function parseAmount(v: unknown): {
  value: number | null;
  currency: string | null;
} {
  if (typeof v === 'number') return { value: v, currency: null };
  const s = cellText(v);
  return {
    value: firstNumber(s),
    currency: s.match(/[A-Za-z]{3}/)?.[0]?.toUpperCase() ?? null,
  };
}

function parseDurationMinutes(v: unknown): number | null {
  const s = cellText(v).toLowerCase();
  if (!/\d/.test(s)) return null;
  const h = s.match(/(\d+)\s*h/);
  const m = s.match(/(\d+)\s*m/);
  if (!h && !m) return null;
  return (h ? parseInt(h[1], 10) * 60 : 0) + (m ? parseInt(m[1], 10) : 0);
}

// ---------------------------------------------------------------- dates

/** Offset (ms) of Europe/Bucharest from UTC at the given UTC instant. */
function zoneOffsetMs(utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return (
    Date.UTC(
      g('year'),
      g('month') - 1,
      g('day'),
      g('hour'),
      g('minute'),
      g('second'),
    ) -
    Math.floor(utcMs / 1000) * 1000
  );
}

/** Wall-clock time in Europe/Bucharest -> the real instant. */
export function bucharestLocalToDate(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
): Date {
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  let utc = naive - zoneOffsetMs(naive);
  utc = naive - zoneOffsetMs(utc); // second pass settles DST edges
  return new Date(utc);
}

/** "09.12.2026 09:08 p.m." / "09/12/2026 21:08" / native Date -> Date (Bucharest local) or null. */
export function parseBmwDateTime(v: unknown): Date | null {
  if (v instanceof Date) {
    // exceljs yields native dates as UTC-of-the-serial; treat their wall clock as Bucharest local.
    return bucharestLocalToDate(
      v.getUTCFullYear(),
      v.getUTCMonth() + 1,
      v.getUTCDate(),
      v.getUTCHours(),
      v.getUTCMinutes(),
    );
  }
  const s = cellText(v);
  const m =
    s.match(
      /^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:[\s,T]+(\d{1,2})[:.](\d{2})(?::\d{2})?\s*([ap])\.?\s*m\.?)?(?:[\s,T]+(\d{1,2})[:.](\d{2}))?/i,
    ) ?? null;
  if (!m) return null;
  const day = +m[1],
    month = +m[2],
    year = +m[3];
  let hour = 0,
    min = 0;
  if (m[4] !== undefined) {
    hour = +m[4];
    min = +m[5];
    const pm = m[6].toLowerCase() === 'p';
    if (hour > 12 || hour < 1) {
      /* 24h value with stray marker: keep */
    } else if (pm && hour < 12) hour += 12;
    else if (!pm && hour === 12) hour = 0;
  } else if (m[7] !== undefined) {
    hour = +m[7];
    min = +m[8];
  }
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59)
    return null;
  return bucharestLocalToDate(year, month, day, hour, min);
}

// ---------------------------------------------------------------- file loading

/** Some exporters emit a package exceljs rejects (prefixed `x:` namespaces, BOM before the XML, no content-type
 * override for the workbook). Strip the BOM and namespace prefix from every XML part so exceljs can read it. */
async function normalizePackage(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files)) {
    if (!/\.(xml|rels)$/i.test(name)) continue;
    const text = await zip.file(name)!.async('string');
    zip.file(
      name,
      text
        .replace(/^\uFEFF/, '')
        .replace(/<(\/?)x:/g, '<$1')
        .replace(/xmlns:x=/g, 'xmlns='),
    );
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function loadSheet(buffer: Buffer): Promise<ExcelJS.Worksheet> {
  const tryLoad = async (buf: Buffer) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any); // exceljs typings predate generic Buffer<ArrayBufferLike>
    return wb.worksheets[0];
  };
  let sheet: ExcelJS.Worksheet | undefined;
  try {
    sheet = await tryLoad(buffer);
  } catch {
    try {
      sheet = await tryLoad(await normalizePackage(buffer));
    } catch {
      throw bmwError(BMW_IMPORT_INVALID_FILE);
    }
  }
  if (!sheet) throw bmwError(BMW_IMPORT_INVALID_FILE);
  return sheet;
}

// ---------------------------------------------------------------- main parser

export async function parseBmwChargingFile(
  buffer: Buffer,
): Promise<BmwParsedFile> {
  const sheet = await loadSheet(buffer);

  // Header block (rows 1..6): B2 period, B4 "I3 (+ REX) (*************1160)".
  const cellB = (r: number) => cellText(sheet.getRow(r).getCell(2).value);
  const period_label = cellB(2) || null;
  const carCell = cellB(4);
  let file_vin_suffix: string | null = null;
  let file_car_label: string | null = carCell || null;
  const vinMatch = carCell.match(/\(([^()]*)\)\s*$/);
  if (vinMatch && /[A-Za-z0-9]{4}\s*$/.test(vinMatch[1])) {
    file_vin_suffix = vinMatch[1].trim().slice(-4).toUpperCase();
    file_car_label = carCell.slice(0, vinMatch.index).trim() || null;
  }

  const rows: BmwParsedRow[] = [];
  let skipped = 0;
  let sawDataRow = false;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber < 5) return;
    const a = row.getCell(1).value;
    const plugged = parseBmwDateTime(a);
    if (!plugged) {
      // Header rows and the footer disclaimer are not data; a half-filled row (date-like text we can't parse) is.
      if (
        sawDataRow &&
        cellText(a) &&
        cellText(a).length < 40 &&
        /\d/.test(cellText(a))
      )
        skipped++;
      return;
    }
    sawDataRow = true;
    const c = (i: number) => row.getCell(i).value;
    const cost = parseAmount(c(9));
    const energy = parseAmount(c(10));
    const tariffText = cellText(c(12));
    rows.push({
      plugged_at: plugged,
      unplugged_at: parseBmwDateTime(c(4)),
      mileage: parseOdometer(c(2)),
      soc_start: parseSoc(c(3)),
      soc_end: parseSoc(c(5)),
      location_name:
        cellText(c(6)) && !isMissingToken(cellText(c(6)))
          ? cellText(c(6))
          : null,
      address:
        cellText(c(7)) && !isMissingToken(cellText(c(7)))
          ? cellText(c(7))
          : null,
      energy_kwh: energy.value,
      cost: cost.value,
      currency: cost.currency ?? 'RON',
      tariff_per_kwh: isMissingToken(tariffText)
        ? null
        : firstNumber(tariffText),
      duration_minutes: parseDurationMinutes(c(14)),
    });
  });

  if (!rows.length) throw bmwError(BMW_IMPORT_NO_ROWS);
  if (rows.length > BMW_IMPORT_MAX_ROWS)
    throw bmwError(BMW_IMPORT_INVALID_FILE);
  return {
    file_vin_suffix,
    file_car_label,
    period_label,
    rows,
    skipped_rows: skipped,
  };
}

// ---------------------------------------------------------------- estimation

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Sessions that charged nothing (0 kWh, no SoC gain, or a 0-minute plug-in with no data) — not worth importing. */
export function isNoEnergySession(r: BmwParsedRow): boolean {
  if (r.energy_kwh != null) return r.energy_kwh < 0.5;
  if (r.soc_start != null && r.soc_end != null)
    return r.soc_end - r.soc_start < 0.02;
  return r.duration_minutes === 0;
}

export interface BmwEstimatedRow extends BmwParsedRow {
  estimated_energy_kwh: number | null;
  estimated_cost: number | null;
  missing: BmwMissingField[];
}

/** Battery capacity = median(energy / ΔSoC) over rows with energy and ΔSoC >= 0.2; `override` wins when given. */
export function estimateBatteryCapacity(
  rows: BmwParsedRow[],
  override?: number | null,
): number | null {
  if (override != null && override > 0) return override;
  const samples: number[] = [];
  for (const r of rows) {
    if (
      r.energy_kwh == null ||
      r.energy_kwh <= 0 ||
      r.soc_start == null ||
      r.soc_end == null
    )
      continue;
    const d = r.soc_end - r.soc_start;
    if (d >= 0.2) samples.push(r.energy_kwh / d);
  }
  const m = median(samples);
  return m == null ? null : round1(m);
}

export function estimateRows(
  rows: BmwParsedRow[],
  capacity: number | null,
): BmwEstimatedRow[] {
  const ratios = rows
    .filter((r) => r.cost != null && r.energy_kwh != null && r.energy_kwh > 0)
    .map((r) => r.cost! / r.energy_kwh!);
  const fallbackTariff = median(ratios);
  return rows.map((r) => {
    const delta =
      r.soc_start != null && r.soc_end != null ? r.soc_end - r.soc_start : null;
    const estimated_energy_kwh =
      r.energy_kwh == null && capacity != null && delta != null && delta > 0
        ? round1(delta * capacity)
        : null;
    const tariff = r.tariff_per_kwh ?? fallbackTariff;
    const energyForCost = r.energy_kwh ?? estimated_energy_kwh;
    const estimated_cost =
      r.cost == null && energyForCost != null && tariff != null
        ? round2(energyForCost * tariff)
        : null;
    const missing: BmwMissingField[] = [];
    if (r.energy_kwh == null) missing.push('energy_kwh');
    if (r.cost == null) missing.push('cost');
    return { ...r, estimated_energy_kwh, estimated_cost, missing };
  });
}
