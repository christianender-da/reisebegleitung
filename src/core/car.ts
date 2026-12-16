/**
 * Autoreisen (ab 0.19.0): eine Reise mit genau einem Abschnitt `mode: 'car'`. Route und Fahrzeit kommen von Transitous
 * (directModes=CAR, ohne Verkehrslage). Die Position unterwegs wird aus der Zeit geschätzt: gefahrene Zeit (ohne Pausen)
 * geteilt durch die Fahrzeit → Anteil der Strecke → Punkt auf der Linie.
 */
import type { CarState, Journey, Leg } from './types.ts';

export const isCarJourney = (j: Journey | undefined | null): boolean => !!j && j.legs.length === 1 && j.legs[0].mode === 'car';

export type CarAction = 'start' | 'pause' | 'resume' | 'roof-open' | 'roof-closed' | 'roof-auto';
export const CAR_ACTIONS: CarAction[] = ['start', 'pause', 'resume', 'roof-open', 'roof-closed', 'roof-auto'];

export interface CarProgress {
  phase: 'before' | 'riding' | 'paused' | 'arrived';
  /** Abfahrt (tatsächlich bzw. geplant) */
  departAt: string;
  /** erwartete Ankunft inkl. Pausen (bei laufender Pause: ab jetzt weiter) */
  arriveAt: string;
  plannedArriveAt: string;
  /** Anteil der Strecke (0–1) */
  fraction: number;
  doneM: number;
  totalM: number;
  /** geschätzte Position [lat, lon] (ohne Linie: undefined) */
  pos?: [number, number];
  /** laufende Pause seit */
  pausedSince?: string;
  /** Summe aller Pausen in Minuten */
  pauseMin: number;
  /** Fahrzeit ohne Pausen in Minuten */
  driveMin: number;
}

const ms = (iso?: string) => (iso ? Date.parse(iso) : NaN);
const clamp = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

function distM(a: [number, number], b: [number, number]): number {
  const R = 6371000;
  const p1 = (a[0] * Math.PI) / 180;
  const p2 = (b[0] * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((b[1] - a[1]) * Math.PI) / 180;
  return 2 * R * Math.asin(Math.sqrt(Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2));
}

/** Punkt bei Anteil f der Linie (nach Länge) */
export function pointAt(shape: [number, number][], f: number): [number, number] | undefined {
  if (!shape.length) return undefined;
  if (shape.length === 1) return shape[0];
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < shape.length; i++) {
    const d = distM(shape[i - 1], shape[i]);
    seg.push(d);
    total += d;
  }
  let rest = clamp(f) * total;
  for (let i = 0; i < seg.length; i++) {
    if (rest <= seg[i] || i === seg.length - 1) {
      const t = seg[i] ? Math.min(1, rest / seg[i]) : 0;
      const [a, b] = [shape[i], shape[i + 1]];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    rest -= seg[i];
  }
  return shape.at(-1);
}

/** Google-Polyline dekodieren (MOTIS legGeometry, precision meist 6) */
export function decodePolyline(s: string, precision = 6): [number, number][] {
  const f = 10 ** precision;
  const out: [number, number][] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  while (i < s.length) {
    for (const k of [0, 1]) {
      let shift = 0;
      let r = 0;
      let b: number;
      do {
        b = s.charCodeAt(i++) - 63;
        r |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20 && i < s.length);
      const v = r & 1 ? ~(r >> 1) : r >> 1;
      if (k === 0) lat += v;
      else lon += v;
    }
    out.push([lat / f, lon / f]);
  }
  return out;
}

/** Linie vereinfachen (Douglas-Peucker, Toleranz in Metern grob über Grad), höchstens max Punkte */
export function simplifyShape(pts: [number, number][], max = 400): [number, number][] {
  if (pts.length <= max) return pts.map(([a, b]) => [round(a), round(b)]);
  let tol = 20;
  let out = pts;
  while (out.length > max && tol < 20000) {
    out = dp(pts, tol / 111_000);
    tol *= 1.6;
  }
  return out.map(([a, b]) => [round(a), round(b)]);
}
const round = (x: number) => Math.round(x * 1e5) / 1e5;

function dp(pts: [number, number][], eps: number): [number, number][] {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let best = -1;
    let bestD = eps;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(pts[i], pts[a], pts[b]);
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best > 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function segDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const [x, y] = [p[1], p[0]];
  const [x1, y1] = [a[1], a[0]];
  const [x2, y2] = [b[1], b[0]];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / l)) : 0;
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

