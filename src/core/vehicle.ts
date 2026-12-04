/**
 * Nerd-Modus: Fahrzeug (Baureihe, Triebzug), geschätzte Position, Steckbrief und Quellen.
 *
 * Nur reine Funktionen ohne Netz. Abrufe (Wagenreihung, Wikipedia/Wikidata/Commons) stehen in `server/vehicle.ts`.
 * Stand 2026-12-04: Wikipedia/Wikidata/Commons mit echten Antworten geprüft (test/fixtures/). Für die Wagenreihung gibt es
 * keine frei nutzbare Quelle (bahn.de: 403 `OPS_BLOCKED`, DB RIS::Transports nur für Eisenbahnverkehrsunternehmen) –
 * Standard ist deshalb „typisch“ (`typicalTable`) bzw. die Gattung. `parseVehicleSequence` bleibt für eine eingereichte
 * Quelle; ihr Format ist nach öffentlicher Doku nachgebaut, die Baureihen-Erkennung bewusst tolerant (`seriesFromUic`).
 */
import { allStops, arrTime, depTime, ms } from './journey.ts';
import type { Leg, Mode, Stopover } from './types.ts';
import { TRAM_TYPES, tramTypeFor } from './tram.ts';

/** Text in beiden Sprachen */
export type Bilingual = { de: string; en: string };

export interface SeriesInfo {
  /** Baureihe, z. B. „412“ */
  id: string;
  /** Anzeigename, z. B. „ICE 4“ */
  name: string;
  /** Artikel in der deutschsprachigen Wikipedia (Titel, nie geraten) */
  wiki?: string;
  /** Lok (Wagenzug) statt Triebzug */
  locomotive?: boolean;
  /** Herkunft eines „typisch“-Eintrags (Id aus `TYPICAL_SOURCES`) für den Nachweis */
  source?: string;
  /** eigenes Foto (Dateiname bei Wikimedia Commons), wenn das Bild zum Artikel eine andere Variante zeigt */
  image?: string;
}

/**
 * Bekannte Baureihen → Anzeigename und Wikipedia-Artikel (de).
 * Titel am 2026-12-04 gegen de.wikipedia geprüft (keine Begriffsklärung, keine Weiterleitung); fehlt ein Titel, gibt es
 * nur den Namen ohne Steckbrief.
 */
export const SERIES: Record<string, SeriesInfo> = Object.fromEntries(
  (
    [
      ['401', 'ICE 1', 'ICE 1'],
      ['402', 'ICE 2', 'ICE 2'],
      ['403', 'ICE 3', 'ICE 3'],
      ['406', 'ICE 3M', 'ICE 3'],
      ['407', 'ICE 3 (Velaro D)', 'DB-Baureihe 407'],
      ['408', 'ICE 3neo', 'DB-Baureihe 408'],
      ['411', 'ICE T (7-teilig)', 'ICE T'],
      ['415', 'ICE T (5-teilig)', 'ICE T'],
      ['412', 'ICE 4', 'ICE 4'],
      ['4110', 'IC2 (Stadler KISS)', 'Stadler KISS'],
      ['423', 'S-Bahn-Triebzug 423', 'DB-Baureihe 423'],
      ['425', 'Regionaltriebzug 425', 'DB-Baureihe 425 (1999)'],
      ['430', 'S-Bahn-Triebzug 430', 'DB-Baureihe 430'],
      ['440', 'Coradia Continental', 'Alstom Coradia Continental'],
      ['1440', 'Coradia Continental', 'Alstom Coradia Continental'],
      ['442', 'Talent 2', 'Bombardier Talent 2'],
      ['445', 'Twindexx Vario', 'Bombardier Twindexx Vario'],
      ['446', 'Twindexx Vario', 'Bombardier Twindexx Vario'],
      ['462', 'Desiro HC', 'Siemens Desiro HC'],
      ['463', 'Mireo', 'Siemens Mireo'],
      ['427', 'FLIRT', 'Stadler Flirt'],
      ['428', 'FLIRT', 'Stadler Flirt'],
      ['429', 'FLIRT', 'Stadler Flirt'],
      ['1427', 'FLIRT', 'Stadler Flirt'],
      ['1428', 'FLIRT', 'Stadler Flirt'],
      ['3427', 'FLIRT', 'Stadler Flirt'],
      ['622', 'Coradia LINT 54', 'Alstom Coradia LINT'],
      ['623', 'Coradia LINT 41', 'Alstom Coradia LINT'],
      ['648', 'Coradia LINT 41', 'Alstom Coradia LINT'],
      ['643', 'Talent', 'Bombardier Talent'],
      ['644', 'Talent', 'Bombardier Talent'],
      ['612', 'RegioSwinger', 'DB-Baureihe 612 (1998)'],
      ['650', 'Regio-Shuttle RS1', 'Stadler Regio-Shuttle RS 1'],
    ] as [string, string, string][]
  ).map(([id, name, wiki]) => [id, { id, name, wiki }]),
);

