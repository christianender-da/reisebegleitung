import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dueViewerEvents, markViewerEvents, viewerStatus, type ViewerMarks } from '../src/core/viewer.ts';
import { tripEventMessage } from '../src/server/service.ts';
import type { Journey, Leg, Stopover } from '../src/core/types.ts';

const T0 = Date.parse('2026-12-20T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const so = (name: string, arr?: number, dep?: number): Stopover => ({ stop: { id: name, name }, plannedArrival: arr === undefined ? undefined : at(arr), plannedDeparture: dep === undefined ? undefined : at(dep) });
const leg = (kind: 'ride' | 'walk', from: Stopover, to: Stopover): Leg => ({ kind, mode: kind === 'walk' ? 'walk' : 'regional', from, to, stopovers: [], cancelled: false, realtime: true });
// Fußweg 10:00–10:10, RB 10:10–10:40, Umstieg, ICE 10:50–12:00, Fußweg bis 12:05
const journey = (): Journey => ({
  title: { from: 'Zuhause', to: 'Erfurt' },
  legs: [leg('walk', so('Zuhause', undefined, 0), so('A', 10)), leg('ride', so('A', undefined, 10), so('B', 40)), leg('ride', so('B', undefined, 50), so('Erfurt Hbf', 120)), leg('walk', so('Erfurt Hbf', undefined, 120), so('Erfurt', 125))],
});
const none = { checkins: [], missed: [] };

test('Betrachter: losgefahren erst mit dem ersten Verkehrsmittel (Fußweg zählt nicht), Check-in zählt sofort', () => {
  const j = journey();
  assert.equal(viewerStatus(j, none, T0 + 5 * 60_000).departed, false);
  assert.equal(viewerStatus(j, none, T0 + 10 * 60_000).departed, true);
  assert.equal(viewerStatus(j, { checkins: [{ leg: 1, at: at(8) }], missed: [] }, T0 + 8 * 60_000).departed, true);
  // erster Zug verpasst → nicht losgefahren
  assert.equal(viewerStatus(j, { checkins: [], missed: [{ leg: 1, at: at(12) }] }, T0 + 15 * 60_000).departed, false);
  // Echtzeit: Zug fährt später
  j.legs[1].from.departure = at(14);
  assert.equal(viewerStatus(j, none, T0 + 12 * 60_000).departed, false);
});

test('Betrachter: angekommen mit dem letzten Verkehrsmittel, Verspätung gegen die gebuchte Ankunft', () => {
  const j = journey();
  const planned = journey();
  assert.equal(viewerStatus(j, none, T0 + 119 * 60_000).arrived, false);
  const s = viewerStatus(j, none, T0 + 120 * 60_000, planned);
  assert.equal(s.arrived, true);
  assert.equal(s.to, 'Erfurt');
  assert.equal(s.delayMin, 0);
  j.legs[2].to.arrival = at(138);
  assert.equal(viewerStatus(j, none, T0 + 60 * 60_000, planned).delayMin, 18);
  assert.equal(viewerStatus(j, none, T0 + 130 * 60_000, planned).arrived, false);
});

test('Betrachter: fällige Ereignisse genau einmal, Verspätung in 15-min-Schritten, angekommen ersetzt den Rest', () => {
  const j = journey();
  const planned = journey();
  let marks: ViewerMarks = markViewerEvents(viewerStatus(j, none, T0, planned), {}, T0, true);
  assert.deepEqual(dueViewerEvents(viewerStatus(j, none, T0, planned), marks), []);
  const step = (min: number) => {
    const s = viewerStatus(j, none, T0 + min * 60_000, planned);
    const due = dueViewerEvents(s, marks);
    marks = markViewerEvents(s, marks, T0 + min * 60_000);
    return due;
  };
  assert.deepEqual(step(11), ['departed']);
  assert.deepEqual(step(12), []);
  j.legs[2].to.arrival = at(134);
  assert.deepEqual(step(60), [], '14 min reichen nicht');
  j.legs[2].to.arrival = at(136);
  assert.deepEqual(step(61), ['delayed']);
  assert.deepEqual(step(62), []);
  j.legs[2].to.arrival = at(150);
  assert.deepEqual(step(63), [], '+30 ist noch kein weiterer Schritt (16 + 15)');
  j.legs[2].to.arrival = at(152);
  assert.deepEqual(step(64), ['delayed']);
  assert.deepEqual(step(153), ['arrived']);
  assert.deepEqual(step(154), []);
  // nichts gemeldet und schon angekommen → nur „angekommen“
  assert.deepEqual(dueViewerEvents(viewerStatus(journey(), none, T0 + 200 * 60_000), {}), ['arrived']);
});

test('Betrachter: beim Teilen gilt Vergangenes als gemeldet', () => {
  const j = journey();
  const s = viewerStatus(j, none, T0 + 30 * 60_000);
  const m = markViewerEvents(s, {}, T0 + 30 * 60_000, true);
  assert.ok(m.departed);
  assert.equal(m.arrived, undefined);
  assert.deepEqual(dueViewerEvents(s, m), []);
});

test('Betrachter: Autoreise – losgefahren per Knopf bzw. Plan, angekommen geschätzt, Pausen verspäten', () => {
  const car: Journey = { title: { from: 'Eberstadt', to: 'Leuna' }, legs: [{ ...leg('ride', so('Eberstadt', undefined, 0), so('Leuna', 180)), mode: 'car' }], car: { pauses: [] } };
  assert.equal(viewerStatus(car, none, T0 - 60_000).departed, false);
  const s = viewerStatus(car, none, T0 + 60_000);
  assert.equal(s.departed, true);
  assert.equal(s.car, true);
  assert.equal(s.estimated, true);
  car.car = { pauses: [{ from: at(60), to: at(80) }] };
  const p = viewerStatus(car, none, T0 + 120 * 60_000);
  assert.equal(p.delayMin, 20);
  assert.equal(viewerStatus(car, none, T0 + 199 * 60_000).arrived, false);
  assert.equal(viewerStatus(car, none, T0 + 200 * 60_000).arrived, true);
});

test('Betrachter: Texte', () => {
  const j = journey();
  const s = viewerStatus(j, none, T0 + 11 * 60_000);
  assert.deepEqual(tripEventMessage({ kind: 'departed', sharedBy: 'Christian', status: s }, 'de'), { title: '🚆 Christian ist losgefahren', body: 'Zuhause → Erfurt, an 13:00' });
  assert.deepEqual(tripEventMessage({ kind: 'shared', sharedBy: 'Christian', status: viewerStatus(j, none, T0 - 60_000) }, 'de'), {
    title: 'Christian hat eine Reise mit dir geteilt',
    body: 'Zuhause → Erfurt, ab 11:10',
  });
  j.legs[2].to.arrival = at(127);
  const a = viewerStatus(j, none, T0 + 130 * 60_000);
  assert.deepEqual(tripEventMessage({ kind: 'arrived', sharedBy: null, status: a }, 'en'), { title: '🏁 Someone has arrived', body: 'Erfurt, 13:07 (+7 min)' });
  assert.equal(tripEventMessage({ kind: 'arrived', sharedBy: 'C', status: { ...a, car: true, estimated: true } }, 'de').title, '🏁 C ist voraussichtlich angekommen');
  assert.equal(tripEventMessage({ kind: 'delayed', sharedBy: 'C', status: a }, 'de').body, 'Erfurt jetzt ca. 13:07 (+7 min)');
});
