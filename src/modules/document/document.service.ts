import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Document } from '@prisma/client';
import { DocumentDto } from './dto/document.dto';
import { DocumentFileLinkDto } from './dto/document-file-link.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { AttachmentCleanupService } from '../storage/attachment-cleanup.service';
import { LocalUploadService } from '../storage/local-upload.service';
import { CreateDocumentDto } from './dto/create-document.dto';
import { UpdateDocumentDto } from './dto/update-document.dto';
import { ExchangeRateService } from '../exchange-rate/exchange-rate.service';
import { CarAccessService } from '../car-access/car-access.service';
import { SupplierService } from '../supplier/supplier.service';

/** The four columns that record a document price's RON equivalent. */
type PriceConversion = Pick<Document, 'premium_ron' | 'exchange_rate' | 'exchange_rate_date' | 'exchange_rate_source'>;

const NO_CONVERSION: PriceConversion = { premium_ron: null, exchange_rate: null, exchange_rate_date: null, exchange_rate_source: null };

@Injectable()
export class DocumentService {
    private readonly logger = new Logger(DocumentService.name);
    private readonly signedUrlExpiry: number;
    private readonly apiBaseUrl: string;

    constructor(
        private prisma: PrismaService,
        private storage: StorageService,
        private readonly localUploads: LocalUploadService,
        private readonly attachments: AttachmentCleanupService,
        private exchangeRates: ExchangeRateService,
        private carAccess: CarAccessService,
        private supplierService: SupplierService,
        config: ConfigService,
    ) {
        this.signedUrlExpiry = Number(config.get<string>('R2_SIGNED_URL_EXPIRY') ?? '3600');
        this.apiBaseUrl = (config.get<string>('API_BASE_URL') ?? '').replace(/\/+$/, '');
    }

    async createDocument(data: CreateDocumentDto, userId: number): Promise<DocumentDto> {
        await this.carAccess.assertHasAccess(data.car_id, userId);
        const supplierId = (await this.supplierService.resolveLinkedSupplierId(data.supplier_id, userId)) ?? null;
        const conversion = await this.convertPrice(
            data.premium ?? null, data.currency ?? null, data.exchange_rate ?? null,
            data.issue_date ? new Date(data.issue_date) : null,
        );
        const document = await this.prisma.document.create({
            data: {
                document_type: data.document_type,
                car_id: data.car_id,
                issue_date: data.issue_date ? new Date(data.issue_date) : null,
                expiry_date: data.expiry_date ? new Date(data.expiry_date) : null,
                provider: data.provider ?? null,
                policy_series: data.policy_series ?? null,
                policy_number: data.policy_number ?? null,
                premium: data.premium ?? null,
                currency: data.currency ?? null,
                bonus_malus_class: data.bonus_malus_class ?? null,
                status: data.status ?? 'Active',
                policyholder: data.policyholder ?? null,
                cnp_id: data.cnp_id ?? null,
                is_active: data.is_active ?? true,
                country: data.country ?? null,
                supplier_id: supplierId,
                ...conversion,
            },
        });
        return await this.toDocumentDto(document);
    }

    async getDocument(id: number, userId: number): Promise<DocumentDto | null> {
        const document = await this.prisma.document.findUnique({ where: { id } });
        if (!document) return null;
        await this.assertAccessOrNotFound(document.car_id, userId);
        return await this.toDocumentDto(document);
    }

    async updateDocument(id: number, data: UpdateDocumentDto, userId: number): Promise<DocumentDto> {
        const existing = await this.prisma.document.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException('Document not found');
        await this.assertAccessOrNotFound(existing.car_id, userId);
        const supplierId = await this.supplierService.resolveLinkedSupplierId(data.supplier_id, userId);

        const conversion = await this.recomputeConversionForUpdate(id, data);
        const document = await this.prisma.document.update({
            where: { id },
            data: {
                ...(data.document_type !== undefined && { document_type: data.document_type }),
                ...(data.car_id !== undefined && { car_id: data.car_id }),
                ...(data.issue_date !== undefined && { issue_date: data.issue_date ? new Date(data.issue_date) : null }),
                ...(data.expiry_date !== undefined && { expiry_date: data.expiry_date ? new Date(data.expiry_date) : null }),
                ...(data.provider !== undefined && { provider: data.provider }),
                ...(data.policy_series !== undefined && { policy_series: data.policy_series }),
                ...(data.policy_number !== undefined && { policy_number: data.policy_number }),
                ...(data.premium !== undefined && { premium: data.premium }),
                ...(data.currency !== undefined && { currency: data.currency }),
                ...(data.bonus_malus_class !== undefined && { bonus_malus_class: data.bonus_malus_class }),
                ...(data.status !== undefined && { status: data.status }),
                ...(data.policyholder !== undefined && { policyholder: data.policyholder }),
                ...(data.cnp_id !== undefined && { cnp_id: data.cnp_id }),
                ...(data.is_active !== undefined && { is_active: data.is_active }),
                ...(data.country !== undefined && { country: data.country }),
                ...(supplierId !== undefined && { supplier_id: supplierId }),
                ...conversion,
            },
        });
        return await this.toDocumentDto(document);
    }

