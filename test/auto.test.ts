import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { applyCarAction, carProgress, decodePolyline, endAutoPause, isCarJourney, pauseCandidate, pausePlacesFromAutobahn, pausePlacesFromOverpass, pausePlacesQuery, pointAt, simplifyShape, startAutoPause, tomtomRouteUrl, trafficFromTomtom } from '../src/core/car.ts';
import { motisCarJourney, motisPlaceHit } from '../src/core/motis.ts';
import { createJourneyService, refreshDue } from '../src/server/service.ts';
import type { TripRecord, TripStore } from '../src/server/store.ts';
import type { CarFix, Journey } from '../src/core/types.ts';

const plan = JSON.parse(readFileSync(new URL('./fixtures/plan-car-darmstadt-frankfurt.json', import.meta.url), 'utf8'));
const from = { name: 'Darmstadt Hbf', lat: 49.8726, lon: 8.63 };
const to = { name: 'Frankfurt Hbf', lat: 50.1069, lon: 8.6625 };
const j0 = () => motisCarJourney(plan.direct[0], from, to)!;

test('Autoroute aus Transitous: ein Abschnitt car mit Linie und Länge', () => {
  const j = j0();
  assert.ok(isCarJourney(j));
  const l = j.legs[0];
  assert.equal(l.mode, 'car');
  assert.ok(l.distanceM! > 20_000 && l.distanceM! < 60_000);
  assert.ok(l.shape!.length >= 2 && l.shape!.length <= 400);
  assert.deepEqual(l.shape![0].map((x) => Math.round(x)), [50, 9].map((_, k) => Math.round([49.87, 8.63][k])));
  assert.equal(l.from.stop.name, 'Darmstadt Hbf');
  assert.ok(Date.parse(l.to.plannedArrival!) > Date.parse(l.from.plannedDeparture!));
});

test('Polyline dekodieren und vereinfachen', () => {
  // Beispiel aus der Google-Dokumentation (precision 5)
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5), [
    [38.5, -120.2],
    [40.7, -120.95],
    [43.252, -126.453],
  ]);
  const pts: [number, number][] = Array.from({ length: 1000 }, (_, i) => [50 + i / 1000, 8 + Math.sin(i / 50) / 100]);
  assert.ok(simplifyShape(pts, 100).length <= 100);
  assert.deepEqual(pointAt([[0, 0], [0, 2]], 0.5), [0, 1]);
});

test('Fortschritt: vorher, unterwegs, Pause verschiebt die Ankunft, angekommen', () => {
  const j = j0();
  const dep = Date.parse(j.legs[0].from.plannedDeparture!);
  const arr = Date.parse(j.legs[0].to.plannedArrival!);
  const mitte = dep + (arr - dep) / 2;
  assert.equal(carProgress(j, dep - 60_000).phase, 'before');
  const p = carProgress(j, mitte);
  assert.equal(p.phase, 'riding');
  assert.ok(Math.abs(p.fraction - 0.5) < 0.01);
  assert.ok(p.pos && p.doneM > 0);
  // 10 min Pause ab der Mitte
  const pausiert = applyCarAction(j, 'pause', mitte);
  const pp = carProgress(pausiert, mitte + 10 * 60_000);
  assert.equal(pp.phase, 'paused');
  assert.ok(Math.abs(pp.fraction - 0.5) < 0.01, 'steht während der Pause');
  const weiter = applyCarAction(pausiert, 'resume', mitte + 10 * 60_000);
  assert.equal(Date.parse(carProgress(weiter, mitte + 11 * 60_000).arriveAt), arr + 10 * 60_000);
  assert.equal(Date.parse(weiter.legs[0].to.arrival!), arr + 10 * 60_000, 'Ankunft in den Echtzeitfeldern nachgeführt');
  assert.equal(carProgress(weiter, arr + 11 * 60_000).phase, 'arrived');
});

