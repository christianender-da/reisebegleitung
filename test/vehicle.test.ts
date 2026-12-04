import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  creditComplete,
  estimatePosition,
  guessVehicle,
  htmlToCredit,
  LOCOMOTIVES,
  parseVehicleSequence,
  PRODUCTS,
  SERIES,
  seriesFromUic,
  typicalTable,
  vehicleSources,
} from '../src/core/vehicle.ts';
import { cleanThumbUrl, createVehicleLookup, isWikimediaThumb, SequenceBlocked, validSequenceQuery } from '../src/server/vehicle.ts';
import type { CacheLike } from '../src/server/store.ts';
import type { Leg } from '../src/core/types.ts';

/*
 * Wagenreihung: nach öffentlicher Doku NACHGEBAUT – es gibt keine frei nutzbare Quelle (Spike 2026-12-04: bahn.de 403
 * `OPS_BLOCKED`), das Paket fragt nur eine eingereichte Quelle ab. Wikipedia/Wikidata/Commons: echte Antworten aus dem
 * Spike unter test/fixtures/vehicle/ (gekürzt).
 */
const SEQUENCE = {
  departurePlatform: '9',
  groups: [
    {
      name: 'ICE9004',
      transport: { category: 'ICE', number: 597, destination: { name: 'München Hbf' } },
      vehicles: [
        { vehicleID: '938054120040', wagonIdentificationNumber: 1, type: { category: 'PASSENGER', constructionType: 'B' } },
        { vehicleID: '938058121040', wagonIdentificationNumber: 2, type: { category: 'PASSENGER', constructionType: 'B' } },
      ],
    },
  ],
};

const IC2 = {
  groups: [
    {
      name: 'IC2 2052',
      transport: { category: 'IC', number: '2052' },
      vehicles: [
        { vehicleID: '918001465555', type: { category: 'LOCOMOTIVE' } },
        { vehicleID: '508026810000', type: { category: 'PASSENGER' } },
      ],
    },
  ],
};

test('Baureihe aus UIC-Nummer (tolerant)', () => {
  assert.equal(seriesFromUic('93 80 5412 004-0')?.name, 'ICE 4');
  assert.equal(seriesFromUic('948004250000')?.id, '425');
  assert.equal(seriesFromUic('94801440123')?.id, '1440');
  assert.equal(seriesFromUic('91 80 0146 555-5')?.id, '146');
  assert.equal(seriesFromUic('123'), undefined);
  assert.equal(seriesFromUic(undefined), undefined);
  assert.equal(seriesFromUic('999999999999'), undefined);
});

test('Wagenreihung: Triebzug nach Wagen, Tz aus der Bezeichnung', () => {
  const [g] = parseVehicleSequence(SEQUENCE);
  assert.equal(g.series?.id, '412');
  assert.equal(g.tz, '9004');
  assert.equal(g.number, '597');
  assert.equal(g.destination, 'München Hbf');
  assert.equal(g.vehicles, 2);
});

test('Wagenreihung: Wagenzug nach der Lok', () => {
  const [g] = parseVehicleSequence(IC2);
  assert.equal(g.series?.id, '146');
  assert.equal(g.series?.locomotive, true);
});

test('Wagenreihung: unbekanntes Format → leer', () => {
  assert.deepEqual(parseVehicleSequence(null), []);
  assert.deepEqual(parseVehicleSequence({ foo: 1 }), []);
  assert.deepEqual(parseVehicleSequence({ groups: [{}] })[0].vehicles, 0);
});

test('Fahrzeug raten: exakt → Tabelle → Gattung', () => {
  const groups = parseVehicleSequence(SEQUENCE);
  assert.equal(guessVehicle({ line: 'ICE 597', mode: 'highspeed' }, groups)?.accuracy, 'exact');
  const tram = guessVehicle({ line: 'Tram 6', mode: 'tram' }, [], (l) => (l.line === 'Tram 6' ? { id: 'ST15', name: 'ST15' } : undefined));
  assert.equal(tram?.accuracy, 'typical');
  assert.equal(guessVehicle({ line: 'RE 60', mode: 'regional' })?.product?.name, 'Regional-Express');
  assert.equal(guessVehicle({ line: 'S6', mode: 'suburban' })?.product?.wiki, 'S-Bahn');
  assert.equal(guessVehicle({ line: 'Bus 42', mode: 'bus' }), undefined);
});

