/**
 * Speicher für Reisen. Mitgeliefert: D1 (Cloudflare) – siehe d1.ts und migrations/0001_journey.sql.
 * „scope“ trennt unabhängige Reiselisten (z. B. je Dashboard-Widget; eigenständige App: „default“).
 */
import type { AlternativeOption, AlternativeReason, Boarding, Journey, Mode, Stop, Ticket, ViewerMarks } from '../core/index.ts';
import type { PushSubscriptionJSON } from './webpush.ts';

export interface TripRecord {
  id: string;
  scope: string;
  owner: string;
  ticket: Ticket;
  /** Deutschlandticket vorhanden */
  dticket: boolean;
  /** Verbindung wie gewählt */
  plannedJourney: Journey;
  /** Verbindung mit letztem Echtzeitstand */
  journey: Journey;
  /** geplante Abfahrt am Start (ISO, UTC) */
  departAt: string;
  /** erwartete Ankunft am Ziel (Echtzeit, sonst Plan) */
  arriveAt: string;
  refreshedAt: string | null;
  createdAt: string;
  /** Check-ins und als verpasst markierte Abschnitte */
  boarding: Boarding;
  /** gefundene Alternativen, solange die Reise so nicht klappt */
  alternatives: StoredAlternatives | null;
  /** Betrachter-Ereignisse (ab 0.22.0): schon gemeldet; null/fehlt = nie mit Personen geteilt → keine Prüfung */
  viewerEvents?: ViewerMarks | null;
}

export interface StoredAlternatives {
  key: string;
  reason: AlternativeReason;
  keepLegs: number;
  origin: Stop;
  /** ab wann gesucht wurde */
  time: string;
  line?: string;
  /** Verkehrsmittel des betroffenen Zugs (ab 0.7.1; ältere Einträge ohne) */
  mode?: Mode;
  /** bei selbst gesuchten Alternativen: bis wann sie gelten (Abfahrt des geplanten Anschlusses) */
  until?: string;
  bindingLifted: boolean;
  computedAt: string;
  options: AlternativeOption[];
  /** Suche fehlgeschlagen (wird später wiederholt) */
  error?: string;
}

/** Teilen-Link: nur der SHA-256 des Tokens wird gespeichert */
export interface ShareRecord {
  id: string;
  tokenHash: string;
  tripId: string;
  scope: string;
  /** für wen (nur für den Besitzer sichtbar) */
  label: string;
  /** Anzeigename des Teilenden (für Empfänger), optional */
  sharedBy: string | null;
  createdAt: string;
}

/** Betrachtermodus: Reise direkt mit einer Person der einbettenden App geteilt (ohne Link) */
export interface GrantRecord {
  id: string;
  scope: string;
  tripId: string;
  /** Kennung der Person in der einbettenden App (z. B. Benutzer-ID) */
  viewer: string;
  /** Name der Person – nur für den Teilenden sichtbar */
  viewerLabel: string;
  /** Anzeigename des Teilenden (für die Person), optional */
  sharedBy: string | null;
  createdAt: string;
}

export interface PushRecord extends PushSubscriptionJSON {
  scope: string;
  lang: string;
}

export interface TripStore {
  /** Reisen eines Bereichs, die nach `arrivingAfter` ankommen, nach Abfahrt sortiert */
  list(scope: string, arrivingAfter: string): Promise<TripRecord[]>;
  get(scope: string, id: string): Promise<TripRecord | null>;
  /** Reisen aller Bereiche, die vor `departBefore` abfahren und nach `arriveAfter` ankommen (für die Hintergrund-Aktualisierung) */
  listActive(departBefore: string, arriveAfter: string): Promise<TripRecord[]>;
  insert(trip: TripRecord): Promise<void>;
  setBoarding(id: string, boarding: Boarding): Promise<void>;
  setAlternatives(id: string, alternatives: StoredAlternatives | null): Promise<void>;
  setViewerEvents(id: string, marks: ViewerMarks): Promise<void>;
  addShare(s: ShareRecord): Promise<void>;
  getShare(tokenHash: string): Promise<ShareRecord | null>;
  listShares(scope: string, tripId: string): Promise<ShareRecord[]>;
  deleteShare(scope: string, id: string): Promise<void>;
  addGrant(g: GrantRecord): Promise<void>;
  listGrants(scope: string, tripId: string): Promise<GrantRecord[]>;
  getGrant(id: string): Promise<GrantRecord | null>;
  /** alle Freigaben an eine Person (über alle Bereiche) */
  grantsForViewer(viewer: string): Promise<GrantRecord[]>;
  deleteGrant(scope: string, id: string): Promise<void>;
  addPush(p: PushRecord): Promise<void>;
  removePush(endpoint: string): Promise<void>;
  listPush(scope: string): Promise<PushRecord[]>;
  updateLive(id: string, journey: Journey, arriveAt: string, refreshedAt: string): Promise<void>;
  delete(scope: string, id: string): Promise<void>;
  /** Reisen löschen, die vor `arrivedBefore` angekommen sind */
  purge(arrivedBefore: string): Promise<void>;
  getPref(scope: string, key: string): Promise<string | null>;
  setPref(scope: string, key: string, value: string): Promise<void>;
}

/** Minimaler Cache (Cache-API, z. B. caches.default in Workers) */
export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}
