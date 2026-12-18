import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { applyCarAction, carProgress, decodePolyline, isCarJourney, pointAt, simplifyShape } from '../src/core/car.ts';
import { motisCarJourney, motisPlaceHit } from '../src/core/motis.ts';
import { refreshDue } from '../src/server/service.ts';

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
