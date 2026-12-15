export const TRIP_RECEIPT_CATEGORIES = ['FUEL', 'ACCOMMODATION', 'FOOD', 'TOLLS', 'PARKING', 'FINES', 'ACTIVITIES', 'SHOPPING', 'OTHER'] as const;
export type TripReceiptCategory = (typeof TRIP_RECEIPT_CATEGORIES)[number];

/** Raw model output, before server-side normalisation. */
export interface RawTripReceiptExtraction {
    detected?: boolean;
    category?: string | null;
    date?: string | null;
    time?: string | null;
    merchant_name?: string | null;
    description?: string | null;
    amount?: number | null;
    currency?: string | null;
    fuel_liters?: number | null;
    city?: string | null;
    country_code?: string | null;
    confidence?: number;
    warnings?: string[];
}