test('Losgefahren verschiebt Abfahrt und Ankunft; Dach', () => {
  const j = j0();
  const dep = Date.parse(j.legs[0].from.plannedDeparture!);
  const arr = Date.parse(j.legs[0].to.plannedArrival!);
  const spaet = applyCarAction(j, 'start', dep + 20 * 60_000);
  assert.equal(Date.parse(spaet.legs[0].to.arrival!), arr + 20 * 60_000);
  assert.equal(applyCarAction(j, 'roof-open').car!.roof, 'open');
  assert.equal(applyCarAction(applyCarAction(j, 'roof-open'), 'roof-auto').car!.roof, undefined);
});

test('Autoreisen ohne Live-Abgleich', () => {
  const j = j0();
  const t = Date.parse(j.legs[0].from.plannedDeparture!);
  assert.equal(refreshDue({ departAt: new Date(t).toISOString(), arriveAt: new Date(t + 3600_000).toISOString(), refreshedAt: null, journey: j }, t), false);
});

test('Ortssuche: Ort, Adresse, Halt mit Koordinaten', () => {
  const ort = motisPlaceHit({ id: 'x', name: 'Merseburg', type: 'PLACE', lat: 51.356, lon: 11.996, areas: [{ name: 'Deutschland', adminLevel: 2 }, { name: 'Sachsen-Anhalt', adminLevel: 4 }, { name: 'Saalekreis', adminLevel: 6 }, { name: 'Merseburg', adminLevel: 8, default: true }] })!;
  assert.equal(ort.kind, 'place');
  assert.equal(ort.id, '51.356000,11.996000');
  assert.equal(ort.place, 'Saalekreis, Sachsen-Anhalt');
  const adr = motisPlaceHit({ id: 'y', name: 'Rheinstraße 1', type: 'ADDRESS', street: 'Rheinstraße', houseNumber: '1', lat: 49.87, lon: 8.65, areas: [{ name: 'Darmstadt', adminLevel: 8, default: true }] })!;
  assert.equal(adr.kind, 'address');
  assert.equal(adr.name, 'Rheinstraße 1');
  assert.equal(adr.place, 'Darmstadt');
  assert.equal(motisPlaceHit({ id: 'z', name: 'ohne Koordinaten' }), null);
});

// ---------- echte Position (ab 0.23.0) ----------
import { projectOnShape } from '../src/core/car.ts';

const mitFix = (fraction: number, minVorher: number, now: number, speed = 30, off = 0) => {
  const j = j0();
  const p = pointAt(j.legs[0].shape!, fraction)!;
  return { ...j, car: { pauses: [], pos: { lat: p[0] + off, lon: p[1], at: new Date(now - minVorher * 60_000).toISOString(), speed } } };
};

test('Projektion auf die Route', () => {
  const j = j0();
  const p = pointAt(j.legs[0].shape!, 0.4)!;
  const r = projectOnShape(j.legs[0].shape!, p);
  assert.ok(Math.abs(r.fraction - 0.4) < 0.01);
  assert.ok(r.offM < 5);
});

test('echte Position: unterwegs, auch später als geplant losgefahren; Weiterrechnen mit Tempo', () => {
  const j = j0();
  const dep = Date.parse(j.legs[0].from.plannedDeparture!);
  // 10 min nach Plan noch am Start → vorher? nein: Planzeit vorbei, aber Messung steht am Start → bleibt bei Messung (Anteil 0)
  const now = dep + 40 * 60_000;
  const p = carProgress(mitFix(0.3, 0, now, 0), now);
  assert.equal(p.phase, 'riding');
  assert.ok(Math.abs(p.fraction - 0.3) < 0.01, 'Messung gewinnt gegen Zeitschätzung');
  assert.ok(p.liveAt);
  // 2 min alte Messung, 30 m/s → 3,6 km weiter
  const q = carProgress(mitFix(0.3, 2, now, 30), now);
  const totalM = j.legs[0].distanceM!;
  assert.ok(Math.abs((q.fraction - 0.3) * totalM - 3600) < 150);
  // Ankunft = Rest der Strecke im Tempo der Planung
  const drive = Date.parse(j.legs[0].to.plannedArrival!) - dep;
  assert.ok(Math.abs(Date.parse(p.arriveAt) - (now + 0.7 * drive)) < 60_000);
});

