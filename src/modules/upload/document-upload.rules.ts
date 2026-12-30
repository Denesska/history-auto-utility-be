import { BadRequestException } from '@nestjs/common';

/** Document type for any personal file the user wants to keep on a car. */
export const OTHER_DOCUMENT_TYPE = 'OTHER';

export const MAX_OTHER_SIZE = 5 * 1024 * 1024; // 5 MB, images and PDF included

/** Office/text formats only an OTHER document accepts, with the extensions each may carry. Never macro formats. */
export const OTHER_EXTRA_MIME_TYPES: Record<string, string[]> = {
  'application/msword': ['doc'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': [
    'docx',
  ],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.ms-powerpoint': ['ppt'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': [
    'pptx',
  ],
  'application/vnd.oasis.opendocument.text': ['odt'],
  'application/vnd.oasis.opendocument.spreadsheet': ['ods'],
  'application/rtf': ['rtf'],
  'text/plain': ['txt'],
  'text/csv': ['csv'],
};

const BASE_OTHER_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];

const ATTACHMENT_ONLY = new RegExp(
  `\\.(${Object.values(OTHER_EXTRA_MIME_TYPES).flat().join('|')})$`,
  'i',
);

/** Office/text files are never rendered by the browser: their links must download them. */
export function isAttachmentOnly(fileName: string): boolean {
  return ATTACHMENT_ONLY.test(fileName);
}

export function tooLargeForOther(): BadRequestException {
  return new BadRequestException(
    `File exceeds maximum allowed size of ${MAX_OTHER_SIZE / 1024 / 1024} MB`,
  );
}

/** Type, extension and size rules of a file attached to an OTHER document. */
export function assertOtherFile(
  mimeType: string,
  fileName: string,
  size: number,
): void {
  const extensions = OTHER_EXTRA_MIME_TYPES[mimeType];
  if (!extensions && !BASE_OTHER_MIME_TYPES.includes(mimeType)) {
    throw new BadRequestException(`Unsupported MIME type: ${mimeType}`);
  }
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  if (extensions && !extensions.includes(extension)) {
    throw new BadRequestException(
      `File extension does not match MIME type ${mimeType}`,
    );
  }
  if (size > MAX_OTHER_SIZE) throw tooLargeForOther();
}
