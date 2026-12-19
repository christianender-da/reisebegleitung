/**
 * Datenmodell der Reisebegleitung – unabhängig von der Datenquelle.
 * Alle Zeitpunkte sind ISO-8601-Zeichenketten in UTC (z. B. „2026-11-14T21:20:00Z“).
 */

/** Verkehrsmittel (grob, für Anzeige und Ticketregeln) */
export type Mode =
  | 'highspeed' // ICE, TGV, Railjet …
  | 'longdistance' // IC/EC, Nachtzug-Abschnitte ohne eigene Kennung …
  | 'night' // Nachtzüge
  | 'regional' // RE/RB/IRE
  | 'suburban' // S-Bahn
  | 'subway' // U-Bahn
  | 'tram'
  | 'bus'
  | 'coach' // Fernbus
  | 'ferry'
  | 'other'
  | 'walk'
  | 'car'; // Autoreise (ein Abschnitt, Route von Transitous, ab 0.19.0)

export interface Stop {
  id: string;
  name: string;
  lat?: number;
  lon?: number;
}

/** Halt einer Fahrt mit Plan- und (falls vorhanden) Echtzeitdaten */
export interface Stopover {
  stop: Stop;
  plannedArrival?: string;
  /** Echtzeit/Prognose; fehlt, wenn keine Echtzeit vorliegt */
  arrival?: string;
  plannedDeparture?: string;
  departure?: string;
  plannedTrack?: string;
  track?: string;
  /** Herkunft des Gleises, wenn nicht aus der Hauptquelle (z. B. DB IRIS) */
  trackSource?: 'iris';
  /** IRIS-Bahnhof und -Eintrag, falls das Gleis von dort stammt (für spätere Gleiswechsel) */
  irisRef?: { eva: string; id: string };
  cancelled?: boolean;
}

export interface Leg {
  kind: 'ride' | 'walk';
  mode: Mode;
  /** Anzeigename, z. B. „ICE 597“, „RB68“, „S6“ */
  line?: string;
  /** Zugnummer, falls bekannt (ohne führende Nullen) */
  number?: string;
  headsign?: string;
  operator?: string;
  /** ID der Fahrt beim Datenanbieter (für Aktualisierung) */
  tripId?: string;
  from: Stopover;
  to: Stopover;
  /** Zwischenhalte (ohne from/to) */
  stopovers: Stopover[];
  cancelled: boolean;
  /** Echtzeitdaten vorhanden */
  realtime: boolean;
  /** Fußweg/Umstieg: Dauer in Minuten */
  walkMin?: number;
  /** Auto: vereinfachte Strecke als [lat, lon]-Punkte (für Linie und Position) */
  shape?: [number, number][];
  /** Auto: Streckenlänge in Metern */
  distanceM?: number;
  /** Auto (ab 0.24.0): befahrene Autobahnen, z. B. ["A5", "A7"] – für Rastanlagen (automatische Pause) */
  roads?: string[];
}

/** Pause einer Autoreise (from/to ISO); offen, solange to fehlt */
export interface CarPause {
  from: string;
  to?: string;
  /** automatisch erkannt (ab 0.24.0): Auto steht an einer Rastanlage/Tankstelle */
  auto?: boolean;
  /** Ort der Pause, z. B. „Rastanlage Gräfenhausen West“ (OpenStreetMap) */
  place?: string;
  /** Koordinaten des Halts (für das automatische Ende) */
  lat?: number;
  lon?: number;
}

/** Zustand einer Autoreise, gespeichert in der Reise */
export interface CarState {
  /** tatsächlich losgefahren (Knopf „Losgefahren“); sonst gilt die geplante Abfahrt */
  startedAt?: string;
  pauses: CarPause[];
  /** Dach (Cabrio): von Hand gestellt; fehlt = automatisch (z. B. nach Wetter in der einbindenden App) */
  roof?: 'open' | 'closed';
  /** echte Position (ab 0.23.0): von der App beim Abruf angehängt (z. B. iPhone über Home Assistant), nicht gespeichert */
  pos?: CarFix;
  /** Verkehrslage ab der echten Position (ab 0.24.0, TomTom): beim Abruf angehängt, nicht gespeichert */
  traffic?: CarTraffic;
}

/** Verkehrslage auf dem Rest der Strecke (Abfrage vom gemessenen Standort zum Ziel) */
export interface CarTraffic {
  /** Zeitpunkt der Abfrage (ISO) */
  at: string;
  /** Ankunft mit Verkehr (ISO) */
  arriveAt: string;
  /** Verzögerung durch Verkehr in Minuten */
  delayMin: number;
  /** Auto steht/fährt gerade in einem Stau */
  inJam: boolean;
  /** Abschnitte mit Verkehrsstörung, nächster zuerst; fromM = Abstand ab Standort */
  jams: CarJam[];
  source: string;
}

export interface CarJam {
  kind: 'jam' | 'roadwork' | 'closure' | 'other';
  fromM: number;
  lengthM: number;
  delayMin: number;
  /** Verlauf für die Karte [lat, lon] (vereinfacht) */
  line: [number, number][];
}

/** gemessene Position des Autos */
export interface CarFix {
  lat: number;
  lon: number;
  /** Zeitpunkt der Messung (ISO) */
  at: string;
  /** Geschwindigkeit in m/s, falls bekannt */
  speed?: number;
  /** Genauigkeit in Metern */
  acc?: number;
}

export interface Journey {
  legs: Leg[];
  /** Anzeigenamen von Start und Ziel wie gesucht (Haltestellennamen in den Daten sind teils ohne Ort, z. B. „Hauptbahnhof“) */
  title?: { from: string; to: string };
  /** nur bei Autoreisen */
  car?: CarState;
}

export interface StopHit {
  id: string;
  name: string;
  /** Ort/Region zur Unterscheidung gleichnamiger Halte */
  place?: string;
  modes: Mode[];
  /** Ortssuche (Auto): Art und Koordinaten; id ist dann „lat,lon“ */
  kind?: 'stop' | 'place' | 'address';
  lat?: number;
  lon?: number;
}
