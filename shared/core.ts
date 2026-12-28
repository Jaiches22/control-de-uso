// Lógica pura (sin APIs de Chrome) para poder probarla con Node.

export type Kind = 'domain' | 'win_process' | 'android_package' | 'special';
export interface Key { kind: Kind; value: string }
/** label: nombre legible de la app (lo sube el dispositivo que la tiene instalada), si se conoce. */
export interface Target extends Key { remove_on: string | null; label?: string | null }
export interface Limit {
  id: string;
  name: string;
  daily_seconds: number;
  used_seconds: number;
  remaining_seconds: number;
  allow_extra: boolean;
  /** Recién creado (menos de 10 minutos): aún se puede corregir libremente. */
  in_grace?: boolean;
  /** El +5 se puede pedir ahora mismo (permitido en este límite y aún no gastado hoy). */
  extra_available?: boolean;
  /** +10 minutos, 3 veces por semana en total (pensado para las categorías). */
  allow_weekly_extra?: boolean;
  /** Bloqueo nocturno: de 23:30 a 8:00 (hora de Madrid), las noches de domingo a jueves. */
  night_block?: boolean;
  /** Avisar también cuando queden 10 minutos. */
  warn_10?: boolean;
  weekly_extra_available?: boolean;
  weekly_extra_from?: string | null;
  /** Extras semanales del límite: N usos a la semana de M minutos (0 usos = sin extras). */
  weekly_extra_uses?: number;
  weekly_extra_minutes?: number;
  pending_weekly_extra_uses?: number | null;
  pending_weekly_extra_minutes?: number | null;
  weekly_extras_left?: number;
  extra_from?: string | null;
  /** Propuesta de límite más bajo, si la media de 2 semanas queda claramente por debajo. */
  suggested_daily_seconds?: number | null;
  pending_daily_seconds: number | null;
  pending_delete: boolean;
  pending_effective: string | null;
  targets: Target[];
}
export interface Focus { ends_at: string; limit_ids: string[] }
export interface State { day: string; server_time: string; resets_at: string; limits: Limit[]; focus?: Focus | null; extra_used_today?: boolean; weekly_extras_left?: number }
export interface PendingEntry { kind: Kind; value: string; seconds: number; day: string; also?: Key[] }
export type Pending = Record<string, PendingEntry>;

export const SHORTS: Key = { kind: 'special', value: 'youtube_shorts' };

/** Día natural en Europe/Madrid, como 'YYYY-MM-DD'. */
export function madridDay(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

/** Limpia lo que escriba el usuario ('https://www.Instagram.com/reels') y devuelve 'instagram.com', o null. */
export function normalizeDomain(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return null;
  return s;
}

/**
 * Identificadores de una URL: el dominio y, si es un Short de YouTube, también el identificador de Shorts.
 * Si el dominio está en una categoría (apuestas, adultos), solo se devuelve la categoría: por privacidad,
 * el dominio concreto de esas webs no se registra en ningún sitio.
 */
export function keysFor(url: string, classify?: (host: string) => string | null): Key[] | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!host) return null;
  const category = classify?.(host);
  if (category) return [{ kind: 'special', value: category }];
  const keys: Key[] = [{ kind: 'domain', value: host }];
  if ((host === 'youtube.com' || host.endsWith('.youtube.com')) && u.pathname.startsWith('/shorts/')) {
    keys.push(SHORTS);
  }
  return keys;
}

/** Misma regla que _target_matches en la base de datos: un dominio cubre sus subdominios. */
export function targetMatches(t: Key, k: Key): boolean {
  if (t.kind !== k.kind) return false;
  if (t.value === k.value) return true;
  return t.kind === 'domain' && k.value.endsWith('.' + t.value);
}

export function limitMatches(limit: Limit, keys: Key[]): boolean {
  return limit.targets.some((t) => keys.some((k) => targetMatches(t, k)));
}

export function sameKeys(a: Key[] | null | undefined, b: Key[] | null | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((k, i) => k.kind === b[i].kind && k.value === b[i].value);
}

/** Acumula segundos aún no enviados al servidor. */
export function addPending(pending: Pending, keys: Key[], seconds: number, day: string): void {
  if (seconds <= 0 || keys.length === 0) return;
  const [main, ...also] = keys;
  const id = [day, ...keys.map((k) => `${k.kind}:${k.value}`)].join('|');
  const cur = pending[id];
  if (cur) cur.seconds += seconds;
  else pending[id] = { kind: main.kind, value: main.value, seconds, day, ...(also.length ? { also } : {}) };
}

/** ¿Está este límite bloqueado ahora mismo por el modo foco? */
export function inFocus(limit: Limit, state: State, now: number = Date.now()): boolean {
  const f = state.focus;
  return !!f && f.limit_ids.includes(limit.id) && new Date(f.ends_at).getTime() > now;
}

/**
 * Segundos que le quedan hoy a un límite: lo que dice el servidor menos lo local aún sin enviar.
 * Con el modo foco activo sobre él, cero.
 */
export function effectiveRemaining(limit: Limit, state: State, pending: Pending, today: string, now: number = Date.now()): number {
  if (inFocus(limit, state, now) || nightBlockUntil(limit, now) > 0) return 0;
  let remaining = state.day === today ? limit.remaining_seconds : limit.daily_seconds;
  for (const e of Object.values(pending)) {
    if (e.day !== today) continue;
    const keys: Key[] = [{ kind: e.kind, value: e.value }, ...(e.also ?? [])];
    if (limitMatches(limit, keys)) remaining -= e.seconds;
  }
  return Math.max(remaining, 0);
}

/** Cuántos segundos contar de un intervalo abierto. Si el hueco es raro (equipo suspendido), no se cuenta. */
export function creditedSeconds(elapsedMs: number): number {
  const secs = Math.floor(elapsedMs / 1000);
  if (secs <= 0) return 0;
  if (secs > 120) return 0;
  return Math.min(secs, 60);
}

export function fmtDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return sec ? `${m} min ${sec} s` : `${m} min`;
  return `${sec} s`;
}

export function fmtClock(iso: string): string {
  return new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

/** Nombres de dispositivo habituales escritos sin tilde o en minúsculas: se guardan siempre igual. */
export function normalizeDevice(name: string): string {
  const t = name.trim();
  const plain = t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return ({ pc: 'PC', portatil: 'Portátil', movil: 'Móvil' } as Record<string, string>)[plain] ?? t;
}

/**
 * Si el bloqueo nocturno de este límite está activo ahora, la hora en que acaba (ms); si no, 0.
 * Franja (hora de Madrid): de 23:30 a 8:00 las noches de domingo a jueves, es decir,
 * de domingo a jueves desde las 23:30 y de lunes a viernes hasta las 8:00.
 */
export function nightBlockUntil(limit: Limit, now: number = Date.now()): number {
  if (!limit.night_block) return 0;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const secs = Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  const day = parts.weekday;
  if (secs < 8 * 3600 && day !== 'Sat' && day !== 'Sun') return now + (8 * 3600 - secs) * 1000;
  if (secs >= 23 * 3600 + 30 * 60 && day !== 'Fri' && day !== 'Sat') return now + (32 * 3600 - secs) * 1000;
  return 0;
}
