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