/**
 * Ausgewählte Fotos (Dateiname bei Wikimedia Commons) statt des Wikidata-Standardbilds (P18), wenn dieses eine andere
 * Variante oder ein anderes Land zeigt. Geprüft am 2026-12-04 per Bilderbogen; Nachweis (Urheber, Lizenz) kommt wie
 * immer aus Commons – ohne vollständigen Nachweis kein Bild.
 */
export const CURATED_IMAGES: Record<string, string> = {
  // P18: weißer IC-Twindexx; hier: roter Regionalzug (Baureihe 445)
  'Bombardier Twindexx Vario': 'J36 201 Bf Nürnberg Hbf, 445 083.jpg',
  // P18: ungarischer MÁV-Talent; hier: DB-Baureihe 644
  'Bombardier Talent': '644 557.jpg',
  // P18: DR-Lackierung von 1990; hier: DB-Baureihe 143
  'DR-Baureihe 243': '143 837.jpg',
  // P18 und Artikelbild: Schweizer FLIRT; hier: DB-Regio-FLIRT 429 in Frankfurt
  'Stadler Flirt': 'DB 429 616 Frankfurt 2304080903.jpg',
  // P18 und Artikelbild: ÖBB-Cityjet; hier: Talent 3 von Abellio in Halle (Saale)
  'Bombardier Talent 3': '20240613 Deutschland BR6442 Talent 3 Abellio ehemals ÖBB Cityjet Bombardier D-BTH Halle Hbf.jpg',
  // P18 und Artikelbild: SBB-KISS; hier: DB-Intercity 2 (Baureihe 4110)
  'Stadler KISS': 'Deutsche Bahn Intercity Stadler KISS Baureihe 4110.jpg',
};

// Baureihe 446: Twindexx für das Netz Main-Neckar-Ried (RE 60, RB 68, RE 70, seit 12/2017, 76 cm Einstieg) –
// eigenes Foto statt des 445 aus Nürnberg (Hinweis Christian 2026-12-04)
SERIES['446'].image = '446 025 auf der Riedbahn.jpg';

/** Loks (Wagenzüge, z. B. IC mit Doppelstockwagen): eigene Tabelle, damit ein Wagenzug nach der Lok benannt werden kann */
export const LOCOMOTIVES: Record<string, SeriesInfo> = Object.fromEntries(
  (
    [
      ['101', 'Lok 101', 'DB-Baureihe 101'],
      ['111', 'Lok 111', 'DB-Baureihe 111'],
      ['146', 'Lok 146 (TRAXX)', 'Bombardier Traxx'],
      ['147', 'Lok 147 (TRAXX AC3)', 'Bombardier Traxx'],
      ['193', 'Vectron', 'Siemens Vectron'],
      ['218', 'Lok 218', 'DB-Baureihe 218'],
      ['245', 'TRAXX DE ME', 'Bombardier Traxx'],
    ] as [string, string, string][]
  ).map(([id, name, wiki]) => [id, { id, name, wiki, locomotive: true }]),
);

function digits(s: unknown): string {
  return typeof s === 'string' || typeof s === 'number' ? String(s).replace(/\D/g, '') : '';
}

/**
 * Baureihe aus der UIC-Fahrzeugnummer (12 Ziffern, z. B. „93 80 5412 006-2“): Ziffern 5–8 sind der Typcode.
 * Je nach Fahrzeugart steht davor eine Kennziffer (0/5/9 …) – deshalb werden „5412“ → „412“ und „0425“ → „425“ mitgeprüft.
 * Unbekannt → undefined.
 */
