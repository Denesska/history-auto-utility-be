export type TripReceiptLang = 'ro' | 'en' | 'ru';

const LANG_NAMES: Record<TripReceiptLang, string> = {
  ro: 'Romanian',
  en: 'English',
  ru: 'Russian',
};

/** Bump when the prompt changes in a way that should invalidate cached extraction results. */
export const TRIP_RECEIPT_PROMPT_VERSION = 'v1';

const DESCRIPTION_EXAMPLES: Record<TripReceiptLang, string[]> = {
  ro: [
    'Cină la Trattoria Roma',
    'Hotel Continental – 2 nopți',
    'Combustibil – OMV',
  ],
  en: [
    'Dinner at Trattoria Roma',
    'Hotel Continental – 2 nights',
    'Fuel – OMV',
  ],
  ru: ['Ужин в Trattoria Roma', 'Hotel Continental – 2 ночи', 'Топливо – OMV'],
};

export function buildTripReceiptSystemInstruction(
  lang: TripReceiptLang,
): string {
  return `You are a receipt data extractor for road-trip expenses. Write ALL free text you generate (description and warnings) in ${LANG_NAMES[lang]}, even when the receipt is in another language. Merchant and city names are copied as printed.`;
}

export function buildTripReceiptPrompt(
  lang: TripReceiptLang,
  currencyHint: string | null,
): string {
  const examples = DESCRIPTION_EXAMPLES[lang].map((e) => `"${e}"`).join(', ');
  const hint = currencyHint
    ? `The user is currently located where the local currency is ${currencyHint}. Use this ONLY as a tie-breaker when the currency is genuinely ambiguous (e.g. a bare "$" or "kr"); never override a currency that is printed or clearly implied by the receipt.`
    : 'No location currency hint was provided.';

  return `OUTPUT LANGUAGE RULE: the "description" and "warnings" MUST be written in ${LANG_NAMES[lang]}.

You extract data from ONE attached photo or PDF of a receipt/bill from a road trip: hotel invoice, restaurant bill, fuel receipt, toll/vignette ticket, parking ticket, museum/activity ticket or shop receipt. Documents may be in any language.
Today is ${new Date().toISOString().slice(0, 10)}.
${hint}

Rules:
- NEVER invent values. Use null for anything not printed or not reliably inferable. Do not guess.
- detected = false (and everything else null/empty) when the file is not a readable receipt/bill.
- category: FUEL (fuel/charging), ACCOMMODATION (hotel, hostel, rental apartment), FOOD (restaurant, cafe, groceries for eating), TOLLS (tolls, vignettes, ferries/bridges), PARKING, FINES (traffic or parking fines, penalties), ACTIVITIES (museums, tickets, tours, entertainment), SHOPPING (shops, souvenirs), OTHER.
- amount: the FINAL TOTAL PAID, including VAT and tip when shown. Not a subtotal, not the VAT amount, not the amount handed over or change. Decimal number with a dot.
- currency: ISO 4217 code. Take it from the printed code/symbol; otherwise infer it from the country of the merchant.
- date: YYYY-MM-DD, the date of the purchase/stay end (for hotels, the invoice date or check-out). Receipts may print DD.MM.YYYY or MM/DD/YYYY: disambiguate using the country (US/CA/PH commonly MM/DD, most others DD/MM) and by which value cannot be a month. If still ambiguous, pick the most plausible and add a warning. time: HH:mm 24h, only if printed.
- merchant_name: the business name as printed.
- description: a short human title in ${LANG_NAMES[lang]}, e.g. ${examples}. Max ~60 characters.
- fuel_liters: litres (or kWh for charging) only for FUEL receipts, else null.
- city and country_code (ISO 3166-1 alpha-2): from the merchant address, VAT/tax id prefix, phone prefix or currency/language clues; null when not inferable.
- confidence: 0..1 overall reliability of the extraction.
- warnings: short notes about anything uncertain (ambiguous date, unreadable total, multiple totals, partially cut-off receipt). Empty array if none.

Return ONLY the JSON object matching the schema.`;
}
