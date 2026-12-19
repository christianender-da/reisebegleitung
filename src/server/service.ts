/**
 * Reisebegleitung auf dem Server: Haltestellensuche, Verbindungssuche, Reisen speichern und mit Echtzeit auffrischen,
 * bei geplatzten Anschlüssen Alternativen suchen und per Web Push melden.
 *
 * Last für Transitous gering halten: /plan nur auf Nutzeranfrage bzw. bei einem neuen Auslöser (danach höchstens alle
 * 10 min erneut), Fahrtverläufe (/trip) 60 s im Cache, Live-Abfrage nur von 3 h vor Abfahrt bis 30 min nach Ankunft.
 */
import {
  lineName,
  alternativesTrigger,
  applyBoarding,
  bindingLifted,
  changeWindow,
  demoManualJourneys,
  DEMO_KEEP_LEGS,
  DEMO_SCENES,
  isReplaced,
  sharedPrefix,
  DEMO_STOP,
  demoAlternativeJourneys,
  demoJourney,
  demoScene,
  isDemoJourney,
  isCarJourney,
  dueViewerEvents,
  markViewerEvents,
  viewerStatus,
  type ViewerEventKind,
  type ViewerMarks,
  type ViewerStatus,
  applyCarAction,
  endAutoPause,
  pauseCandidate,
  pausePlacesFromAutobahn,
  pausePlacesFromOverpass,
  pausePlacesQuery,
  carProgress,
  tomtomRouteUrl,
  trafficFromTomtom,
  type CarTraffic,
  startAutoPause,
  type PausePlace,
  CAR_ACTIONS,
  type CarAction,
  type CarFix,
  isDemoStop,
  matchesDemo,
  liftedFor,
  rateAlternative,
  replaceRemainder,
  createClient,
  emptyBoarding,
  journeyEnd,
  journeyPlannedStart,
  progress,
  refreshJourney,
  searchModes,
  TICKETS,
  transfers,
  TransitousError,
  type Boarding,
  type Journey,
  type Leg,
  type Progress,
  type StopHit,
  type Ticket,
  type Transfer,
  type TransitousClient,
  demoSeries,
  guessVehicle,
  parseVehicleNumber,
  seriesInfo,
  SERIES,
  LOCOMOTIVES,
  type VehicleObservation,
  TRAM_FLEETS,
  TRAM_TYPES,
  typicalTable,
  vehicleView,
  type TypicalRow,
  type TypicalTable,
  type VehicleGroup,
  type VehicleGuess,
  type VehicleView,
  type WikiProfile,
} from '../core/index.ts';
import { createVehicleLookup, type SequenceQuery } from './vehicle.ts';
import { createStationLookup, OVERPASS_URL, type StationQuery } from './station.ts';
import { OSM_SOURCE, type NearbyView, type StationView } from '../core/station.ts';
import type { CacheLike, GrantRecord, StoredAlternatives, TripRecord, TripStore } from './store.ts';
import { parseVapidJwk, sendPush, validSubscription, vapidPublicKey, type VapidConfig } from './webpush.ts';
import { carryIrisTracks, createIris, type Iris } from './iris.ts';

export interface JourneyServiceOptions {
  store: TripStore;
  /** Pflicht laut Transitous: „<Anwendung>/<Version> (+<Kontakt>)“ */
  userAgent: string;
  /** andere MOTIS-Instanz (Standard: Transitous) */
  apiBase?: string;
  /** Standard: caches.default (Workers), sonst ohne Cache */
  cache?: CacheLike | null;
  /** für Tests */
  client?: TransitousClient;
  /** Web Push: privater VAPID-Schlüssel (JWK als JSON, z. B. Secret) + Kontakt (mailto:/https:) – ohne: keine Benachrichtigungen */
  push?: { privateJwk: string | undefined; subject: string } | null;
  /** Ziel beim Antippen der Benachrichtigung (Standard „/“) */
  notifyUrl?: (scope: string) => string;
  /** für Tests: Versand ersetzen */
  sendPush?: typeof sendPush;
  /** fehlende Zuggleise aus DB IRIS ergänzen (inoffiziell, ohne Key) – Standard aus */
  irisPlatforms?: boolean;
  /** andere IRIS-Adresse (z. B. lokale Weiterleitung) */
  irisBase?: string;
  /** für Tests: IRIS ersetzen */
  iris?: Iris;
  /**
   * Nerd-Modus (Fahrzeug, Steckbrief aus Wikipedia, Foto mit Nachweis): Standard an, `false` = aus.
   * `typical`: Tabelle „Linie/Betreiber → typische Baureihe“ (regionales Wissen der einbindenden App);
   * `fetchSequence`: berechtigte Quelle für die Wagenreihung (ohne: nur „typisch“ bzw. Gattung).
   */
  /** für Tests: Abrufe für den Nerd-Modus (Wikipedia/Wikidata/Commons) ersetzen */
  fetch?: typeof fetch;
  /** andere Overpass-Instanz für die Umgebung von Bahnhöfen (Standard: overpass-api.de) */
  overpassUrl?: string;
  vehicle?:
    | false
    | {
        typical?: TypicalRow[] | TypicalTable;
        fetchSequence?: (q: SequenceQuery) => Promise<unknown | null>;
        /** Foto auswerten (z. B. mit einem Bildmodell) – ohne: kein Foto-Knopf. Läuft nur für Bearbeitende. */
        identifyPhoto?: (req: PhotoRequest) => Promise<PhotoResult | null>;
        /** jede eigene Angabe (eingetippt/Foto), z. B. um „typisch“-Tabellen zu verbessern; Fehler werden ignoriert */
        onObserved?: (o: VehicleSighting) => void | Promise<void>;
      };
  /**
   * Betrachter-Ereignisse (ab 0.22.0): „geteilt“, „losgefahren“, „verspätet“, „angekommen“ je Freigabe an eine Person. Die
   * einbindende App entscheidet, ob und wie sie benachrichtigt (Text z. B. mit tripEventMessage). Fehler werden ignoriert.
   */
  onTripEvent?: (e: TripEvent) => void | Promise<void>;
  /**
   * Autoreisen (ab 0.23.0): aktuelle echte Position des Autos, z. B. das iPhone der Person über Home Assistant; null = keine.
   * Wird beim Abruf an laufende Autoreisen gehängt (eigene Ansicht, Teilen-Links, Betrachter, Ereignisse), nicht gespeichert.
   * Die App entscheidet, für wen (owner/scope) sie eine Position hat.
   */
  carPosition?: (trip: { owner: string; scope: string }) => Promise<CarFix | null>;
  /**
   * Verkehrslage für Autoreisen (ab 0.24.0, nur zusammen mit carPosition): TomTom-Schlüssel mit „Routing API“. In Fahrt höchstens
   * alle 5 min je Reise eine Abfrage vom Standort zum Ziel (Ankunft mit Stau, Staus auf der Strecke, „steht im Stau“).
   */
  traffic?: { tomtomKey: string; baseUrl?: string };
}

export interface TripEvent {
  kind: 'shared' | ViewerEventKind;
  /** Empfänger (Kennung der einbettenden App) */
  viewer: string;
  grantId: string;
  scope: string;
  tripId: string;
  /** Anzeigename des Teilenden */
  sharedBy: string | null;
  status: ViewerStatus;
}

/** Foto zur Auswertung: verkleinertes JPEG/PNG/WebP (base64, ohne Metadaten) mit Hinweisen zur Fahrt */
export interface PhotoRequest {
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  /** base64 ohne data:-Präfix */
  data: string;
  line?: string;
  operator?: string;
  mode: Leg['mode'];
  /** typische Baureihe der Linie (falls bekannt) und alle bekannten Baureihen */
  typical?: { id: string; name: string };
  candidates: { id: string; name: string }[];
}

export interface PhotoResult {
  /** am Fahrzeug gelesene Nummer, wie aufgedruckt */
  number?: string | null;
  /** Baureihe (Nummer) aus den Kandidaten */
  series?: string | null;
  confidence: 'high' | 'medium' | 'low';
  reason?: string;
}

/** Sichtung: eigene Angabe mit Fahrt-Daten, ohne Foto */
export interface VehicleSighting {
  scope: string;
  tripId: string;
  leg: number;
  line?: string;
  operator?: string;
  mode: Leg['mode'];
  /** geplante Abfahrt des Abschnitts */
  departure?: string;
  seriesId?: string;
  number?: string;
  tz?: string;
  source: VehicleObservation['source'];
  at: string;
}

/** Linie ohne gespeicherte Reise (z. B. aus einer Abfahrtstafel) */
export interface LineInput {
  line: string;
  /** Betreiber wie bei Transitous, z. B. „DB Regio AG Mitte Region Hessen“ (leer = unbekannt) */
  operator?: string;
  mode: Leg['mode'];
}

const LINE_MODES: Leg['mode'][] = ['highspeed', 'longdistance', 'night', 'regional', 'suburban', 'subway', 'tram', 'bus', 'coach', 'ferry', 'other'];

/** max. Größe eines Fotos (data:-URL) */
export const VEHICLE_PHOTO_MAX = 1_500_000;

export interface TripView {
  id: string;
  ticket: Ticket;
  dticket: boolean;
  journey: Journey;
  boarding: Boarding;
  alternatives: StoredAlternatives | null;
  progress: Progress;
  transfers: Transfer[];
  refreshedAt: string | null;
  stale?: boolean;
  /** eine Alternative wurde übernommen – „Zurück zur ursprünglichen Verbindung“ möglich */
  replaced?: boolean;
  /** ab diesem Abschnitt weicht die Reise von der ursprünglichen ab (nach „Übernehmen“) */
  replacedFrom?: number;
  /** Testfahrt ab der Testhaltestelle: aktuelle Szene (wechselt jede Minute) */
  demo?: { scene: number; scenes: number; key: string; next: string };
}

export type BoardingAction = 'checkin' | 'missed' | 'undo';

export class JourneyError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export function errorCode(e: unknown): string {
  return e instanceof JourneyError || e instanceof TransitousError ? e.code : 'unavailable';
}

