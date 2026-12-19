/**
 * Umwandlung der MOTIS-2-Antworten (z. B. Transitous, API v6) in das eigene Datenmodell.
 * Feldnamen laut MOTIS-OpenAPI (Place, Leg, Itinerary, Match).
 */
import { decodePolyline, simplifyShape } from './car.ts';
import type { Journey, Leg, Mode, StopHit, Stopover } from './types.ts';

export interface MotisPlace {
  name: string;
  stopId?: string;
  parentId?: string;
  lat?: number;
  lon?: number;
  arrival?: string;
  departure?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
  track?: string;
  scheduledTrack?: string;
  cancelled?: boolean;
  arrivalTimestampReason?: string;
  departureTimestampReason?: string;
}

export interface MotisLeg {
  mode: string;
  from: MotisPlace;
  to: MotisPlace;
  duration?: number;
  startTime?: string;
  endTime?: string;
  scheduledStartTime?: string;
  scheduledEndTime?: string;
  realTime?: boolean;
  cancelled?: boolean;
  headsign?: string;
  tripId?: string;
  routeShortName?: string;
  tripShortName?: string;
  displayName?: string;
  agencyName?: string;
  intermediateStops?: MotisPlace[];
  distance?: number;
  legGeometry?: { points: string; precision?: number; length?: number };
  /** Auto: Abbiegeschritte mit Straßennamen (z. B. „A 5“) */
  steps?: { streetName?: string }[];
}

export interface MotisItinerary {
  duration?: number;
  startTime?: string;
  endTime?: string;
  transfers?: number;
  legs: MotisLeg[];
}

export interface MotisMatch {
  id: string;
  name: string;
  type?: string;
  lat?: number;
  lon?: number;
  street?: string;
  houseNumber?: string;
  zip?: string;
  modes?: string[];
  areas?: { name: string; adminLevel?: number; default?: boolean }[];
}

const MODES: Record<string, Mode> = {
  HIGHSPEED_RAIL: 'highspeed',
  LONG_DISTANCE: 'longdistance',
  NIGHT_RAIL: 'night',
  REGIONAL_FAST_RAIL: 'regional',
  REGIONAL_RAIL: 'regional',
  RAIL: 'regional',
  SUBURBAN: 'suburban',
  SUBWAY: 'subway',
  METRO: 'subway',
  TRAM: 'tram',
  CABLE_CAR: 'tram',
  FUNICULAR: 'tram',
  BUS: 'bus',
  ODM: 'bus',
  FLEX: 'bus',
  COACH: 'coach',
  FERRY: 'ferry',
  WALK: 'walk',
};

export function motisMode(m: string | undefined): Mode {
  return (m && MODES[m]) || 'other';
}

/**
 * MOTIS liefert ohne Echtzeit in departure/arrival die Planzeit. Echtzeit gilt nur, wenn der Zeitstempel-Grund
 * nicht NO_RT_DATA/INCONSISTENT_RT ist (oder – bei fehlendem Grund – der Abschnitt realTime meldet).
 */
function rt(reason: string | undefined, legRealtime: boolean): boolean {
  if (reason) return reason !== 'NO_RT_DATA' && reason !== 'INCONSISTENT_RT';
  return legRealtime;
}

export function motisStopover(p: MotisPlace, legRealtime = false): Stopover {
  const s: Stopover = {
    stop: { id: p.stopId ?? `${p.lat},${p.lon}`, name: p.name, lat: p.lat, lon: p.lon },
  };
  if (p.scheduledArrival) s.plannedArrival = p.scheduledArrival;
  if (p.scheduledDeparture) s.plannedDeparture = p.scheduledDeparture;
  if (p.arrival && (p.scheduledArrival ? rt(p.arrivalTimestampReason, legRealtime) : true)) s.arrival = p.arrival;
  if (p.departure && (p.scheduledDeparture ? rt(p.departureTimestampReason, legRealtime) : true)) s.departure = p.departure;
  // Ohne Planzeit (z. B. Fußweg) ist die gelieferte Zeit die einzige
  if (!s.plannedArrival && s.arrival) s.plannedArrival = s.arrival;
  if (!s.plannedDeparture && s.departure) s.plannedDeparture = s.departure;
  const planned = p.scheduledTrack ?? p.track;
  if (planned) s.plannedTrack = planned;
  if (p.track) s.track = p.track;
  if (p.cancelled) s.cancelled = true;
  return s;
}

/** Zugnummer ohne führende Nullen; nur wenn rein numerisch oder mit Gattung (z. B. „NJ 409“ → „409“) */
function trainNumber(l: MotisLeg): string | undefined {
  const raw = l.tripShortName?.trim();
  if (!raw) return undefined;
  const m = raw.match(/(\d+)\s*$/);
  if (!m) return undefined;
  return String(Number(m[1]));
}

