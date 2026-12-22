// Rate, connection and room-creation limits.
import { isIP } from 'node:net';

/** Token bucket: `capacity` tokens, refilled at `ratePerSec`. */
export class TokenBucket {
  private tokens: number;
  private last: number;
  private readonly capacity: number;
  private readonly ratePerSec: number;

  constructor(capacity: number, ratePerSec: number, nowMs: number) {
    this.capacity = capacity;
    this.ratePerSec = ratePerSec;
    this.tokens = capacity;
    this.last = nowMs;
  }

  take(nowMs: number): boolean {
    this.tokens = Math.min(this.capacity, this.tokens + ((nowMs - this.last) / 1000) * this.ratePerSec);
    this.last = nowMs;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export type AdmitResult = 'ok' | 'too_many' | 'too_many_from_ip';

/** Counts open sockets in total and per client IP. */
export class ConnectionLimiter {
  private total = 0;
  private readonly perIp = new Map<string, number>();
  private readonly maxTotal: number;
  private readonly maxPerIp: number;

  constructor(maxTotal: number, maxPerIp: number) {
    this.maxTotal = maxTotal;
    this.maxPerIp = maxPerIp;
  }

  admit(ip: string): AdmitResult {
    if (this.total >= this.maxTotal) return 'too_many';
    const n = this.perIp.get(ip) ?? 0;
    if (n >= this.maxPerIp) return 'too_many_from_ip';
    this.total++;
    this.perIp.set(ip, n + 1);
    return 'ok';
  }

  release(ip: string): void {
    const n = this.perIp.get(ip) ?? 0;
    if (n <= 0) return;
    this.total--;
    if (n === 1) this.perIp.delete(ip);
    else this.perIp.set(ip, n - 1);
  }

  get open(): number {
    return this.total;
  }
}

/**
 * The key a client is limited by: an IPv4 address as it is, an IPv6 address by its /64 network, because one
 * subscriber gets a whole /64 and can change addresses inside it at will. IPv4-mapped IPv6 counts as IPv4.
 */
export function addressGroup(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  // The URL parser writes every IPv6 address in one canonical form (lower case, hex groups, "::").
  const canonical = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1);
  const [head = '', tail] = canonical.split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  const groups = [...first, ...Array<string>(8 - first.length - last.length).fill('0'), ...last];
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    const [hi, lo] = [parseInt(groups[6]!, 16), parseInt(groups[7]!, 16)];
    return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}

/**
 * Keeps one client from holding a room slot forever with games nobody plays (docs/NETWORKING.md §4). After such a
 * room closes, its host waits as long as the room was held, at most `maxMs`: a quick cancel costs next to nothing.
 */
export class RoomCooldown {
  private readonly until = new Map<string, number>();
  private readonly maxMs: number;

  constructor(maxMs: number) {
    this.maxMs = maxMs;
  }

  /** `key` hosted a room for `heldMs` and it closed unplayed. */
  start(key: string, heldMs: number, now: number): void {
    for (const [k, t] of this.until) if (t <= now) this.until.delete(k);
    const until = now + Math.min(Math.max(0, heldMs), this.maxMs);
    if (until > (this.until.get(key) ?? now)) this.until.set(key, until);
  }

  /** Milliseconds until `key` may create a room again; 0 = now. */
  remaining(key: string, now: number): number {
    return Math.max(0, (this.until.get(key) ?? now) - now);
  }

  /** Clients waiting now or lately (expired entries go away with the next start). */
  get size(): number {
    return this.until.size;
  }
}
