import {
  DupFacts,
  chooseCandidate,
  classifyDuplicate,
  mergeNotes,
} from './expense-duplicate.rules';

const base: DupFacts = {
  amount: 300,
  at: new Date('2026-12-15T00:00:00Z'),
  timeKnown: false,
  liters: null,
  kwh: null,
  mileage: null,
  lat: null,
  lng: null,
  place: null,
};
const f = (o: Partial<DupFacts> = {}): DupFacts => ({ ...base, ...o });

describe('classifyDuplicate', () => {
  it('none: different day', () => {
    expect(
      classifyDuplicate(f(), f({ at: new Date('2026-12-16T00:00:00Z') }))
        .verdict,
    ).toBe('none');
  });
  it('none: amount differs by more than 1%', () => {
    expect(classifyDuplicate(f(), f({ amount: 310 })).verdict).toBe('none');
  });
  it('unsure: same day and amount, nothing else on both sides', () => {
    expect(
      classifyDuplicate(f(), f({ amount: 301, liters: 40, mileage: 1000 }))
        .verdict,
    ).toBe('unsure');
  });
  it('sure: liters match', () => {
    expect(
      classifyDuplicate(f({ liters: 40 }), f({ liters: 40.2 })).verdict,
    ).toBe('sure');
  });
  it('none: liters conflict', () => {
    expect(
      classifyDuplicate(
        f({ liters: 40, mileage: 1000 }),
        f({ liters: 45, mileage: 1000 }),
      ).verdict,
    ).toBe('none');
  });
  it('sure: times within 30 min; neutral 30-60; conflict beyond 60', () => {
    const t = (min: number) =>
      f({ timeKnown: true, at: new Date(Date.UTC(2026, 11, 15, 10, min)) });
    expect(classifyDuplicate(t(0), t(25)).verdict).toBe('sure');
    expect(classifyDuplicate(t(0), t(45)).verdict).toBe('unsure');
    expect(classifyDuplicate(t(0), t(61)).verdict).toBe('none');
  });
  it('time ignored when one side has no known time', () => {
    expect(
      classifyDuplicate(
        f({ timeKnown: true, at: new Date('2026-12-15T08:00:00Z') }),
        f(),
      ).verdict,
    ).toBe('unsure');
  });
  it('mileage within 50 km corroborates, further conflicts', () => {
    expect(
      classifyDuplicate(f({ mileage: 1000 }), f({ mileage: 1030 })).verdict,
    ).toBe('sure');
    expect(
      classifyDuplicate(f({ mileage: 1000 }), f({ mileage: 1100 })).verdict,
    ).toBe('none');
  });
  it('location by coordinates: <=1 km sure, 1-5 km unsure, >5 km none', () => {
    const at = (lng: number) => f({ lat: 44.4, lng });
    expect(classifyDuplicate(at(26.1), at(26.105)).verdict).toBe('sure');
    expect(classifyDuplicate(at(26.1), at(26.15)).verdict).toBe('unsure');
    expect(classifyDuplicate(at(26.1), at(26.3)).verdict).toBe('none');
  });
  it('location by name when there are no coordinates', () => {
    expect(
      classifyDuplicate(f({ place: 'Sofia' }), f({ place: 'OMV Sofia' }))
        .verdict,
    ).toBe('sure');
    expect(
      classifyDuplicate(f({ place: 'Sofia' }), f({ place: 'Plovdiv' })).verdict,
    ).toBe('none');
  });
});

describe('chooseCandidate', () => {
  const c = (
    verdict: 'sure' | 'unsure' | 'none',
    score: number,
    id: number,
  ) => ({ verdict, score, id });
  it('null without live candidates', () => {
    expect(chooseCandidate([c('none', Infinity, 1)])).toBeNull();
  });
  it('the single sure one wins over closer unsure ones', () => {
    expect(chooseCandidate([c('unsure', 0, 1), c('sure', 5, 2)])).toMatchObject(
      { id: 2, verdict: 'sure' },
    );
  });
  it('several sure -> closest, asked', () => {
    expect(chooseCandidate([c('sure', 3, 1), c('sure', 1, 2)])).toMatchObject({
      id: 2,
      verdict: 'unsure',
    });
  });
  it('only unsure -> closest, asked', () => {
    expect(
      chooseCandidate([c('unsure', 3, 1), c('unsure', 2, 2)]),
    ).toMatchObject({ id: 2, verdict: 'unsure' });
  });
});

describe('mergeNotes', () => {
  it('appends different notes, keeps equal/empty ones', () => {
    expect(mergeNotes('a', 'b')).toBe('a\nb');
    expect(mergeNotes('a', 'a')).toBe('a');
    expect(mergeNotes(null, 'b')).toBe('b');
    expect(mergeNotes('a', null)).toBe('a');
  });
});