test('echte Position: am Ziel → angekommen; zu alt oder abseits → Schätzung', () => {
  const j = j0();
  const dep = Date.parse(j.legs[0].from.plannedDeparture!);
  const now = dep + 20 * 60_000;
  assert.equal(carProgress(mitFix(0.999, 0, now, 0), now).phase, 'arrived');
  const alt = carProgress(mitFix(0.9, 30, now), now);
  assert.equal(alt.liveAt, undefined);
  const abseits = carProgress(mitFix(0.9, 0, now, 0, 0.1), now); // ~11 km neben der Route
  assert.equal(abseits.liveAt, undefined);
  // lange vor der Abfahrt wird keine Position benutzt
  const frueh = carProgress(mitFix(0.5, 0, dep - 2 * 3600_000), dep - 2 * 3600_000);
  assert.equal(frueh.phase, 'before');
});

test('echte Position: Abfahrtszeit vorbei, Auto steht noch am Start → noch nicht los; nach „Losgefahren“ unterwegs', () => {
  const j = j0();
  const dep = Date.parse(j.legs[0].from.plannedDeparture!);
  const now = dep + 15 * 60_000;
  const steht = mitFix(0, 0, now, 0);
  assert.equal(carProgress(steht, now).phase, 'before');
  const gedrueckt = applyCarAction(steht, 'start', now - 60_000);
  assert.equal(carProgress({ ...gedrueckt, car: { ...gedrueckt.car!, pos: steht.car.pos } }, now).phase, 'riding');
});

// ---------- automatische Pause (0.24.0) ----------

const OVERPASS_RASTANLAGE = {
  elements: [
    { type: 'node', lat: 49.9, lon: 8.6, tags: { amenity: 'fuel', brand: 'Aral' } },
    { type: 'way', center: { lat: 49.901, lon: 8.601 }, tags: { highway: 'services', name: 'Gräfenhausen West' } },
    { type: 'way', center: { lat: 49.902, lon: 8.602 }, tags: { highway: 'rest_area' } },
    { type: 'node', tags: { amenity: 'fuel' } },
  ],
};

const AUTOBAHN_A5 = {
  parking_lorry: [
    { subtitle: 'Gräfenhausen West', title: 'A5 | Hattenbacher Dreieck (A7)', coordinate: { lat: '49.9386', long: '8.6150' }, lorryParkingFeatureIcons: [{ description: 'Tankstelle mit Raststätte' }] },
    { subtitle: 'Bornbruch Ost', title: 'A5 | Basel', coordinate: { lat: 49.974381, long: 8.604043 }, lorryParkingFeatureIcons: [{ description: 'Picknickmöglichkeiten' }] },
  ],
};

test('Route merkt sich die Autobahnen (für Rastanlagen)', () => {
  assert.deepEqual(j0().legs[0].roads, ['A672', 'A5', 'A648']);
});

test('Rastanlagen der Autobahn GmbH: nur in der Nähe, Art aus der Ausstattung', () => {
  assert.deepEqual(pausePlacesFromAutobahn(AUTOBAHN_A5, { lat: 49.9385, lon: 8.6143 }), [{ kind: 'services', name: 'Rastanlage Gräfenhausen West', lat: 49.9386, lon: 8.615 }]);
  assert.equal(pausePlacesFromAutobahn(AUTOBAHN_A5, { lat: 49.9745, lon: 8.6045 })[0].name, 'Parkplatz Bornbruch Ost');
  assert.deepEqual(pausePlacesFromAutobahn(AUTOBAHN_A5, { lat: 50.3, lon: 8.675 }), []);
  assert.deepEqual(pausePlacesFromAutobahn({ warning: [] }, { lat: 0, lon: 0 }), []);
});