const emptyCar = (): CarState => ({ pauses: [] });

/** Fortschritt einer Autoreise zum Zeitpunkt now */
export function carProgress(j: Journey, now = Date.now()): CarProgress {
  const leg = j.legs[0];
  const car = j.car ?? emptyCar();
  const planStart = ms(leg.from.plannedDeparture ?? leg.from.departure);
  const planEnd = ms(leg.to.plannedArrival ?? leg.to.arrival);
  const driveMs = Math.max(60_000, planEnd - planStart);
  const start = car.startedAt ? ms(car.startedAt) : planStart;
  let pausedMs = 0;
  let openSince: number | undefined;
  for (const p of car.pauses) {
    const a = ms(p.from);
    if (!Number.isFinite(a) || a < start) continue;
    if (p.to) pausedMs += Math.max(0, ms(p.to) - a);
    else {
      openSince = a;
      pausedMs += Math.max(0, now - a);
    }
  }
  const drove = Math.min(driveMs, Math.max(0, now - start - pausedMs));
  const fraction = clamp(drove / driveMs);
  const arrive = openSince !== undefined ? now + (driveMs - drove) : start + driveMs + pausedMs;
  const phase: CarProgress['phase'] = now < start ? 'before' : openSince !== undefined ? 'paused' : drove >= driveMs ? 'arrived' : 'riding';
  const totalM = leg.distanceM ?? 0;
  return {
    phase,
    departAt: new Date(start).toISOString(),
    arriveAt: new Date(arrive).toISOString(),
    plannedArriveAt: new Date(planEnd).toISOString(),
    fraction,
    doneM: Math.round(totalM * fraction),
    totalM,
    pos: leg.shape ? pointAt(leg.shape, fraction) : undefined,
    pausedSince: openSince !== undefined ? new Date(openSince).toISOString() : undefined,
    pauseMin: Math.round(pausedMs / 60_000),
    driveMin: Math.round(driveMs / 60_000),
  };
}

/**
 * Knopf in der Autoreise anwenden; liefert die neue Reise (Abfahrt/Ankunft in den Echtzeitfeldern nachgeführt, damit die
 * übrigen Funktionen – Liste, Teilen, Ablauf – die neue Ankunft kennen).
 */
export function applyCarAction(j: Journey, action: CarAction, now = Date.now()): Journey {
  const car: CarState = { ...(j.car ?? emptyCar()), pauses: [...(j.car?.pauses ?? [])] };
  const iso = new Date(now).toISOString();
  const open = car.pauses.findIndex((p) => !p.to);
  if (action === 'start') {
    car.startedAt = iso;
    car.pauses = [];
  } else if (action === 'pause') {
    if (open < 0) car.pauses.push({ from: iso });
  } else if (action === 'resume') {
    if (open >= 0) car.pauses[open] = { ...car.pauses[open], to: iso };
  } else if (action === 'roof-open') car.roof = 'open';
  else if (action === 'roof-closed') car.roof = 'closed';
  else if (action === 'roof-auto') delete car.roof;
  const next: Journey = { ...j, car };
  const p = carProgress(next, now);
  const leg: Leg = { ...j.legs[0], from: { ...j.legs[0].from, departure: p.departAt }, to: { ...j.legs[0].to, arrival: p.arriveAt } };
  return { ...next, legs: [leg] };
}