export function seriesFromUic(uic: unknown, table: Record<string, SeriesInfo> = { ...SERIES, ...LOCOMOTIVES }): SeriesInfo | undefined {
  const d = digits(uic);
  if (d.length < 8) return undefined;
  const code = d.slice(4, 8);
  for (const c of [code, code.replace(/^0+/, ''), code.slice(1)]) if (c && table[c]) return table[c];
  return undefined;
}

/** Ein Zugteil der Wagenreihung (bei Flügelzügen mehrere) */
export interface VehicleGroup {
  /** Bezeichnung der Gruppe laut Wagenreihung, z. B. „ICE9004“ */
  label: string;
  /** Triebzugnummer („Tz“), wenn aus der Bezeichnung ablesbar */
  tz?: string;
  series?: SeriesInfo;
  /** Zugnummer und Ziel dieses Teils (Flügelzüge) */
  number?: string;
  destination?: string;
  /** Anzahl Fahrzeuge (Wagen/Lok) */
  vehicles: number;
}

type RawVehicle = { vehicleID?: unknown; type?: { category?: unknown; constructionType?: unknown } };
type RawGroup = { name?: unknown; transport?: { number?: unknown; destination?: { name?: unknown } }; vehicles?: RawVehicle[] };

const isLoco = (v: RawVehicle) => /LOCOMOTIVE|^LOK$/i.test(String(v.type?.category ?? ''));

/**
 * Antwort von bahn.de `…/wagenreihung/vehicle-sequence` → Zugteile mit Baureihe.
 * Triebzüge werden nach ihren Wagen benannt; reine Wagenzüge nach der Lok. Unbekanntes Format → [].
 */
export function parseVehicleSequence(raw: unknown): VehicleGroup[] {
  const groups = (raw as { groups?: RawGroup[] } | null)?.groups;
  if (!Array.isArray(groups)) return [];
  return groups.map((g) => {
    const vehicles = Array.isArray(g.vehicles) ? g.vehicles : [];
    const cars = vehicles.filter((v) => !isLoco(v));
    const locos = vehicles.filter(isLoco);
    const series =
      firstSeries(cars, SERIES) ?? firstSeries(locos, LOCOMOTIVES) ?? firstSeries(vehicles, { ...SERIES, ...LOCOMOTIVES });
    const label = typeof g.name === 'string' ? g.name.trim() : '';
    const tz = label.match(/(\d{3,4})\s*$/)?.[1];
    const number = digits(g.transport?.number) || undefined;
    const dest = g.transport?.destination?.name;
    return {
      label,
      tz,
      series,
      number,
      destination: typeof dest === 'string' && dest.trim() ? dest.trim() : undefined,
      vehicles: vehicles.length,
    };
  });
}

function firstSeries(list: RawVehicle[], table: Record<string, SeriesInfo>): SeriesInfo | undefined {
  for (const v of list) {
    const s = seriesFromUic(v.vehicleID, table);
    if (s) return s;
  }
  return undefined;
}

/**
 * Ohne Wagenreihung: nur die Zuggattung als Produkt (kein bestimmtes Fahrzeug). `typical` kann eine eigene Tabelle
 * „Linie → Baureihe“ ergänzen (z. B. Straßenbahnen einer Stadt – gehört in die einbindende App, nicht hierher).
 */
// Linien kommen von Transitous oft ohne Leerzeichen („RE2“, „RB68“) – deshalb kein \b nach der Gattung
export const PRODUCTS: { match: RegExp; name: string; wiki: string }[] = [
  { match: /^ICE(?![A-Z])/i, name: 'Intercity-Express', wiki: 'Intercity-Express' },
  { match: /^(IC|EC)(?![A-Z])/i, name: 'Intercity/Eurocity', wiki: 'Intercity (Deutschland)' },
  { match: /^RE(?![A-Z])/i, name: 'Regional-Express', wiki: 'Regionalexpress' },
  { match: /^RB(?![A-Z])/i, name: 'Regionalbahn', wiki: 'Regionalbahn' },
  { match: /^S\s?\d/i, name: 'S-Bahn', wiki: 'S-Bahn' },
];

export type TypicalTable = (leg: Pick<Leg, 'line' | 'mode' | 'operator'>) => SeriesInfo | undefined;

