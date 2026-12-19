/**
 * Autoreisen (ab 0.19.0): eine Reise mit genau einem Abschnitt `mode: 'car'`. Route und Fahrzeit kommen von Transitous
 * (directModes=CAR, ohne Verkehrslage). Die Position unterwegs wird aus der Zeit geschätzt: gefahrene Zeit (ohne Pausen)
 * geteilt durch die Fahrzeit → Anteil der Strecke → Punkt auf der Linie.
 */
import type { CarFix, CarJam, CarPause, CarState, CarTraffic, Journey, Leg } from './types.ts';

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
  /** laufende Pause: Ort (falls bekannt) und ob automatisch erkannt */
  pausePlace?: string;
  pauseAuto?: boolean;
  /** Summe aller Pausen in Minuten */
  pauseMin: number;
  /** Fahrzeit ohne Pausen in Minuten */
  driveMin: number;
  /** Position stammt aus einer echten Messung (ab 0.23.0): Zeitpunkt der Messung; fehlt = aus der Zeit geschätzt */
  liveAt?: string;
  /** Verkehrslage (ab 0.24.0) – nur in Fahrt mit echter Position und frischer Abfrage */
  traffic?: { delayMin: number; inJam: boolean; next?: CarJam; source: string };
}

/** Verkehrsabfrage gilt so lange */
export const CAR_TRAFFIC_MAX_AGE_MS = 15 * 60_000;

/** echte Messung nur, wenn sie höchstens so alt ist und so nah an der Route liegt */
export const CAR_FIX_MAX_AGE_MS = 20 * 60_000;
export const CAR_FIX_MAX_OFF_ROUTE_M = 3000;
/** am Ziel, wenn die Messung so nah dran ist */
const CAR_ARRIVED_M = 300;
/** zwischen zwei Messungen höchstens so schnell weiterrechnen (m/s, ≈ 160 km/h) */
const CAR_MAX_SPEED = 45;

/** nächster Punkt der Linie zu p: Anteil der Strecke (nach Länge) und Abstand in Metern */
export function projectOnShape(shape: [number, number][], p: [number, number]): { fraction: number; offM: number } {
  if (shape.length < 2) return { fraction: 0, offM: shape.length ? distM(shape[0], p) : Infinity };
  // flache Näherung um p (Meter je Grad) – für die paar Kilometer um den Punkt genau genug
  const kx = 111_320 * Math.cos((p[0] * Math.PI) / 180);
  const ky = 110_540;
  let total = 0;
  const segs: number[] = [];
  for (let i = 1; i < shape.length; i++) {
    const d = distM(shape[i - 1], shape[i]);
    segs.push(d);
    total += d;
  }
  let best = { off: Infinity, along: 0 };
  let before = 0;
  for (let i = 1; i < shape.length; i++) {
    const [ax, ay] = [(shape[i - 1][1] - p[1]) * kx, (shape[i - 1][0] - p[0]) * ky];
    const [bx, by] = [(shape[i][1] - p[1]) * kx, (shape[i][0] - p[0]) * ky];
    const dx = bx - ax;
    const dy = by - ay;
    const l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (off < best.off) best = { off, along: before + t * segs[i - 1] };
    before += segs[i - 1];
  }
  return { fraction: total ? best.along / total : 0, offM: best.off };
}