function leg(): Leg {
  const s = (name: string, arr?: string, dep?: string) => ({ stop: { id: name, name }, plannedArrival: arr, plannedDeparture: dep });
  return {
    kind: 'ride',
    mode: 'regional',
    line: 'RE 60',
    from: s('A', undefined, '2026-12-04T10:00:00Z'),
    stopovers: [s('B', '2026-12-04T10:10:00Z', '2026-12-04T10:12:00Z'), s('C', '2026-12-04T10:20:00Z', '2026-12-04T10:21:00Z')],
    to: s('D', '2026-12-04T10:31:00Z'),
    cancelled: false,
    realtime: false,
  };
}
const at = (hhmm: string) => Date.parse(`2026-12-04T${hhmm}:00Z`);

test('Position: vor Abfahrt, zwischen Halten, am Halt, angekommen', () => {
  assert.equal(estimatePosition(leg(), at('09:59'))?.kind, 'before');
  const p = estimatePosition(leg(), at('10:05'));
  assert.equal(p?.kind, 'between');
  if (p?.kind === 'between') {
    assert.equal(p.from.stop.name, 'A');
    assert.equal(p.to.stop.name, 'B');
    assert.equal(p.fraction, 0.5);
    assert.equal(p.stopsLeft, 3);
  }
  const b = estimatePosition(leg(), at('10:11'));
  assert.equal(b?.kind, 'at');
  if (b?.kind === 'at') assert.equal(b.stop.stop.name, 'B');
  assert.equal(estimatePosition(leg(), at('10:31'))?.kind, 'arrived');
});

test('Position: Echtzeit geht vor Plan, ausgefallene Zwischenhalte zählen nicht', () => {
  const l = leg();
  l.stopovers[0].arrival = '2026-12-04T10:20:00Z';
  l.stopovers[0].departure = '2026-12-04T10:22:00Z';
  const p = estimatePosition(l, at('10:15'));
  assert.equal(p?.kind, 'between');
  if (p?.kind === 'between') assert.equal(p.to.stop.name, 'B');
  const c = leg();
  c.stopovers[1].cancelled = true;
  const q = estimatePosition(c, at('10:25'));
  assert.equal(q?.kind, 'between');
  if (q?.kind === 'between') {
    assert.equal(q.from.stop.name, 'B');
    assert.equal(q.to.stop.name, 'D');
    assert.equal(q.stopsLeft, 1);
  }
});

test('Bildnachweis: HTML säubern, ohne Lizenz/Urheber kein Bild', () => {
  assert.deepEqual(htmlToCredit('<a href="//commons.wikimedia.org/wiki/User:Foo" title="User:Foo">Foo &amp; Bar</a>'), {
    text: 'Foo & Bar',
    url: 'https://commons.wikimedia.org/wiki/User:Foo',
  });
  assert.deepEqual(htmlToCredit('<span>javascript</span><a href="javascript:alert(1)">x</a>').url, undefined);
  assert.equal(creditComplete({ license: 'CC BY-SA 4.0', fileUrl: 'https://commons.wikimedia.org/wiki/File:X.jpg' }), false);
  assert.equal(creditComplete({ license: 'CC BY-SA 4.0', author: 'Foo', fileUrl: 'https://c/x' }), true);
  assert.equal(creditComplete({ license: 'Public domain', fileUrl: 'https://c/x' }), true);
  assert.equal(creditComplete({ author: 'Foo', fileUrl: 'https://c/x' }), false);
});

test('Wagenreihung: Prüfung der Eingaben', () => {
  const q = { category: 'ICE', number: '597', eva: '8000105', departure: '2026-12-04T10:00:00+01:00' };
  assert.equal(validSequenceQuery(q), true);
  assert.equal(validSequenceQuery({ ...q, administrationId: '8005KG' }), true);
  assert.equal(validSequenceQuery({ ...q, administrationId: '80&x' }), false);
  assert.equal(validSequenceQuery({ ...q, eva: '80/../x' }), false);
  assert.equal(validSequenceQuery({ ...q, category: 'ICE&x=1' }), false);
});

test('Bild-Durchreiche nur für Commons-Vorschaubilder', () => {
  assert.equal(isWikimediaThumb('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/640px-X.jpg'), true);
  assert.equal(isWikimediaThumb('https://upload.wikimedia.org.evil.example/wikipedia/commons/x.jpg'), false);
  assert.equal(isWikimediaThumb('http://upload.wikimedia.org/wikipedia/commons/x.jpg'), false);
  assert.equal(isWikimediaThumb('https://example.org/x.jpg'), false);
  assert.equal(isWikimediaThumb('https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/960px-X.jpg'), true);
  assert.equal(isWikimediaThumb('https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/960px-X.jpg?utm_source=x'), false);
  assert.equal(
    cleanThumbUrl('https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/960px-X.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo'),
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/960px-X.jpg',
  );
  assert.equal(cleanThumbUrl('https://example.org/x.jpg?a=1'), undefined);
  assert.equal(cleanThumbUrl('kaputt'), undefined);
});

