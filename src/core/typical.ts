/**
 * Typisches Fahrzeug je Linie aus Linienlisten (z. B. Wikipedia „Fahrzeuge im Regelbetrieb“) → `TypicalRow` für
 * `guessVehicle`/`typicalTable`. Die RMV-Liste liegt erzeugt bei (`npm run typical:rmv`); einbindende Apps schalten sie
 * ein (`createJourneyService({ vehicle: { typical: TYPICAL_RMV } })`, eigenständige App: `TYPICAL_TABLES="rmv"`).
 */
import { LOCOMOTIVES, SERIES, type SeriesInfo, type TypicalRow } from './vehicle.ts';
import { TYPICAL_RMV_LINES } from './typical-rmv.generated.ts';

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
 * Genauer als die Wikipedia-Liste: Baureihe (und damit Foto) je Linie. Quelle jeweils im Kommentar.
 * Schlüssel = Linie wie in der Liste („RB 68“).
 */
export const RMV_DETAILS: Record<string, { series: string; name: string }> = {
  // Netz Main-Neckar-Ried („Main-Neckar-Ried-Express“): Twindexx Baureihe 446 seit 12/2017
  // (Wikipedia „Bahnstrecke Frankfurt am Main–Heidelberg“ und „Bombardier Twindexx Vario“)
  'RE 60': { series: '446', name: 'Twindexx Vario (Baureihe 446)' },
  'RB 68': { series: '446', name: 'Twindexx Vario (Baureihe 446)' },
  'RE 70': { series: '446', name: 'Twindexx Vario (Baureihe 446)' },
};

/** Rhein-Main-Verkehrsverbund (RE/RB/S), aus der Wikipedia-Liste der RMV-Linien, ergänzt um `RMV_DETAILS` */
export const TYPICAL_RMV: TypicalRow[] = typicalFromLines(TYPICAL_RMV_LINES, 'wikipedia-rmv-linien').map((row, k) => {
  const d = RMV_DETAILS[TYPICAL_RMV_LINES[k].line];
  const base = d && (SERIES[d.series] ?? LOCOMOTIVES[d.series]);
  return base && typeof row.series !== 'string' ? { ...row, series: { ...base, name: d.name, source: row.series.source } } : row;
});

/** eingebaute Tabellen für `TYPICAL_TABLES` (eigenständige App), kommagetrennt */
export const TYPICAL_TABLES: Record<string, TypicalRow[]> = { rmv: TYPICAL_RMV };

export function typicalTablesFrom(names: string | undefined): TypicalRow[] {
  return (names ?? '')
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .flatMap((n) => TYPICAL_TABLES[n] ?? []);
}