/** Messung brauchbar? (frisch, nah an der Route) – liefert den Anteil auf der Route */
function fixOnRoute(leg: Leg, fix: CarFix | undefined, now: number): { fraction: number; at: number; speed: number } | null {
  if (!fix || !leg.shape || leg.shape.length < 2) return null;
  const at = Date.parse(fix.at);
  if (!Number.isFinite(at) || now - at > CAR_FIX_MAX_AGE_MS || at > now + 60_000) return null;
  const { fraction, offM } = projectOnShape(leg.shape, [fix.lat, fix.lon]);
  if (offM > CAR_FIX_MAX_OFF_ROUTE_M) return null;
  return { fraction, at, speed: typeof fix.speed === 'number' && fix.speed > 0 ? Math.min(fix.speed, CAR_MAX_SPEED) : 0 };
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
  let openPause: CarPause | undefined;
  for (const p of car.pauses) {
    const a = ms(p.from);
    if (!Number.isFinite(a) || a < start) continue;
    if (p.to) pausedMs += Math.max(0, ms(p.to) - a);
    else {
      openSince = a;
      openPause = p;
      pausedMs += Math.max(0, now - a);
    }
  }
  const drove = Math.min(driveMs, Math.max(0, now - start - pausedMs));
  let fraction = clamp(drove / driveMs);
  let arrive = openSince !== undefined ? now + (driveMs - drove) : start + driveMs + pausedMs;
  let phase: CarProgress['phase'] = now < start ? 'before' : openSince !== undefined ? 'paused' : drove >= driveMs ? 'arrived' : 'riding';
  const totalM = leg.distanceM ?? 0;
  // echte Position (ab 0.23.0): ab 30 min vor der geplanten Abfahrt bzw. nach „Losgefahren“; zwischen zwei Messungen mit dem
  // gemessenen Tempo auf der Route weiter; Ankunft = Rest der Strecke im Tempo der Routenplanung
  let liveAt: string | undefined;
  const fix = now >= planStart - 30 * 60_000 || car.startedAt ? fixOnRoute(leg, car.pos, now) : null;
  if (fix && totalM) {
    const amZiel = (1 - fix.fraction) * totalM < CAR_ARRIVED_M;
    const amStart = fix.fraction * totalM < 500 && fix.speed < 2;
    if (amZiel) {
      fraction = 1;
      phase = 'arrived';
      arrive = Math.min(arrive, fix.at);
    } else if (amStart && !car.startedAt) {
      // steht noch am Start, „Losgefahren“ nicht gedrückt: noch nicht los – auch wenn die geplante Abfahrt vorbei ist
      fraction = 0;
      phase = 'before';
      arrive = Math.max(now, start) + driveMs + pausedMs;
    } else if (!(amStart && phase === 'before')) {
      // weg vom Start oder unterwegs: gilt als gefahren (auch ohne „Losgefahren“ bzw. später als geplant)
      const weiter = openSince !== undefined ? 0 : (fix.speed * (now - fix.at)) / 1000;
      fraction = clamp(fix.fraction + weiter / totalM);
      if (fraction >= 1) fraction = 0.999;
      arrive = now + (1 - fraction) * driveMs;
      phase = openSince !== undefined ? 'paused' : 'riding';
    }
    liveAt = car.pos!.at;
  }
  // Verkehrslage (ab 0.24.0): Ankunft mit Stau statt im Tempo der Routenplanung
  let traffic: CarProgress['traffic'];
  const tr = car.traffic;
  if (tr && liveAt && phase === 'riding' && now - ms(tr.at) <= CAR_TRAFFIC_MAX_AGE_MS && Number.isFinite(ms(tr.arriveAt))) {
    arrive = Math.max(now, ms(tr.arriveAt));
    traffic = { delayMin: tr.delayMin, inJam: tr.inJam, next: tr.jams.find((x) => x.delayMin >= 1 || x.kind === 'closure'), source: tr.source };
  }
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
    pausePlace: openPause?.place,
    pauseAuto: openPause?.auto,
    pauseMin: Math.round(pausedMs / 60_000),
    driveMin: Math.round(driveMs / 60_000),
    liveAt,
    traffic,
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
  return withCarTimes({ ...j, car }, now);
}

/** Abfahrt/Ankunft in den Echtzeitfeldern nach dem Zustand der Autoreise nachführen */
function withCarTimes(next: Journey, now: number): Journey {
  const p = carProgress(next, now);
  const leg: Leg = { ...next.legs[0], from: { ...next.legs[0].from, departure: p.departAt }, to: { ...next.legs[0].to, arrival: p.arriveAt } };
  return { ...next, legs: [leg] };
}

