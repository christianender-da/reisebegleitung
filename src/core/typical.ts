/**
 * Typisches Fahrzeug je Linie aus Linienlisten (z. B. Wikipedia „Fahrzeuge im Regelbetrieb“) → `TypicalRow` für
 * `guessVehicle`/`typicalTable`. Listen für Rhein-Main, Sachsen-Anhalt und Thüringen liegen erzeugt bei (`npm run typical`);
 * einbindende Apps schalten sie ein (`createJourneyService({ vehicle: { typical: [...TYPICAL_RMV, ...TYPICAL_ST, ...TYPICAL_TH] } })`,
 * eigenständige App: `TYPICAL_TABLES="rmv,sachsen-anhalt,thueringen"`). Bei gleicher Linie und gleichem Betreiber gewinnt
 * die zuerst genannte Tabelle.
 */
import { LOCOMOTIVES, SERIES, type SeriesInfo, type TypicalRow } from './vehicle.ts';
import { TYPICAL_RMV_LINES } from './typical-rmv.generated.ts';
import { TYPICAL_ST_LINES } from './typical-st.generated.ts';
import { TYPICAL_TH_LINES } from './typical-th.generated.ts';
import { TYPICAL_TRAM } from './tram.ts';

export interface TypicalLine {
  /** Linie wie in der Liste, z. B. „RB 68“ */
  line: string;
  /** Muster für `leg.line` (mit und ohne Leerzeichen) */
  lineRegex: string;
  /** Muster für `leg.operator` (Betreibername bei Transitous) */
  operatorRegex: string;
  /** Wikipedia-Artikel der Fahrzeuge (erstes = Hauptfahrzeug) */
  wiki: string[];
  /** Lok mit Wagen (z. B. Doppelstockwagen) */
  coaches?: boolean;
}

// nur eindeutige Artikel: „Bombardier Traxx“ steht für 146, 147 und 245, „Alstom Coradia LINT“ für mehrere Baureihen
const byWiki = new Map<string, SeriesInfo[]>();
for (const x of Object.values({ ...SERIES, ...LOCOMOTIVES })) if (x.wiki) byWiki.set(x.wiki, [...(byWiki.get(x.wiki) ?? []), x]);
const KNOWN = new Map([...byWiki].filter(([, xs]) => new Set(xs.map((x) => x.name)).size === 1).map(([w, xs]) => [w, xs[0]] as const));

/** Wikipedia-Titel → Anzeigename (bekannte Baureihen mit ihrem Namen, sonst Titel ohne Klammerzusatz) */
const shortName = (wiki: string) => KNOWN.get(wiki)?.name ?? wiki.replace(/\s*\([^)]*\)$/, '');

/** Linienliste → Tabellenzeilen; mehrere Fahrzeuge → „A oder B“ (Steckbrief vom ersten), `source` für den Nachweis */
export function typicalFromLines(lines: TypicalLine[], source?: string): TypicalRow[] {
  return lines.map((l) => {
    const first = KNOWN.get(l.wiki[0]);
    const name = [...new Set(l.wiki.map(shortName))].join(' oder ') + (l.coaches ? ' mit Doppelstockwagen' : '');
    return {
      line: new RegExp(l.lineRegex),
      operator: new RegExp(l.operatorRegex, 'i'),
      series: { id: first?.id ?? l.wiki[0], name, wiki: l.wiki[0], locomotive: first?.locomotive, source },
    };
  });
}

/**
 * Ergänzung zur Wikipedia-Liste: genauere Baureihe, eigener Name und/oder eigenes Foto. Gilt für Zeilen, deren Linie
 * (`line`, wie in der Liste) und/oder Betreiber-Muster (`operator`, wie im Skript) passen. Quelle jeweils im Kommentar.
 */
export interface TypicalDetail {
  line?: string;
  operator?: string;
  /** nur, wenn das Hauptfahrzeug laut Liste dieser Artikel ist */
  wiki?: string;
  series?: string;
  name?: string;
  /** Foto (Dateiname bei Wikimedia Commons) */
  image?: string;
}

function withDetails(rows: TypicalRow[], lines: TypicalLine[], details: TypicalDetail[]): TypicalRow[] {
  return rows.map((row, k) => {
    const l = lines[k];
    const d = details.find((x) => (!x.line || x.line === l.line) && (!x.operator || x.operator === l.operatorRegex) && (!x.wiki || x.wiki === l.wiki[0]));
    if (!d || typeof row.series === 'string') return row;
    const base = d.series ? (SERIES[d.series] ?? LOCOMOTIVES[d.series]) : undefined;
    return { ...row, series: { ...row.series, ...base, ...(d.name ? { name: d.name } : {}), ...(d.image ? { image: d.image } : {}), source: row.series.source } };
  });
}