/** Eine Zeile „Linie/Betreiber → typische Baureihe“; alle angegebenen Bedingungen müssen passen */
export interface TypicalRow {
  /** Linienbezeichnung, z. B. /^S\s?[1-9]$/ */
  line?: RegExp;
  /** Betreiber, z. B. /S-Bahn Rhein-Main/i */
  operator?: RegExp;
  mode?: Leg['mode'];
  /** Baureihe aus `SERIES`/`LOCOMOTIVES` (z. B. „430“) oder eigener Eintrag */
  series: string | SeriesInfo;
}

/**
 * Tabelle „Linie/Betreiber → typische Baureihe“ für `guessVehicle`. Die Zeilen kommen von der einbindenden App (regionales
 * Wissen, z. B. Straßenbahnen einer Stadt); erste passende Zeile gewinnt. Das Ergebnis heißt immer „typisch“, nie „exakt“.
 */
export function typicalTable(rows: TypicalRow[]): TypicalTable {
  const all = { ...SERIES, ...LOCOMOTIVES };
  return (leg) => {
    const line = leg.line?.trim() ?? '';
    const op = leg.operator?.trim() ?? '';
    for (const r of rows) {
      if (!r.line && !r.operator && !r.mode) continue;
      if (r.line && !r.line.test(line)) continue;
      if (r.operator && !r.operator.test(op)) continue;
      if (r.mode && r.mode !== leg.mode) continue;
      const s = typeof r.series === 'string' ? all[r.series] : r.series;
      if (s) return s;
    }
    return undefined;
  };
}

export interface VehicleGuess {
  accuracy: 'exact' | 'typical' | 'product';
  series?: SeriesInfo;
  /** Produkt statt Fahrzeug (nur Gattung bekannt) */
  product?: { name: string; wiki: string };
  groups?: VehicleGroup[];
}

/** Bestes Wissen zum Fahrzeug: Wagenreihung → eigene Tabelle → Gattung */
export function guessVehicle(leg: Pick<Leg, 'line' | 'mode' | 'operator'>, groups?: VehicleGroup[], typical?: TypicalTable): VehicleGuess | undefined {
  const known = groups?.find((g) => g.series);
  if (known) return { accuracy: 'exact', series: known.series, groups };
  const t = typical?.(leg);
  if (t) return { accuracy: 'typical', series: t };
  const line = leg.line?.trim() ?? '';
  const p = PRODUCTS.find((x) => x.match.test(line));
  return p ? { accuracy: 'product', product: { name: p.name, wiki: p.wiki } } : undefined;
}

/** Geschätzte Position innerhalb eines Abschnitts (nur aus Fahrplan + Echtzeit, keine GPS-Daten) */
export type VehiclePosition =
  | { kind: 'before'; departsAt: string; estimated: true }
  | { kind: 'at'; stop: Stopover; stopsLeft: number; estimated: true }
  | { kind: 'between'; from: Stopover; to: Stopover; fraction: number; stopsLeft: number; estimated: true }
  | { kind: 'arrived'; at: Stopover; estimated: true };

/**
 * Wo ist das Fahrzeug des Abschnitts zum Zeitpunkt `now` (ms)? Zwischen zwei Halten linear nach Zeit.
 * `stopsLeft` = Halte bis einschließlich Ausstieg. Vor der Abfahrt kennt der Abschnitt die Halte davor nicht → „before“.
 */
export function estimatePosition(leg: Leg, now: number): VehiclePosition | undefined {
  const stops = allStops(leg).filter((s) => !s.cancelled || s === leg.from || s === leg.to);
  const n = stops.length;
  const dep = (s: Stopover) => ms(depTime(s) ?? arrTime(s));
  const arr = (s: Stopover) => ms(arrTime(s) ?? depTime(s));
  const start = dep(stops[0]);
  if (!Number.isFinite(start)) return undefined;
  if (now < start) return { kind: 'before', departsAt: depTime(stops[0]) ?? arrTime(stops[0])!, estimated: true };
  if (now >= arr(stops[n - 1])) return { kind: 'arrived', at: stops[n - 1], estimated: true };
  for (let i = 0; i < n - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    // am Halt a (Ankunft ≤ jetzt < Abfahrt)
    if (i > 0 && now >= arr(a) && now < dep(a)) return { kind: 'at', stop: a, stopsLeft: n - 1 - i, estimated: true };
    const t0 = dep(a);
    const t1 = arr(b);
    if (now >= t0 && now < t1) {
      const f = t1 > t0 ? (now - t0) / (t1 - t0) : 0;
      return { kind: 'between', from: a, to: b, fraction: Math.min(1, Math.max(0, f)), stopsLeft: n - 1 - i, estimated: true };
    }
  }
  // Lücke in den Daten (z. B. fehlende Zeiten): letzter Halt, dessen Ankunft vorbei ist
  let last = 0;
  for (let i = 0; i < n; i++) if (arr(stops[i]) <= now) last = i;
  return { kind: 'at', stop: stops[last], stopsLeft: n - 1 - last, estimated: true };
}