/*
 * Automatische Pause (ab 0.24.0). Beobachtung Testfahrt 2026-12-18 (Darmstadt → Merseburg): in Fahrt meldet das iPhone
 * spätestens alle ~5 min eine Position, im Stehen nicht (danach nur etwa alle 15 min). Deshalb gilt als Halt: letzte
 * Meldung ≥ 8 min alt, oder langsam (< 2 m/s) und ≥ 4 min alt – und dort liegt laut OpenStreetMap eine Rastanlage, ein
 * Rastplatz oder eine Tankstelle. Ohne solchen Ort ist es eher Stau oder Ampel: keine Pause. Ende: neue Meldung > 300 m
 * entfernt oder schneller als 5 m/s. Nach „Weiter“ von Hand startet am selben Halt keine neue Pause.
 */
export const PAUSE_STALE_MS = 8 * 60_000;
export const PAUSE_SLOW_MS = 4 * 60_000;
/** langsamer als das gilt als stehend (m/s) */
const PAUSE_SLOW_SPEED = 2;
/** war die letzte Meldung schneller (m/s), stand das Auto dort nicht – bei alter Meldung kein Halt annehmen */
const PAUSE_MAX_APPROACH_SPEED = 8;
/** so weit weg bzw. so schnell = weitergefahren */
const PAUSE_LEAVE_M = 300;
const PAUSE_LEAVE_SPEED = 5;
/** so nah am Ziel keine Pause (Parkplatzsuche) */
const PAUSE_NOT_NEAR_DEST_M = 2000;

export type PausePlaceKind = 'services' | 'rest_area' | 'fuel';
export interface PausePlace {
  kind: PausePlaceKind;
  /** Anzeigename, z. B. „Rastanlage Gräfenhausen West“, „Aral-Tankstelle“ */
  name: string;
  lat: number;
  lon: number;
}

/** Overpass-Abfrage: Rastanlagen und Rastplätze im Umkreis von 500 m, Tankstellen im Umkreis von 200 m */
export function pausePlacesQuery(lat: number, lon: number): string {
  const c = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  return `[out:json][timeout:15];(nwr(around:500,${c})[highway~"^(services|rest_area)$"];nwr(around:200,${c})[amenity=fuel];);out center tags 20;`;
}

const KIND_ORDER: PausePlaceKind[] = ['services', 'rest_area', 'fuel'];
const KIND_LABEL: Record<PausePlaceKind, string> = { services: 'Rastanlage', rest_area: 'Rastplatz', fuel: 'Tankstelle' };

/** Overpass-Antwort → Orte, wichtigste zuerst (Rastanlage vor Rastplatz vor Tankstelle, dann nach Abstand) */
export function pausePlacesFromOverpass(raw: unknown, at: { lat: number; lon: number }): PausePlace[] {
  type El = { lat?: number; lon?: number; center?: { lat?: number; lon?: number }; tags?: Record<string, string> };
  const els = (raw as { elements?: El[] } | null)?.elements;
  if (!Array.isArray(els)) return [];
  const out: (PausePlace & { d: number })[] = [];
  for (const e of els) {
    const t = e.tags ?? {};
    const kind: PausePlaceKind | null = t.highway === 'services' ? 'services' : t.highway === 'rest_area' ? 'rest_area' : t.amenity === 'fuel' ? 'fuel' : null;
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    if (!kind || typeof lat !== 'number' || typeof lon !== 'number') continue;
    out.push({ kind, name: placeName(kind, t), lat, lon, d: distM([at.lat, at.lon], [lat, lon]) });
  }
  out.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.d - b.d);
  return out.map(({ d: _d, ...p }) => p);
}

/** Abfrage-URL TomTom Routing (Live-Verkehr) vom Standort zum Ziel; der Schlüssel kommt von der App */
export function tomtomRouteUrl(from: { lat: number; lon: number }, to: { lat: number; lon: number }, key: string, base = 'https://api.tomtom.com'): string {
  const c = (p: { lat: number; lon: number }) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  const q = new URLSearchParams({ key, traffic: 'true', sectionType: 'traffic', travelMode: 'car', routeType: 'fastest' });
  return `${base}/routing/1/calculateRoute/${c(from)}:${c(to)}/json?${q}`;
}

