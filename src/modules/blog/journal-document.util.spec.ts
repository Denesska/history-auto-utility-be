import {
  applyCorrections,
  applyPlacements,
  blocksToDoc,
  DocNode,
  excerptOf,
  imagesIn,
  isMinorEdit,
  plainText,
  textBlocks,
  toUploadPath,
} from './journal-document.util';

const text = (value: string, bold = false): DocNode => ({
  type: 'text',
  text: value,
  ...(bold ? { marks: [{ type: 'bold' }] } : {}),
});
const p = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const img = (src: string, title?: string): DocNode => ({
  type: 'image',
  attrs: { src, title: title ?? null },
});
const doc = (...content: DocNode[]): DocNode => ({ type: 'doc', content });

describe('journal document helpers', () => {
  it('reads upload paths from relative and absolute URLs only', () => {
    expect(toUploadPath('/uploads/blog/a.jpg')).toBe('/uploads/blog/a.jpg');
    expect(toUploadPath('https://dev.denhau.ro/uploads/blog/a.jpg')).toBe(
      '/uploads/blog/a.jpg',
    );
    expect(toUploadPath('/uploads/blog/../../.env')).toBeNull();
    expect(toUploadPath('/uploads/documents/a.pdf')).toBeNull();
  });

  it('extracts plain text block by block', () => {
    expect(
      plainText(
        doc(
          p(text('Am schimbat '), text('uleiul', true)),
          img('/uploads/blog/a.jpg'),
          p(text('Gata.')),
        ),
      ),
    ).toBe('Am schimbat uleiul\nGata.');
  });

  it('cuts excerpts at a word boundary', () => {
    expect(excerptOf('unu doi trei patru cinci', 14)).toBe('unu doi trei…');
  });

  describe('corrections', () => {
    const original = doc(
      p(text('am schimbat '), text('uleiu', true), text(' si filtru.')),
      img('/uploads/blog/a.jpg'),
    );

    it('fixes spelling while keeping formatting and photos', () => {
      const result = applyCorrections(original, [
        { id: 0, segments: ['Am schimbat ', 'uleiul', ' și filtrul.'] },
      ]);
      expect(result.changes).toEqual([
        {
          before: 'am schimbat uleiu si filtru.',
          after: 'Am schimbat uleiul și filtrul.',
        },
      ]);
      expect(result.doc.content![0].content![1]).toEqual(text('uleiul', true));
      expect(result.doc.content![1]).toEqual(original.content![1]);
      expect(textBlocks(original)[0].segments[1]).toBe('uleiu');
    });

    it('refuses an answer that rewrites or extends the text', () => {
      const result = applyCorrections(original, [
        {
          id: 0,
          segments: [
            'Astăzi, într-o dimineață frumoasă, am schimbat ',
            'uleiul',
            ' motorului cu mare grijă.',
          ],
        },
      ]);
      expect(result.changes).toEqual([]);
      expect(result.doc).toEqual(original);
    });

    it('refuses a different number of segments or an empty one', () => {
      expect(
        applyCorrections(original, [
          { id: 0, segments: ['Am schimbat uleiul și filtrul.'] },
        ]).changes,
      ).toEqual([]);
      expect(
        applyCorrections(original, [
          { id: 0, segments: ['Am schimbat uleiul', '', ' și filtrul.'] },
        ]).changes,
      ).toEqual([]);
    });

    it('treats restored diacritics as free', () => {
      expect(
        isMinorEdit(
          'masina mea si inca o intrebare',
          'Mașina mea și încă o întrebare.',
        ),
      ).toBe(true);
    });
  });

  describe('photo placement', () => {
    const source = doc(
      p(text('unu')),
      img('https://dev.denhau.ro/uploads/blog/a.jpg', 'Motor'),
      p(text('doi')),
    );

    it('never loses a photo, even when the placements forget or repeat one', () => {
      const result = applyPlacements(
        source,
        [
          { src: '/uploads/blog/a.jpg' },
          { src: '/uploads/blog/b.jpg' },
          { src: '/uploads/blog/c.jpg' },
        ],
        [{ photos: [1, 1, 99], after_block: 0 }],
      );
      expect(imagesIn(result).map((i) => i.src)).toEqual([
        '/uploads/blog/b.jpg',
        '/uploads/blog/a.jpg',
        '/uploads/blog/c.jpg',
      ]);
      expect(imagesIn(result)[1].caption).toBe('Motor');
      expect(plainText(result)).toBe('unu\ndoi');
    });

    it('pairs photos placed together', () => {
      const result = applyPlacements(
        doc(p(text('unu'))),
        [{ src: '/uploads/blog/a.jpg' }, { src: '/uploads/blog/b.jpg' }],
        [{ photos: [0, 1], after_block: 50 }],
      );
      expect(result.content!.slice(1).map((n) => n.attrs!['layout'])).toEqual([
        'half',
        'half',
      ]);
    });
  });

  describe('generated posts', () => {
    it('links only to the entries it was given and keeps every photo', () => {
      const { doc: built, linkedEntryIds } = blocksToDoc(
        [
          {
            type: 'paragraph',
            text: 'Continui [[12|lucrarea la prag]] și [[entry:99|altceva]].',
          },
          { type: 'photos', photos: [0], captions: ['written by AI'] } as never,
          { type: 'list', items: ['grund', ' '] },
        ],
        [
          { src: '/uploads/blog/a.jpg', caption: 'Pragul' },
          { src: '/uploads/blog/b.jpg' },
        ],
        new Set([12]),
      );
      expect(linkedEntryIds).toEqual([12]);
      expect(built.content![0].content![1].marks).toEqual([
        { type: 'link', attrs: { href: '/main/blog/12' } },
      ]);
      expect(plainText(built)).toContain('altceva');
      expect(imagesIn(built).map((i) => i.src)).toEqual([
        '/uploads/blog/a.jpg',
        '/uploads/blog/b.jpg',
      ]);
      // Captions are the author's only.
      expect(imagesIn(built).map((i) => i.caption)).toEqual([
        'Pragul',
        undefined,
      ]);
    });
  });
});