/** Bildnachweis (Pflicht: ohne Lizenz kein Bild) */
export interface ImageCredit {
  author?: string;
  authorUrl?: string;
  license: string;
  licenseUrl?: string;
  /** Dateiseite bei Wikimedia Commons */
  fileUrl: string;
}

export interface VehicleImage {
  /** Adresse des Bildes – in Apps über den eigenen Server ausliefern (Datenschutz der Betrachter) */
  src: string;
  width?: number;
  height?: number;
  credit: ImageCredit;
}

export interface WikiProfile {
  title: string;
  lang: string;
  /** erster Absatz (Text) */
  extract: string;
  /** Kurzbeschreibung, z. B. „Hochgeschwindigkeitszug“ */
  description?: string;
  url: string;
  wikidata?: string;
  image?: VehicleImage;
}

const PD = /public domain|^pd\b|cc0|gemeinfrei/i;

/** Bild nur mit vollständigem Nachweis: Lizenz + Dateiseite, Urheber (außer gemeinfrei) */
export function creditComplete(c: Partial<ImageCredit> | undefined): c is ImageCredit {
  if (!c?.license?.trim() || !c.fileUrl) return false;
  return PD.test(c.license) || !!c.author?.trim();
}

/** HTML aus Commons-Metadaten (`extmetadata.Artist`) → Text + erster Link */
export function htmlToCredit(html: string | undefined): { text?: string; url?: string } {
  if (!html) return {};
  const raw = html.match(/href="([^"]+)"/i)?.[1];
  const href = raw ? decodeEntities(raw) : undefined;
  const text = decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  const url = href ? (href.startsWith('//') ? `https:${href}` : href.startsWith('/') ? `https://commons.wikimedia.org${href}` : href) : undefined;
  return { text: text || undefined, url: url && /^https:\/\//.test(url) ? url : undefined };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Externe Quelle für Nachweise und die Seite „Quellen & Lizenzen“ */
export interface SourceRef {
  id: string;
  name: string;
  url: string;
  /** wofür die Quelle genutzt wird */
  use: Bilingual;
  /** Lizenz bzw. Nutzungsbedingungen (kurz) */
  terms?: Bilingual;
  termsUrl?: string;
}

/** Quellen dieses Pakets. Apps hängen ihre eigenen an (z. B. Verkehrsverbünde). */
export const SOURCES: SourceRef[] = [
  {
    id: 'transitous',
    name: 'Transitous',
    url: 'https://transitous.org',
    use: { de: 'Fahrplan, Echtzeit und Verbindungssuche (MOTIS 2)', en: 'Timetables, real-time data and routing (MOTIS 2)' },
    terms: { de: 'Nicht kommerzielle Nutzung, Quellen je Datensatz', en: 'Non-commercial use, per-dataset sources' },
    termsUrl: 'https://transitous.org/api/',
  },
  {
    id: 'motis',
    name: 'MOTIS',
    url: 'https://github.com/motis-project/motis',
    use: { de: 'Routing-Software hinter Transitous', en: 'Routing software behind Transitous' },
    terms: { de: 'MIT / Apache 2.0', en: 'MIT / Apache 2.0' },
  },
  {
    id: 'delfi',
    name: 'DELFI',
    url: 'https://www.delfi.de',
    use: { de: 'Fahrplan- und Echtzeitdaten für Deutschland (über Transitous)', en: 'Timetable and real-time data for Germany (via Transitous)' },
  },
  {
    id: 'iris',
    name: 'DB IRIS',
    url: 'https://iris.noncd.db.de/iris-tts/timetable',
    use: { de: 'Gleise und Gleiswechsel (inoffiziell)', en: 'Platforms and platform changes (unofficial)' },
  },
  {
    id: 'db-wagenreihung',
    name: 'Deutsche Bahn – Wagenreihung',
    url: 'https://www.bahn.de/service/fahrplaene/wagenreihung',
    use: { de: 'Fahrzeuge und Baureihe am Reisetag (nur mit eingereichter Quelle)', en: 'Vehicles and class on the day of travel (only with a supplied source)' },
  },
  {
    id: 'wikipedia',
    name: 'Wikipedia',
    url: 'https://de.wikipedia.org',
    use: { de: 'Steckbrief zum Fahrzeug', en: 'Vehicle profile' },
    terms: { de: 'Text: CC BY-SA 4.0', en: 'Text: CC BY-SA 4.0' },
    termsUrl: 'https://creativecommons.org/licenses/by-sa/4.0/deed.de',
  },
  {
    id: 'wikidata',
    name: 'Wikidata',
    url: 'https://www.wikidata.org',
    use: { de: 'Zuordnung Artikel → Bild', en: 'Article → image mapping' },
    terms: { de: 'CC0', en: 'CC0' },
    termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/deed.de',
  },
  {
    id: 'commons',
    name: 'Wikimedia Commons',
    url: 'https://commons.wikimedia.org',
    use: { de: 'Fotos der Fahrzeuge (Urheber und Lizenz am Bild)', en: 'Vehicle photos (author and licence shown with each photo)' },
  },
];

/** Quellen eingebauter „typisch“-Tabellen (erscheinen am Fahrzeug, wenn ein Eintrag daraus stammt) */
export const TYPICAL_SOURCES: SourceRef[] = [
  {
    id: 'wikipedia-rmv-linien',
    name: 'Wikipedia – Liste der Eisenbahnlinien im Rhein-Main-Verkehrsverbund',
    url: 'https://de.wikipedia.org/wiki/Liste_der_Eisenbahnlinien_im_Rhein-Main-Verkehrsverbund',
    use: { de: 'Typisches Fahrzeug je Linie', en: 'Typical vehicle per line' },
    terms: { de: 'CC BY-SA 4.0', en: 'CC BY-SA 4.0' },
    termsUrl: 'https://creativecommons.org/licenses/by-sa/4.0/deed.de',
  },
  {
    id: 'wikipedia-st-linien',
    name: 'Wikipedia – Liste der Eisenbahnlinien in Sachsen-Anhalt',
    url: 'https://de.wikipedia.org/wiki/Liste_der_Eisenbahnlinien_in_Sachsen-Anhalt',
    use: { de: 'Typisches Fahrzeug je Linie', en: 'Typical vehicle per line' },
    terms: { de: 'CC BY-SA 4.0', en: 'CC BY-SA 4.0' },
    termsUrl: 'https://creativecommons.org/licenses/by-sa/4.0/deed.de',
  },
  ...(
    [
      ['wikipedia-tram-darmstadt', 'Straßenbahn Darmstadt', 'Stra%C3%9Fenbahn_Darmstadt'],
      ['wikipedia-tram-halle', 'Straßenbahn Halle (Saale)', 'Stra%C3%9Fenbahn_Halle_(Saale)'],
      ['wikipedia-tram-erfurt', 'Straßenbahn Erfurt', 'Stra%C3%9Fenbahn_Erfurt'],
    ] as const
  ).map(
    ([id, title, path]): SourceRef => ({
      id,
      name: `Wikipedia – ${title}`,
      url: `https://de.wikipedia.org/wiki/${path}`,
      use: { de: 'Wagentypen, Nummern und Einsatz je Linie', en: 'Vehicle types, numbers and use per line' },
      terms: { de: 'CC BY-SA 4.0', en: 'CC BY-SA 4.0' },
      termsUrl: 'https://creativecommons.org/licenses/by-sa/4.0/deed.de',
    }),
  ),
  {
    id: 'wikipedia-th-linien',
    name: 'Wikipedia – Liste der Eisenbahnlinien in Thüringen',
    url: 'https://de.wikipedia.org/wiki/Liste_der_Eisenbahnlinien_in_Th%C3%BCringen',
    use: { de: 'Typisches Fahrzeug je Linie', en: 'Typical vehicle per line' },
    terms: { de: 'CC BY-SA 4.0', en: 'CC BY-SA 4.0' },
    termsUrl: 'https://creativecommons.org/licenses/by-sa/4.0/deed.de',
  },
  {
    id: 'wikipedia-sbahn-mitteldeutschland',
    name: 'Wikipedia – S-Bahn Mitteldeutschland',
    url: 'https://de.wikipedia.org/wiki/S-Bahn_Mitteldeutschland',
    use: { de: 'Fahrzeuge der Länderbahn auf S5/S5X', en: 'Länderbahn vehicles on S5/S5X' },
    terms: { de: 'CC BY-SA 4.0', en: 'CC BY-SA 4.0' },
    termsUrl: 'https://creativecommons.org/licenses/by-sa/4.0/deed.de',
  },
];

/** Quellen einer Fahrzeug-Anzeige, je nachdem was wirklich genutzt wurde */
export function vehicleSources(v: { guess?: VehicleGuess; wiki?: WikiProfile }): SourceRef[] {
  const ids = new Set<string>(['transitous']);
  if (v.guess?.accuracy === 'exact' && v.guess.groups?.length) ids.add('db-wagenreihung');
  if (v.wiki) ids.add('wikipedia');
  if (v.wiki?.wikidata && v.wiki.image) ids.add('wikidata');
  if (v.wiki?.image) ids.add('commons');
  if (v.guess?.accuracy === 'typical' && v.guess.series?.source) ids.add(v.guess.series.source);
  return [...SOURCES, ...TYPICAL_SOURCES].filter((s) => ids.has(s.id));
}

/** Fahrzeug-Anzeige eines Abschnitts, wie sie die Schnittstelle ausliefert (Bild nur über den eigenen Server) */
export interface VehicleView {
  /** Index des Abschnitts in `journey.legs` */
  leg: number;
  /** fehlt = nichts bekannt */
  accuracy?: VehicleGuess['accuracy'];
  /** Anzeigename, z. B. „ICE 4“, „S-Bahn-Triebzug 430“, „Regional-Express“ */
  name?: string;
  /** Baureihe, z. B. „412“ */
  series?: string;
  locomotive?: boolean;
  /** Zugteile laut Wagenreihung (nur bei „exact“) */
  groups?: { tz?: string; series?: string; name?: string; number?: string; destination?: string }[];
  /** Steckbrief; `image` ohne Adresse – die Oberfläche lädt es über den eigenen Server */
  wiki?: Omit<WikiProfile, 'image'> & { image?: Omit<VehicleImage, 'src'> };
  sources: SourceRef[];
  /** Testfahrt: feste Beispieldaten */
  demo?: boolean;
  /** eigene Angabe (eingetippt oder vom Foto) – dann ist `accuracy` „exact“ */
  observed?: { number?: string; tz?: string; source: VehicleObservation['source']; at: string };
  /** Server kann ein Foto auswerten (nur für Bearbeitende relevant) */
  canIdentify?: boolean;
}

/** Schätzung + Steckbrief → Anzeige (ohne Bildadresse) */
export function vehicleView(leg: number, guess: VehicleGuess | undefined, wiki: WikiProfile | null | undefined): VehicleView {
  const s = guess?.series;
  const { image, ...text } = wiki ?? ({} as Partial<WikiProfile>);
  return {
    leg,
    accuracy: guess?.accuracy,
    name: s?.name ?? guess?.product?.name,
    series: s?.id,
    locomotive: s?.locomotive || undefined,
    groups: guess?.groups?.map((g) => ({ tz: g.tz, series: g.series?.id, name: g.series?.name, number: g.number, destination: g.destination })),
    wiki: wiki ? { ...(text as Omit<WikiProfile, 'image'>), image: image ? { width: image.width, height: image.height, credit: image.credit } : undefined } : undefined,
    sources: vehicleSources({ guess, wiki: wiki ?? undefined }),
  };
}

/** Testfahrt: typische Fahrzeuge der Demo-Linien (Bus/Tram ohne Angabe) */
export function demoSeries(line: string | undefined): SeriesInfo | undefined {
  const l = line?.trim() ?? '';
  if (/^R[EB](?![A-Z])/.test(l)) return SERIES['1440'];
  if (/^S\s?\d/.test(l)) return SERIES['430'];
  if (/^IC(?![A-Z])/.test(l)) return SERIES['4110'];
  return undefined;
}

// ---------- Eigene Angabe: Fahrzeugnummer (eingetippt oder vom Foto gelesen) ----------

/** UIC-Prüfziffer (Ziffer 12) aus den ersten 11 Ziffern: abwechselnd ×2/×1, Quersummen addieren */
export function uicCheckDigit(first11: string): number {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    const p = Number(first11[i]) * (i % 2 === 0 ? 2 : 1);
    sum += p > 9 ? p - 9 : p;
  }
  return (10 - (sum % 10)) % 10;
}