const TRIP_FRESH_S = 60;
const TRIP_STALE_S = 7200;
/** Verkehrsdaten der Autobahn GmbH (frei, ohne Schlüssel) */
const AUTOBAHN_API = 'https://verkehr.autobahn.de/o/autobahn';
const PLAN_TTL_S = 1800;
const VISIBLE_AFTER_ARRIVAL_MS = 2 * 3600_000;
const DELETE_AFTER_ARRIVAL_MS = 2 * 86400_000;
const LIVE_BEFORE_MS = 3 * 3600_000;
const LIVE_AFTER_MS = 30 * 60_000;
/** mehr als 30 min vor Abfahrt nur alle 5 min auffrischen */
const EARLY_MS = 30 * 60_000;
const EARLY_REFRESH_MS = 5 * 60_000;
/** gleicher Auslöser: Alternativen höchstens so oft neu suchen */
const ALT_REFRESH_MS = 10 * 60_000;
const ALT_RESULTS = 4;
const MAX_REFRESH_PER_RUN = 3;
/** selbst gesuchte Alternativen so lange nach der Abfahrt des geplanten Anschlusses noch zeigen */
const MANUAL_KEEP_MS = 10 * 60_000;
/** Teilen-Links gelten bis so lange nach der (Echtzeit-)Ankunft */
export const SHARE_AFTER_ARRIVAL_MS = 2 * 3600_000;
const MAX_SHARES_PER_TRIP = 10;
/** Betrachtermodus: höchstens so viele Personen je Reise */
const MAX_GRANTS_PER_TRIP = 20;

/** Betrachtermodus: Person, mit der man teilen kann (liefert die einbettende App) */
export interface ShareTarget {
  /** Kennung in der einbettenden App (z. B. Benutzer-ID) */
  id: string;
  name: string;
}

/** Freigabe an eine Person – nur für den Teilenden */
export interface GrantInfo {
  id: string;
  viewer: string;
  label: string;
  createdAt: string;
  expiresAt: string;
}

/** Was eine Person im Betrachtermodus sieht: wie ein Teilen-Link (ohne Ticket), keine anderen Empfänger */
export interface ViewingTrip {
  /** Kennung der Freigabe (für Foto/Fahrzeug-Abrufe) */
  id: string;
  trip: SharedTripView;
  sharedBy: string | null;
  expiresAt: string;
  avatar: string | null;
  /** Bereich (scope) der Teilenden in der einbettenden App – z. B. um dort Eigentümer und Darstellung zuzuordnen (undurchsichtig) */
  scope: string;
}

export interface ShareInfo {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string;
}

/** Was Empfänger eines Teilen-Links sehen: wie TripView, aber ohne Ticketangaben */
export type SharedTripView = Omit<TripView, 'ticket' | 'dticket'> & { ticket?: undefined; dticket?: undefined };

export type SharedResult =
  | { status: 'ok'; trip: SharedTripView; expiresAt: string; sharedBy: string | null; avatar?: string | null }
  | { status: 'expired' }
  | { status: 'not-found' };