function memCache(): CacheLike & { size: () => number } {
  const m = new Map<string, Response>();
  return {
    async match(r) {
      return m.get(r.url)?.clone();
    },
    async put(r, res) {
      m.set(r.url, res.clone());
    },
    size: () => m.size,
  };
}

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/vehicle/${name}`, import.meta.url), 'utf8'));

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

test('Lookup: ohne eingereichte Quelle keine Wagenreihung und kein Abruf bei bahn.de', async () => {
  const q = { category: 'ICE', number: '597', eva: '8000105', departure: '2026-12-04T10:00:00Z' };
  const none = createVehicleLookup({ userAgent: 't', cache: null, fetch: (async () => assert.fail('kein Abruf')) as typeof fetch });
  assert.deepEqual(await none.coachSequence(q), []);
});

test('Lookup: Wagenreihung aus eingereichter Quelle, gecacht; Ablehnung → SequenceBlocked', async () => {
  let calls = 0;
  const q = { category: 'ICE', number: '597', eva: '8000105', departure: '2026-12-04T10:00:00Z', administrationId: '80' };
  const lookup = createVehicleLookup({
    userAgent: 't',
    cache: memCache(),
    fetchSequence: async (got) => {
      calls++;
      assert.deepEqual(got, q);
      return SEQUENCE;
    },
    fetch: (async () => assert.fail('kein direkter Abruf')) as typeof fetch,
  });
  assert.equal((await lookup.coachSequence(q))[0].series?.id, '412');
  assert.equal((await lookup.coachSequence(q))[0].tz, '9004');
  assert.equal(calls, 1);
  assert.deepEqual(await lookup.coachSequence({ ...q, eva: 'x' }), []);

  const ic2 = createVehicleLookup({ userAgent: 't', cache: null, fetchSequence: async () => IC2 });
  assert.equal((await ic2.coachSequence(q))[0].series?.id, '146');

  const blocked = createVehicleLookup({
    userAgent: 't',
    cache: null,
    fetchSequence: async () => {
      throw new SequenceBlocked('Quelle lehnt ab');
    },
  });
  await assert.rejects(blocked.coachSequence(q), SequenceBlocked);
});

test('Typisch: Tabelle Linie/Betreiber → Baureihe, erste passende Zeile, nie exakt', () => {
  const table = typicalTable([
    { line: /^S\s?[1-9]$/, operator: /S-Bahn Rhein-Main/i, series: '430' },
    { line: /^RB\s?6[67]$/, series: '1440' },
    { operator: /HLB/, mode: 'regional', series: { id: 'hlb-lint', name: 'Coradia LINT', wiki: 'Alstom Coradia LINT' } },
    { series: '412' }, // ohne Bedingung → ignoriert
  ]);
  assert.equal(table({ line: 'S3', mode: 'suburban', operator: 'DB Regio AG S-Bahn Rhein-Main' })?.id, '430');
  assert.equal(table({ line: 'S3', mode: 'suburban', operator: 'S-Bahn Stuttgart' }), undefined);
  assert.equal(table({ line: 'RB 67', mode: 'regional' })?.name, 'Coradia Continental');
  assert.equal(table({ line: 'RB 11', mode: 'regional', operator: 'HLB Hessenbahn' })?.id, 'hlb-lint');
  assert.equal(table({ line: 'ICE 597', mode: 'highspeed' }), undefined);
  const g = guessVehicle({ line: 'S3', mode: 'suburban', operator: 'S-Bahn Rhein-Main' }, [], table);
  assert.equal(g?.accuracy, 'typical');
  assert.equal(g?.series?.wiki, 'DB-Baureihe 430');
  assert.equal(guessVehicle({ line: 'RE 4258', mode: 'regional' }, [], table)?.accuracy, 'product');
});

/** Echte Antworten (Spike 2026-12-04, gekürzt): Wikipedia-Summary, Wikidata P18, Commons imageinfo */
function wikiFetch(commons: string, seen: string[] = []) {
  return (async (input: string) => {
    const url = String(input);
    seen.push(new URL(url).hostname);
    if (url.includes('/page/summary/ICE_4')) return json(fixture('wiki-summary-ice-4.json'));
    if (url.includes('/page/summary/DB-Baureihe_425')) return json(fixture('wiki-summary-baureihe-425-begriffsklaerung.json'));
    if (url.includes('Special:EntityData/Q324870.json')) return json(fixture('wikidata-Q324870-p18.json'));
    if (url.startsWith('https://commons.wikimedia.org/w/api.php')) {
      assert.equal(new URL(url).searchParams.get('titles'), 'File:ICE 4 Berlin Südkreuz (20171004 144102).jpg');
      return json(fixture(commons));
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
}

test('Lookup: Steckbrief mit Bild aus Wikidata P18 und Nachweis aus Commons (echte Antworten)', async () => {
  const seen: string[] = [];
  const lookup = createVehicleLookup({ userAgent: 't', cache: memCache(), fetch: wikiFetch('commons-ice-4.json', seen) });
  const w = await lookup.wiki('ICE 4');
  assert.equal(w?.title, 'ICE 4');
  assert.equal(w?.wikidata, 'Q324870');
  assert.equal(w?.url, 'https://de.wikipedia.org/wiki/ICE_4');
  assert.match(w?.extract ?? '', /ICE 4/);
  // thumb.wikimedia.org, ohne utm-Parameter
  assert.equal(
    w?.image?.src,
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/6/64/ICE_4_Berlin_S%C3%BCdkreuz_%2820171004_144102%29.jpg/960px-ICE_4_Berlin_S%C3%BCdkreuz_%2820171004_144102%29.jpg',
  );
  assert.equal(w?.image?.credit.author, 'DeffiSK');
  // &amp; im Link aufgelöst
  assert.equal(w?.image?.credit.authorUrl, 'https://commons.wikimedia.org/w/index.php?title=User:DeffiSK&action=edit&redlink=1');
  assert.equal(w?.image?.credit.license, 'CC BY-SA 4.0');
  assert.equal(w?.image?.credit.licenseUrl, 'https://creativecommons.org/licenses/by-sa/4.0');
  assert.equal(w?.image?.credit.fileUrl, 'https://commons.wikimedia.org/wiki/File:ICE_4_Berlin_S%C3%BCdkreuz_(20171004_144102).jpg');
  assert.deepEqual(
    vehicleSources({ guess: { accuracy: 'exact', groups: parseVehicleSequence(SEQUENCE) }, wiki: w! }).map((s) => s.id),
    ['transitous', 'db-wagenreihung', 'wikipedia', 'wikidata', 'commons'],
  );
  // zweiter Abruf aus dem Cache
  const n = seen.length;
  await lookup.wiki('ICE 4');
  assert.equal(seen.length, n);
  assert.equal(await lookup.wiki('Gibt es nicht'), null);
  // Begriffsklärung → kein Steckbrief
  assert.equal(await lookup.wiki('DB-Baureihe 425'), null);
});

test('Lookup: gemeinfreies Bild ohne Lizenz-Link, verschachtelter Urheber (echte Antworten)', async () => {
  const pd = await createVehicleLookup({ userAgent: 't', cache: null, fetch: wikiFetch('commons-ice-t-gemeinfrei.json') }).wiki('ICE 4');
  assert.equal(pd?.image?.credit.license, 'Public domain');
  assert.equal(pd?.image?.credit.licenseUrl, undefined);
  assert.equal(pd?.image?.credit.author, 'Tors');
  const rs1 = await createVehicleLookup({ userAgent: 't', cache: null, fetch: wikiFetch('commons-rs1-artist-verschachtelt.json') }).wiki('ICE 4');
  assert.equal(rs1?.image?.credit.author, 'A.Savin');
  assert.equal(rs1?.image?.credit.authorUrl, 'https://commons.wikimedia.org/wiki/User:A.Savin');
  assert.equal(rs1?.image?.credit.license, 'FAL');
});

test('Tabellen: Wikipedia-Titel ohne Begriffsklärung/Weiterleitung (Stand Spike 2026-12-04)', () => {
  assert.equal(SERIES['408'].wiki, 'DB-Baureihe 408');
  assert.equal(SERIES['425'].wiki, 'DB-Baureihe 425 (1999)');
  assert.equal(SERIES['612'].wiki, 'DB-Baureihe 612 (1998)');
  assert.equal(SERIES['650'].wiki, 'Stadler Regio-Shuttle RS 1');
  for (const id of ['146', '147', '245']) assert.equal(LOCOMOTIVES[id].wiki, 'Bombardier Traxx');
  assert.equal(PRODUCTS.find((p) => p.match.test('RE 4258'))?.wiki, 'Regionalexpress');
});

test('Lookup: Bild ohne Urheber wird weggelassen, Steckbrief bleibt', async () => {
  const fake = (async (input: string) => {
    const url = String(input);
    if (url.includes('/page/summary/')) return json({ type: 'standard', title: 'X', extract: 'Text', wikibase_item: 'Q1' });
    if (url.includes('EntityData')) return json({ entities: { Q1: { claims: { P18: [{ mainsnak: { datavalue: { value: 'X.jpg' } } }] } } } });
    return json({
      query: { pages: [{ imageinfo: [{ thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/x/X.jpg/640px-X.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:X.jpg', extmetadata: { LicenseShortName: { value: 'CC BY 4.0' } } }] }] },
    });
  }) as unknown as typeof fetch;
  const w = await createVehicleLookup({ userAgent: 't', cache: null, fetch: fake }).wiki('X');
  assert.equal(w?.extract, 'Text');
  assert.equal(w?.image, undefined);
});

test('Lookup: Bild-Durchreiche prüft Adresse und Typ', async () => {
  const ok = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/640px-X.jpg';
  const lookup = createVehicleLookup({
    userAgent: 't',
    cache: memCache(),
    fetch: (async (u: string) => (String(u) === ok ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } }) : new Response('<html>', { headers: { 'content-type': 'text/html' } }))) as unknown as typeof fetch,
  });
  const r = await lookup.image(ok);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.equal((await lookup.image('https://example.org/x.jpg')).status, 400);
  assert.equal((await lookup.image('https://upload.wikimedia.org/wikipedia/commons/thumb/b/bb/Y.jpg/640px-Y.jpg')).status, 502);
});

test('Fahrzeugnummer: UIC mit Prüfziffer, Baureihe + Laufnummer, Triebzug', async () => {
  const { parseVehicleNumber, uicCheckDigit } = await import('../src/core/vehicle.ts');
  const base = '94800423412';
  const uic = `${base}${uicCheckDigit(base)}`;
  const n = parseVehicleNumber(`94 80 0423 412-${uic[11]} D-DB`);
  assert.equal(n?.seriesId, '423');
  assert.equal(n?.display, `423 412-${uic[11]}`);
  assert.equal(n?.uic, uic);
  // Tippfehler in der Prüfziffer
  assert.equal(parseVehicleNumber(`94 80 0423 412-${(Number(uic[11]) + 1) % 10}`), null);
  assert.deepEqual(parseVehicleNumber('423 412'), { display: '423 412', seriesId: '423' });
  assert.equal(parseVehicleNumber('0423-412')?.display, '423 412');
  assert.equal(parseVehicleNumber('1440 213')?.seriesId, '1440');
  assert.equal(parseVehicleNumber('999 123')?.seriesId, '999', 'unbekannte Baureihe erlaubt');
  assert.deepEqual(parseVehicleNumber('Tz 9004'), { display: 'Tz 9004', tz: '9004' });
  assert.equal(parseVehicleNumber('9004', 'highspeed')?.tz, '9004');
  assert.equal(parseVehicleNumber('9004', 'regional'), null, 'bloße Zahl nur bei Fernzügen als Tz');
  for (const bad of ['', 'abc', '12', 42, null, 'x'.repeat(80)]) assert.equal(parseVehicleNumber(bad), null);
});

test('Gattung auch ohne Leerzeichen (Transitous: „RE2“, „RB68“), aber nicht „REX“ oder „ICEx“', () => {
  assert.equal(guessVehicle({ line: 'RE2', mode: 'regional' })?.product?.name, 'Regional-Express');
  assert.equal(guessVehicle({ line: 'RB68', mode: 'regional' })?.product?.name, 'Regionalbahn');
  assert.equal(guessVehicle({ line: 'RB 68', mode: 'regional' })?.product?.name, 'Regionalbahn');
  assert.equal(guessVehicle({ line: 'ICE 7', mode: 'highspeed' })?.product?.name, 'Intercity-Express');
  assert.equal(guessVehicle({ line: 'IC2052', mode: 'longdistance' })?.product?.name, 'Intercity/Eurocity');
  assert.equal(guessVehicle({ line: 'REX 1', mode: 'regional' }), undefined);
  assert.equal(guessVehicle({ line: 'RBX', mode: 'regional' }), undefined);
});

test('RMV-Tabelle: echte Transitous-Namen → typisches Fahrzeug mit Nachweis', async () => {
  const { TYPICAL_RMV, typicalTablesFrom } = await import('../src/core/typical.ts');
  const t = typicalTable(TYPICAL_RMV);
  const name = (line: string, operator: string, mode: Leg['mode'] = 'regional') => t({ line, operator, mode })?.name;
  assert.equal(name('S6', 'DB Regio AG S-Bahn Rhein-Main', 'suburban'), 'S-Bahn-Triebzug 423');
  assert.equal(name('S1', 'DB Regio AG S-Bahn Rhein-Main', 'suburban'), 'S-Bahn-Triebzug 430');
  assert.equal(name('RB68', 'DB Regio AG Mitte Region Hessen'), 'Twindexx Vario (Baureihe 446)');
  assert.equal(name('RB 68', 'DB Regio AG Mitte Region Hessen'), 'Twindexx Vario (Baureihe 446)');
  assert.equal(name('RB66', 'VIAS Rail GmbH'), 'Bombardier Itino');
  assert.equal(name('RB75', 'Hessische Landesbahn GmbH'), 'Coradia Continental');
  // mehrdeutiger Artikel (Traxx = 146/147/245) → Artikelname, nicht „TRAXX DE ME“
  assert.match(name('RE50', 'DB Regio AG Mitte Region Hessen') ?? '', /Bombardier Traxx/);
  assert.doesNotMatch(name('RE50', 'DB Regio AG Mitte Region Hessen') ?? '', /DE ME/);
  // falscher Betreiber → kein Treffer
  assert.equal(name('RB68', 'Irgendwer'), undefined);
  // Nachweis am Fahrzeug
  const guess = guessVehicle({ line: 'RB68', operator: 'DB Regio AG Mitte Region Hessen', mode: 'regional' }, undefined, t);
  assert.ok(vehicleSources({ guess }).some((s) => s.id === 'wikipedia-rmv-linien'));
  // Schalter der App
  assert.equal(typicalTablesFrom('rmv').length, TYPICAL_RMV.length);
  assert.equal(typicalTablesFrom(' RMV , gibtsnicht').length, TYPICAL_RMV.length);
  assert.deepEqual(typicalTablesFrom(undefined), []);
});

test('Ausgewählte Fotos statt Wikidata-Standardbild (z. B. Regio-Twindexx statt IC)', async () => {
  const { CURATED_IMAGES } = await import('../src/core/vehicle.ts');
  const asked: string[] = [];
  const fake = (async (input: string) => {
    const url = String(input);
    if (url.includes('/page/summary/')) return json({ type: 'standard', title: 'Bombardier Twindexx Vario', extract: 'Text', wikibase_item: 'Q687696' });
    if (url.includes('EntityData')) return assert.fail('Wikidata nicht nötig bei ausgewähltem Foto');
    if (url.startsWith('https://commons.wikimedia.org/w/api.php')) {
      asked.push(new URL(url).searchParams.get('titles') ?? '');
      return json(fixture('commons-ice-4.json'));
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  const w = await createVehicleLookup({ userAgent: 't', cache: null, fetch: fake }).wiki('Bombardier Twindexx Vario');
  assert.deepEqual(asked, [`File:${CURATED_IMAGES['Bombardier Twindexx Vario']}`]);
  assert.ok(w?.image);
});

test('Main-Neckar-Ried (RE 60/RB 68/RE 70): Baureihe 446 mit eigenem Foto, RE 54 bleibt Twindexx allgemein', async () => {
  const { TYPICAL_RMV } = await import('../src/core/typical.ts');
  const t = typicalTable(TYPICAL_RMV);
  const rb68 = t({ line: 'RB68', operator: 'DB Regio AG Mitte Region Hessen', mode: 'regional' });
  assert.equal(rb68?.id, '446');
  assert.equal(rb68?.name, 'Twindexx Vario (Baureihe 446)');
  assert.equal(rb68?.image, '446 025 auf der Riedbahn.jpg');
  assert.equal(rb68?.source, 'wikipedia-rmv-linien');
  assert.equal(t({ line: 'RE60', operator: 'DB Regio AG Mitte Region Hessen', mode: 'regional' })?.id, '446');
  assert.equal(t({ line: 'RE54', operator: 'DB Regio AG Bayern', mode: 'regional' })?.name, 'Twindexx Vario');
  // eingetippte Nummer „446 025“ → Baureihe 446
  const { parseVehicleNumber } = await import('../src/core/vehicle.ts');
  assert.equal(parseVehicleNumber('446 025')?.seriesId, '446');
  // Lookup fragt das eigene Foto an
  const asked: string[] = [];
  const fake = (async (input: string) => {
    const url = String(input);
    if (url.includes('/page/summary/')) return json({ type: 'standard', title: 'Bombardier Twindexx Vario', extract: 'Text', wikibase_item: 'Q687696' });
    if (url.startsWith('https://commons.wikimedia.org/w/api.php')) {
      asked.push(new URL(url).searchParams.get('titles') ?? '');
      return json(fixture('commons-ice-4.json'));
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  const lookup = createVehicleLookup({ userAgent: 't', cache: memCache(), fetch: fake });
  await lookup.wiki('Bombardier Twindexx Vario', 'de', rb68?.image);
  await lookup.wiki('Bombardier Twindexx Vario');
  assert.deepEqual(asked, ['File:446 025 auf der Riedbahn.jpg', 'File:J36 201 Bf Nürnberg Hbf, 445 083.jpg'], 'getrennt gecacht');
});

test('Sachsen-Anhalt (Halle/Merseburg): echte Transitous-Namen → Fahrzeug mit Foto in Betreiberfarben', async () => {
  const { TYPICAL_ST, TYPICAL_RMV, typicalTablesFrom } = await import('../src/core/typical.ts');
  const t = typicalTable([...TYPICAL_RMV, ...TYPICAL_ST]);
  const v = (line: string, operator: string, mode: Leg['mode'] = 'regional') => t({ line, operator, mode });
  const s3 = v('S3', 'DB Regio AG Südost', 'suburban');
  assert.equal(s3?.name, 'Talent 2');
  assert.equal(s3?.image, 'DB BR 1442 Talent 2 on S3 line, Halle(Salle) Hbf.jpg');
  assert.equal(s3?.source, 'wikipedia-st-linien');
  const s11 = v('S11', 'DB Regio AG Südost', 'suburban');
  assert.match(s11?.name ?? '', /Coradia A TER/);
  assert.match(s11?.image ?? '', /641-011/);
  const re16 = v('RE16', 'Abellio Rail Mitteldeutschland GmbH');
  assert.equal(re16?.name, 'Talent 2');
  assert.equal(re16?.image, 'Abellio 9442 104.jpg');
  assert.match(v('RB25', 'Abellio Rail Mitteldeutschland GmbH')?.name ?? '', /Talent 2 oder .*Talent 3/);
  // S5 je nach Betreiber
  assert.equal(v('S5', 'DB Regio AG Südost', 'suburban')?.name, 'Talent 2');
  const s5l = v('S5X', 'Die Länderbahn GmbH', 'suburban');
  assert.match(s5l?.name ?? '', /Mireo/);
  assert.equal(s5l?.source, 'wikipedia-sbahn-mitteldeutschland');
  assert.match(s5l?.image ?? '', /1463 507/);
  // gleiche Liniennummer in beiden Tabellen bleibt getrennt (Betreiber)
  assert.match(v('RE4', 'DB Regio AG Südost')?.name ?? '', /LINT/);
  assert.equal(v('RB68', 'DB Regio AG Mitte Region Hessen')?.id, '446');
  assert.ok(vehicleSources({ guess: { accuracy: 'typical', series: s3 } }).some((s) => s.id === 'wikipedia-st-linien'));
  assert.equal(typicalTablesFrom('rmv,sachsen-anhalt').length, TYPICAL_RMV.length + TYPICAL_ST.length);
});

test('Thüringen (Erfurt): echte Transitous-Namen → Fahrzeug mit Foto in Betreiberfarben', async () => {
  const { TYPICAL_TH, TYPICAL_ST, TYPICAL_RMV, typicalTablesFrom } = await import('../src/core/typical.ts');
  const t = typicalTable([...TYPICAL_RMV, ...TYPICAL_ST, ...TYPICAL_TH]);
  const v = (line: string, operator: string) => t({ line, operator, mode: 'regional' });
  assert.equal(v('RE1', 'DB Regio AG Südost')?.name, 'RegioSwinger');
  assert.equal(v('RE56', 'DB Regio AG Südost')?.wiki, 'Siemens Desiro Classic');
  const eb = v('RB21', 'Erfurter Bahn');
  assert.equal(eb?.image, 'Erfurt Hbf EB VT 009 1.jpg');
  assert.equal(eb?.source, 'wikipedia-th-linien');
  assert.match(v('RB46', 'Süd-Thüringen-Bahn')?.image ?? '', /Süd-Thüringen-Bahn/);
  assert.match(v('RE50', 'Süd-Thüringen-Bahn Express')?.image ?? '', /Süd-Thüringen-Bahn/);
  assert.equal(v('RB59', 'Abellio Rail Mitteldeutschland GmbH')?.image, 'Abellio 9442 104.jpg');
  // RE 55 Thüringen (Desiro) und RE 55 Rhein-Main/Bayern (Twindexx) bleiben über den Betreiber getrennt
  assert.equal(v('RE55', 'DB Regio AG Südost')?.wiki, 'Siemens Desiro Classic');
  assert.equal(v('RE55', 'DB Regio AG Bayern')?.wiki, 'Bombardier Twindexx Vario');
  assert.equal(typicalTablesFrom('thueringen').length, TYPICAL_TH.length);
});

test('Straßenbahn Darmstadt/Halle/Erfurt: typisch je Linie, Wagennummer je Betrieb, Fotos', async () => {
  const { TYPICAL_TRAM, tramTypeFor, TRAM_TYPES } = await import('../src/core/tram.ts');
  const { parseVehicleNumber, seriesInfo } = await import('../src/core/vehicle.ts');
  const t = typicalTable(TYPICAL_TRAM);
  const tram = (line: string, operator: string) => t({ line, operator, mode: 'tram' });
  // Darmstadt: Linie 3 nur Niederflur
  assert.equal(tram('3', 'HEAG Mobilo')?.name, 'ST15 (Stadler Tina), ST14 oder ST13');
  assert.equal(tram('5', 'HEAG Mobilo')?.name, 'ST15 (Stadler Tina), ST14, ST13 oder ST12');
  assert.equal(tram('5', 'HEAG Mobilo')?.image, 'Darmstadt tram 2025 03.jpg');
  // Halle: MGT-XL auf 1, 2, 3, 10
  assert.match(tram('10', 'Hallesche Verkehrs-AG')?.name ?? '', /^Stadler Tina/);
  assert.match(tram('7', 'Hallesche Verkehrs-AG')?.name ?? '', /^MGT6D/);
  // Erfurt
  assert.equal(tram('4', 'Erfurter Verkehrsbetriebe AG')?.name, 'Combino (fünfteilig) oder Tramlink');
  assert.equal(tram('3', 'Erfurter Verkehrsbetriebe AG')?.wiki, 'Duewag MGT6D');
  // nur Straßenbahn, nur bekannte Betriebe
  assert.equal(t({ line: '3', operator: 'HEAG mobiBus GmbH + Co. KG', mode: 'bus' }), undefined);
  assert.equal(tram('3', 'Leipziger Verkehrsbetriebe'), undefined);
  // Nummern: Darmstadt lang und kurz, Halle/Erfurt trotz gleicher Nummern getrennt
  assert.equal(tramTypeFor(22101, 'HEAG Mobilo')?.id, 'heag-st15');
  assert.equal(tramTypeFor(101, 'HEAG Mobilo')?.id, 'heag-st15');
  assert.equal(tramTypeFor(786, 'HEAG Mobilo')?.id, 'heag-st14');
  assert.equal(tramTypeFor(9121, 'HEAG Mobilo')?.id, 'heag-st12');
  assert.equal(tramTypeFor(610, 'Hallesche Verkehrs-AG')?.id, 'havag-mgt6d');
  assert.equal(tramTypeFor(681, 'Hallesche Verkehrs-AG')?.id, 'havag-mgtk');
  assert.equal(tramTypeFor(610, 'Erfurter Verkehrsbetriebe AG')?.id, 'evag-mgt6d');
  assert.equal(tramTypeFor(681, 'Erfurter Verkehrsbetriebe AG'), undefined);
  assert.equal(tramTypeFor(716, 'Erfurter Verkehrsbetriebe AG')?.id, 'evag-combino3');
  assert.equal(tramTypeFor(801, 'Erfurter Verkehrsbetriebe AG')?.id, 'evag-tramlink');
  assert.equal(tramTypeFor(801, undefined), undefined);
  // Eingabe
  assert.deepEqual(parseVehicleNumber('Tw 0786', 'tram', 'HEAG Mobilo'), { display: 'Tw 0786', seriesId: 'heag-st14' });
  assert.deepEqual(parseVehicleNumber('999', 'tram', 'HEAG Mobilo'), { display: 'Tw 999', seriesId: undefined });
  assert.equal(parseVehicleNumber('ST 15', 'tram', 'HEAG Mobilo'), null);
  assert.equal(parseVehicleNumber('423 412', 'suburban')?.seriesId, '423', 'Züge unverändert');
  assert.equal(seriesInfo('evag-tramlink')?.wiki, 'Vossloh Tramlink');
  // Nachweis am Fahrzeug
  const g = guessVehicle({ line: '3', operator: 'HEAG Mobilo', mode: 'tram' }, undefined, t);
  assert.ok(vehicleSources({ guess: g }).some((s) => s.id === 'wikipedia-tram-darmstadt'));
  for (const x of Object.values(TRAM_TYPES)) assert.ok(x.image && x.wiki && x.source, x.id);
});