export function motisLeg(l: MotisLeg): Leg {
  const mode = motisMode(l.mode);
  const realtime = Boolean(l.realTime);
  if (mode === 'walk') {
    const from = motisStopover({ ...l.from, scheduledDeparture: l.scheduledStartTime ?? l.startTime, departure: l.startTime }, false);
    const to = motisStopover({ ...l.to, scheduledArrival: l.scheduledEndTime ?? l.endTime, arrival: l.endTime }, false);
    // Fußwege haben keine Echtzeit – nur die Planzeit behalten
    delete from.departure;
    delete to.arrival;
    return { kind: 'walk', mode, from, to, stopovers: [], cancelled: false, realtime: false, walkMin: Math.round((l.duration ?? 0) / 60) };
  }
  const leg: Leg = {
    kind: 'ride',
    mode,
    from: motisStopover(l.from, realtime),
    to: motisStopover(l.to, realtime),
    stopovers: (l.intermediateStops ?? []).map((p) => motisStopover(p, realtime)),
    cancelled: Boolean(l.cancelled),
    realtime,
  };
  const number = trainNumber(l);
  if (number) leg.number = number;
  // „RE98 (15022)“ → „RE98“ (Zugnummer steht in number)
  const line = (l.displayName?.trim() || l.routeShortName?.trim())?.replace(/\s*\(\d+\)$/, '');
  if (line) leg.line = line;
  if (l.headsign) leg.headsign = l.headsign;
  if (l.agencyName) leg.operator = l.agencyName;
  if (l.tripId) leg.tripId = l.tripId;
  return leg;
}

export function motisJourney(it: MotisItinerary): Journey {
  return { legs: it.legs.map(motisLeg) };
}

/** Treffer der Haltestellensuche (nur Halte) */
export function motisStopHit(m: MotisMatch): StopHit {
  const areas = m.areas ?? [];
  const place = areas.find((a) => a.default)?.name ?? areas.filter((a) => (a.adminLevel ?? 0) <= 8).at(-1)?.name;
  const hit: StopHit = { id: m.id, name: m.name, modes: [...new Set((m.modes ?? []).map(motisMode))] };
  if (place && !m.name.includes(place)) hit.place = place;
  return hit;
}

/** Autoroute aus plan(directModes=CAR).direct[0] → Reise mit einem Abschnitt „car“ (ab 0.19.0) */
export function motisCarJourney(it: MotisItinerary, from: { name: string; lat: number; lon: number }, to: { name: string; lat: number; lon: number }): Journey | null {
  const l = it.legs.find((x) => x.mode === 'CAR');
  if (!l) return null;
  const dep = l.scheduledStartTime ?? l.startTime ?? it.startTime;
  const arr = l.scheduledEndTime ?? l.endTime ?? it.endTime;
  if (!dep || !arr) return null;
  const shape = l.legGeometry?.points ? simplifyShape(decodePolyline(l.legGeometry.points, l.legGeometry.precision ?? 6)) : undefined;
  const leg: Leg = {
    kind: 'ride',
    mode: 'car',
    from: { stop: { id: `${from.lat},${from.lon}`, name: from.name, lat: from.lat, lon: from.lon }, plannedDeparture: dep },
    to: { stop: { id: `${to.lat},${to.lon}`, name: to.name, lat: to.lat, lon: to.lon }, plannedArrival: arr },
    stopovers: [],
    cancelled: false,
    realtime: false,
  };
  if (shape) leg.shape = shape;
  if (l.distance) leg.distanceM = Math.round(l.distance);
  const roads = autobahnen(l.steps);
  if (roads.length) leg.roads = roads;
  return { legs: [leg], car: { pauses: [] } };
}

/** befahrene Autobahnen in Reihenfolge, Schreibweise der Autobahn-API („A 5“ → „A5“) */
function autobahnen(steps: MotisLeg['steps']): string[] {
  const out: string[] = [];
  for (const st of steps ?? []) {
    for (const part of (st.streetName ?? '').split(/[;,/]/)) {
      const m = part.trim().match(/^A\s?(\d{1,3})$/);
      const road = m ? `A${m[1]}` : null;
      if (road && !out.includes(road)) out.push(road);
    }
  }
  return out.slice(0, 12);
}

/** Treffer der Ortssuche (Adresse, Ort, Halt) mit Koordinaten; id = „lat,lon“ */
export function motisPlaceHit(m: MotisMatch): StopHit | null {
  if (typeof m.lat !== 'number' || typeof m.lon !== 'number') return null;
  const areas = m.areas ?? [];
  const city = areas.find((a) => a.default)?.name ?? areas.filter((a) => (a.adminLevel ?? 0) <= 8).at(-1)?.name;
  const kind: StopHit['kind'] = m.type === 'ADDRESS' ? 'address' : m.type === 'STOP' ? 'stop' : 'place';
  const name = kind === 'address' && m.street ? `${m.street}${m.houseNumber ? ' ' + m.houseNumber : ''}` : m.name;
  // Region zur Unterscheidung (z. B. „Saalekreis, Sachsen-Anhalt“), bei Adressen der Ort
  const region = areas.filter((a) => (a.adminLevel ?? 0) >= 4 && (a.adminLevel ?? 0) <= 6).map((a) => a.name).reverse();
  const place = kind === 'place' ? region.slice(0, 2).join(', ') : city;
  const hit: StopHit = { id: `${m.lat.toFixed(6)},${m.lon.toFixed(6)}`, name, modes: [], kind, lat: m.lat, lon: m.lon };
  if (place && !name.includes(place)) hit.place = place;
  return hit;
}
