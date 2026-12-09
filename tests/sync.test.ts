import { describe, expect, it } from 'vitest';
import { activeSession, applyCredit, claimOpenSession, dailyCounts, endExpiredSession, initialData, mergeData, parseData, sameShared, type Data, type Session } from '../src/model';

const day = '2026-12-09';
function session(id: string, device: string | undefined, counts: number, endedAt: string | null = null): Session {
  return { id, startedAt: `2026-12-09T${id === 'a' ? '18' : '19'}:00:00.000Z`, endedAt, ...(device ? { device } : {}), days: { [day]: { added: counts, net: counts } } };
}
function data(...sessions: Session[]): Data { return { ...initialData(), sessions }; }
// Simulates a sync round: each computer merges what the other saved.
function settle(mini: Data, book: Data): [Data, Data] {
  for (let round = 0; round < 4; round++) {
    const nextBook = mergeData(book, structuredClone(mini), 'book');
    const nextMini = mergeData(mini, structuredClone(nextBook), 'mini');
    if (sameShared(nextMini, mini) && sameShared(nextBook, book)) return [nextMini, nextBook];
    [mini, book] = [nextMini, nextBook];
  }
  throw new Error('sync did not settle');
}

describe('syncing between computers', () => {
  it('keeps both computers’ sessions and adds them into one daily total', () => {
    const [mini, book] = settle(data(session('a', 'mini', 120)), data(session('b', 'book', 80)));
    expect(dailyCounts(mini, day).added).toBe(200);
    expect(dailyCounts(book, day).added).toBe(200);
    expect(activeSession(mini, 'mini')?.id).toBe('a');
    expect(activeSession(book, 'book')?.id).toBe('b');
    expect(() => parseData(mini)).not.toThrow();
  });
  it('keeps local counts for an own session and synced counts for another computer’s', () => {
    const mini = data(session('a', 'mini', 10));
    const book = mergeData(data(), structuredClone(mini), 'book');
    applyCredit(mini, { sessionId: 'a', day, added: 15, net: 15 });
    // The MacBook's older copy of the Mac mini session must not win.
    expect(dailyCounts(mergeData(mini, book, 'mini'), day).added).toBe(25);
    expect(dailyCounts(mergeData(book, mini, 'book'), day).added).toBe(25);
  });
  it('never credits or expires another computer’s open session', () => {
    const book = mergeData(data(), data(session('a', 'mini', 10)), 'book');
    expect(activeSession(book, 'book')).toBeUndefined();
    expect(endExpiredSession(book, new Date('2026-12-11T12:00:00Z'), 'book')).toBe(false);
    expect(book.sessions[0].endedAt).toBeNull();
  });
  it('lets one computer claim an open session from an older version', () => {
    const legacy = data(session('a', undefined, 10));
    expect(claimOpenSession(legacy, 'mini')).toBe(true);
    expect(activeSession(legacy, 'mini')?.id).toBe('a');
    expect(claimOpenSession(legacy, 'book')).toBe(false);
  });
  it('settles when both computers claimed the same old session', () => {
    const mini = data(session('a', 'mini', 30));
    const book = data(session('a', 'book', 20));
    const [m, b] = settle(mini, book);
    expect(m.sessions).toEqual(b.sessions);
    expect(m.sessions[0].device).toBe('book');
  });
  it('settles on legacy sessions that disagree', () => {
    const [m, b] = settle(data(session('a', undefined, 30, '2026-12-10T03:00:00.000Z')), data(session('a', undefined, 20, '2026-12-10T03:00:00.000Z')));
    expect(m.sessions).toEqual(b.sessions);
  });
  it('keeps the newest settings change and every celebrated day', () => {
    const mini = { ...data(), target: 250, settingsChangedAt: '2026-12-09T20:00:00.000Z', celebratedDays: ['2026-12-08'] };
    const book = { ...data(), target: 100, mode: 'net' as const, settingsChangedAt: '2026-12-09T19:00:00.000Z', celebratedDays: ['2026-12-09'] };
    for (const merged of [mergeData(mini, book, 'mini'), mergeData(book, mini, 'book')]) {
      expect(merged.target).toBe(250);
      expect(merged.mode).toBe('added');
      expect(merged.celebratedDays).toEqual(['2026-12-08', '2026-12-09']);
    }
  });
  it('rejects two open sessions on one computer but allows one per computer', () => {
    expect(() => parseData(data(session('a', 'mini', 1), session('b', 'book', 1)))).not.toThrow();
    expect(() => parseData(data(session('a', 'mini', 1), session('b', 'mini', 1)))).toThrow(/invalid/);
    expect(() => parseData(data(session('a', undefined, 1), session('b', undefined, 1)))).toThrow(/invalid/);
  });
  it('does not write back a difference in word ownership alone', () => {
    const base = data(session('a', 'mini', 1));
    const mark = { id: 'w', sessionId: 'a', day, from: 0, to: 4 };
    const mini = { ...base, ownership: { 'Note.md': { digest: 'a'.repeat(64), marks: [mark] } } };
    const book = { ...base, ownership: { 'Note.md': { digest: 'b'.repeat(64), marks: [mark] } } };
    expect(sameShared(mergeData(book, mini, 'book'), mini)).toBe(true);
  });
});
