/**
 * Nerd-Modus: Straßenbahnen in Darmstadt (HEAG mobilo), Halle (HAVAG) und Erfurt (EVAG) – Wagentypen mit Nummernkreisen,
 * typischer Einsatz je Linie und Fotos in den Farben der Betriebe.
 *
 * Quellen (de.wikipedia, CC BY-SA 4.0, Stand 2026-12-05): „Straßenbahn Darmstadt“ (Fahrzeugeinsatz, Nummern; Linie 3 nur
 * Niederflur), „Straßenbahn Halle (Saale)“ (Fahrzeugpark; MGT-XL seit 9/2025 auf 1, 2, 3, 10), „Gelenktriebwagen NGT6DE“
 * (MGT-K 661–690), „Straßenbahn Erfurt“ (Nummern, Einsatz je Linie). Fotos per Bilderbogen gewählt, Nachweis vollständig.
 * Gleiche Nummern in verschiedenen Städten (MGT6D ab 601 in Halle und Erfurt) – Zuordnung daher immer mit Betreiber.
 */
import type { SeriesInfo, TypicalRow } from './vehicle.ts';

interface TramType extends SeriesInfo {
  /** Nummernkreise [von, bis] (inklusive) */
  numbers: [number, number][];
}

const t = (id: string, name: string, wiki: string, image: string, numbers: [number, number][], source: string): TramType => ({ id, name, wiki, image, numbers, source });

/** Wagentypen je Betrieb (Ids eindeutig, damit `seriesInfo` sie findet) */
export const TRAM_TYPES: Record<string, TramType> = Object.fromEntries(
  [
    // HEAG: seit 2025/26 Kurznummern ohne die ersten beiden Ziffern (22101 → 101); beide Formen sind eindeutig
    t('heag-st12', 'ST12 (Hochflur)', 'HEAG-Baureihe ST12', 'HEAG 9121 am Luisenplatz 101 2947.jpg', [[9115, 9124], [15, 24]], 'wikipedia-tram-darmstadt'),
    t('heag-st13', 'ST13', 'HEAG-Baureihe ST13', 'ST13 - Tw 9860.JPG', [[9855, 9874], [55, 74]], 'wikipedia-tram-darmstadt'),
    t('heag-st14', 'ST14', 'HEAG-Baureihe ST14', 'ST14 - Tw 0786.JPG', [[775, 792], [75, 92]], 'wikipedia-tram-darmstadt'),
    t('heag-st15', 'ST15 (Stadler Tina)', 'Stadler Tina', 'Darmstadt tram 2025 03.jpg', [[22101, 22125], [101, 125]], 'wikipedia-tram-darmstadt'),
    t('havag-mgt6d', 'MGT6D', 'Duewag MGT6D', 'Tram MGT6D Halle Schmeerstraße.jpg', [[601, 660]], 'wikipedia-tram-halle'),
    t('havag-mgtk', 'MGT-K', 'Gelenktriebwagen NGT6DE', 'Strassenbahn Halle Tw 681.JPG', [[661, 690]], 'wikipedia-tram-halle'),
    t('havag-tina', 'Stadler Tina (MGT-M/MGT-XL)', 'Stadler Tina', 'An MGT-M (Stadler TINA) in Halle, Ammendorf-3.jpg', [], 'wikipedia-tram-halle'),
    t('evag-mgt6d', 'MGT6D', 'Duewag MGT6D', 'Tram MGT6D Erfurt Hauptbahnhof 1.JPG', [[601, 616]], 'wikipedia-tram-erfurt'),
    t('evag-combino5', 'Combino (fünfteilig)', 'Siemens Combino', 'Combino Classic Erfurt Tw 716.JPG', [[621, 656]], 'wikipedia-tram-erfurt'),
    t('evag-combino3', 'Combino (dreiteilig)', 'Siemens Combino', 'Combino Classic Erfurt Tw 716.JPG', [[701, 724]], 'wikipedia-tram-erfurt'),
    t('evag-tramlink', 'Tramlink', 'Vossloh Tramlink', 'Tram Tramlink Erfurt Wiesenhügel.JPG', [[801, 824]], 'wikipedia-tram-erfurt'),
  ].map((x) => [x.id, x]),
);

interface TramFleet {
  /** Betreiber wie bei Transitous/RMV/INSA/VMT */
  operator: RegExp;
  types: string[];
  /** typischer Einsatz: Linien → Wagentypen (erster = Foto/Steckbrief); `*` = übrige Linien */
  lines: [RegExp | '*', string[]][];
}

export const TRAM_FLEETS: TramFleet[] = [
  {
    operator: /HEAG/i,
    types: ['heag-st12', 'heag-st13', 'heag-st14', 'heag-st15'],
    lines: [
      // Linie 3: streckenbedingt nur Niederflur ohne Beiwagen
      [/^3$/, ['heag-st15', 'heag-st14', 'heag-st13']],
      ['*', ['heag-st15', 'heag-st14', 'heag-st13', 'heag-st12']],
    ],
  },
  {
    operator: /Hallesche Verkehrs|HAVAG/i,
    types: ['havag-mgt6d', 'havag-mgtk', 'havag-tina'],
    lines: [
      // MGT-XL (Tina) seit 2. September 2025 auf 1, 2, 3, 10
      [/^(1|2|3|10)$/, ['havag-tina', 'havag-mgt6d', 'havag-mgtk']],
      ['*', ['havag-mgt6d', 'havag-mgtk', 'havag-tina']],
    ],
  },
  {
    operator: /Erfurter Verkehrsbetriebe|EVAG/i,
    types: ['evag-mgt6d', 'evag-combino5', 'evag-combino3', 'evag-tramlink'],
    lines: [
      [/^1$/, ['evag-combino5', 'evag-mgt6d']],
      [/^(2|4|5)$/, ['evag-combino5', 'evag-tramlink']],
      [/^3$/, ['evag-mgt6d', 'evag-combino5', 'evag-tramlink']],
      [/^6$/, ['evag-mgt6d', 'evag-combino5']],
      ['*', ['evag-combino5', 'evag-tramlink', 'evag-mgt6d']],
    ],
  },
];

/** „ST15 (Stadler Tina) oder ST14“ – Zusätze in Klammern nur beim ersten Typ, gleiche Namen nur einmal */
function joinNames(ids: string[]): string {
  const names = ids.map((id, k) => (k === 0 ? TRAM_TYPES[id].name : TRAM_TYPES[id].name.replace(/\s*\([^)]*\)$/, '')));
  const uniq = [...new Set(names)];
  return uniq.length > 1 ? `${uniq.slice(0, -1).join(', ')} oder ${uniq.at(-1)}` : uniq[0];
}

/** Tabelle „typisch“ für Straßenbahnen (nur mode „tram“) */
export const TYPICAL_TRAM: TypicalRow[] = TRAM_FLEETS.flatMap((f) =>
  f.lines.map(([line, ids]): TypicalRow => {
    const first = TRAM_TYPES[ids[0]];
    return { line: line === '*' ? undefined : line, operator: f.operator, mode: 'tram', series: { ...first, name: joinNames(ids) } };
  }),
);

/** Wagennummer einer Straßenbahn → Wagentyp (nur mit Betreiber, Nummern wiederholen sich zwischen Städten) */
export function tramTypeFor(number: number, operator: string | undefined): TramType | undefined {
  const f = TRAM_FLEETS.find((x) => x.operator.test(operator ?? ''));
  if (!f || !Number.isInteger(number)) return undefined;
  return f.types.map((id) => TRAM_TYPES[id]).find((x) => x.numbers.some(([a, b]) => number >= a && number <= b));
}
