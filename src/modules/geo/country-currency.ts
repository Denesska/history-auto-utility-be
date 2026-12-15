/** ISO 3166-1 alpha-2 country code -> ISO 4217 currency code. */
const EUR_COUNTRIES = [
    'AT', 'BE', 'BG', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK',
    'AD', 'MC', 'SM', 'VA', 'ME', 'XK',
];

const COUNTRY_CURRENCY: Record<string, string> = {
    ...Object.fromEntries(EUR_COUNTRIES.map((c) => [c, 'EUR'])),
    RO: 'RON', MD: 'MDL', HU: 'HUF', PL: 'PLN', CZ: 'CZK', RS: 'RSD',
    CH: 'CHF', LI: 'CHF', GB: 'GBP', NO: 'NOK', SE: 'SEK', DK: 'DKK', IS: 'ISK',
    TR: 'TRY', UA: 'UAH', BA: 'BAM', MK: 'MKD', AL: 'ALL', GE: 'GEL', AM: 'AMD',
    AZ: 'AZN', BY: 'BYN', RU: 'RUB',
    US: 'USD', CA: 'CAD', AU: 'AUD', JP: 'JPY', CN: 'CNY', AE: 'AED', IL: 'ILS',
    EG: 'EGP', MA: 'MAD', TN: 'TND',
};

/** Currency for an ISO2 country code (case-insensitive), or null if unknown. */
export function currencyForCountry(code: string | null | undefined): string | null {
    if (!code) return null;
    return COUNTRY_CURRENCY[code.trim().toUpperCase()] ?? null;
}