    async deleteDocument(id: number, userId: number): Promise<DocumentDto> {
        const existing = await this.prisma.document.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException('Document not found');
        await this.assertAccessOrNotFound(existing.car_id, userId);

        const document = await this.prisma.document.delete({ where: { id } });
        await this.localUploads.removeUnreferenced([document.file_url]);
        await this.attachments.removeFor(['document'], [id]);
        return await this.toDocumentDto(document);
    }

    async getDocumentsByCarId(carId: number, userId: number): Promise<DocumentDto[]> {
        await this.carAccess.assertHasAccess(carId, userId);
        const documents = await this.prisma.document.findMany({ where: { car_id: carId } });
        return Promise.all(documents.map(d => this.toDocumentDto(d)));
    }

    async getAllDocumentsByUser(userId: number): Promise<DocumentDto[]> {
        const carIds = await this.carAccess.getAccessibleCarIds(userId);
        const documents = await this.prisma.document.findMany({
            where: { car_id: { in: carIds } },
        });
        return Promise.all(documents.map(d => this.toDocumentDto(d)));
    }

    /** Same access rule as the rest of this service, but Not Found instead of Forbidden — a
     * document's existence shouldn't be distinguishable from "no access" to someone probing ids. */
    private async assertAccessOrNotFound(carId: number, userId: number): Promise<void> {
        try {
            await this.carAccess.assertHasAccess(carId, userId);
        } catch {
            throw new NotFoundException('Document not found');
        }
    }

    async updateDocumentFile(id: number, file: Express.Multer.File, userId: number): Promise<DocumentDto> {
        const existing = await this.prisma.document.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException('Document not found');
        await this.assertAccessOrNotFound(existing.car_id, userId);

        const document = await this.prisma.document.update({
            where: { id },
            data: {
                file_url: `/uploads/documents/${file.filename}`,
                file_name: file.originalname,
                file_size: file.size,
            },
        });
        await this.localUploads.removeUnreferenced([existing.file_url]);
        return await this.toDocumentDto(document);
    }

    /**
     * A short-lived link to the document's attached file, resolved fresh on every
     * call — the `file_url` carried by DocumentDto is signed at read time and goes
     * stale in the frontend's cached state, so anything the user actually clicks
     * (preview, download) asks for a new one here.
     *
     * Access is checked against the car: the owner, or someone the car has been
     * shared with and who accepted the invitation.
     */
    async getFileLink(id: number, userId: number, download: boolean): Promise<DocumentFileLinkDto> {
        const document = await this.prisma.document.findUnique({ where: { id } });
        if (!document) throw new NotFoundException('Document not found');
        await this.assertAccessOrNotFound(document.car_id, userId);
        if (!document.file_url) throw new NotFoundException('This document has no file attached');

        const fileName = document.file_name ?? document.file_url.split('/').pop() ?? 'document';

        return {
            url: await this.buildFileLink(document.file_url, download ? fileName : undefined),
            file_name: fileName,
            file_size: document.file_size,
            expires_in: this.signedUrlExpiry,
        };
    }

    private async toDocumentDto(document: Document): Promise<DocumentDto> {
        return {
            id: document.id,
            document_type: document.document_type,
            car_id: document.car_id,
            issue_date: document.issue_date,
            expiry_date: document.expiry_date,
            provider: document.provider,
            policy_series: document.policy_series,
            policy_number: document.policy_number,
            premium: document.premium,
            currency: document.currency,
            bonus_malus_class: document.bonus_malus_class,
            status: document.status,
            policyholder: document.policyholder,
            cnp_id: document.cnp_id,
            file_url: await this.resolveFileUrl(document.file_url),
            file_name: document.file_name,
            file_size: document.file_size,
            is_active: document.is_active,
            country: document.country,
            premium_ron: document.premium_ron,
            exchange_rate: document.exchange_rate,
            exchange_rate_date: document.exchange_rate_date,
            exchange_rate_source: document.exchange_rate_source,
            supplier_id: document.supplier_id,
        };
    }

