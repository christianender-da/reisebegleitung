/**
 * Nerd-Modus: Bahnhofs-Steckbrief (Wikidata/Wikipedia/Commons) und Umgebung (OpenStreetMap).
 *
 * Zuordnung ohne Raten: Haltestelle → Wikidata über die DHID (IFOPT, P12393; steckt in Transitous-IDs wie
 * „de-DELFI_de:06411:4734“) oder die EVA-Nummer (IBNR, P954). Nur reine Funktionen; Abrufe in `server/station.ts`.
 */
import type { ImageCredit, SourceRef, WikiProfile } from './vehicle.ts';

/** DHID aus einer Haltestellen-ID (Transitous/DELFI, auch mit Steig: „…de:06412:10:16:16“ → „de:06412:10“) */
export function dhidFromStopId(id: string | undefined): string | undefined {
  return id?.match(/(?:^|[_:-])(de:\d{5}:\d+)(?=$|:)/)?.[1];
}

/** EVA-Nummer aus einer DHID, wenn deren letzter Teil eine ist („de:15002:8010159“ → „8010159“) */
export function evaFromDhid(dhid: string | undefined): string | undefined {
  const last = dhid?.split(':')[2];
  return last && /^80\d{5}$/.test(last) ? last : undefined;
}

export const isDhid = (s: unknown): s is string => typeof s === 'string' && /^de:\d{5}:\d{1,10}$/.test(s);
export const isEva = (s: unknown): s is string => typeof s === 'string' && /^\d{7}$/.test(s);

/** Kurzdaten aus Wikidata */
export interface StationFacts {
  /** Jahr der Eröffnung (P1619) */
  opened?: number;
  /** Anzahl Gleise (P1103) */
  tracks?: number;
  /** Kulturdenkmal (P1435) */
  heritage?: boolean;
}

/** Bahnhofs-Steckbrief, wie ihn die Schnittstelle ausliefert (Bild ohne Adresse – über den eigenen Server laden) */
export interface StationView {
  /** Wikidata-ID, z. B. „Q682529“ */
  id: string;
  name: string;
  facts: StationFacts;
  wiki?: Omit<WikiProfile, 'image'> & { image?: { width?: number; height?: number; credit: ImageCredit } };
  /** Koordinaten für die Umgebung */
  coord?: { lat: number; lon: number };
  sources: SourceRef[];
}

/** Arten in der Umgebung (OpenStreetMap-Merkmale) */
export const NEARBY_KINDS = [
  { key: 'toilets', match: (t: Record<string, string>) => t.amenity === 'toilets', icon: '🚻' },
  { key: 'bakery', match: (t: Record<string, string>) => t.shop === 'bakery', icon: '🥐' },
  { key: 'cafe', match: (t: Record<string, string>) => t.amenity === 'cafe', icon: '☕' },
  { key: 'supermarket', match: (t: Record<string, string>) => t.shop === 'supermarket' || t.shop === 'convenience', icon: '🛒' },
  { key: 'pharmacy', match: (t: Record<string, string>) => t.amenity === 'pharmacy', icon: '💊' },
  { key: 'atm', match: (t: Record<string, string>) => t.amenity === 'atm', icon: '🏧' },
  { key: 'bicycle', match: (t: Record<string, string>) => t.amenity === 'bicycle_parking', icon: '🚲' },
  { key: 'taxi', match: (t: Record<string, string>) => t.amenity === 'taxi', icon: '🚕' },
  { key: 'lockers', match: (t: Record<string, string>) => t.amenity === 'luggage_locker', icon: '🧳' },
] as const;

export type NearbyKind = (typeof NEARBY_KINDS)[number]['key'];

/** Overpass-Abfrage: alle Arten im Umkreis (m) um einen Punkt, mit Mittelpunkt bei Flächen */
export function overpassQuery(lat: number, lon: number, radius = 300): string {
  const f = ['["amenity"="toilets"]', '["shop"="bakery"]', '["amenity"="cafe"]', '["shop"~"^(supermarket|convenience)$"]', '["amenity"="pharmacy"]', '["amenity"="atm"]', '["amenity"="bicycle_parking"]', '["amenity"="taxi"]', '["amenity"="luggage_locker"]'];
  const at = `(around:${Math.round(radius)},${lat.toFixed(6)},${lon.toFixed(6)})`;
  return `[out:json][timeout:25];(${f.map((x) => `nwr${x}${at};`).join('')});out center tags qt 200;`;
}

export interface NearbyItem {
  kind: NearbyKind;
  icon: string;
  name?: string;
  /** Luftlinie in Metern */
  distance: number;
  /** Öffnungszeiten roh aus OSM, falls vorhanden */
  openingHours?: string;
  /** Stelle auf openstreetmap.org */
  url: string;
}

export interface NearbyView {
  items: NearbyItem[];
  /** Grund, falls die Umgebung gerade nicht abrufbar ist (z. B. „overpass 429“, „Zeitüberschreitung“) – nicht gecacht */
  error?: string;
  /** Stand der Daten */
  at: string;
  sources: SourceRef[];
}

/** Abstand zweier Punkte in Metern (für kurze Strecken genau genug) */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = (x: number) => (x * Math.PI) / 180;
  const x = r(b.lon - a.lon) * Math.cos(r((a.lat + b.lat) / 2));
  const y = r(b.lat - a.lat);
  return Math.round(6_371_000 * Math.hypot(x, y));
}

type OverpassElement = { type?: string; id?: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> };

/** Overpass-Antwort → je Art die nächste Stelle (nach Entfernung sortiert) */
export function nearbyFromOverpass(raw: unknown, from: { lat: number; lon: number }): NearbyItem[] {
  const els = (raw as { elements?: OverpassElement[] } | null)?.elements;
  if (!Array.isArray(els)) return [];
  const best = new Map<NearbyKind, NearbyItem>();
  for (const e of els) {
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    const t = e.tags ?? {};
    if (typeof lat !== 'number' || typeof lon !== 'number' || !e.type || !e.id) continue;
    for (const k of NEARBY_KINDS) {
      if (!k.match(t)) continue;
      const distance = distanceM(from, { lat, lon });
      const old = best.get(k.key);
      if (old && old.distance <= distance) continue;
      best.set(k.key, {
        kind: k.key,
        icon: k.icon,
        name: t.name?.trim() || undefined,
        distance,
        openingHours: t.opening_hours?.trim() || undefined,
        url: `https://www.openstreetmap.org/${e.type}/${e.id}`,
      });
    }
  }
  return [...best.values()].sort((a, b) => a.distance - b.distance);
}

export const OSM_SOURCE: SourceRef = {
  id: 'osm',
  name: 'OpenStreetMap',
  url: 'https://www.openstreetmap.org/copyright',
  use: { de: 'Umgebung von Bahnhöfen (WC, Bäcker, Supermarkt …)', en: 'Around stations (toilets, bakery, supermarket …)' },
  terms: { de: '© OpenStreetMap-Mitwirkende, ODbL', en: '© OpenStreetMap contributors, ODbL' },
  termsUrl: 'https://www.openstreetmap.org/copyright',
};