export interface VehicleNumber {
  /** Anzeige, z. B. „423 412-5“, „1440 213“, „Tz 9004“ */
  display: string;
  /** Baureihe (Nummer), falls aus der Angabe ablesbar */
  seriesId?: string;
  /** Triebzugnummer (ICE) */
  tz?: string;
  /** vollständige UIC-Nummer (12 Ziffern), falls angegeben */
  uic?: string;
}

const lookupSeries = (code: string) => {
  const all = { ...SERIES, ...LOCOMOTIVES };
  for (const c of [code, code.replace(/^0+/, '')]) if (c && all[c]) return c;
  return undefined;
};

/**
 * Eingabe → Fahrzeugnummer. Erkennt
 * - UIC-Nummer mit 12 Ziffern („94 80 0423 412-5“, mit Prüfziffer – falsche Prüfziffer → null),
 * - Baureihe + Laufnummer („423 412“, „423 412-5“, „1440 213“, „0423-412“),
 * - Triebzugnummer bei Fernzügen („Tz 9004“, „9004“),
 * - Wagennummer bei Straßenbahnen („101“, „Tw 0786“) – Wagentyp nur mit bekanntem Betreiber (`operator`).
 * Unbekannte Baureihen sind erlaubt (Anzeige mit Nummer, ohne Steckbrief). Sonst null.
 */