async function sha256(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return btoa(String.fromCharCode(...d)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Foto/Avatar: im Browser auf 256 px verkleinert (siehe ui/avatar.ts); Obergrenze als Schutz */
export const AVATAR_MAX_BYTES = 200_000;

export interface Avatar {
  type: 'image/jpeg' | 'image/png' | 'image/webp';
  bytes: Uint8Array;
  /** ändert sich mit dem Bild (für Cache-Adressen ?v=…) */
  version: string;
}

/** data:-URL prüfen und dekodieren – nur JPEG/PNG/WebP, Dateityp anhand der ersten Bytes */
export function parseAvatar(dataUrl: unknown): Omit<Avatar, 'version'> | null {
  if (typeof dataUrl !== 'string' || dataUrl.length > AVATAR_MAX_BYTES * 1.4 + 64) return null;
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m) return null;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  if (bytes.length < 12 || bytes.length > AVATAR_MAX_BYTES) return null;
  const b = (i: number, ...v: number[]) => v.every((x, k) => bytes[i + k] === x);
  const type = m[1] as Avatar['type'];
  const ok =
    type === 'image/jpeg' ? b(0, 0xff, 0xd8, 0xff) : type === 'image/png' ? b(0, 0x89, 0x50, 0x4e, 0x47) : b(0, 0x52, 0x49, 0x46, 0x46) && b(8, 0x57, 0x45, 0x42, 0x50);
  return ok ? { type, bytes } : null;
}

const shareExpiry = (arriveAt: string) => new Date(Date.parse(arriveAt) + SHARE_AFTER_ARRIVAL_MS).toISOString();

/** Ist ein Live-Abgleich fällig? (3 h vor Abfahrt bis 30 min nach Ankunft; vor Abfahrt seltener) */
export function refreshDue(r: Pick<TripRecord, 'departAt' | 'arriveAt' | 'refreshedAt'> & { journey?: Journey }, t: number): boolean {
  // Autoreisen: keine Fahrplandaten zum Abgleichen (Position und Ankunft rechnet core/car.ts aus Zeit und Pausen)
  if (r.journey && isCarJourney(r.journey)) return false;
  const dep = Date.parse(r.departAt);
  if (t < dep - LIVE_BEFORE_MS || t > Date.parse(r.arriveAt) + LIVE_AFTER_MS) return false;
  if (!r.refreshedAt) return true;
  const age = t - Date.parse(r.refreshedAt);
  return age >= (t < dep - EARLY_MS ? EARLY_REFRESH_MS : TRIP_FRESH_S * 1000);
}
const STOP_ID = /^[\w.:,@+\-]{1,200}$/;

const nowIso = () => new Date().toISOString();

function randomId(bytes = 9) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function defaultCache(): CacheLike | null {
  const c = (globalThis as { caches?: { default?: CacheLike } }).caches;
  return c?.default ?? null;
}

export function parseTicket(v: unknown): Ticket | null {
  return typeof v === 'string' && (TICKETS as string[]).includes(v) ? (v as Ticket) : null;
}

/** Ort für Autoreisen: „lat,lon“ */
const LATLON = /^(-?\d{1,2}(?:\.\d{1,7})?),(-?\d{1,3}(?:\.\d{1,7})?)$/;
function parseLatLon(id: string, name: string | undefined): { name: string; lat: number; lon: number } | null {
  const m = LATLON.exec(id);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { name: (name?.trim() || `${lat.toFixed(4)}, ${lon.toFixed(4)}`).slice(0, 100), lat, lon };
}

export interface CarPlanQuery {
  /** „lat,lon“ aus searchPlaces */
  from: string;
  to: string;
  fromName?: string;
  toName?: string;
  time?: string;
  arriveBy: boolean;
}

export interface PlanQuery {
  from: string;
  to: string;
  /** Anzeigenamen wie gewählt (optional) */
  fromName?: string;
  toName?: string;
  time?: string;
  arriveBy: boolean;
  ticket: Ticket;
  dticket: boolean;
}

export function createJourneyService(opts: JourneyServiceOptions) {
  const client = opts.client ?? createClient({ userAgent: opts.userAgent, baseUrl: opts.apiBase });
  const cache = opts.cache === undefined ? defaultCache() : opts.cache;
  const store = opts.store;
  const key = (path: string) => new Request(`https://cache.internal/reisebegleitung/${path}`);
  /** ohne Cache (Tests, lokal): Verkehrslage je Reise und 5-min-Fenster */
  const memoryTraffic = new Map<string, { bucket: number; value: CarTraffic | null }>();
  // ohne Cache-API (z. B. Tests): Suchergebnisse im Speicher
  const memory = new Map<string, Journey[]>();
  const vapidJwk = parseVapidJwk(opts.push?.privateJwk);
  const vapid: VapidConfig | null = vapidJwk && opts.push ? { privateJwk: vapidJwk, subject: opts.push.subject } : null;
  const push = opts.sendPush ?? sendPush;
  const iris: Iris | null = opts.iris ?? (opts.irisPlatforms ? createIris({ userAgent: opts.userAgent, cache, base: opts.irisBase }) : null);
  const withTracks = async (j: Journey) => (iris ? iris.enrich(j).catch(() => j) : j);

  /** Alternativen pflegen: neu suchen bei neuem Auslöser (und alle 10 min), löschen, wenn alles wieder passt */
  async function maintainAlternatives(r: TripRecord, t: number): Promise<TripRecord> {
    // selbst gesuchte Alternativen bleiben bis kurz nach der geplanten Abfahrt des Anschlusses stehen (keine automatische Suche, kein Push)
    if (r.alternatives?.reason === 'manual' && t < Date.parse(r.alternatives.until ?? r.alternatives.time) + MANUAL_KEEP_MS) return r;
    const trigger = alternativesTrigger(r.journey, r.boarding, t);
    if (!trigger) {
      if (r.alternatives) await store.setAlternatives(r.id, null);
      return r.alternatives ? { ...r, alternatives: null } : r;
    }
    const prev = r.alternatives;
    if (prev && prev.key === trigger.key && t - Date.parse(prev.computedAt) < ALT_REFRESH_MS) return r;
    const ctx = { ticket: r.ticket, hasDTicket: r.dticket };
    const lifted = liftedFor(r.journey, trigger);
    const bookedTripIds = r.plannedJourney.legs.flatMap((l) => (l.tripId ? [l.tripId] : []));
    const dest = r.journey.legs.at(-1)!.to.stop;
    const alt: StoredAlternatives = { key: trigger.key, reason: trigger.reason, keepLegs: trigger.keepLegs, origin: trigger.origin, time: trigger.time, line: trigger.line, mode: trigger.mode, bindingLifted: lifted, computedAt: nowIso(), options: [] };
    try {
      const found = await client.plan({ from: trigger.origin.id, to: dest.id, time: trigger.time, modes: searchModes(ctx), results: ALT_RESULTS + 2 });
      alt.options = found
        .filter((j) => j.legs.some((l) => l.kind === 'ride'))
        .map((j) => rateAlternative(j, ctx, { bindingLifted: lifted, bookedTripIds }))
        // zuerst mit dem Ticket nutzbare, dann nach Ankunft
        .sort((a, b) => Number(b.covered) - Number(a.covered) || Date.parse(journeyEnd(a.journey) ?? '') - Date.parse(journeyEnd(b.journey) ?? ''))
        .slice(0, ALT_RESULTS);
    } catch (e) {
      alt.error = errorCode(e);
      alt.options = prev?.key === trigger.key ? prev.options : [];
    }
    await store.setAlternatives(r.id, alt);
    const next = { ...r, alternatives: alt };
    if (!prev || prev.key !== trigger.key) await notify(next);
    return next;
  }

  /** Benachrichtigung an alle Geräte des Bereichs */
  async function notify(r: TripRecord) {
    if (!vapid || !r.alternatives) return;
    const subs = await store.listPush(r.scope);
    await Promise.all(
      subs.map(async (s) => {
        const res = await push(s, { ...pushMessage(r, s.lang === 'en' ? 'en' : 'de'), url: opts.notifyUrl?.(r.scope) ?? '/', tag: `trip-${r.id}` }, vapid, { topic: `trip${r.id}` });
        if (res === 'gone') await store.removePush(s.endpoint);
      }),
    );
  }

  // ---------- Nerd-Modus ----------
  const vehicleOpts = opts.vehicle === false ? null : (opts.vehicle ?? {});
  const vehicles = vehicleOpts ? createVehicleLookup({ userAgent: opts.userAgent, cache, fetchSequence: vehicleOpts.fetchSequence, fetch: opts.fetch }) : null;
  // Bahnhöfe im Nerd-Modus (ab 0.13.0): gleiche Durchreiche und gleicher Cache wie beim Fahrzeug
  const stations = vehicles ? createStationLookup({ userAgent: opts.userAgent, cache, fetch: opts.fetch, vehicles, overpassUrl: opts.overpassUrl }) : null;
  const typical: TypicalTable | undefined =
    typeof vehicleOpts?.typical === 'function' ? vehicleOpts.typical : vehicleOpts?.typical ? typicalTable(vehicleOpts.typical) : undefined;

  /** Wagenreihungs-Anfrage aus einem Abschnitt (nur mit IRIS-Bahnhof und Zugnummer) */
  function sequenceQuery(leg: Leg): SequenceQuery | null {
    const category = (leg.line ?? '').trim().match(/^([A-Z]{1,5})(?![A-Z])/i)?.[1];
    const eva = leg.from.irisRef?.eva;
    const departure = leg.from.plannedDeparture;
    if (!category || !leg.number || !eva || !departure) return null;
    return { category, number: leg.number, eva, departure };
  }

  function rideLeg(r: TripRecord, k: unknown): Leg {
    const n = typeof k === 'number' ? k : Number(k);
    const leg = Number.isInteger(n) ? r.journey.legs[n] : undefined;
    if (!leg || leg.kind !== 'ride') throw new JourneyError('not-found');
    return leg;
  }

  const obsKey = (tripId: string, k: number) => `vehicle-obs:${tripId}:${k}`;

  async function getObservation(r: TripRecord, k: number): Promise<VehicleObservation | null> {
    const raw = await store.getPref(r.scope, obsKey(r.id, k));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as VehicleObservation;
    } catch {
      return null;
    }
  }

  /**
   * Steckbrief zur Schätzung. Bei „nur die Zuggattung“ ohne Foto: Das Bild zum Artikel (z. B. „Regionalbahn“) zeigt
   * irgendeinen Zug und würde wie das eigene Fahrzeug wirken.
   */
  async function profileFor(guess: VehicleGuess | undefined): Promise<WikiProfile | null> {
    const title = guess?.series?.wiki ?? guess?.product?.wiki;
    const wiki = title && vehicles ? await vehicles.wiki(title, 'de', guess?.series?.image).catch(() => null) : null;
    if (!wiki || guess?.accuracy !== 'product') return wiki;
    const { image: _image, ...text } = wiki;
    return text;
  }

  /** Fahrzeug + Steckbrief eines Abschnitts (eigene Angabe → Wagenreihung mit eingereichter Quelle → „typisch“) */
  async function legVehicle(r: TripRecord, k: unknown): Promise<{ view: VehicleView; wiki: WikiProfile | null }> {
    if (!vehicles) throw new JourneyError('not-found');
    const leg = rideLeg(r, k);
    const index = r.journey.legs.indexOf(leg);
    const obs = isDemoJourney(r.journey) ? null : await getObservation(r, index);
    if (obs) {
      const typicalGuess = guessVehicle(leg, undefined, typical);
      const series = seriesInfo(obs.number?.seriesId ?? obs.seriesId);
      const guess: VehicleGuess | undefined = series ? { accuracy: 'exact', series } : typicalGuess;
      const wiki = await profileFor(guess);
      const view = vehicleView(index, guess, wiki);
      view.observed = { number: obs.number?.display, tz: obs.number?.tz, source: obs.source, at: obs.at };
      if (vehicleOpts?.identifyPhoto) view.canIdentify = true;
      return { view, wiki };
    }
    if (isDemoJourney(r.journey)) {
      // Testfahrt: nichts abfragen
      const series = demoSeries(leg.line);
      const view = vehicleView(index, series ? { accuracy: 'typical', series } : undefined, null);
      if (series?.wiki) view.wiki = { title: series.wiki, lang: 'de', extract: '', url: `https://de.wikipedia.org/wiki/${encodeURIComponent(series.wiki.replace(/ /g, '_'))}` };
      return { view: { ...view, sources: [], demo: true }, wiki: null };
    }
    let groups: VehicleGroup[] | undefined;
    const q = vehicleOpts?.fetchSequence ? sequenceQuery(leg) : null;
    if (q) groups = await vehicles.coachSequence(q).catch(() => undefined);
    const guess = guessVehicle(leg, groups, typical);
    const wiki = await profileFor(guess);
    const view = vehicleView(index, guess, wiki);
    if (vehicleOpts?.identifyPhoto) view.canIdentify = true;
    return { view, wiki };
  }

  /** Linie ohne Reise → Fahrzeug (Eingaben begrenzt, sie kommen aus Abfahrtsdaten bzw. der Adresse) */
  async function lineVehicle(input: LineInput): Promise<{ view: VehicleView; wiki: WikiProfile | null }> {
    if (!vehicles) throw new JourneyError('not-found');
    const line = typeof input.line === 'string' ? input.line.trim() : '';
    const operator = typeof input.operator === 'string' ? input.operator.trim() : '';
    if (!line || line.length > 24 || operator.length > 100 || !LINE_MODES.includes(input.mode)) throw new JourneyError('not-found');
    const leg = { line, operator: operator || undefined, mode: input.mode } as Leg;
    const guess = guessVehicle(leg, undefined, typical);
    const wiki = await profileFor(guess);
    return { view: vehicleView(-1, guess, wiki), wiki };
  }

  /** eigene Angabe speichern und als Sichtung melden */
  async function observe(r: TripRecord, k: number, obs: VehicleObservation) {
    await store.setPref(r.scope, obsKey(r.id, k), JSON.stringify(obs));
    const leg = r.journey.legs[k];
    try {
      await vehicleOpts?.onObserved?.({
        scope: r.scope,
        tripId: r.id,
        leg: k,
        line: leg.line,
        operator: leg.operator,
        mode: leg.mode,
        departure: leg.from.plannedDeparture,
        seriesId: obs.number?.seriesId ?? obs.seriesId,
        number: obs.number?.display,
        tz: obs.number?.tz,
        source: obs.source,
        at: obs.at,
      });
    } catch (e) {
      console.warn('reisebegleitung onObserved', String(e));
    }
  }

  async function editableLeg(scope: string, id: string, k: unknown): Promise<{ r: TripRecord; index: number; leg: Leg }> {
    if (!vehicles) throw new JourneyError('not-found');
    const r = await store.get(scope, id);
    if (!r) throw new JourneyError('not-found');
    const leg = rideLeg(r, k);
    if (isDemoJourney(r.journey)) throw new JourneyError('bad-request');
    return { r, index: r.journey.legs.indexOf(leg), leg };
  }

  async function legVehicleImage(r: TripRecord, k: unknown): Promise<Response> {
    if (!vehicles) return new Response('not found', { status: 404 });
    const { wiki } = await legVehicle(r, k);
    if (!wiki?.image) return new Response('not found', { status: 404 });
    return vehicles.image(wiki.image.src);
  }

  /**
   * Live-Stand für Empfänger (Teilen-Link und Betrachtermodus): auffrischen wie im Widget, Ticketangaben entfernen.
   * null = abgelaufen (2 h nach der Ankunft, auch nach dem Auffrischen geprüft).
   */
  /** Autoreise in Fahrt (3 h vorher bis 1 h nach geplanter Ankunft): echte Position anhängen, falls die App eine hat */
  async function mitPosition(r: TripRecord, t = Date.now()): Promise<TripRecord> {
    if (!opts.carPosition || !isCarJourney(r.journey)) return r;
    if (t < Date.parse(r.departAt) - 3 * 3600_000 || t > Date.parse(r.arriveAt) + 3600_000) return r;
    const pos = await opts.carPosition({ owner: r.owner, scope: r.scope }).catch(() => null);
    if (!pos) return r;
    let mit: TripRecord = { ...r, journey: { ...r.journey, car: { ...(r.journey.car ?? { pauses: [] }), pos } } };
    const traffic = await trafficFor(mit, t).catch(() => null);
    if (traffic) mit = { ...mit, journey: { ...mit.journey, car: { ...mit.journey.car!, traffic } } };
    return autoPause(mit, t).catch(() => mit);
  }

  /** Verkehrslage (TomTom) für eine Autoreise in Fahrt mit echter Position; je Reise 5 min im Cache */
  async function trafficFor(r: TripRecord, t: number): Promise<CarTraffic | null> {
    const tt = opts.traffic;
    if (!tt?.tomtomKey) return null;
    const p = carProgress(r.journey, t);
    if (p.phase !== 'riding' || !p.liveAt) return null;
    const to = r.journey.legs[0].to.stop;
    const fix = r.journey.car!.pos!;
    if (typeof to.lat !== 'number' || typeof to.lon !== 'number') return null;
    const bucket = Math.floor(t / 300_000);
    const k = key(`traffic/${r.id}/${bucket}`);
    const hit = cache ? await cache.match(k) : undefined;
    if (hit) return (await hit.json()) as CarTraffic | null;
    if (!cache && memoryTraffic.get(r.id)?.bucket === bucket) return memoryTraffic.get(r.id)!.value;
    let value: CarTraffic | null = null;
    try {
      const res = await (opts.fetch ?? fetch)(tomtomRouteUrl(fix, { lat: to.lat, lon: to.lon }, tt.tomtomKey, tt.baseUrl), { headers: { 'User-Agent': opts.userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
      if (res.ok) value = trafficFromTomtom(await res.json(), t);
    } catch {
      value = null;
    }
    if (cache) await cache.put(k, new Response(JSON.stringify(value), { headers: { 'Cache-Control': 'max-age=300' } }));
    else memoryTraffic.set(r.id, { bucket, value });
    return value;
  }

  /** Automatische Pause (ab 0.24.0): an Rastanlage/Tankstelle beginnen, beim Weiterfahren beenden; gespeichert ohne Position */
  async function autoPause(r: TripRecord, t: number): Promise<TripRecord> {
    let next = endAutoPause(r.journey, t);
    if (!next && pauseCandidate(r.journey, t)) {
      const pos = r.journey.car!.pos!;
      const place = (await autobahnPlaces(r.journey.legs[0].roads ?? [], pos.lat, pos.lon))[0] ?? (await pausePlaces(pos.lat, pos.lon))[0];
      if (place) next = startAutoPause(r.journey, place, t);
    }
    if (!next) return r;
    const { pos: _pos, traffic: _traffic, ...car } = next.car!;
    const saved: Journey = { ...next, car };
    const arriveAt = next.legs[0].to.arrival ?? r.arriveAt;
    await store.updateLive(r.id, saved, arriveAt, r.refreshedAt ?? new Date(t).toISOString());
    return { ...r, journey: next, arriveAt };
  }

  /**
   * Rast- und Parkplätze an den Autobahnen der Route (Autobahn GmbH, frei ohne Schlüssel); Liste je Autobahn 1 Tag im Cache.
   * Höchstens 8 Autobahnen je Halt, parallel.
   */
  async function autobahnPlaces(roads: string[], lat: number, lon: number): Promise<PausePlace[]> {
    const lists = await Promise.all(
      roads
        .filter((x) => /^A\d{1,3}$/.test(x))
        .slice(0, 8)
        .map(async (road) => {
          const k = key(`autobahn-parking/${road}`);
          const hit = cache ? await cache.match(k) : undefined;
          let raw: unknown = hit ? await hit.json() : null;
          if (!hit) {
            try {
              const res = await (opts.fetch ?? fetch)(`${AUTOBAHN_API}/${road}/services/parking_lorry`, { headers: { 'User-Agent': opts.userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
              if (!res.ok) throw new Error(`autobahn ${res.status}`);
              raw = await res.json();
              if (cache) await cache.put(k, new Response(JSON.stringify(raw), { headers: { 'Cache-Control': 'max-age=86400' } }));
            } catch {
              return [];
            }
          }
          return pausePlacesFromAutobahn(raw, { lat, lon });
        }),
    );
    return lists.flat().sort((a, b) => Math.hypot(a.lat - lat, a.lon - lon) - Math.hypot(b.lat - lat, b.lon - lon));
  }

  /** Rastanlagen/Rastplätze/Tankstellen am Halt (OpenStreetMap); 30 Tage im Cache, nach Fehler 5 min Ruhe */
  async function pausePlaces(lat: number, lon: number): Promise<PausePlace[]> {
    const k = key(`pause-places/${lat.toFixed(3)},${lon.toFixed(3)}`);
    const hit = cache ? await cache.match(k) : undefined;
    if (hit) return ((await hit.json()) as PausePlace[] | null) ?? [];
    const put = async (v: PausePlace[] | null, ttl: number) => {
      if (cache) await cache.put(k, new Response(JSON.stringify(v), { headers: { 'Cache-Control': `max-age=${ttl}` } }));
    };
    try {
      const res = await (opts.fetch ?? fetch)(opts.overpassUrl ?? OVERPASS_URL, {
        method: 'POST',
        headers: { 'User-Agent': opts.userAgent, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ data: pausePlacesQuery(lat, lon) }).toString(),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`overpass ${res.status}`);
      const places = pausePlacesFromOverpass(await res.json(), { lat, lon });
      await put(places, 30 * 86400);
      return places;
    } catch {
      await put(null, 300);
      return [];
    }
  }

  async function sharedLive(r: TripRecord, t: number): Promise<{ trip: SharedTripView; expiresAt: string } | null> {
    if (t > Date.parse(shareExpiry(r.arriveAt))) return null;
    r = await mitPosition(r, t);
    let stale = false;
    let demo: TripView['demo'];
    let replaced: boolean | undefined;
    if (isDemoJourney(r.journey)) ({ record: r, demo, replaced } = await demoRecord(r, t));
    else if (refreshDue(r, t)) ({ record: r, stale } = await refresh(r));
    // nach dem Auffrischen kann sich die Ankunft verschoben haben
    if (t > Date.parse(shareExpiry(r.arriveAt))) return null;
    const { ticket: _t, dticket: _d, ...trip } = view({ record: r, stale, demo, replaced }, t);
    return { trip, expiresAt: shareExpiry(r.arriveAt) };
  }

  /** Stand für Betrachter (Testfahrt: Zeiten der laufenden Szene) */
  async function statusFor(r: TripRecord, t: number): Promise<ViewerStatus> {
    r = await mitPosition(r, t);
    // Testfahrt: Zeiten wandern mit der Runde – Verspätung gegen die eigene Planzeit, nicht gegen die beim Anlegen gespeicherte
    if (isDemoJourney(r.journey)) {
      const d = (await demoRecord(r, t)).record;
      return viewerStatus(d.journey, d.boarding, t);
    }
    return viewerStatus(r.journey, r.boarding, t, r.plannedJourney);
  }

  async function emit(e: TripEvent) {
    if (!opts.onTripEvent) return;
    try {
      await opts.onTripEvent(e);
    } catch (err) {
      console.warn('reisebegleitung onTripEvent', e.kind, String(err));
    }
  }

  /** fällige Betrachter-Ereignisse einer Reise melden (nur Reisen, die schon einmal mit Personen geteilt wurden) */
  async function checkViewerEvents(r: TripRecord, t: number): Promise<number> {
    // nach „angekommen“ kommt nichts mehr – dann auch nichts mehr rechnen (Testfahrten lesen sonst jede Minute Einstellungen)
    if (!r.viewerEvents || r.viewerEvents.arrived) return 0;
    const st = await statusFor(r, t);
    const due = dueViewerEvents(st, r.viewerEvents);
    if (!due.length) return 0;
    // erst merken, dann melden – lieber eine Nachricht verlieren als doppelt schicken
    await store.setViewerEvents(r.id, markViewerEvents(st, r.viewerEvents, t));
    const grants = await store.listGrants(r.scope, r.id);
    for (const kind of due) for (const g of grants) await emit({ kind, viewer: g.viewer, grantId: g.id, scope: r.scope, tripId: r.id, sharedBy: g.sharedBy, status: st });
    return due.length * grants.length;
  }

  /** Datensatz einer gültigen Freigabe an `viewer` (ohne Live-Abgleich) */
  async function grantedRecord(viewer: string, grantId: string): Promise<{ grant: GrantRecord; record: TripRecord } | null> {
    if (!viewer || !/^[\w-]{6,32}$/.test(grantId)) return null;
    const grant = await store.getGrant(grantId);
    if (!grant || grant.viewer !== viewer) return null;
    const r = await store.get(grant.scope, grant.tripId);
    if (!r || Date.now() > Date.parse(shareExpiry(r.arriveAt))) return null;
    return { grant, record: r };
  }

  /** Datensatz eines gültigen Teilen-Links (ohne Live-Abgleich) */
  async function sharedRecord(token: string): Promise<TripRecord | null> {
    if (!/^[\w-]{20,64}$/.test(token)) return null;
    const share = await store.getShare(await sha256(token));
    if (!share) return null;
    const r = await store.get(share.scope, share.tripId);
    if (!r || Date.now() > Date.parse(shareExpiry(r.arriveAt))) return null;
    return r;
  }

  async function cachedTrip(tripId: string): Promise<Leg[] | null> {
    if (!cache) return client.trip(tripId);
    const k = key(`trip/${encodeURIComponent(tripId)}`);
    const hit = await cache.match(k);
    const cached = hit ? ((await hit.json()) as { legs: Leg[] | null; fetchedAt: string }) : null;
    if (cached && Date.now() - Date.parse(cached.fetchedAt) < TRIP_FRESH_S * 1000) return cached.legs;
    try {
      const legs = await client.trip(tripId);
      await cache.put(k, new Response(JSON.stringify({ legs, fetchedAt: nowIso() }), { headers: { 'Cache-Control': `max-age=${TRIP_STALE_S}` } }));
      return legs;
    } catch (e) {
      if (cached) return cached.legs;
      throw e;
    }
  }

  async function refresh(r: TripRecord): Promise<{ record: TripRecord; stale: boolean }> {
    if (isCarJourney(r.journey)) return { record: r, stale: false };
    const res = await refreshJourney(r.journey, cachedTrip);
    res.journey = await withTracks(carryIrisTracks(r.journey, res.journey));
    const refreshedAt = nowIso();
    const arriveAt = journeyEnd(res.journey) ?? r.arriveAt;
    await store.updateLive(r.id, res.journey, arriveAt, refreshedAt);
    const record = await maintainAlternatives({ ...r, journey: res.journey, arriveAt, refreshedAt }, Date.now());
    return { record, stale: res.failed.length > 0 };
  }

  /**
   * Testfahrt: Uhrzeiten so verschoben, dass „jetzt“ in der aktuellen Szene liegt; Alternativen fest vorgegeben.
   * Check-ins und eine übernommene Alternative gelten für die laufende Runde (9 Szenen); mit Szene 1 beginnt alles neu.
   */
  /** Testfahrt: gewählte Alternative (Index in der sortierten Liste) als Einstellung je Reise */
  const demoChoiceKey = (id: string) => `demo-alt:${id}`;
  const demoManualKey = (id: string) => `demo-manual:${id}`;

  async function demoRecord(r: TripRecord, t: number): Promise<{ record: TripRecord; demo: NonNullable<TripView['demo']>; replaced: boolean; replacedFrom?: number }> {
    const sc = demoScene(t, Date.parse(r.createdAt) || 0);
    const original = demoJourney(sc.start);
    const boarding = { checkins: r.boarding.checkins.filter((e) => Date.parse(e.at) >= sc.round), missed: r.boarding.missed.filter((e) => Date.parse(e.at) >= sc.round) };
    const ctx = { ticket: r.ticket, hasDTicket: r.dticket };
    // Anschluss an den IC ist nie zu schaffen: Zugbindung aufgehoben, Alternativen ab der Demo-Messe
    const options = demoAlternativeJourneys(sc.start)
      .map((j) => rateAlternative(j, ctx, { bindingLifted: true, bookedTripIds: [] }))
      .sort((a, b) => Number(b.covered) - Number(a.covered) || Date.parse(journeyEnd(a.journey) ?? '') - Date.parse(journeyEnd(b.journey) ?? ''));
    const rate = (js: Journey[], lifted: boolean) =>
      js
        .map((j) => rateAlternative(j, ctx, { bindingLifted: lifted, bookedTripIds: [] }))
        .sort((a, b) => Number(b.covered) - Number(a.covered) || Date.parse(journeyEnd(a.journey) ?? '') - Date.parse(journeyEnd(b.journey) ?? ''));
    // Wahl gespeichert als „<Index>@<Zeitpunkt>“ bzw. „<Index>@<Zeitpunkt>@<bleibende Abschnitte>“ (selbst gesucht)
    const [idx, when, keepRaw] = ((await store.getPref(r.scope, demoChoiceKey(r.id))) ?? '').split('@');
    const keep = Number(keepRaw) || DEMO_KEEP_LEGS;
    const chosenFrom = keepRaw ? rate(demoManualJourneys(sc.start, keep), false) : options;
    const chosen = idx && Date.parse(when) >= sc.round ? chosenFrom[Number(idx)] : undefined;
    const journey = chosen ? replaceRemainder(original, boarding, keep, chosen.journey).journey : original;
    const trigger = alternativesTrigger(journey, boarding, t);
    let alternatives: StoredAlternatives | null = trigger
      ? { key: trigger.key, reason: trigger.reason, keepLegs: trigger.keepLegs, origin: trigger.origin, time: trigger.time, line: trigger.line, mode: trigger.mode, bindingLifted: liftedFor(journey, trigger), computedAt: new Date(t).toISOString(), options }
      : null;
    // „Alternativen anzeigen“ (selbst gesucht) in dieser Runde – solange das Umstiegsfenster offen ist
    const manualAt = Date.parse((await store.getPref(r.scope, demoManualKey(r.id))) ?? '');
    const w = !chosen && manualAt >= sc.round ? changeWindow(journey, boarding, t) : null;
    if (w) {
      alternatives = {
        key: w.key,
        reason: 'manual',
        keepLegs: w.keepLegs,
        origin: w.origin,
        time: w.time,
        until: w.until,
        bindingLifted: false,
        computedAt: new Date(t).toISOString(),
        options: rate(demoManualJourneys(sc.start, w.keepLegs), false),
      };
    }
    return {
      record: { ...r, journey, boarding, alternatives, refreshedAt: new Date(t).toISOString() },
      demo: { scene: sc.index + 1, scenes: DEMO_SCENES.length, key: sc.key, next: new Date(sc.next).toISOString() },
      replaced: !!chosen,
      replacedFrom: chosen ? keep : undefined,
    };
  }

  function view(
    { record: r, stale, demo, replaced, replacedFrom }: { record: TripRecord; stale?: boolean; demo?: TripView['demo']; replaced?: boolean; replacedFrom?: number },
    t: number,
  ): TripView {
    const isRepl = replaced ?? (!demo && isReplaced(r.journey, r.plannedJourney));
    return {
      demo,
      replaced: isRepl || undefined,
      replacedFrom: isRepl ? (replacedFrom ?? sharedPrefix(r.journey, r.plannedJourney)) : undefined,
      id: r.id,
      ticket: r.ticket,
      dticket: r.dticket,
      journey: r.journey,
      boarding: r.boarding,
      alternatives: r.alternatives,
      progress: progress(r.journey, t, r.boarding),
      transfers: transfers(r.journey, { boarding: r.boarding }),
      refreshedAt: r.refreshedAt,
      stale: stale || undefined,
    };
  }


  async function avatarVersion(scope: string): Promise<string | null> {
    return (await store.getPref(scope, 'avatar_v')) || null;
  }

  async function getAvatar(scope: string): Promise<Avatar | null> {
    const [data, version] = await Promise.all([store.getPref(scope, 'avatar'), store.getPref(scope, 'avatar_v')]);
    const a = data ? parseAvatar(data) : null;
    return a && version ? { ...a, version } : null;
  }
  return {
    async searchStops(q: string): Promise<StopHit[]> {
      const text = q.trim().slice(0, 80);
      if (text.length < 2) return [];
      // Testhaltestelle: Testfahrt mit allen Zuständen (ohne Transitous); echte Treffer, soweit erreichbar
      if (matchesDemo(text)) return [DEMO_STOP, ...(await client.searchStops(text, 7).catch(() => []))];
      const k = key(`stops/${encodeURIComponent(text.toLowerCase())}`);
      const hit = cache ? await cache.match(k) : undefined;
      if (hit) return hit.json();
      const hits = await client.searchStops(text, 8);
      if (cache) await cache.put(k, new Response(JSON.stringify(hits), { headers: { 'Cache-Control': 'max-age=86400' } }));
      return hits;
    },

    /** Ergebnis 30 min gemerkt, damit „Übernehmen“ nur planId + Nummer schicken muss */
    async plan(q: PlanQuery): Promise<{ planId: string; journeys: Journey[] }> {
      if (!STOP_ID.test(q.from) || !STOP_ID.test(q.to)) throw new JourneyError('bad-request');
      if (isDemoStop(q.from) || isDemoStop(q.to)) {
        // Testfahrt: Abfahrt in 4 min (die Szenen beginnen nach dem Anlegen)
        const journeys = [demoJourney(Math.ceil(Date.now() / 60_000) * 60_000 + 4 * 60_000)];
        const planId = randomId(12);
        if (cache) await cache.put(key(`plan/${planId}`), new Response(JSON.stringify(journeys), { headers: { 'Cache-Control': `max-age=${PLAN_TTL_S}` } }));
        else memory.set(planId, journeys);
        return { planId, journeys };
      }
      let time: string | undefined;
      if (q.time) {
        const t = Date.parse(q.time);
        if (!Number.isFinite(t) || t < Date.now() - 86400_000 || t > Date.now() + 180 * 86400_000) throw new JourneyError('bad-request');
        time = new Date(t).toISOString();
      }
      const found = (
        await client.plan({ from: q.from, to: q.to, time, arriveBy: q.arriveBy, modes: searchModes({ ticket: q.ticket, hasDTicket: q.dticket }), results: 5 })
      )
        .filter((j) => j.legs.some((l) => l.kind === 'ride'))
        .map((j) => {
          const from = q.fromName?.trim().slice(0, 100);
          const to = q.toName?.trim().slice(0, 100);
          return from && to ? { ...j, title: { from, to } } : j;
        });
      // Suchergebnisse ohne IRIS: zu viele Unteranfragen (Cloudflare Free: 50 je Aufruf); ergänzt wird nach „Übernehmen“
      const journeys = found;
      const planId = randomId(12);
      if (cache) await cache.put(key(`plan/${planId}`), new Response(JSON.stringify(journeys), { headers: { 'Cache-Control': `max-age=${PLAN_TTL_S}` } }));
      else memory.set(planId, journeys);
      return { planId, journeys };
    },

    /** Ortssuche für Autoreisen (Adressen, Orte, Halte), 1 Tag gemerkt */
    async searchPlaces(q: string): Promise<StopHit[]> {
      const text = q.trim().slice(0, 80);
      if (text.length < 2 || !client.searchPlaces) return [];
      const k = key(`places/${encodeURIComponent(text.toLowerCase())}`);
      const hit = cache ? await cache.match(k) : undefined;
      if (hit) return hit.json();
      const hits = await client.searchPlaces(text, 8);
      if (cache) await cache.put(k, new Response(JSON.stringify(hits), { headers: { 'Cache-Control': 'max-age=86400' } }));
      return hits;
    },

    /** Autoroute (Transitous directModes=CAR); wie plan() 30 min gemerkt, „Übernehmen“ mit planId + 0 */
    async planCar(q: CarPlanQuery): Promise<{ planId: string; journeys: Journey[] }> {
      const from = parseLatLon(q.from, q.fromName);
      const to = parseLatLon(q.to, q.toName);
      if (!from || !to || !client.planCar) throw new JourneyError('bad-request');
      let time: string | undefined;
      if (q.time) {
        const t = Date.parse(q.time);
        if (!Number.isFinite(t) || t < Date.now() - 86400_000 || t > Date.now() + 180 * 86400_000) throw new JourneyError('bad-request');
        time = new Date(t).toISOString();
      }
      const j = await client.planCar({ from, to, time, arriveBy: q.arriveBy });
      const journeys = j ? [{ ...j, title: { from: from.name, to: to.name } }] : [];
      const planId = randomId(12);
      if (cache) await cache.put(key(`plan/${planId}`), new Response(JSON.stringify(journeys), { headers: { 'Cache-Control': `max-age=${PLAN_TTL_S}` } }));
      else memory.set(planId, journeys);
      return { planId, journeys };
    },

    /** Autoreise: Losgefahren, Pause/Weiter, Dach auf/zu/automatisch */
    async carAction(scope: string, id: string, action: unknown): Promise<TripView> {
      if (typeof action !== 'string' || !(CAR_ACTIONS as string[]).includes(action)) throw new JourneyError('bad-request');
      const r = await store.get(scope, id);
      if (!r) throw new JourneyError('not-found');
      if (!isCarJourney(r.journey)) throw new JourneyError('bad-request');
      const journey = applyCarAction(r.journey, action as CarAction);
      const arriveAt = journey.legs[0].to.arrival ?? r.arriveAt;
      const t = nowIso();
      await store.updateLive(r.id, journey, arriveAt, t);
      return view({ record: await mitPosition({ ...r, journey, arriveAt, refreshedAt: t }) }, Date.now());
    },

    async createTrip(scope: string, owner: string, b: { planId?: unknown; index?: unknown; ticket?: unknown; dticket?: unknown }): Promise<string> {
      const ticket = parseTicket(b.ticket);
      if (!ticket || typeof b.planId !== 'string' || !/^[\w-]{8,40}$/.test(b.planId) || typeof b.index !== 'number') throw new JourneyError('bad-request');
      let journeys: Journey[] | undefined;
      if (cache) {
        const hit = await cache.match(key(`plan/${b.planId}`));
        journeys = hit ? ((await hit.json()) as Journey[]) : undefined;
      } else journeys = memory.get(b.planId);
      if (!journeys) throw new JourneyError('plan-expired');
      const chosen = journeys[b.index];
      if (!chosen) throw new JourneyError('bad-request');
      const demo = isDemoJourney(chosen);
      const j = demo || isCarJourney(chosen) ? chosen : await withTracks(chosen);
      const dticket = ticket === 'dticket' || b.dticket === true;
      const id = randomId();
      const t = nowIso();
      await store.insert({
        id,
        scope,
        owner,
        ticket,
        dticket,
        plannedJourney: j,
        journey: j,
        departAt: demo ? t : (journeyPlannedStart(j) ?? t),
        // Testfahrt bleibt einen Tag (Teilen-Links bis 2 h danach)
        arriveAt: demo ? new Date(Date.now() + 86400_000).toISOString() : (journeyEnd(j) ?? t),
        refreshedAt: t,
        createdAt: t,
        boarding: emptyBoarding(),
        alternatives: null,
      });
      await store.setPref(scope, 'dticket', dticket ? '1' : '0');
      return id;
    },

    /** Teilen-Link anlegen; der Token wird nur jetzt zurückgegeben (gespeichert ist nur sein Hash) */
    async createShare(scope: string, tripId: string, b: { label?: unknown }, sharedBy?: string | null): Promise<ShareInfo & { token: string }> {
      const r = await store.get(scope, tripId);
      if (!r) throw new JourneyError('not-found');
      if (Date.now() > Date.parse(shareExpiry(r.arriveAt))) throw new JourneyError('expired');
      if ((await store.listShares(scope, tripId)).length >= MAX_SHARES_PER_TRIP) throw new JourneyError('too-many');
      const token = randomId(24);
      const label = typeof b.label === 'string' ? b.label.trim().slice(0, 60) : '';
      const share = { id: randomId(9), tokenHash: await sha256(token), tripId, scope, label, sharedBy: sharedBy?.trim().slice(0, 60) || null, createdAt: nowIso() };
      await store.addShare(share);
      return { id: share.id, label, createdAt: share.createdAt, expiresAt: shareExpiry(r.arriveAt), token };
    },

    async listShares(scope: string, tripId: string): Promise<ShareInfo[]> {
      const r = await store.get(scope, tripId);
      if (!r) throw new JourneyError('not-found');
      return (await store.listShares(scope, tripId)).map((s) => ({ id: s.id, label: s.label, createdAt: s.createdAt, expiresAt: shareExpiry(r.arriveAt) }));
    },

    async revokeShare(scope: string, tripId: string, shareId: string) {
      const shares = await store.listShares(scope, tripId);
      if (!shares.some((s) => s.id === shareId)) throw new JourneyError('not-found');
      await store.deleteShare(scope, shareId);
    },

    /** Reise zu einem Teilen-Link (ohne Anmeldung): Live-Stand, ohne Ticketangaben; abgelaufen = 2 h nach Ankunft */
    async shared(token: string): Promise<SharedResult> {
      if (!/^[\w-]{20,64}$/.test(token)) return { status: 'not-found' };
      const share = await store.getShare(await sha256(token));
      if (!share) return { status: 'not-found' };
      const r = await store.get(share.scope, share.tripId);
      if (!r) return { status: 'expired' };
      const live = await sharedLive(r, Date.now());
      if (!live) return { status: 'expired' };
      return { status: 'ok', ...live, sharedBy: share.sharedBy, avatar: await avatarVersion(share.scope) };
    },

    /**
     * Betrachtermodus: Reise mit einer Person teilen (`target` aus der Liste der einbettenden App).
     * Doppelt teilen ändert nichts. Die Person sieht die Reise wie über einen Teilen-Link, aber angemeldet und ohne Link.
     */
    async createGrant(scope: string, tripId: string, target: ShareTarget, sharedBy?: string | null): Promise<GrantInfo> {
      const r = await store.get(scope, tripId);
      if (!r) throw new JourneyError('not-found');
      if (Date.now() > Date.parse(shareExpiry(r.arriveAt))) throw new JourneyError('expired');
      const existing = await store.listGrants(scope, tripId);
      const same = existing.find((g) => g.viewer === target.id);
      if (same) return { id: same.id, viewer: same.viewer, label: same.viewerLabel, createdAt: same.createdAt, expiresAt: shareExpiry(r.arriveAt) };
      if (existing.length >= MAX_GRANTS_PER_TRIP) throw new JourneyError('too-many');
      const g: GrantRecord = {
        id: randomId(9),
        scope,
        tripId,
        viewer: target.id,
        viewerLabel: target.name.trim().slice(0, 60),
        sharedBy: sharedBy?.trim().slice(0, 60) || null,
        createdAt: nowIso(),
      };
      await store.addGrant(g);
      // Betrachter-Ereignisse ab jetzt prüfen; was schon vorbei ist, gilt als gemeldet (steht in der Nachricht „geteilt“)
      const t = Date.now();
      const st = await statusFor(r, t).catch(() => null);
      if (st && !r.viewerEvents) await store.setViewerEvents(r.id, markViewerEvents(st, {}, t, true));
      if (st) await emit({ kind: 'shared', viewer: g.viewer, grantId: g.id, scope, tripId, sharedBy: g.sharedBy, status: st });
      return { id: g.id, viewer: g.viewer, label: g.viewerLabel, createdAt: g.createdAt, expiresAt: shareExpiry(r.arriveAt) };
    },

    /** Freigaben einer Reise (nur für den Teilenden) */
    async listGrants(scope: string, tripId: string): Promise<GrantInfo[]> {
      const r = await store.get(scope, tripId);
      if (!r) throw new JourneyError('not-found');
      return (await store.listGrants(scope, tripId)).map((g) => ({ id: g.id, viewer: g.viewer, label: g.viewerLabel, createdAt: g.createdAt, expiresAt: shareExpiry(r.arriveAt) }));
    },

    async revokeGrant(scope: string, tripId: string, grantId: string) {
      const grants = await store.listGrants(scope, tripId);
      if (!grants.some((g) => g.id === grantId)) throw new JourneyError('not-found');
      await store.deleteGrant(scope, grantId);
    },

    /** Betrachtermodus: Reisen, die andere mit `viewer` teilen (abgelaufene fehlen), nach Abfahrt sortiert */
    async viewing(viewer: string): Promise<ViewingTrip[]> {
      if (!viewer) return [];
      const t = Date.now();
      const grants = await store.grantsForViewer(viewer);
      const out = await Promise.all(
        grants.map(async (g): Promise<(ViewingTrip & { departAt: string }) | null> => {
          const r = await store.get(g.scope, g.tripId);
          if (!r) return null;
          const live = await sharedLive(r, t).catch(() => null);
          if (!live) return null;
          return { id: g.id, ...live, sharedBy: g.sharedBy, avatar: await avatarVersion(g.scope), scope: g.scope, departAt: r.departAt };
        }),
      );
      return out
        .filter((x): x is ViewingTrip & { departAt: string } => !!x)
        .sort((a, b) => a.departAt.localeCompare(b.departAt))
        .map(({ departAt: _d, ...v }) => v);
    },

    /** Foto des Teilenden zu einer gültigen Freigabe an `viewer` */
    async viewingAvatar(viewer: string, grantId: string): Promise<Avatar | null> {
      const g = await grantedRecord(viewer, grantId);
      return g ? getAvatar(g.grant.scope) : null;
    },

    /** Nerd-Modus im Betrachtermodus; null = keine gültige Freigabe */
    async viewingVehicle(viewer: string, grantId: string, k: unknown): Promise<VehicleView | null> {
      const g = await grantedRecord(viewer, grantId);
      return g ? (await legVehicle(g.record, k)).view : null;
    },

    async viewingVehicleImage(viewer: string, grantId: string, k: unknown): Promise<Response | null> {
      const g = await grantedRecord(viewer, grantId);
      return g ? legVehicleImage(g.record, k) : null;
    },

    /** Foto des Teilenden zu einem gültigen Teilen-Link (ohne Live-Abgleich) */
    async sharedAvatar(token: string): Promise<Avatar | null> {
      if (!/^[\w-]{20,64}$/.test(token)) return null;
      const share = await store.getShare(await sha256(token));
      if (!share) return null;
      const r = await store.get(share.scope, share.tripId);
      if (!r || Date.now() > Date.parse(shareExpiry(r.arriveAt))) return null;
      return getAvatar(share.scope);
    },

    /** Nerd-Modus: Fahrzeug eines Abschnitts (k = Index in journey.legs) */
    async vehicle(scope: string, id: string, k: unknown): Promise<VehicleView> {
      const r = await store.get(scope, id);
      if (!r) throw new JourneyError('not-found');
      return (await legVehicle(r, k)).view;
    },

    /** Nerd-Modus: Foto zum Fahrzeug (Durchreiche von Wikimedia, lange gecacht); 404 ohne Foto */
    async vehicleImage(scope: string, id: string, k: unknown): Promise<Response> {
      const r = await store.get(scope, id);
      if (!r) return new Response('not found', { status: 404 });
      return legVehicleImage(r, k);
    },

    /** dasselbe für Teilen-Links; null = Link ungültig/abgelaufen */
    async sharedVehicle(token: string, k: unknown): Promise<VehicleView | null> {
      const r = await sharedRecord(token);
      return r ? (await legVehicle(r, k)).view : null;
    },

    async sharedVehicleImage(token: string, k: unknown): Promise<Response | null> {
      const r = await sharedRecord(token);
      return r ? legVehicleImage(r, k) : null;
    },

    /** eigene Angabe: Fahrzeugnummer eintippen ({ number }); unlesbar → bad-number */
    async setVehicle(scope: string, id: string, k: unknown, b: { number?: unknown }): Promise<VehicleView> {
      const { r, index, leg } = await editableLeg(scope, id, k);
      const number = parseVehicleNumber(b.number, leg.mode, leg.operator);
      if (!number) throw new JourneyError('bad-number');
      await observe(r, index, { number, source: 'manual', at: nowIso() });
      return (await legVehicle(r, index)).view;
    },

    async clearVehicle(scope: string, id: string, k: unknown): Promise<VehicleView> {
      const { r, index } = await editableLeg(scope, id, k);
      await store.setPref(r.scope, obsKey(r.id, index), '');
      return (await legVehicle(r, index)).view;
    },

    /**
     * Foto auswerten ({ image: data:-URL, ≤ 1,5 MB }): gelesene Nummer → exakt; sonst Baureihe bei sicherer Erkennung.
     * Ergebnis: Anzeige + Rohantwort (für „nicht erkannt, weil …“). Ohne identifyPhoto: photo-off.
     */
    async identifyVehicle(scope: string, id: string, k: unknown, b: { image?: unknown }): Promise<{ vehicle: VehicleView; result: PhotoResult | null; saved: boolean }> {
      const { r, index, leg } = await editableLeg(scope, id, k);
      const identify = vehicleOpts?.identifyPhoto;
      if (!identify) throw new JourneyError('photo-off');
      const m = typeof b.image === 'string' && b.image.length <= VEHICLE_PHOTO_MAX ? b.image.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/) : null;
      if (!m) throw new JourneyError('bad-request');
      const t = guessVehicle(leg, undefined, typical)?.series;
      const tramFleet = leg.mode === 'tram' ? TRAM_FLEETS.find((f) => f.operator.test(leg.operator ?? '')) : undefined;
      const candidates = (tramFleet ? tramFleet.types.map((id) => TRAM_TYPES[id]) : Object.values({ ...SERIES, ...LOCOMOTIVES })).map((x) => ({ id: x.id, name: x.name }));
      const result = await identify({
        mediaType: m[1] as PhotoRequest['mediaType'],
        data: m[2],
        line: leg.line,
        operator: leg.operator,
        mode: leg.mode,
        typical: t ? { id: t.id, name: t.name } : undefined,
        candidates,
      });
      const number = result?.number ? parseVehicleNumber(result.number, leg.mode, leg.operator) : null;
      const series = result?.series && result.confidence !== 'low' && candidates.some((c) => c.id === result.series) ? result.series : undefined;
      let saved = false;
      if (number || series) {
        await observe(r, index, { number: number ?? undefined, seriesId: number ? undefined : series, source: 'photo', at: nowIso() });
        saved = true;
      }
      return { vehicle: (await legVehicle(r, index)).view, result, saved };
    },

    /**
     * Fahrzeug zu einer Linie ohne gespeicherte Reise (z. B. Abfahrtstafel): Tabelle „typisch“ bzw. Gattung + Steckbrief.
     * `leg` = Linie, Betreiber (wie Transitous), Verkehrsmittel. Ergebnis `leg: -1`. Ungültig/Nerd-Modus aus → not-found.
     */
    async vehicleForLine(input: LineInput): Promise<VehicleView> {
      return (await lineVehicle(input)).view;
    },

    /** Foto dazu (Durchreiche wie bei `vehicleImage`); 404 ohne Foto */
    async vehicleImageForLine(input: LineInput): Promise<Response> {
      const { wiki } = await lineVehicle(input).catch(() => ({ wiki: null }));
      if (!wiki?.image || !vehicles) return new Response('not found', { status: 404 });
      return vehicles.image(wiki.image.src);
    },

    /** Nerd-Modus: Bahnhofs-Steckbrief zu DHID/EVA; not-found = kein passender Eintrag oder Nerd-Modus aus */
    async station(q: StationQuery): Promise<StationView> {
      const r = stations ? await stations.station(q).catch(() => null) : null;
      if (!r) throw new JourneyError('not-found');
      return r.view;
    },

    /** Foto dazu (Durchreiche); 404 ohne Foto */
    async stationImage(q: StationQuery): Promise<Response> {
      const r = stations ? await stations.station(q).catch(() => null) : null;
      if (!r?.wiki?.image || !stations) return new Response('not found', { status: 404 });
      return stations.image(r.wiki.image.src);
    },

    /** Umgebung (OpenStreetMap) um einen Punkt; langsam beim ersten Abruf (Overpass), dann 7 Tage im Cache */
    async stationNearby(lat: unknown, lon: unknown): Promise<NearbyView> {
      const la = Number(lat);
      const lo = Number(lon);
      if (!stations || !Number.isFinite(la) || !Number.isFinite(lo)) throw new JourneyError('not-found');
      try {
        return await stations.nearby(la, lo);
      } catch (e) {
        const msg = e instanceof Error && e.name === 'TimeoutError' ? 'Zeitüberschreitung' : String(e instanceof Error ? e.message : e).slice(0, 80);
        console.warn('reisebegleitung nearby', msg);
        return { items: [], at: new Date().toISOString(), sources: [OSM_SOURCE], error: msg };
      }
    },

    /** Teilen-Link gültig? (für Bahnhofsdaten auf Teilen-Links) */
    async shareValid(token: string): Promise<boolean> {
      return !!(await sharedRecord(token));
    },

    /** Fahrzeug ohne Abruf (Tabelle „typisch“ bzw. Gattung) – z. B. für die einfache Ansicht; null = Nerd-Modus aus */
    vehicleGuess: (vehicles ? (leg: Leg): VehicleGuess | undefined => (isDemoJourney({ legs: [leg] }) ? (demoSeries(leg.line) ? { accuracy: 'typical', series: demoSeries(leg.line) } : undefined) : guessVehicle(leg, undefined, typical)) : null) as
      | ((leg: Leg) => VehicleGuess | undefined)
      | null,

    /** Version des Fotos (null = keins) */
    avatarVersion,
    avatar: getAvatar,

    /** Foto speichern ({ image: data:-URL }); Ergebnis: neue Version */
    async setAvatar(scope: string, b: { image?: unknown }): Promise<string> {
      if (!parseAvatar(b.image)) throw new JourneyError('bad-request');
      const version = (await sha256(b.image as string)).slice(0, 12);
      await store.setPref(scope, 'avatar', b.image as string);
      await store.setPref(scope, 'avatar_v', version);
      return version;
    },

    async deleteAvatar(scope: string) {
      await store.setPref(scope, 'avatar_v', '');
      await store.setPref(scope, 'avatar', '');
    },

    async deleteTrip(scope: string, id: string) {
      await store.delete(scope, id);
    },

    async dticketDefault(scope: string): Promise<boolean> {
      return (await store.getPref(scope, 'dticket')) === '1';
    },

    /** Reisen (bis 2 h nach Ankunft) mit Live-Stand; Alte werden nach 2 Tagen gelöscht */
    async trips(scope: string): Promise<TripView[]> {
      const t = Date.now();
      await store.purge(new Date(t - DELETE_AFTER_ARRIVAL_MS).toISOString());
      const rows = await store.list(scope, new Date(t - VISIBLE_AFTER_ARRIVAL_MS).toISOString());
      return Promise.all(
        rows.map(async (r) => view(isDemoJourney(r.journey) ? await demoRecord(r, t) : refreshDue(r, t) ? await refresh(r) : { record: await mitPosition(r, t) }, t)),
      );
    },

    /** Check-in, „verpasst“ oder Zurücknehmen für einen Fahrt-Abschnitt */
    async board(scope: string, id: string, leg: unknown, action: unknown): Promise<TripView> {
      if (action !== 'checkin' && action !== 'missed' && action !== 'undo') throw new JourneyError('bad-request');
      const r = await store.get(scope, id);
      if (!r) throw new JourneyError('not-found');
      if (typeof leg !== 'number' || r.journey.legs[leg]?.kind !== 'ride') throw new JourneyError('bad-request');
      if (isDemoJourney(r.journey)) {
        // Testfahrt: Check-in gilt für die aktuelle Szene; keine Suche, keine Benachrichtigung
        const t = Date.now();
        const cur = await demoRecord(r, t);
        const boarding = applyBoarding(cur.record.journey, cur.record.boarding, leg, action);
        await store.setBoarding(r.id, boarding);
        return view(await demoRecord({ ...r, boarding }, t), t);
      }
      const boarding = applyBoarding(r.journey, r.boarding, leg, action);
      await store.setBoarding(r.id, boarding);
      // „verpasst“ → sofort Alternativen suchen
      return view({ record: await maintainAlternatives({ ...r, boarding }, Date.now()) }, Date.now());
    },

    /** Gewählte Alternative übernehmen: restliche Reise ersetzen */
    async chooseAlternative(scope: string, id: string, index: unknown): Promise<TripView> {
      const r = await store.get(scope, id);
      if (!r) throw new JourneyError('not-found');
      if (isDemoJourney(r.journey)) {
        // Testfahrt: Wahl merken; die Szenen laufen mit der neuen Verbindung weiter
        const cur = await demoRecord(r, Date.now());
        if (typeof index !== 'number' || !cur.record.alternatives?.options[index]) throw new JourneyError('bad-request');
        const manual = cur.record.alternatives?.reason === 'manual';
        await store.setPref(scope, demoChoiceKey(id), manual ? `${index}@${nowIso()}@${cur.record.alternatives!.keepLegs}` : `${index}@${nowIso()}`);
        return view(await demoRecord(r, Date.now()), Date.now());
      }
      const option = typeof index === 'number' ? r.alternatives?.options[index] : undefined;
      if (!r.alternatives || !option) throw new JourneyError('bad-request');
      const { journey, boarding } = replaceRemainder(r.journey, r.boarding, r.alternatives.keepLegs, option.journey);
      const t = nowIso();
      const arriveAt = journeyEnd(journey) ?? r.arriveAt;
      await store.updateLive(r.id, journey, arriveAt, t);
      await store.setBoarding(r.id, boarding);
      await store.setAlternatives(r.id, null);
      return view({ record: { ...r, journey, boarding, arriveAt, refreshedAt: t, alternatives: null } }, Date.now());
    },

    /**
     * „Alternativen anzeigen“: kurz vor dem Umstiegshalt (bzw. beim Umsteigen) andere Verbindungen ab dort suchen – etwa ein
     * verspäteter früherer Zug. Nur auf Knopfdruck, keine Benachrichtigung; Übernehmen wie bei anderen Alternativen.
     */
    async searchAlternatives(scope: string, id: string): Promise<TripView> {
      const r = await store.get(scope, id);
      if (!r) throw new JourneyError('not-found');
      const t = Date.now();
      if (isDemoJourney(r.journey)) {
        await store.setPref(scope, demoManualKey(id), nowIso());
        return view(await demoRecord(r, t), t);
      }
      const w = changeWindow(r.journey, r.boarding, t);
      if (!w) throw new JourneyError('not-now');
      const ctx = { ticket: r.ticket, hasDTicket: r.dticket };
      // freiwillig ein anderer Zug: Zugbindung nur, wenn sie ohnehin aufgehoben ist (≥ 20 min, Anschluss weg)
      const lifted = bindingLifted(r.journey).lifted;
      const bookedTripIds = r.plannedJourney.legs.flatMap((l) => (l.tripId ? [l.tripId] : []));
      const plannedNext = r.journey.legs.slice(w.keepLegs).find((l) => l.kind === 'ride')?.tripId;
      const dest = r.journey.legs.at(-1)!.to.stop;
      const found = await client.plan({ from: w.origin.id, to: dest.id, time: w.time, modes: searchModes(ctx), results: ALT_RESULTS + 2 });
      const options = found
        .filter((j) => j.legs.some((l) => l.kind === 'ride'))
        // die geplante Weiterfahrt nicht noch einmal anbieten
        .filter((j) => !plannedNext || j.legs.find((l) => l.kind === 'ride')?.tripId !== plannedNext)
        .map((j) => rateAlternative(j, ctx, { bindingLifted: lifted, bookedTripIds }))
        .sort((a, b) => Date.parse(journeyEnd(a.journey) ?? '') - Date.parse(journeyEnd(b.journey) ?? '') || Number(b.covered) - Number(a.covered))
        .slice(0, ALT_RESULTS);
      const alt: StoredAlternatives = { key: w.key, reason: 'manual', keepLegs: w.keepLegs, origin: w.origin, time: w.time, until: w.until, bindingLifted: lifted, computedAt: nowIso(), options };
      await store.setAlternatives(r.id, alt);
      return view({ record: { ...r, alternatives: alt } }, t);
    },

    /** selbst gesuchte Alternativen ausblenden */
    async dismissAlternatives(scope: string, id: string): Promise<TripView> {
      const r = await store.get(scope, id);
      if (!r) throw new JourneyError('not-found');
      const t = Date.now();
      if (isDemoJourney(r.journey)) {
        await store.setPref(scope, demoManualKey(id), '');
        return view(await demoRecord(r, t), t);
      }
      if (r.alternatives?.reason !== 'manual') return view({ record: r }, t);
      await store.setAlternatives(r.id, null);
      return view({ record: await maintainAlternatives({ ...r, alternatives: null }, t) }, t);
    },

    /**
     * Zurück zur ursprünglich gewählten Verbindung (nach „Übernehmen“ einer Alternative). Check-ins auf dem gemeinsamen
     * Anfang bleiben; danach Live-Abgleich – passt die Verbindung weiterhin nicht, erscheinen wieder Alternativen.
     */
    async revertTrip(scope: string, id: string): Promise<TripView> {
      const r = await store.get(scope, id);
      if (!r) throw new JourneyError('not-found');
      const t = Date.now();
      if (isDemoJourney(r.journey)) {
        await store.setPref(scope, demoChoiceKey(id), '');
        await store.setPref(scope, demoManualKey(id), '');
        return view(await demoRecord(r, t), t);
      }
      if (!isReplaced(r.journey, r.plannedJourney)) return view({ record: r }, t);
      const keep = sharedPrefix(r.journey, r.plannedJourney);
      const boarding = { checkins: r.boarding.checkins.filter((e) => e.leg < keep), missed: r.boarding.missed.filter((e) => e.leg < keep) };
      const journey = r.plannedJourney;
      const arriveAt = journeyEnd(journey) ?? r.arriveAt;
      await store.updateLive(r.id, journey, arriveAt, nowIso());
      await store.setBoarding(r.id, boarding);
      await store.setAlternatives(r.id, null);
      let next: { record: TripRecord; stale?: boolean } = { record: { ...r, journey, boarding, arriveAt, alternatives: null } };
      try {
        next = await refresh(next.record);
      } catch {
        next = { ...next, stale: true };
      }
      return view(next, t);
    },

    /** öffentlicher VAPID-Schlüssel (applicationServerKey) oder null, wenn Push nicht eingerichtet ist */
    pushKey(): string | null {
      return vapid ? vapidPublicKey(vapid.privateJwk) : null;
    },

    async subscribe(scope: string, b: { subscription?: unknown; lang?: unknown }) {
      if (!vapid) throw new JourneyError('push-off');
      if (!validSubscription(b.subscription)) throw new JourneyError('bad-request');
      await store.addPush({ ...b.subscription, scope, lang: b.lang === 'en' ? 'en' : 'de' });
    },

    async unsubscribe(b: { endpoint?: unknown }) {
      if (typeof b.endpoint === 'string' && b.endpoint.length <= 1000) await store.removePush(b.endpoint);
    },

    /** Testnachricht an alle Geräte des Bereichs */
    async testPush(scope: string, lang: unknown): Promise<number> {
      if (!vapid) throw new JourneyError('push-off');
      const de = lang !== 'en';
      let sent = 0;
      for (const s of await store.listPush(scope)) {
        const res = await push(
          s,
          {
            // iOS setzt unter jeden Titel „from <App-Name>“ (lässt sich nicht abschalten) – Titel daher nie der App-Name
            title: de ? 'Benachrichtigungen sind an' : 'Notifications are on',
            body: de
              ? 'Fällt ein Zug aus oder ist ein Anschluss nicht zu schaffen, meldet sich die App mit Alternativen.'
              : "If a train is cancelled or a connection can't be made, the app will suggest alternatives.",
            url: opts.notifyUrl?.(scope) ?? '/',
            tag: 'test',
          },
          vapid,
        );
        if (res === 'ok') sent++;
        if (res === 'gone') await store.removePush(s.endpoint);
      }
      return sent;
    },

    /** Hintergrund (z. B. Cron jede Minute): alle laufenden Reisen auffrischen, wenn fällig */
    async refreshActive(): Promise<{ checked: number; refreshed: number; events: number }> {
      const t = Date.now();
      const rows = await store.listActive(new Date(t + LIVE_BEFORE_MS).toISOString(), new Date(t - LIVE_AFTER_MS).toISOString());
      // höchstens 3 Reisen je Lauf (Unteranfragen-Limit), die mit der nächsten Abfahrt zuerst – der Rest folgt im nächsten Lauf
      // Testfahrten nie im Hintergrund (keine Abfragen, keine Benachrichtigungen)
      const due = rows.filter((r) => !isDemoJourney(r.journey) && refreshDue(r, t)).slice(0, MAX_REFRESH_PER_RUN);
      const fresh = new Map<string, TripRecord>();
      for (const r of due)
        await refresh(r)
          .then((x) => fresh.set(r.id, x.record))
          .catch((e) => console.warn('reisebegleitung refresh', r.id, String(e)));
      // Betrachter-Ereignisse (ab 0.22.0): nur Reisen, die mit Personen geteilt sind – auch Testfahrten (rechnen lokal)
      let events = 0;
      if (opts.onTripEvent)
        for (const r of rows)
          if (r.viewerEvents && !r.viewerEvents.arrived) events += await checkViewerEvents(fresh.get(r.id) ?? r, t).catch((e) => (console.warn('reisebegleitung viewer events', r.id, String(e)), 0));
      return { checked: rows.length, refreshed: due.length, events };
    },
  };
}

export type JourneyService = ReturnType<typeof createJourneyService>;

const PUSH_TEXT = {
  de: {
    'missed-train': '{line} verpasst',
    manual: 'Andere Verbindungen',
    connection: 'Anschluss {line} nicht erreichbar',
    cancelled: '{line} fällt aus',
    options: '{n} Alternativen ab {stop} – früheste Ankunft {time}',
    option1: '1 Alternative ab {stop} – Ankunft {time}',
    none: 'Keine passende Alternative gefunden – bitte selbst prüfen.',
  },
  en: {
    'missed-train': 'Missed {line}',
    manual: 'Other connections',
    connection: 'Connection {line} will be missed',
    cancelled: '{line} is cancelled',
    options: '{n} alternatives from {stop} – earliest arrival {time}',
    option1: '1 alternative from {stop} – arrival {time}',
    none: 'No suitable alternative found – please check yourself.',
  },
};

const EVENT_TEXT = {
  de: {
    someone: 'Jemand',
    sharedTitle: '{name} hat eine Reise mit dir geteilt',
    sharedBody: '{from} → {to}, ab {dep}',
    sharedUnderway: '{from} → {to}, unterwegs – an {arr}',
    sharedArrived: '{from} → {to}, angekommen {arr}',
    departedTitle: '{icon} {name} ist losgefahren',
    departedBody: '{from} → {to}, an {arr}',
    arrivedTitle: '🏁 {name} ist angekommen',
    arrivedEstimated: '🏁 {name} ist voraussichtlich angekommen',
    arrivedBody: '{to}, {arr}',
    delayedTitle: '⏱ {name} kommt später an',
    delayedBody: '{to} jetzt ca. {arr}',
    late: ' (+{n} min)',
  },
  en: {
    someone: 'Someone',
    sharedTitle: '{name} shared a journey with you',
    sharedBody: '{from} → {to}, departs {dep}',
    sharedUnderway: '{from} → {to}, on the way – arrives {arr}',
    sharedArrived: '{from} → {to}, arrived {arr}',
    departedTitle: '{icon} {name} is on the way',
    departedBody: '{from} → {to}, arrives {arr}',
    arrivedTitle: '🏁 {name} has arrived',
    arrivedEstimated: '🏁 {name} has probably arrived',
    arrivedBody: '{to}, {arr}',
    delayedTitle: '⏱ {name} will arrive later',
    delayedBody: '{to} now around {arr}',
    late: ' (+{n} min)',
  },
};

/** Text einer Benachrichtigung für Betrachter (Uhrzeiten in deutscher Zeit) */
export function tripEventMessage(e: Pick<TripEvent, 'kind' | 'sharedBy' | 'status'>, lang: 'de' | 'en'): { title: string; body: string } {
  const T = EVENT_TEXT[lang];
  const s = e.status;
  const time = (iso: string) => (iso ? new Date(iso).toLocaleTimeString(lang === 'de' ? 'de-DE' : 'en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) : '?');
  const late = s.delayMin >= 2 ? T.late.replace('{n}', String(s.delayMin)) : '';
  const v: Record<string, string> = { name: e.sharedBy || T.someone, from: s.from, to: s.to, dep: time(s.departAt), arr: time(s.arriveAt) + late, icon: s.car ? '🚗' : '🚆' };
  const fill = (x: string) => x.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');
  switch (e.kind) {
    case 'shared':
      return { title: fill(T.sharedTitle), body: fill(s.arrived ? T.sharedArrived : s.departed ? T.sharedUnderway : T.sharedBody) };
    case 'departed':
      return { title: fill(T.departedTitle), body: fill(T.departedBody) };
    case 'arrived':
      return { title: fill(s.estimated ? T.arrivedEstimated : T.arrivedTitle), body: fill(T.arrivedBody) };
    case 'delayed':
      return { title: fill(T.delayedTitle), body: fill(T.delayedBody) };
  }
}

/** Text der Benachrichtigung zu neuen Alternativen */
export function pushMessage(r: Pick<TripRecord, 'alternatives'>, lang: 'de' | 'en'): { title: string; body: string } {
  const a = r.alternatives!;
  const T = PUSH_TEXT[lang];
  const fill = (s: string, v: Record<string, string | number>) => Object.entries(v).reduce((acc, [k, x]) => acc.replace(`{${k}}`, String(x)), s);
  const title = fill(T[a.reason], { line: lineName(a.line, a.mode, lang) }).trim();
  const covered = a.options.filter((o) => o.covered);
  const list = covered.length ? covered : a.options;
  if (!list.length) return { title, body: T.none };
  const earliest = Math.min(...list.map((o) => Date.parse(journeyEnd(o.journey) ?? '')));
  const time = new Date(earliest).toLocaleTimeString(lang === 'de' ? 'de-DE' : 'en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
  return { title, body: fill(list.length === 1 ? T.option1 : T.options, { n: list.length, stop: a.origin.name, time }) };
}