/** Rhein-Main: Netz Main-Neckar-Ried („Main-Neckar-Ried-Express“) fährt Twindexx Baureihe 446 seit 12/2017 */
export const RMV_DETAILS: TypicalDetail[] = ['RE 60', 'RB 68', 'RE 70'].map((line) => ({ line, series: '446', name: 'Twindexx Vario (Baureihe 446)' }));
// Quelle: Wikipedia „Bahnstrecke Frankfurt am Main–Heidelberg“ und „Bombardier Twindexx Vario“ (Hinweis Christian 2026-12-04)

/** Rhein-Main-Verkehrsverbund (RE/RB/S), aus der Wikipedia-Liste der RMV-Linien, ergänzt um `RMV_DETAILS` */
export const TYPICAL_RMV: TypicalRow[] = withDetails(typicalFromLines(TYPICAL_RMV_LINES, 'wikipedia-rmv-linien'), TYPICAL_RMV_LINES, RMV_DETAILS);

/**
 * Sachsen-Anhalt: Fotos in den Farben der Betreiber (geprüft per Bilderbogen 2026-12-04, Nachweis vollständig).
 * S-Bahn Mitteldeutschland: Talent 2 und Coradia A TER (S11, Baureihe 641) im S-Bahn-Design; Abellio: eigene Talent 2.
 */
export const ST_DETAILS: TypicalDetail[] = [
  { operator: '^DB Regio AG Südost', wiki: 'Bombardier Talent 2', image: 'DB BR 1442 Talent 2 on S3 line, Halle(Salle) Hbf.jpg' },
  { operator: '^DB Regio AG Südost', wiki: 'Alstom Coradia A TER', image: 'Db-regio-641-011-in-halle-saale-hbf--2025-09-06--picture-by-georgr--cc-by-sa.jpg' },
  { operator: '^Abellio', wiki: 'Bombardier Talent 2', image: 'Abellio 9442 104.jpg' },
];

/**
 * Nicht in der Liste: S5/S5X werden auch von der Länderbahn gefahren (Los 2 „MDSB2025plus“, Siemens Mireo im
 * S-Bahn-Design) – Wikipedia „S-Bahn Mitteldeutschland“; bei Transitous als „Die Länderbahn GmbH“ (2026-12-04).
 */
export const ST_EXTRA_LINES: TypicalLine[] = [{ line: 'S5', lineRegex: '^S\\s?5X?$', operatorRegex: 'Länderbahn', wiki: ['Siemens Mireo'] }];
const ST_EXTRA_DETAILS: TypicalDetail[] = [{ operator: 'Länderbahn', image: 'J42 611 Bf Leipzig Hbf, 1463 507.jpg' }];

/** Sachsen-Anhalt (u. a. Halle, Merseburg, S-Bahn Mitteldeutschland), aus der Wikipedia-Liste der Eisenbahnlinien */
export const TYPICAL_ST: TypicalRow[] = [
  ...withDetails(typicalFromLines(TYPICAL_ST_LINES, 'wikipedia-st-linien'), TYPICAL_ST_LINES, ST_DETAILS),
  ...withDetails(typicalFromLines(ST_EXTRA_LINES, 'wikipedia-sbahn-mitteldeutschland'), ST_EXTRA_LINES, ST_EXTRA_DETAILS),
];

/**
 * Thüringen: Fotos in den Farben der Betreiber (geprüft per Bilderbogen 2026-12-04, Nachweis vollständig).
 * Regio-Shuttle RS1 der Erfurter Bahn (Erfurt Hbf) und der Süd-Thüringen-Bahn (Eisenach); Abellio-Talent 2 wie oben.
 */
export const TH_DETAILS: TypicalDetail[] = [
  { operator: 'Erfurter Bahn', wiki: 'Stadler Regio-Shuttle RS 1', image: 'Erfurt Hbf EB VT 009 1.jpg' },
  { operator: 'Süd-Thüringen-Bahn', wiki: 'Stadler Regio-Shuttle RS 1', image: 'Eisenach (Thüringen). Triebwagen VT 121 der Süd-Thüringen-Bahn GmbH (STB).jpg' },
  { operator: '^Abellio', wiki: 'Bombardier Talent 2', image: 'Abellio 9442 104.jpg' },
];

/** Thüringen (u. a. Erfurt), aus der Wikipedia-Liste der Eisenbahnlinien in Thüringen */
export const TYPICAL_TH: TypicalRow[] = withDetails(typicalFromLines(TYPICAL_TH_LINES, 'wikipedia-th-linien'), TYPICAL_TH_LINES, TH_DETAILS);

/** eingebaute Tabellen für `TYPICAL_TABLES` (eigenständige App), kommagetrennt */
export const TYPICAL_TABLES: Record<string, TypicalRow[]> = { rmv: TYPICAL_RMV, 'sachsen-anhalt': TYPICAL_ST, thueringen: TYPICAL_TH, strassenbahn: TYPICAL_TRAM };

export function typicalTablesFrom(names: string | undefined): TypicalRow[] {
  return (names ?? '')
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .flatMap((n) => TYPICAL_TABLES[n] ?? []);
}