export function parseVehicleNumber(input: unknown, mode?: Mode, operator?: string): VehicleNumber | null {
  if (typeof input !== 'string' || input.length > 60) return null;
  if (mode === 'tram') {
    const m = input.trim().match(/^(?:tw\.?\s*)?(\d{1,5})$/i);
    if (!m) return null;
    const type = tramTypeFor(Number(m[1]), operator);
    return { display: `Tw ${m[1]}`, seriesId: type?.id };
  }
  const s = input.trim().replace(/\s*(D-[A-Z]+|[A-Z]{1,2}-[A-Z]{2,6})\s*$/i, '').trim();
  const d = s.replace(/[\s.\-–]/g, '');
  if (/^\d{12}$/.test(d)) {
    if (uicCheckDigit(d.slice(0, 11)) !== Number(d[11])) return null;
    const code = d.slice(4, 8).replace(/^0+/, '');
    const series = lookupSeries(d.slice(4, 8)) ?? lookupSeries(d.slice(5, 8));
    return { display: `${code} ${d.slice(8, 11)}-${d[11]}`, seriesId: series ?? code, uic: d };
  }
  const m = s.match(/^(\d{3,4})\s*[-. ]?\s*(\d{3})(?:\s*-\s*(\d))?$/);
  if (m) {
    const code = m[1].replace(/^0+(?=\d{3})/, '');
    return { display: `${code} ${m[2]}${m[3] ? `-${m[3]}` : ''}`, seriesId: lookupSeries(code) ?? code };
  }
  const tz = s.match(/^(?:tz\s*)?(\d{3,4})$/i);
  if (tz && (/^tz/i.test(s) || mode === 'highspeed' || mode === 'longdistance')) return { display: `Tz ${tz[1]}`, tz: tz[1] };
  return null;
}

/** Gespeicherte eigene Angabe zu einem Abschnitt */
export interface VehicleObservation {
  number?: VehicleNumber;
  /** Baureihe ohne Nummer (z. B. vom Foto erkannt) */
  seriesId?: string;
  source: 'manual' | 'photo';
  at: string;
}

/** Baureihen-Info zu einer Nummer (unbekannte Baureihen nur mit Namen „Baureihe …“) */
export function seriesInfo(id: string | undefined): SeriesInfo | undefined {
  if (!id) return undefined;
  return SERIES[id] ?? LOCOMOTIVES[id] ?? TRAM_TYPES[id] ?? { id, name: `Baureihe ${id}` };
}
