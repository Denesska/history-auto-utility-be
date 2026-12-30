/**
 * Pure helpers over the Journal's Tiptap JSON documents. Nothing here talks to the database or
 * to AI: it is what guarantees that an AI answer can never drop a photo, break formatting or —
 * for corrections — rewrite what the user said.
 */
export interface DocNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: DocNode[];
}

export type PhotoLayout = 'full' | 'half';

export interface PhotoRef {
  src: string;
  caption?: string;
}

const UPLOAD_PATH = /\/uploads\/blog\/([A-Za-z0-9][A-Za-z0-9._-]*)$/;

/** `/uploads/blog/<file>` for any spelling of a journal upload (relative or absolute), else null. */
export function toUploadPath(src: string | null | undefined): string | null {
  const match = typeof src === 'string' ? UPLOAD_PATH.exec(src) : null;
  return match ? `/uploads/blog/${match[1]}` : null;
}

const photoKey = (src: string): string => toUploadPath(src) ?? src;

const isTextBlock = (node: DocNode): boolean =>
  !!node.content?.some((child) => child.type === 'text');

function walk(node: DocNode, visit: (n: DocNode) => void): void {
  visit(node);
  node.content?.forEach((child) => walk(child, visit));
}

export function plainText(doc: DocNode | null | undefined): string {
  if (!doc) return '';
  const lines: string[] = [];
  walk(doc, (node) => {
    if (!isTextBlock(node)) return;
    lines.push(
      node
        .content!.map((c) =>
          c.type === 'text'
            ? (c.text ?? '')
            : c.type === 'hardBreak'
              ? '\n'
              : '',
        )
        .join(''),
    );
  });
  return lines.join('\n').trim();
}

export function excerptOf(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}

export function imagesIn(doc: DocNode | null | undefined): PhotoRef[] {
  const found: PhotoRef[] = [];
  if (!doc) return found;
  walk(doc, (node) => {
    const src = node.attrs?.['src'];
    if (node.type !== 'image' || typeof src !== 'string') return;
    const caption = node.attrs?.['title'];
    found.push({
      src,
      caption: typeof caption === 'string' && caption ? caption : undefined,
    });
  });
  return found;
}

// ── Corrections ──────────────────────────────────────────────────────

export interface TextBlock {
  id: number;
  segments: string[];
}

/** Every paragraph/heading with text, split exactly where its formatting changes. */
export function textBlocks(doc: DocNode): TextBlock[] {
  const blocks: TextBlock[] = [];
  walk(doc, (node) => {
    if (!isTextBlock(node)) return;
    blocks.push({
      id: blocks.length,
      segments: node
        .content!.filter((c) => c.type === 'text')
        .map((c) => c.text ?? ''),
    });
  });
  return blocks;
}