const JAM_KIND: Record<string, CarJam['kind']> = { JAM: 'jam', ROAD_WORK: 'roadwork', ROAD_CLOSURE: 'closure' };
/** so nah am Anfang eines Staus = steht/fährt im Stau */
const IN_JAM_M = 300;

/** TomTom-Antwort (calculateRoute mit sectionType=traffic) → Verkehrslage; null = unbrauchbar */
export function trafficFromTomtom(raw: unknown, at: number): CarTraffic | null {
  type Sec = { startPointIndex?: number; endPointIndex?: number; sectionType?: string; simpleCategory?: string; delayInSeconds?: number };
  type Route = { summary?: { travelTimeInSeconds?: number; trafficDelayInSeconds?: number }; legs?: { points?: { latitude?: number; longitude?: number }[] }[]; sections?: Sec[] };
  const r = (raw as { routes?: Route[] } | null)?.routes?.[0];
  const travel = r?.summary?.travelTimeInSeconds;
  if (!r || typeof travel !== 'number' || !Number.isFinite(travel)) return null;
  const pts = (r.legs ?? []).flatMap((l) => l.points ?? []).filter((p) => typeof p.latitude === 'number' && typeof p.longitude === 'number').map((p) => [p.latitude!, p.longitude!] as [number, number]);
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + distM(pts[k - 1], pts[k]));
  const jams: CarJam[] = [];
  for (const sec of r.sections ?? []) {
    if (sec.sectionType !== 'TRAFFIC') continue;
    const a = Math.max(0, Math.min(pts.length - 1, sec.startPointIndex ?? 0));
    const b = Math.max(a, Math.min(pts.length - 1, sec.endPointIndex ?? a));
    jams.push({
      kind: JAM_KIND[sec.simpleCategory ?? ''] ?? 'other',
      fromM: Math.round(cum[a] ?? 0),
      lengthM: Math.round((cum[b] ?? 0) - (cum[a] ?? 0)),
      delayMin: Math.round((sec.delayInSeconds ?? 0) / 60),
      line: pts.length ? simplifyShape(pts.slice(a, b + 1), 40) : [],
    });
  }
  jams.sort((x, y) => x.fromM - y.fromM);
  const delay = r.summary?.trafficDelayInSeconds ?? 0;
  return {
    at: new Date(at).toISOString(),
    arriveAt: new Date(at + travel * 1000).toISOString(),
    delayMin: Math.max(0, Math.round(delay / 60)),
    inJam: jams.some((x) => x.kind === 'jam' && x.fromM <= IN_JAM_M),
    jams: jams.slice(0, 8),
    source: 'TomTom',
  };
}

/** Rast- und Parkplätze einer Autobahn (verkehr.autobahn.de …/services/parking_lorry) in der Nähe, nächster zuerst */
export function pausePlacesFromAutobahn(raw: unknown, at: { lat: number; lon: number }, maxM = 600): PausePlace[] {
  type El = { subtitle?: string; coordinate?: { lat?: number | string; long?: number | string }; lorryParkingFeatureIcons?: { description?: string }[] };
  const els = (raw as { parking_lorry?: El[] } | null)?.parking_lorry;
  if (!Array.isArray(els)) return [];
  const out: (PausePlace & { d: number })[] = [];
  for (const e of els) {
    const lat = Number(e.coordinate?.lat);
    const lon = Number(e.coordinate?.long);
    const name = (e.subtitle ?? '').trim();
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !name) continue;
    const d = distM([at.lat, at.lon], [lat, lon]);
    if (d > maxM) continue;
    const f = (e.lorryParkingFeatureIcons ?? []).map((x) => x.description ?? '');
    const rast = f.some((x) => /raststätte|tankstelle/i.test(x));
    out.push({ kind: rast ? 'services' : 'rest_area', name: `${rast ? 'Rastanlage' : 'Parkplatz'} ${name}`, lat, lon, d });
  }
  out.sort((a, b) => a.d - b.d);
  return out.map(({ d: _d, ...p }) => p);
}

