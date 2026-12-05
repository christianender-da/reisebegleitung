import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { dhidFromStopId, evaFromDhid, isDhid, nearbyFromOverpass, overpassQuery } from '../src/core/station.ts';
import { createStationLookup } from '../src/server/station.ts';

const fx = (name: string) => readFileSync(new URL(`./fixtures/station/${name}`, import.meta.url), 'utf8');
const ok = (body: string) => new Response(body, { headers: { 'content-type': 'application/json' } });

/** echte Antworten (Spike 2026-12-04, gekürzt) */
function fakeFetch(calls: string[] = []) {
  return (async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith('https://www.wikidata.org/w/api.php')) {
      const q = new URL(url).searchParams.get('srsearch') ?? '';
      if (q === 'haswbstatement:P12393=de:06411:4734') return ok(fx('wd-search-dhid-darmstadt.json'));
      if (q === 'haswbstatement:P12393=de:06412:10') return ok(fx('wd-search-dhid-frankfurt.json'));
      if (q === 'haswbstatement:P12393=de:06411:11321') return ok(fx('wd-search-dhid-eberstadt.json'));
      // EVA des Tiefbahnhofs Frankfurt (IRIS) – darf die DHID nicht übersteuern
      if (q === 'haswbstatement:P954=8098105') return ok('{"query":{"search":[{"title":"Q871012"}]}}');
      return ok('{"query":{"search":[]}}');
    }
    const m = url.match(/Special:EntityData\/(Q\d+)\.json/);
    if (m) {
      try {
        return ok(fx(`wd-${m[1]}.json`));
      } catch {
        return new Response('{}', { status: 404 });
      }
    }
    if (url.includes('/page/summary/Darmstadt_Hauptbahnhof')) return ok(fx('wiki-summary-darmstadt-hbf.json'));
    if (url.includes('/page/summary/Bahnhof_Darmstadt-Eberstadt')) return ok(fx('wiki-summary-bahnhof-darmstadt-eberstadt-weiterleitung.json'));
    if (url.startsWith('https://commons.wikimedia.org/w/api.php')) return ok(fx('commons-darmstadt-hbf.json'));
    if (url.startsWith('https://overpass-api.de/')) {
      assert.equal(init?.method, 'POST');
      assert.match(String(init?.body), /around%3A300%2C49\.872500%2C8\.628890/);
      return ok(fx('overpass-darmstadt-hbf.json'));
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
}

test('DHID und EVA aus Haltestellen-IDs', () => {
  assert.equal(dhidFromStopId('de-DELFI_de:06411:4734'), 'de:06411:4734');
  assert.equal(dhidFromStopId('at-Railway-Current-Reference-Data-2026_de:06412:10:16:16'), 'de:06412:10');
  assert.equal(dhidFromStopId('de-DELFI_ch:1:sloid:10'), undefined);
  assert.equal(dhidFromStopId('demo:testhaltestelle'), undefined);
  assert.equal(dhidFromStopId(undefined), undefined);
  assert.equal(evaFromDhid('de:15002:8010159'), '8010159');
  assert.equal(evaFromDhid('de:06411:4734'), undefined);
  assert.equal(isDhid('de:06411:4734'), true);
  assert.equal(isDhid('de:06411:4734&x=1'), false);
});

test('Umgebung: nächste Stelle je Art, sortiert, Link auf OSM', () => {
  const items = nearbyFromOverpass(JSON.parse(fx('overpass-darmstadt-hbf.json')), { lat: 49.8725, lon: 8.62889 });
  assert.ok(items.length >= 4, `${items.length} Arten`);
  assert.deepEqual(items.map((x) => x.distance), [...items.map((x) => x.distance)].sort((a, b) => a - b));
  assert.equal(new Set(items.map((x) => x.kind)).size, items.length, 'je Art eine Stelle');
  for (const x of items) {
    assert.ok(x.distance <= 400, `${x.kind} ${x.distance} m`);
    assert.match(x.url, /^https:\/\/www\.openstreetmap\.org\/(node|way|relation)\/\d+$/);
  }
  assert.deepEqual(nearbyFromOverpass(null, { lat: 0, lon: 0 }), []);
  assert.match(overpassQuery(49.8725, 8.62889), /around:300,49\.872500,8\.628890/);
});

test('Bahnhof über DHID: Steckbrief mit Kurzdaten, Foto und Nachweis (Darmstadt Hbf)', async () => {
  const st = createStationLookup({ userAgent: 't (+test@example.org)', cache: null, fetch: fakeFetch() });
  const r = await st.station({ dhid: 'de:06411:4734' });
  assert.equal(r?.view.id, 'Q682529');
  assert.equal(r?.view.name, 'Darmstadt Hauptbahnhof');
  assert.deepEqual(r?.view.facts, { opened: 1912, tracks: 11, heritage: true });
  assert.ok(r?.view.wiki?.extract);
  assert.ok(r?.view.wiki?.image?.credit.license);
  assert.ok(!JSON.stringify(r?.view).includes('upload.wikimedia.org') && !JSON.stringify(r?.view).includes('thumb.wikimedia.org'), 'keine direkte Bildadresse');
  assert.deepEqual(r?.view.coord, { lat: 49.8725, lon: 8.62889 });
  assert.deepEqual(r?.view.sources.map((s) => s.id), ['wikipedia', 'wikidata', 'commons']);
});

test('Frankfurt Hbf: DHID trifft die Straßenbahnhaltestelle → über „Umsteigebahnhof“ zum Bahnhof, nicht zum U-Bahnhof', async () => {
  const st = createStationLookup({ userAgent: 't', cache: null, fetch: fakeFetch() });
  const e = await st.find({ dhid: 'de:06412:10' });
  assert.equal(e?.id, 'Q165368');
  assert.equal(e?.sitelinks?.dewiki?.title, 'Frankfurt (Main) Hauptbahnhof');
  assert.equal(await st.find({ dhid: 'de:99999:1' }), null);
  assert.equal(await st.find({ dhid: 'x' }), null);
});

test('Umgebung: Overpass-Abruf, danach aus dem Cache', async () => {
  const calls: string[] = [];
  const m = new Map<string, Response>();
  const cache = { async match(r: Request) { return m.get(r.url)?.clone(); }, async put(r: Request, res: Response) { m.set(r.url, res.clone()); } };
  const st = createStationLookup({ userAgent: 't', cache, fetch: fakeFetch(calls) });
  const a = await st.nearby(49.8725, 8.62889);
  const b = await st.nearby(49.8725, 8.62889);
  assert.ok(a.items.length > 0);
  assert.deepEqual(b.items, JSON.parse(JSON.stringify(a.items)));
  assert.equal(calls.filter((u) => u.includes('overpass')).length, 1);
  assert.equal(a.sources[0].id, 'osm');
  await assert.rejects(st.nearby(999, 0));
});

test('DHID vor EVA: Frankfurt Hbf mit IRIS-EVA des Tiefbahnhofs → Hauptbahnhof (Screenshot Christian)', async () => {
  const st = createStationLookup({ userAgent: 't', cache: null, fetch: fakeFetch() });
  assert.equal((await st.find({ dhid: 'de:06412:10', eva: '8098105' }))?.id, 'Q165368');
});

test('Wikipedia-Weiterleitung (Eberstadt → Stadtteil): kein fremder Text, Name aus Wikidata, Foto des Bahnhofs', async () => {
  const calls: string[] = [];
  const st = createStationLookup({ userAgent: 't', cache: null, fetch: fakeFetch(calls) });
  const r = await st.station({ dhid: 'de:06411:11321', eva: '8001379' });
  assert.equal(r?.view.id, 'Q19400549');
  assert.equal(r?.view.name, 'Bahnhof Darmstadt-Eberstadt');
  assert.equal(r?.view.wiki?.extract, '');
  assert.equal(r?.view.wiki?.description, undefined);
  assert.equal(r?.view.wiki?.url, 'https://de.wikipedia.org/wiki/Bahnhof_Darmstadt-Eberstadt');
  // Foto = P18 des Bahnhofs (Bahnsteig), nicht das Luftbild des Stadtteils
  const commons = calls.find((u) => u.startsWith('https://commons.wikimedia.org/w/api.php'));
  assert.match(new URL(commons ?? 'https://x').searchParams.get('titles') ?? '', /Darmstadt-Eberstadter Bahnhof/);
});
