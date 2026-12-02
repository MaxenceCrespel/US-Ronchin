import { survivedAWinter } from './survivant-hiver';

const session = (id: string, date: string, cancelled = false) => ({ id, date, cancelled });
const winter = [
  session('dec1', '2026-12-01'),
  session('dec8', '2026-12-08'),
  session('dec22', '2026-12-22', true),
  session('jan5', '2027-01-05'),
  session('jan26', '2027-01-26'),
];
const all = new Set(['dec1', 'dec8', 'jan5', 'jan26']);

describe('survivedAWinter', () => {
  it('is not earned during the winter, even after a perfect start', () => {
    expect(survivedAWinter(winter, new Set(['dec1']), '2026-12-02')).toBe(false);
    expect(survivedAWinter(winter, all, '2027-01-31')).toBe(false);
  });

  it('is earned from February 1st when every non-cancelled session was attended', () => {
    expect(survivedAWinter(winter, all, '2027-02-01')).toBe(true);
  });

  it('is not earned with a single missed session', () => {
    expect(survivedAWinter(winter, new Set(['dec1', 'dec8', 'jan5']), '2027-03-01')).toBe(false);
  });

  it('judges each winter on its own and ignores other months', () => {
    const sessions = [
      ...winter,
      session('dec25', '2025-12-09'),
      session('jan26b', '2026-01-13'),
      session('nov', '2026-11-24'),
    ];
    // Missed a session of the 2025 winter and the November one, but did all of 2026's.
    expect(survivedAWinter(sessions, all, '2027-02-01')).toBe(true);
    expect(survivedAWinter(sessions, all, '2026-12-02')).toBe(false);
  });

  it('needs at least one session in the winter', () => {
    expect(survivedAWinter([session('nov', '2026-11-24')], new Set(['nov']), '2027-02-01')).toBe(false);
  });
});
