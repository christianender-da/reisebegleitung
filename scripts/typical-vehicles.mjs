#!/usr/bin/env node
/**
 * Nerd-Modus (Reisebegleitung): typisches Fahrzeug je Linie aus Wikipedia-Linienlisten (Spalte „Fahrzeuge im
 * Regelbetrieb“, CC BY-SA 4.0): Rhein-Main-Verkehrsverbund, Sachsen-Anhalt (u. a. Halle/Merseburg, S-Bahn Mitteldeutschland)
 * und Thüringen (u. a. Erfurt).
 *
 *   npm run typical                                  → schreibt alle src/core/typical-*.generated.ts
 *   node scripts/typical-vehicles.mjs --table=rmv    → nur eine Liste
 *   node scripts/typical-vehicles.mjs --check        → nur anzeigen, nichts schreiben
 *
 * Kein Abruf zur Laufzeit: Ergebnis per PR einchecken (Diff zeigt Betreiber-/Fahrzeugwechsel), z. B. nach jedem
 * Fahrplanwechsel. Fahrzeuge kommen als verlinkte Artikel (Titel über die Wikipedia-API aufgelöst: Weiterleitungen →
 * Ziel, Begriffsklärungen → verworfen). Betreiber werden auf Muster für die Transitous-Namen abgebildet; unbekannte
 * Betreiber → Zeile übersprungen (lieber „nur Gattung“ als ein falsches Fahrzeug).
 */
import { writeFileSync } from 'node:fs';

const UA = 'reisebegleitung/typical-vehicles (+https://github.com/christianender-da/reisebegleitung)';
/** Listen: Seite, Ausgabedatei, Name der Konstanten, S-Bahn-Abschnitte (Betreiber steht dort nur als „DB Regio“) */
const TABLES = {
  rmv: { page: 'Liste der Eisenbahnlinien im Rhein-Main-Verkehrsverbund', out: 'typical-rmv.generated.ts', name: 'RMV', sbahn: { 'S-Bahn Rhein-Main': 'S-Bahn Rhein-Main' } },
  'sachsen-anhalt': { page: 'Liste der Eisenbahnlinien in Sachsen-Anhalt', out: 'typical-st.generated.ts', name: 'ST', sbahn: {} },
  thueringen: { page: 'Liste der Eisenbahnlinien in Thüringen', out: 'typical-th.generated.ts', name: 'TH', sbahn: {} },
};
const API = 'https://de.wikipedia.org/w/api.php';

/**
 * Betreiber laut Wikipedia → Muster für `agencyName` bei Transitous (geprüft an Abfahrten Darmstadt/Frankfurt Hbf und
 * Halle (Saale)/Merseburg Hbf und Erfurt Hbf, 2026-12-04)
 */
const OPERATORS = [
  [/^abellio/i, '^Abellio'],
  [/^DB Regio Südost/, '^DB Regio AG Südost'],
  [/^DB Regio Nordost/, '^DB Regio AG Nordost'],
  [/^Erfurter Bahn/i, 'Erfurter Bahn'],
  [/^HANS/, 'HANS'],
  [/^ODEG/, 'ODEG|Ostdeutsche Eisenbahn'],
  [/Länderbahn/, 'Länderbahn'],
  [/^Süd-Thüringen-Bahn/, 'Süd-Thüringen-Bahn'],
  [/^DB Regio Nord$/, '^DB Regio AG Nord(?!ost)'],
  [/^DB Regio$/, '^DB Regio AG'],
  [/^City-Bahn Chemnitz/, 'City-Bahn'],
  [/^Oberweißbacher/, 'Oberweißbacher'],
  [/^DB Regio Mitte/, '^DB Regio AG Mitte'],
  [/^DB Regio Bayern/, '^DB Regio AG Bayern'],
  [/^DB RegioNetz Westfrankenbahn/, 'Westfrankenbahn|^DB Regio AG Bayern'],
  [/^Kurhessenbahn/, 'Kurhessenbahn|^DB Regio AG Mitte'],
  [/^HLB/, 'Hessische Landesbahn|^HLB'],
  [/^VIAS/, '^VIAS'],
  [/^Vlexx/i, '^vlexx'],
  [/^Cantus/i, 'cantus'],
  [/^Regionalverkehre Start/, 'Start'],
  [/^trans regio/i, 'trans regio'],
];
/** Wagen statt Triebfahrzeug: nicht als Fahrzeug, sondern als Zusatz „mit Doppelstockwagen“ */
const COACHES = /Doppelstockwagen|n-Wagen|Reisezugwagen|Steuerwagen/i;

