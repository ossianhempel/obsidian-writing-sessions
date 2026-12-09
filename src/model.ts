import { validOwnership, type SavedOwnership } from './ownership';
export type Mode = 'added' | 'net';
export interface Counts { added: number; net: number }
export interface Session {
  id: string;
  startedAt: string;
  endedAt: string | null;
  paused?: boolean;
  // The computer that owns this session. Only the owner changes it, so synced
  // copies merge without losing counts. Sessions from 0.2.3 and older have none.
  device?: string;
  days: Record<string, Counts>;
}
export interface Data {
  version: 2;
  ownership: SavedOwnership;
  target: number;
  mode: Mode;
  celebrateGoal: boolean;
  celebratedDays: string[];
  // When target, mode or celebration last changed; the newest change wins a merge.
  settingsChangedAt?: string;
  sessions: Session[];
}
export interface Credit extends Counts { sessionId: string; day: string }
export const emptyCounts = (): Counts => ({ added: 0, net: 0 });
export const initialData = (): Data => ({ version: 2, target: 100, mode: 'added', celebrateGoal: true, celebratedDays: [], sessions: [], ownership: {} });

// Calendar arithmetic, not subtracting four elapsed hours, keeps the cutoff at
// local 04:00 even on daylight-saving transitions.
export function writingDay(now: Date): string {
  const local = new Date(now);
  if (local.getHours() < 4) local.setDate(local.getDate() - 1);
  return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
}
// With a device, only that computer's open session counts as active. Another
// computer's open session is history here, never a target for local credit.
export function activeSession(data: Data, device?: string): Session | undefined {
  return data.sessions.find(session => session.endedAt === null && (device === undefined || session.device === device));
}
export function countingSession(data: Data, device?: string): Session | undefined {
  const session = activeSession(data, device);
  return session?.paused ? undefined : session;
}
export function nextWritingCutoff(now: Date): Date {
  const cutoff = new Date(now);
  if (cutoff.getHours() >= 4) cutoff.setDate(cutoff.getDate() + 1);
  cutoff.setHours(4, 0, 0, 0);
  return cutoff;
}
export function endExpiredSession(data: Data, now: Date, device?: string): boolean {
  const session = activeSession(data, device);
  if (!session) return false;
  const cutoff = nextWritingCutoff(new Date(session.startedAt));
  if (now.getTime() < cutoff.getTime()) return false;
  session.endedAt = cutoff.toISOString();
  return true;
}
export function total(counts: Counts[]): Counts {
  return counts.reduce((sum, value) => ({ added: sum.added + value.added, net: sum.net + value.net }), emptyCounts());
}
export function sessionCounts(session: Session): Counts { return total(Object.values(session.days)); }
export function dailyCounts(data: Data, day: string): Counts {
  return total(data.sessions.map(session => session.days[day] ?? emptyCounts()));
}
export function applyCredit(data: Data, credit: Credit): void {
  const session = data.sessions.find(item => item.id === credit.sessionId);
  if (!session) return;
  const counts = session.days[credit.day] ??= emptyCounts();
  counts.added += credit.added;
  counts.net += credit.net;
}
export function claimGoalCelebration(data: Data, day: string, previousCount: number): boolean {
  if (!data.celebrateGoal || previousCount >= data.target || dailyCounts(data, day)[data.mode] < data.target || data.celebratedDays.includes(day)) return false;
  data.celebratedDays.push(day);
  return true;
}
export function parseData(value: unknown): Data {
  if (value === null || value === undefined) return initialData();
  const raw = value as Omit<Data, 'version'> & { version: number };
  const data = { ...raw, version: 2, ownership: raw.version === 1 ? {} : raw.ownership,
    celebrateGoal: raw.celebrateGoal === undefined ? true : raw.celebrateGoal,
    celebratedDays: raw.celebratedDays === undefined ? [] : raw.celebratedDays } as Data;
  const openDevices = Array.isArray(raw.sessions) ? raw.sessions.filter(session => session?.endedAt === null).map(session => session.device) : [];
  const validCounts = (counts: Counts) => counts && Number.isSafeInteger(counts.added) && Number.isSafeInteger(counts.net);
  if (![1, 2].includes(raw.version) || !Number.isSafeInteger(data.target) || data.target < 1 ||
      !['added', 'net'].includes(data.mode) || typeof data.celebrateGoal !== 'boolean' ||
      !Array.isArray(data.celebratedDays) || !data.celebratedDays.every(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) || !Array.isArray(data.sessions) ||
      !data.sessions.every(session => session && typeof session.id === 'string' &&
        typeof session.startedAt === 'string' && Number.isFinite(Date.parse(session.startedAt)) &&
        (session.endedAt === null || (typeof session.endedAt === 'string' && Number.isFinite(Date.parse(session.endedAt)))) &&
        (session.paused === undefined || typeof session.paused === 'boolean') &&
        (session.device === undefined || typeof session.device === 'string' && session.device.length > 0) &&
        session.days && typeof session.days === 'object' && !Array.isArray(session.days) &&
        Object.entries(session.days).every(([day, counts]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && validCounts(counts))) ||
      new Set(data.sessions.map(session => session.id)).size !== data.sessions.length ||
      (data.settingsChangedAt !== undefined && !(typeof data.settingsChangedAt === 'string' && Number.isFinite(Date.parse(data.settingsChangedAt)))) ||
      openDevices.length !== new Set(openDevices).size ||
      !validOwnership(data.ownership, new Set(data.sessions.map(session => session.id)))) {
    throw new Error('Writing Sessions data is invalid. Your saved data has not been overwritten.');
  }
  return data;
}

// An open session from 0.2.3 or older has no owner. The first upgraded
// computer to load it takes it over, so it keeps counting where it was.
export function claimOpenSession(data: Data, device: string): boolean {
  const session = data.sessions.find(item => item.endedAt === null && item.device === undefined);
  if (!session || activeSession(data, device)) return false;
  session.device = device;
  return true;
}

// Sorted-key JSON, so two computers compare equal data as equal.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter(key => (value as Record<string, unknown>)[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// Every rule here gives the same answer on both computers, so repeated syncs
// settle instead of each computer writing its own copy back forever.
function pickSession(local: Session, remote: Session, device: string): Session {
  if (local.device && remote.device) {
    // Each computer only changes its own sessions, so the owner's copy is newest.
    if (local.device === remote.device) return local.device === device ? local : remote;
    // Two computers claimed the same legacy session: the smaller id keeps it.
    return local.device < remote.device ? local : remote;
  }
  if (local.device || remote.device) return local.device ? local : remote;
  if ((local.endedAt === null) !== (remote.endedAt === null)) return local.endedAt === null ? remote : local;
  return canonical(local) >= canonical(remote) ? local : remote;
}

// Merges data saved by another computer into this computer's data. Sessions
// are combined by id: this computer's own sessions keep their local counts,
// other computers' sessions take the synced counts.
export function mergeData(local: Data, remote: Data, device: string): Data {
  const sessions = new Map(remote.sessions.map(session => [session.id, session]));
  for (const session of local.sessions) {
    const other = sessions.get(session.id);
    sessions.set(session.id, other ? pickSession(session, other, device) : session);
  }
  const merged = [...sessions.values()].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  // Two legacy copies can disagree on which computer owns an open session.
  // Keep one open session per computer; the earlier one stays open.
  const open = new Set<string | undefined>();
  for (const session of merged) {
    if (session.endedAt !== null) continue;
    if (open.has(session.device)) session.endedAt = new Date(Math.min(Date.now(), nextWritingCutoff(new Date(session.startedAt)).getTime())).toISOString();
    else open.add(session.device);
  }
  const remoteSettings = Date.parse(remote.settingsChangedAt ?? '1970-01-01T00:00:00Z') > Date.parse(local.settingsChangedAt ?? '1970-01-01T00:00:00Z');
  const settings = remoteSettings ? remote : local;
  return {
    version: 2,
    target: settings.target,
    mode: settings.mode,
    celebrateGoal: settings.celebrateGoal,
    ...(settings.settingsChangedAt ? { settingsChangedAt: settings.settingsChangedAt } : {}),
    celebratedDays: [...new Set([...local.celebratedDays, ...remote.celebratedDays])].sort(),
    sessions: merged,
    // Word ownership describes this computer's editors. Another computer's
    // record could only restore words from sessions this one never credits,
    // and merging it back would revive entries this computer removed.
    ownership: local.ownership,
  };
}

// Whether merging changed anything another computer needs. Word ownership is
// left out: each computer keeps its own view of a note it tracked, and
// writing that difference back would make two computers trade it forever.
export function sameShared(a: Data, b: Data): boolean {
  return canonical({ ...a, ownership: undefined }) === canonical({ ...b, ownership: undefined });
}