test('Pausenorte aus OpenStreetMap: Rastanlage vor Rastplatz vor Tankstelle, Namen', () => {
  const q = pausePlacesQuery(49.9, 8.6);
  assert.match(q, /around:500,49\.90000,8\.60000\)\[highway~"\^\(services\|rest_area\)\$"\]/);
  assert.match(q, /around:200,49\.90000,8\.60000\)\[amenity=fuel\]/);
  const ps = pausePlacesFromOverpass(OVERPASS_RASTANLAGE, { lat: 49.9, lon: 8.6 });
  assert.deepEqual(
    ps.map((p) => [p.kind, p.name]),
    [
      ['services', 'Rastanlage Gräfenhausen West'],
      ['rest_area', 'Rastplatz'],
      ['fuel', 'Aral-Tankstelle'],
    ],
  );
  assert.equal(pausePlacesFromOverpass({ elements: [{ tags: { highway: 'services', name: 'Raststätte Hamsterberg' }, lat: 1, lon: 2 }] }, { lat: 1, lon: 2 })[0].name, 'Raststätte Hamsterberg');
  assert.deepEqual(pausePlacesFromOverpass(null, { lat: 0, lon: 0 }), []);
});

/** Autoreise mit Plan-Abfahrt 30 min vor now und Messung bei Anteil f, minVorher alt */
const fahrt = (f: number, minVorher: number, now: number, speed?: number): Journey => {
  const j = mitFix(f, minVorher, now, 0);
  const dep = Date.parse(j.legs[0].from.plannedDeparture!);
  const shift = now - 30 * 60_000 - dep;
  const mv = (iso?: string) => (iso ? new Date(Date.parse(iso) + shift).toISOString() : iso);
  const l = j.legs[0];
  const pos: CarFix = { ...j.car.pos };
  if (speed === undefined) delete pos.speed;
  else pos.speed = speed;
  return {
    ...j,
    legs: [{ ...l, from: { ...l.from, plannedDeparture: mv(l.from.plannedDeparture), departure: mv(l.from.departure) }, to: { ...l.to, plannedArrival: mv(l.to.plannedArrival), arrival: mv(l.to.arrival) } }],
    car: { pauses: [], pos },
  };
};

test('Halt-Kandidat: lange keine Meldung oder langsam; nicht bei Ampel, schneller Fahrt, Zielnähe, nach „Weiter“', () => {
  const now = Date.now();
  assert.equal(pauseCandidate(fahrt(0.4, 9, now), now), true, '9 min ohne Meldung, Tempo unbekannt');
  assert.equal(pauseCandidate(fahrt(0.4, 9, now, 3), now), true, '9 min, zuletzt langsam (Abfahrt/Parkplatz)');
  assert.equal(pauseCandidate(fahrt(0.4, 9, now, 30), now), false, 'zuletzt Autobahntempo – stand dort nicht');
  assert.equal(pauseCandidate(fahrt(0.4, 5, now, 0), now), true, 'steht seit 5 min');
  assert.equal(pauseCandidate(fahrt(0.4, 2, now, 0), now), false, 'Ampel: erst 2 min');
  assert.equal(pauseCandidate(fahrt(0.4, 6, now), now), false, '6 min ohne Tempo: in Fahrt kommt alle ~5 min eine Meldung');
  assert.equal(pauseCandidate(fahrt(0.4, 25, now, 0), now), false, 'Meldung zu alt');
  assert.equal(pauseCandidate(fahrt(0.99, 9, now, 0), now), false, 'kurz vor dem Ziel');
  const j = fahrt(0.4, 9, now, 0);
  const vonHand = { ...j, car: { ...j.car!, pauses: [{ from: new Date(now - 8 * 60_000).toISOString(), to: new Date(now - 60_000).toISOString() }] } };
  assert.equal(pauseCandidate(vonHand, now), false, 'nach „Weiter“ von Hand am selben Halt keine neue Pause');
  const offen = { ...j, car: { ...j.car!, pauses: [{ from: new Date(now - 60_000).toISOString() }] } };
  assert.equal(pauseCandidate(offen, now), false, 'Pause läuft schon');
});