/** Comparison form: diacritics, case and punctuation are free to change in a correction. */
function skeleton(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(
        Math.min(
          prev[j] + 1,
          row[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    prev = row;
  }
  return prev[b.length];
}

const MAX_COMPARED_CHARS = 5000;

/**
 * True when `after` is the same text with spelling/grammar fixes. This is the server-side guarantee
 * that "correct my mistakes" cannot turn into AI-written content (which personal entries must never get).
 */
export function isMinorEdit(before: string, after: string): boolean {
  if (
    before.length > MAX_COMPARED_CHARS ||
    after.length > MAX_COMPARED_CHARS * 1.2
  )
    return false;
  const a = skeleton(before);
  const b = skeleton(after);
  return editDistance(a, b) <= Math.max(4, Math.round(a.length * 0.2));
}

export interface TextChange {
  before: string;
  after: string;
}

/** Applies corrected segments to a copy of the document; a block that fails validation is left as it was. */
export function applyCorrections(
  doc: DocNode,
  corrected: TextBlock[],
): { doc: DocNode; changes: TextChange[] } {
  const copy = structuredClone(doc);
  const byId = new Map(corrected.map((b) => [b.id, b.segments]));
  const changes: TextChange[] = [];
  let id = 0;
  walk(copy, (node) => {
    if (!isTextBlock(node)) return;
    const segments = byId.get(id++);
    const nodes = node.content!.filter((c) => c.type === 'text');
    if (!segments || segments.length !== nodes.length) return;
    // Tiptap rejects empty text nodes.
    if (segments.some((s) => typeof s !== 'string' || s.length === 0)) return;
    const before = nodes.map((n) => n.text ?? '').join('');
    const after = segments.join('');
    if (before === after || !isMinorEdit(before, after)) return;
    nodes.forEach((n, i) => (n.text = segments[i]));
    changes.push({ before, after });
  });
  return { doc: copy, changes };
}

// ── Photo layout ─────────────────────────────────────────────────────

export function imageNode(
  src: string,
  caption?: string,
  layout: PhotoLayout = 'full',
): DocNode {
  return {
    type: 'image',
    attrs: {
      src: toUploadPath(src) ?? src,
      alt: caption ?? '',
      title: caption || null,
      layout,
    },
  };
}

/** One photo spans the column; several shown together sit two by two (an odd last one spans it). */
export function photoGroup(photos: PhotoRef[]): DocNode[] {
  const paired = photos.length - (photos.length % 2);
  return photos.map((p, i) =>
    imageNode(p.src, p.caption, i < paired ? 'half' : 'full'),
  );
}

function withoutImages(node: DocNode): DocNode | null {
  if (node.type === 'image') return null;
  if (!node.content) return node;
  const content = node.content
    .map(withoutImages)
    .filter((c): c is DocNode => c !== null);
  // A list item / quote that only held a photo must not stay behind empty.
  if (
    !content.length &&
    node.content.length &&
    node.type !== 'paragraph' &&
    node.type !== 'doc'
  )
    return null;
  return { ...node, content };
}

export interface Placement {
  photos: number[];
  /** Index of the text block (top level) after which the photos go; -1 = before the first one. */
  after_block: number;
}

/** Top-level blocks of a document once all images are taken out — what the AI is asked to place photos between. */
export function textOnlyBlocks(doc: DocNode): DocNode[] {
  return (withoutImages(doc)?.content ?? []).filter(
    (b) => !(b.type === 'paragraph' && !b.content?.length),
  );
}

/**
 * Rebuilds the document with `photos` placed where `placements` say. Photos already in the text are
 * moved, never lost, and any photo the placements forget is appended at the end.
 */
export function applyPlacements(
  doc: DocNode,
  photos: PhotoRef[],
  placements: Placement[],
): DocNode {
  const all = mergePhotos(imagesIn(doc), photos);
  const blocks = textOnlyBlocks(doc);
  const used = new Set<number>();
  const slots = new Map<number, PhotoRef[]>();
  for (const placement of placements) {
    const after = Math.max(
      -1,
      Math.min(blocks.length - 1, Math.trunc(placement.after_block)),
    );
    for (const index of placement.photos ?? []) {
      if (!all[index] || used.has(index)) continue;
      used.add(index);
      slots.set(after, [...(slots.get(after) ?? []), all[index]]);
    }
  }
  const content: DocNode[] = [...photoGroup(slots.get(-1) ?? [])];
  blocks.forEach((block, i) =>
    content.push(block, ...photoGroup(slots.get(i) ?? [])),
  );
  content.push(...photoGroup(all.filter((_, i) => !used.has(i))));
  return { type: 'doc', content };
}

/** Union by file, keeping the first (captioned) occurrence — the order photo indexes refer to. */
export function mergePhotos(...lists: PhotoRef[][]): PhotoRef[] {
  const byKey = new Map<string, PhotoRef>();
  for (const photo of lists.flat()) {
    const key = photoKey(photo.src);
    const known = byKey.get(key);
    if (!known) byKey.set(key, { ...photo });
    else if (!known.caption && photo.caption) known.caption = photo.caption;
  }
  return [...byKey.values()];
}

export const samePhoto = (a: string, b: string): boolean =>
  photoKey(a) === photoKey(b);

// ── Generated posts ──────────────────────────────────────────────────

export interface GeneratedBlock {
  type: 'paragraph' | 'heading' | 'list' | 'quote' | 'photos';
  text?: string;
  items?: string[];
  photos?: number[];
}

const ENTRY_LINK = /\[\[\s*(?:entry:)?\s*(\d+)\s*\|([^\]]+)\]\]/g;

/** Inline text with `[[<entry id>|words]]` references turned into links to those earlier entries. */
export function inlineContent(
  text: string,
  allowedIds: Set<number>,
  linked: Set<number>,
): DocNode[] {
  const nodes: DocNode[] = [];
  const push = (value: string, marks?: DocNode['marks']) => {
    if (value)
      nodes.push({ type: 'text', text: value, ...(marks ? { marks } : {}) });
  };
  let last = 0;
  for (const match of text.matchAll(ENTRY_LINK)) {
    push(text.slice(last, match.index));
    const id = Number(match[1]);
    if (allowedIds.has(id)) {
      linked.add(id);
      push(match[2], [{ type: 'link', attrs: { href: `/main/blog/${id}` } }]);
    } else {
      push(match[2]);
    }
    last = match.index! + match[0].length;
  }
  push(text.slice(last));
  return nodes;
}

export function blocksToDoc(
  blocks: GeneratedBlock[],
  photos: PhotoRef[],
  allowedIds: Set<number>,
): { doc: DocNode; linkedEntryIds: number[] } {
  const linked = new Set<number>();
  const used = new Set<number>();
  const content: DocNode[] = [];
  const paragraph = (text: string): DocNode => ({
    type: 'paragraph',
    content: inlineContent(text, allowedIds, linked),
  });

  for (const block of blocks) {
    const text = block.text?.trim() ?? '';
    if (block.type === 'photos') {
      const group: PhotoRef[] = [];
      (block.photos ?? []).forEach((index) => {
        if (!photos[index] || used.has(index)) return;
        used.add(index);
        group.push(photos[index]);
      });
      content.push(...photoGroup(group));
    } else if (block.type === 'list') {
      const items = (block.items ?? []).map((i) => i.trim()).filter(Boolean);
      if (items.length) {
        content.push({
          type: 'bulletList',
          content: items.map((i) => ({
            type: 'listItem',
            content: [paragraph(i)],
          })),
        });
      }
    } else if (!text) {
      continue;
    } else if (block.type === 'heading') {
      content.push({
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: text.replace(ENTRY_LINK, '$2') }],
      });
    } else if (block.type === 'quote') {
      content.push({ type: 'blockquote', content: [paragraph(text)] });
    } else {
      content.push(paragraph(text));
    }
  }
  content.push(...photoGroup(photos.filter((_, i) => !used.has(i))));
  return { doc: { type: 'doc', content }, linkedEntryIds: [...linked] };
}