    /**
     * On update, the RON conversion is only touched when the price actually changes —
     * `premium`, `currency` or `exchange_rate` present in the payload AND different from
     * what's stored — so editing e.g. the provider never re-rates an old document to
     * today's rate. Returns undefined to leave the four columns alone.
     *
     * - premium removed → all four cleared.
     * - `exchange_rate` sent (and different) → MANUAL with that rate.
     * - `exchange_rate: null` sent → only counts as a change when the stored rate is
     *   MANUAL (i.e. "drop my override, use BNR"); a client that simply echoes null
     *   doesn't re-rate a BNR-converted document.
     * - only `premium` changed, same currency, a rate already stored → keep that
     *   rate/date/source and just recompute premium_ron (a typo fix on an old invoice
     *   shouldn't move it to today's rate). No stored rate → fresh lookup.
     * - currency changed → fresh lookup (MANUAL if a rate was sent, else latest BNR).
     */
    private async recomputeConversionForUpdate(id: number, data: UpdateDocumentDto): Promise<PriceConversion | undefined> {
        if (data.premium === undefined && data.currency === undefined && data.exchange_rate === undefined && data.issue_date === undefined) {
            return undefined;
        }

        const stored = await this.prisma.document.findUnique({ where: { id } });
        if (!stored) return undefined; // let the update itself raise not-found

        const premium = data.premium !== undefined ? data.premium : stored.premium;
        const currency = data.currency !== undefined ? data.currency : stored.currency;
        const issueDate = data.issue_date !== undefined ? (data.issue_date ? new Date(data.issue_date) : null) : stored.issue_date;

        const premiumChanged = data.premium !== undefined && data.premium !== stored.premium;
        const currencyChanged = data.currency !== undefined && normalizeCurrency(data.currency) !== normalizeCurrency(stored.currency);
        const rateChanged =
            data.exchange_rate !== undefined &&
            (data.exchange_rate === null
                ? stored.exchange_rate_source === 'MANUAL'
                : data.exchange_rate !== stored.exchange_rate);

        // The BNR rate depends on the transaction date, so moving that date re-rates a
        // BNR conversion (a manual rate is the user's own number and stays).
        const dateChanged =
            data.issue_date !== undefined &&
            dayKey(issueDate) !== dayKey(stored.issue_date) &&
            stored.exchange_rate_source !== 'MANUAL';

        if (!premiumChanged && !currencyChanged && !rateChanged && !dateChanged) return undefined;
        if (premium == null) return NO_CONVERSION;

        if (!currencyChanged && !rateChanged && !dateChanged && stored.exchange_rate != null) {
            return {
                premium_ron: roundMoney(premium * stored.exchange_rate),
                exchange_rate: stored.exchange_rate,
                exchange_rate_date: stored.exchange_rate_date,
                exchange_rate_source: stored.exchange_rate_source,
            };
        }

        const manualRate = data.exchange_rate != null
            ? data.exchange_rate
            : (!rateChanged && !currencyChanged && stored.exchange_rate_source === 'MANUAL' ? stored.exchange_rate : null);
        return this.convertPrice(premium, currency, manualRate, issueDate);
    }

    /**
     * RON equivalent of a price. RON (or no currency) → identity; otherwise the
     * client's manual rate, else the BNR rate in force on `transactionDate`
     * (the document's issue date; today when there is none). Never throws: if no rate can
     * be obtained the price is saved without a conversion (all four null).
     */
    private async convertPrice(
        premium: number | null,
        currency: string | null,
        manualRate: number | null,
        transactionDate: Date | null,
    ): Promise<PriceConversion> {
        if (premium == null) return NO_CONVERSION;

        const code = normalizeCurrency(currency);
        if (code === 'RON') {
            return { premium_ron: premium, exchange_rate: 1, exchange_rate_date: null, exchange_rate_source: null };
        }

        if (manualRate != null) {
            return {
                premium_ron: roundMoney(premium * manualRate),
                exchange_rate: manualRate,
                exchange_rate_date: transactionDate ?? startOfTodayUtc(),
                exchange_rate_source: 'MANUAL',
            };
        }

        // The rate in force on the day the money was paid — the document's issue
        // date — not the day it was typed in. No issue date → today.
        const bnr = await this.exchangeRates.getRonRate(code, transactionDate ?? new Date()).catch(() => null);
        if (!bnr) {
            this.logger.warn(`No RON exchange rate for ${code}; saving document price without conversion`);
            return NO_CONVERSION;
        }
        return {
            premium_ron: roundMoney(premium * bnr.rate),
            exchange_rate: bnr.rate,
            exchange_rate_date: bnr.date,
            exchange_rate_source: 'BNR',
        };
    }

    private resolveFileUrl(url: string | null): Promise<string | null> | string | null {
        if (!url) return url;
        if (url.startsWith('http')) return url;
        // Files uploaded before the R2 migration live on the backend's own disk,
        // served from /uploads — a path that only resolves against the API host,
        // not against the app (native builds have no host at all).
        if (url.startsWith('/')) return this.apiBaseUrl ? `${this.apiBaseUrl}${url}` : url;
        return this.storage.createPresignedGetUrl(url);
    }

    private buildFileLink(storedUrl: string, downloadFileName?: string): Promise<string> | string {
        if (storedUrl.startsWith('http')) return storedUrl;
        if (storedUrl.startsWith('/')) return this.apiBaseUrl ? `${this.apiBaseUrl}${storedUrl}` : storedUrl;
        return this.storage.createPresignedGetUrl(storedUrl, this.signedUrlExpiry, downloadFileName);
    }
}

function normalizeCurrency(currency: string | null | undefined): string {
    return currency?.trim().toUpperCase() || 'RON';
}

function roundMoney(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

function startOfTodayUtc(): Date {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** YYYY-MM-DD of a date (or null), for comparing calendar days regardless of time. */
function dayKey(d: Date | null | undefined): string | null {
    return d ? d.toISOString().slice(0, 10) : null;
}