test('automatische Pause: beginnt mit der letzten Meldung, Ankunft verschiebt sich, endet beim Weiterfahren', () => {
  const now = Date.now();
  const j = fahrt(0.4, 9, now, 0);
  const place = pausePlacesFromOverpass(OVERPASS_RASTANLAGE, { lat: 49.9, lon: 8.6 })[0];
  const p = startAutoPause(j, place, now);
  const cp = carProgress(p, now);
  assert.equal(cp.phase, 'paused');
  assert.equal(cp.pausePlace, 'Rastanlage Gräfenhausen West');
  assert.equal(cp.pauseAuto, true);
  assert.equal(cp.pausedSince, j.car!.pos!.at);
  assert.equal(p.legs[0].to.arrival, cp.arriveAt);
  // gleiche Stelle, neue Meldung (iPhone meldet im Stehen etwa alle 15 min) → Pause bleibt
  const still = { ...p, car: { ...p.car!, pos: { ...j.car!.pos!, at: new Date(now).toISOString() } } };
  assert.equal(endAutoPause(still, now), null);
  // 15 min später: 6 km weiter, 30 m/s → Pause zu, Ende ~5 min vor der Meldung zurückgerechnet
  const later = now + 15 * 60_000;
  const pt = pointAt(j.legs[0].shape!, 0.4 + 6000 / j.legs[0].distanceM!)!;
  const weiter = { ...p, car: { ...p.car!, pos: { lat: pt[0], lon: pt[1], at: new Date(later).toISOString(), speed: 30 } } };
  const e = endAutoPause(weiter, later)!;
  const pause = e.car!.pauses[0];
  assert.ok(pause.to);
  assert.ok(Math.abs(Date.parse(pause.to!) - (later - 300_000)) < 30_000);
  assert.equal(carProgress(e, later).phase, 'riding');
  // von Hand begonnene Pause endet nicht automatisch
  const manuell = applyCarAction({ ...j, car: { pauses: [] } }, 'pause', now);
  assert.equal(endAutoPause({ ...manuell, car: { ...manuell.car!, pos: weiter.car.pos } }, later), null);
});