function placeName(kind: PausePlaceKind, t: Record<string, string>): string {
  const name = (t.name ?? '').trim();
  const label = KIND_LABEL[kind];
  if (kind === 'fuel') {
    const brand = (t.brand ?? t.operator ?? '').trim();
    if (name && /tank|station|autohof/i.test(name)) return name;
    if (brand) return `${brand}-${label}`;
    return name ? `${label} ${name}` : label;
  }
  if (!name) return label;
  // „Raststätte Gräfenhausen West“, „Autohof …“, „Rastplatz …“ schon mit Art im Namen
  return /rast|autohof|parkplatz|tank/i.test(name) ? name : `${label} ${name}`;
}

/**
 * Steht das Auto vermutlich (Halt-Kandidat)? Nur in Fahrt, ohne laufende Pause, nicht kurz vor dem Ziel und nicht am Halt
 * einer Pause, die schon beendet wurde. Liefert true, wenn die App den Ort nachschlagen soll.
 */
export function pauseCandidate(j: Journey, now = Date.now()): boolean {
  const fix = j.car?.pos;
  const leg = j.legs[0];
  if (!fix || !leg?.shape || leg.shape.length < 2) return false;
  const car = j.car!;
  if (car.pauses.some((p) => !p.to)) return false;
  const at = Date.parse(fix.at);
  if (!Number.isFinite(at)) return false;
  const age = now - at;
  if (age > CAR_FIX_MAX_AGE_MS) return false;
  const speed = typeof fix.speed === 'number' ? fix.speed : undefined;
  const steht = (speed !== undefined && speed < PAUSE_SLOW_SPEED && age >= PAUSE_SLOW_MS) || (age >= PAUSE_STALE_MS && (speed === undefined || speed <= PAUSE_MAX_APPROACH_SPEED));
  if (!steht) return false;
  // nach einer beendeten Pause erst mit einer neueren Meldung wieder
  const lastEnd = Math.max(0, ...car.pauses.map((p) => ms(p.to)).filter(Number.isFinite));
  if (at <= lastEnd) return false;
  const p = carProgress(j, now);
  if (p.phase !== 'riding' || !p.liveAt) return false;
  // steht im Stau (TomTom) – auch neben einer Rastanlage keine Pause
  if (p.traffic?.inJam) return false;
  if (p.totalM && (1 - p.fraction) * p.totalM < PAUSE_NOT_NEAR_DEST_M) return false;
  return true;
}

/** Halt-Kandidat an einem Ort bestätigt: automatische Pause ab der letzten Meldung beginnen */
export function startAutoPause(j: Journey, place: PausePlace, now = Date.now()): Journey {
  const fix = j.car!.pos!;
  const car: CarState = { ...j.car!, pauses: [...j.car!.pauses, { from: fix.at, auto: true, place: place.name, lat: fix.lat, lon: fix.lon }] };
  return withCarTimes({ ...j, car }, now);
}

/** laufende automatische Pause beenden, wenn eine neuere Meldung zeigt, dass das Auto weitergefahren ist; sonst null */
export function endAutoPause(j: Journey, now = Date.now()): Journey | null {
  const fix = j.car?.pos;
  const car = j.car;
  if (!fix || !car) return null;
  const i = car.pauses.findIndex((p) => !p.to);
  const open = car.pauses[i];
  if (!open?.auto || typeof open.lat !== 'number' || typeof open.lon !== 'number') return null;
  const at = Date.parse(fix.at);
  if (!Number.isFinite(at) || at <= ms(open.from)) return null;
  const weg = distM([open.lat, open.lon], [fix.lat, fix.lon]);
  if (weg <= PAUSE_LEAVE_M && !(typeof fix.speed === 'number' && fix.speed > PAUSE_LEAVE_SPEED)) return null;
  // Abfahrt grob zurückrechnen (Meldung kam erst unterwegs): ~20 m/s, frühestens Pausenbeginn
  const to = Math.max(ms(open.from), at - (weg / 20) * 1000);
  const pauses = [...car.pauses];
  pauses[i] = { ...open, to: new Date(Math.min(to, now)).toISOString() };
  return withCarTimes({ ...j, car: { ...car, pauses } }, now);
}