async function api(params) {
  const u = new URL(API);
  for (const [k, v] of Object.entries({ format: 'json', formatversion: '2', ...params })) u.searchParams.set(k, v);
  const res = await fetch(u, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`Wikipedia ${res.status}`);
  return res.json();
}

function clean(s) {
  return s
    .replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>/g, '')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/<[^>]+>|'''?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Zeilen der Tabellen mit „Fahrzeuge im Regelbetrieb“ → { section, line, operator, vehicles: Linkziele } */
function parse(wikitext) {
  const rows = [];
  // Abschnitte (=== S-Bahn Rhein-Main ===) merken, damit S-Bahn-Linien ihren Betreiber bekommen
  const parts = wikitext.split(/\n(?==+[^=\n]+=+\s*\n)/);
  for (const part of parts) {
    const section = clean(part.match(/^=+\s*([^=\n]+?)\s*=+/)?.[1] ?? '');
    if (/^Ehemalige/i.test(section)) continue;
    for (const table of part.match(/\{\|[\s\S]*?\n\|\}/g) ?? []) {
      if (!/Fahrzeuge im/.test(table)) continue;
      for (const row of table.split('\n|-').slice(1)) {
        const cells = ('\n' + row.trim())
          .split(/\n\|(?!\})|\|\|/)
          .map((c) => c.replace(/^\s*(?:(?:style|rowspan|colspan|align|bgcolor)="[^"]*"\s*)+\|(?!\|)/, ''))
          .filter((c) => c.trim() && !c.trim().startsWith('!'));
        if (cells.length < 5) continue;
        // Linien-Vorlage, z. B. {{ÖPNV RMV Linie|RE|60}}, {{ÖPNV Frankfurt|S1}}, {{S-Bahn RheinNeckar|6}}
        const tpl = cells[0].match(/\{\{([^|}]+)\|([^}]*)\}\}/);
        const args = tpl ? tpl[2].split('|').map((a) => a.trim()).filter((a) => a && !a.includes('=')) : [];
        const line = (
          tpl ? (args.length === 1 && /^\d/.test(args[0]) && /S-Bahn/i.test(tpl[1]) ? `S${args[0]}` : args.join(' ')) : clean(cells[0].replace(/^[^|]*\|/, ''))
        )
          .replace(/\s+/g, ' ')
          .trim();
        const vehicles = [...cells.at(-1).matchAll(/\[\[([^|\]#]+)/g)].map((m) => m[1].trim());
        rows.push({ section, line, operator: clean(cells.at(-2)), vehicles });
      }
    }
  }
  return rows;
}

/** Linkziele → kanonische Titel (Weiterleitungen aufgelöst, Begriffsklärungen = null) */
async function resolveTitles(titles) {
  const out = new Map();
  const list = [...new Set(titles)];
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40);
    const d = await api({ action: 'query', titles: chunk.join('|'), redirects: '1', prop: 'pageprops', ppprop: 'disambiguation' });
    const norm = new Map((d.query.normalized ?? []).map((n) => [n.from, n.to]));
    const redir = new Map((d.query.redirects ?? []).map((r) => [r.from, r.to]));
    const pages = new Map(d.query.pages.map((p) => [p.title, p]));
    for (const t of chunk) {
      let x = norm.get(t) ?? t;
      x = redir.get(x) ?? x;
      const p = pages.get(x);
      out.set(t, p && !p.missing && !p.pageprops?.disambiguation ? x : null);
    }
  }
  return out;
}

function lineRegex(line) {
  const m = line.match(/^([A-Z]+)\s*(\d+[a-z]?)$/i);
  return m ? `^${m[1]}\\s?${m[2]}$` : null;
}

async function build(key, cfg) {
  const rev = await api({ action: 'query', titles: cfg.page, prop: 'revisions', rvprop: 'ids|timestamp' });
  const r0 = rev.query.pages[0].revisions[0];
  const raw = await fetch(`https://de.wikipedia.org/w/index.php?title=${encodeURIComponent(cfg.page.replace(/ /g, '_'))}&action=raw&oldid=${r0.revid}`, { headers: { 'User-Agent': UA } }).then((r) => r.text());
  const rows = parse(raw);
  const titles = await resolveTitles(rows.flatMap((r) => r.vehicles));

  const result = [];
  const skipped = [];
  for (const r of rows) {
    const line = lineRegex(r.line);
    const sbahn = Object.entries(cfg.sbahn).find(([k]) => r.section.includes(k));
    const op = sbahn ? sbahn[1] : OPERATORS.find(([re]) => re.test(r.operator))?.[1];
    const vehicles = r.vehicles.filter((v) => !COACHES.test(v)).map((v) => titles.get(v)).filter(Boolean);
    const coaches = r.vehicles.some((v) => COACHES.test(v));
    if (!line || !op || !vehicles.length) {
      skipped.push(`${r.line} (${r.operator}): ${!line ? 'Linie unklar' : !op ? 'Betreiber unbekannt' : 'kein Fahrzeug-Artikel'}`);
      continue;
    }
    result.push({ line: r.line, lineRegex: line, operatorRegex: op, wiki: [...new Set(vehicles)], coaches });
  }

  const lines = result.map((x) => `  { line: ${JSON.stringify(x.line)}, lineRegex: ${JSON.stringify(x.lineRegex)}, operatorRegex: ${JSON.stringify(x.operatorRegex)}, wiki: ${JSON.stringify(x.wiki)}${x.coaches ? ', coaches: true' : ''} },`);
  const ts = `// ERZEUGT von scripts/typical-vehicles.mjs (npm run typical) – nicht von Hand ändern, Skript erneut ausführen.
// Quelle: Wikipedia „${cfg.page}“, Revision ${r0.revid} (${r0.timestamp}), Lizenz CC BY-SA 4.0.

import type { TypicalLine } from './typical.ts';

export const TYPICAL_${cfg.name}_SOURCE = {
  title: ${JSON.stringify(cfg.page)},
  url: ${JSON.stringify(`https://de.wikipedia.org/w/index.php?title=${encodeURIComponent(cfg.page.replace(/ /g, '_'))}&oldid=${r0.revid}`)},
  revision: ${r0.revid},
  timestamp: ${JSON.stringify(r0.timestamp)},
};

export const TYPICAL_${cfg.name}_LINES: TypicalLine[] = [
${lines.join('\n')}
];
`;
  console.log(`${key}: ${result.length} Linien übernommen, ${skipped.length} übersprungen (Revision ${r0.revid}, ${r0.timestamp})`);
  for (const s of skipped) console.log(`  übersprungen: ${s}`);
  if (process.argv.includes('--check')) console.log(ts);
  else {
    const out = new URL(`../src/core/${cfg.out}`, import.meta.url);
    writeFileSync(out, ts);
    console.log(`geschrieben: ${out.pathname}`);
  }
}

const only = process.argv.find((a) => a.startsWith('--table='))?.slice(8);
for (const [key, cfg] of Object.entries(TABLES)) if (!only || only === key) await build(key, cfg);