test('Service: Halt an Rastanlage → Pause gespeichert (ohne Position), ein Overpass-Abruf; Stau ohne Ort → keine Pause', async () => {
  const now = Date.now();
  let rec: TripRecord;
  const saved: Journey[] = [];
  const mk = (j: Journey): TripRecord => {
    const { pos: _p, ...car } = j.car!;
    const journey = { ...j, car };
    return { id: 't1', scope: 's', owner: 'o', ticket: 'flex' as never, dticket: false, plannedJourney: journey, journey, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[0].to.plannedArrival!, refreshedAt: null, createdAt: new Date(now).toISOString(), boarding: { checkedIn: [], missed: [] } as never, alternatives: null };
  };
  const store = new Proxy({} as TripStore, {
    get: (_t, k) =>
      k === 'list'
        ? async () => [rec]
        : k === 'get'
          ? async () => rec
          : k === 'updateLive'
            ? async (_id: string, journey: Journey, arriveAt: string) => {
                saved.push(journey);
                rec = { ...rec, journey, arriveAt };
              }
            : async () => undefined,
  });
  let fix: CarFix;
  let elements: unknown[] = OVERPASS_RASTANLAGE.elements;
  let calls = 0;
  let autobahn: unknown = { parking_lorry: [] };
  const urls: string[] = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    urls.push(String(url));
    if (String(url).includes('verkehr.autobahn.de')) return new Response(JSON.stringify(autobahn));
    calls++;
    assert.match(String(url), /overpass/);
    assert.match(decodeURIComponent(String(init?.body)), /highway~/);
    return new Response(JSON.stringify({ elements }));
  }) as typeof fetch;
  const service = createJourneyService({ store, userAgent: 'test/1', client: {} as never, cache: null, fetch: fakeFetch, vehicle: false, carPosition: async () => fix });

  const j = fahrt(0.4, 9, now, 0);
  rec = mk(j);
  fix = j.car!.pos!;
  const [v] = await service.trips('s');
  assert.equal(calls, 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].car!.pos, undefined, 'Position nicht gespeichert');
  assert.equal(saved[0].car!.pauses[0].place, 'Rastanlage Gräfenhausen West');
  assert.equal(carProgress(v.journey, now).phase, 'paused');
  // nochmal abrufen: Pause läuft, kein neuer Abruf, nichts gespeichert
  await service.trips('s');
  assert.equal(calls, 1);
  assert.equal(saved.length, 1);

  // Rastanlage aus der Autobahn-API: kein OpenStreetMap-Abruf
  const a = fahrt(0.45, 9, now, 0);
  const ap = pointAt(a.legs[0].shape!, 0.45)!;
  autobahn = { parking_lorry: [{ subtitle: 'Testhausen', coordinate: { lat: ap[0] + 0.001, long: ap[1] }, lorryParkingFeatureIcons: [{ description: 'Raststätte/Restaurant' }] }] };
  rec = mk(a);
  fix = a.car!.pos!;
  urls.length = 0;
  await service.trips('s');
  assert.deepEqual(urls.map((u) => u.replace(/^https:\/\/verkehr\.autobahn\.de\/o\/autobahn\//, '')), ['A672/services/parking_lorry', 'A5/services/parking_lorry', 'A648/services/parking_lorry']);
  assert.equal(calls, 1);
  assert.equal(saved.at(-1)!.car!.pauses[0].place, 'Rastanlage Testhausen');
  autobahn = { parking_lorry: [] };
  const n = saved.length;

  // Stau ohne Rastanlage
  const s = fahrt(0.5, 9, now, 0);
  rec = mk(s);
  fix = s.car!.pos!;
  elements = [];
  const [w] = await service.trips('s');
  assert.equal(calls, 2);
  assert.equal(saved.length, n);
  assert.equal(carProgress(w.journey, now).phase, 'riding');
});

// ---------- Verkehrslage TomTom (0.24.0) ----------

/** Antwort wie TomTom calculateRoute: Punkte alle ~1,1 km nach Norden, Stau ab Punkt a bis b */
const tomtom = (travelS: number, delayS: number, secs: { a: number; b: number; cat: string; delay: number }[]) => ({
  routes: [
    {
      summary: { lengthInMeters: 22000, travelTimeInSeconds: travelS, trafficDelayInSeconds: delayS },
      legs: [{ points: Array.from({ length: 21 }, (_, k) => ({ latitude: 50 + k * 0.01, longitude: 8.6 })) }],
      sections: [{ startPointIndex: 0, endPointIndex: 20, sectionType: 'TRAVEL_MODE', travelMode: 'car' }, ...secs.map((x) => ({ startPointIndex: x.a, endPointIndex: x.b, sectionType: 'TRAFFIC', simpleCategory: x.cat, delayInSeconds: x.delay, magnitudeOfDelay: 2 }))],
    },
  ],
});

test('TomTom: Abfrage-URL und Auswertung (Ankunft, Verzögerung, Staus nach Abstand, im Stau)', () => {
  const u = new URL(tomtomRouteUrl({ lat: 50, lon: 8.6 }, { lat: 51.36, lon: 12.11 }, 'SCHLUESSEL'));
  assert.equal(u.pathname, '/routing/1/calculateRoute/50.00000,8.60000:51.36000,12.11000/json');
  assert.equal(u.searchParams.get('traffic'), 'true');
  assert.equal(u.searchParams.get('sectionType'), 'traffic');
  assert.equal(u.searchParams.get('key'), 'SCHLUESSEL');
  const at = Date.parse('2026-12-19T10:00:00Z');
  const t = trafficFromTomtom(tomtom(3600, 720, [{ a: 10, b: 14, cat: 'ROAD_WORK', delay: 60 }, { a: 4, b: 6, cat: 'JAM', delay: 600 }]), at)!;
  assert.equal(t.arriveAt, '2026-12-19T11:00:00.000Z');
  assert.equal(t.delayMin, 12);
  assert.equal(t.inJam, false);
  assert.deepEqual(t.jams.map((x) => [x.kind, Math.round(x.fromM / 1000), Math.round(x.lengthM / 1000), x.delayMin]), [
    ['jam', 4, 2, 10],
    ['roadwork', 11, 4, 1],
  ]);
  assert.ok(t.jams[0].line.length >= 2);
  assert.equal(trafficFromTomtom(tomtom(3600, 300, [{ a: 0, b: 3, cat: 'JAM', delay: 300 }]), at)!.inJam, true);
  assert.equal(trafficFromTomtom({ error: 'x' }, at), null);
});

test('Verkehrslage: Ankunft mit Stau, Stau-Szene nur im Stau, keine automatische Pause im Stau, alte Abfrage zählt nicht', () => {
  const now = Date.now();
  const j = fahrt(0.4, 1, now, 20);
  const ohne = carProgress(j, now);
  const traffic = { ...trafficFromTomtom(tomtom(3600, 900, [{ a: 0, b: 2, cat: 'JAM', delay: 900 }]), now - 60_000)! };
  const mit = carProgress({ ...j, car: { ...j.car!, traffic } }, now);
  assert.equal(mit.arriveAt, new Date(now - 60_000 + 3600_000).toISOString());
  assert.notEqual(mit.arriveAt, ohne.arriveAt);
  assert.equal(mit.traffic?.inJam, true);
  assert.equal(mit.traffic?.delayMin, 15);
  const alt = carProgress({ ...j, car: { ...j.car!, traffic: { ...traffic, at: new Date(now - 20 * 60_000).toISOString() } } }, now);
  assert.equal(alt.traffic, undefined);
  assert.equal(alt.arriveAt, ohne.arriveAt);
  // Halt neben Rastanlage, aber im Stau → keine Pause
  const steht = fahrt(0.4, 9, now, 0);
  assert.equal(pauseCandidate(steht, now), true);
  assert.equal(pauseCandidate({ ...steht, car: { ...steht.car!, traffic: { ...traffic, at: new Date(now).toISOString() } } }, now), false);
});

test('Service: TomTom höchstens einmal je 5 min und Reise, Verkehr nicht gespeichert; ohne Schlüssel kein Abruf', async () => {
  const now = Date.now();
  const j = fahrt(0.4, 1, now, 25);
  const { pos: fix, ...car } = j.car!;
  let rec: TripRecord = { id: 't2', scope: 's', owner: 'o', ticket: 'flex' as never, dticket: false, plannedJourney: { ...j, car }, journey: { ...j, car }, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[0].to.plannedArrival!, refreshedAt: null, createdAt: new Date(now).toISOString(), boarding: { checkedIn: [], missed: [] } as never, alternatives: null };
  const saved: Journey[] = [];
  const store = new Proxy({} as TripStore, {
    get: (_t, k) => (k === 'list' ? async () => [rec] : k === 'updateLive' ? async (_i: string, jj: Journey) => void saved.push(jj) : async () => undefined),
  });
  const urls: string[] = [];
  const fakeFetch = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify(tomtom(1800, 600, [{ a: 3, b: 5, cat: 'JAM', delay: 600 }])));
  }) as typeof fetch;
  const mk = (traffic?: { tomtomKey: string }) => createJourneyService({ store, userAgent: 'test/1', client: {} as never, cache: null, fetch: fakeFetch, vehicle: false, carPosition: async () => fix!, traffic });
  const service = mk({ tomtomKey: 'K' });
  const [v] = await service.trips('s');
  await service.trips('s');
  assert.equal(urls.length, 1);
  assert.match(urls[0], /^https:\/\/api\.tomtom\.com\/routing\/1\/calculateRoute\/.*key=K/);
  const cp = carProgress(v.journey, now);
  assert.equal(cp.traffic?.delayMin, 10);
  assert.equal(cp.traffic?.next?.kind, 'jam');
  assert.equal(saved.length, 0, 'nichts gespeichert');
  urls.length = 0;
  await mk().trips('s');
  assert.equal(urls.length, 0);
  rec = { ...rec };
});
