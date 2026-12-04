import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  creditComplete,
  estimatePosition,
  guessVehicle,
  htmlToCredit,
  parseVehicleSequence,
  seriesFromUic,
  vehicleSources,
} from '../src/core/vehicle.ts';
import { createVehicleLookup, isWikimediaThumb, SequenceBlocked, sequenceUrl, validSequenceQuery } from '../src/server/vehicle.ts';
import type { CacheLike } from '../src/server/store.ts';
import type { Leg } from '../src/core/types.ts';

/*
 * Antworten unten sind nach öffentlicher Doku NACHGEBAUT (Stand 2026-12-04), nicht mitgeschnitten.
 * Beim Spike durch echte Antworten (test/fixtures/) ersetzen.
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

test('Wagenreihung: Adresse, Prüfung der Eingaben', () => {
  const q = { category: 'ICE', number: '597', eva: '8000105', departure: '2026-12-04T10:00:00+01:00' };
  assert.equal(validSequenceQuery(q), true);
  const u = new URL(sequenceUrl(q));
  assert.equal(u.searchParams.get('date'), '2026-12-04');
  assert.equal(u.searchParams.get('time'), '2026-12-04T09:00:00.000Z');
  assert.equal(u.searchParams.get('administrationId'), '80');
  assert.equal(validSequenceQuery({ ...q, eva: '80/../x' }), false);
  assert.equal(validSequenceQuery({ ...q, category: 'ICE&x=1' }), false);
});

test('Bild-Durchreiche nur für Commons-Vorschaubilder', () => {
  assert.equal(isWikimediaThumb('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/640px-X.jpg'), true);
  assert.equal(isWikimediaThumb('https://upload.wikimedia.org.evil.example/wikipedia/commons/x.jpg'), false);
  assert.equal(isWikimediaThumb('http://upload.wikimedia.org/wikipedia/commons/x.jpg'), false);
  assert.equal(isWikimediaThumb('https://example.org/x.jpg'), false);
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

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

test('Lookup: Wagenreihung direkt, gecacht; 403 → SequenceBlocked; eigener Abruf', async () => {
  let calls = 0;
  const cache = memCache();
  const lookup = createVehicleLookup({
    userAgent: 'test',
    cache,
    fetch: (async (url: string, init?: RequestInit) => {
      calls++;
      assert.match(String(url), /vehicle-sequence\?/);
      assert.equal((init?.headers as Record<string, string>).Origin, 'https://www.bahn.de');
      return json(SEQUENCE);
    }) as typeof fetch,
  });
  const q = { category: 'ICE', number: '597', eva: '8000105', departure: '2026-12-04T10:00:00Z' };
  assert.equal((await lookup.coachSequence(q))[0].series?.id, '412');
  assert.equal((await lookup.coachSequence(q))[0].tz, '9004');
  assert.equal(calls, 1);

  const blocked = createVehicleLookup({ userAgent: 't', cache: null, fetch: (async () => new Response('', { status: 403 })) as unknown as typeof fetch });
  await assert.rejects(blocked.coachSequence(q), SequenceBlocked);

  const viaOwn = createVehicleLookup({ userAgent: 't', cache: null, fetchSequence: async () => IC2, fetch: (async () => assert.fail('kein direkter Abruf')) as typeof fetch });
  assert.equal((await viaOwn.coachSequence(q))[0].series?.id, '146');
  assert.deepEqual(await viaOwn.coachSequence({ ...q, eva: 'x' }), []);
});

test('Lookup: Steckbrief mit Bild aus Wikidata P18 und Nachweis aus Commons', async () => {
  const seen: string[] = [];
  const thumb = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/ICE_4.jpg/640px-ICE_4.jpg';
  const fake = (async (input: string) => {
    const url = String(input);
    seen.push(new URL(url).hostname);
    if (url.includes('/page/summary/ICE_4'))
      return json({ type: 'standard', title: 'ICE 4', extract: 'Der ICE 4 ist …', description: 'Hochgeschwindigkeitszug', wikibase_item: 'Q123', content_urls: { desktop: { page: 'https://de.wikipedia.org/wiki/ICE_4' } } });
    if (url.includes('Special:EntityData/Q123.json')) return json({ entities: { Q123: { claims: { P18: [{ mainsnak: { datavalue: { value: 'ICE 4.jpg' } } }] } } } });
    if (url.startsWith('https://commons.wikimedia.org/w/api.php'))
      return json({
        query: {
          pages: [
            {
              imageinfo: [
                {
                  thumburl: thumb,
                  thumbwidth: 640,
                  thumbheight: 427,
                  descriptionurl: 'https://commons.wikimedia.org/wiki/File:ICE_4.jpg',
                  extmetadata: {
                    Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Foo">Foo</a>' },
                    LicenseShortName: { value: 'CC BY-SA 4.0' },
                    LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
                  },
                },
              ],
            },
          ],
        },
      });
    return json({}, 404);
  }) as unknown as typeof fetch;
  const lookup = createVehicleLookup({ userAgent: 't', cache: memCache(), fetch: fake });
  const w = await lookup.wiki('ICE 4');
  assert.equal(w?.title, 'ICE 4');
  assert.equal(w?.image?.src, thumb);
  assert.equal(w?.image?.credit.author, 'Foo');
  assert.equal(w?.image?.credit.license, 'CC BY-SA 4.0');
  assert.deepEqual(
    vehicleSources({ guess: { accuracy: 'exact' }, wiki: w! }).map((s) => s.id),
    ['transitous', 'db-wagenreihung', 'wikipedia', 'wikidata', 'commons'],
  );
  // zweiter Abruf aus dem Cache
  const n = seen.length;
  await lookup.wiki('ICE 4');
  assert.equal(seen.length, n);
  assert.equal(await lookup.wiki('Gibt es nicht'), null);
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
