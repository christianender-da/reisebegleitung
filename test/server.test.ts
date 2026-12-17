import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { motisJourney, motisLeg } from '../src/core/motis.ts';
import type { TransitousClient } from '../src/core/transitous.ts';
import { createJourneyService } from '../src/server/service.ts';
import { handleJourneyRequest } from '../src/server/handler.ts';
import type { GrantRecord, PushRecord, ShareRecord, TripRecord, TripStore } from '../src/server/store.ts';
import { handleSharedAvatar, handleSharedRequest, handleViewingRequest, handleSharedVehicle, handleSharedVehicleImage } from '../src/server/handler.ts';
import { demoJourney } from '../src/core/demo.ts';
import { estimatePosition } from '../src/core/vehicle.ts';
import { i18n } from '../src/ui/i18n.ts';
import { positionText } from '../src/ui/vehicleText.ts';
import { renderSharedLite } from '../src/server/lite.ts';
import { emptyBoarding } from '../src/core/boarding.ts';
import type { Journey } from '../src/core/types.ts';
import { pushMessage, tripEventMessage } from '../src/server/service.ts';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const plan = fixture('plan-darmstadt-berlin.json');
const trip = fixture('trip-nj409.json');

function memoryStore(): TripStore & { rows: TripRecord[]; pushes: Map<string, PushRecord> } {
  const rows: TripRecord[] = [];
  const prefs = new Map<string, string>();
  const pushes = new Map<string, PushRecord>();
  const shares: ShareRecord[] = [];
  const grants: GrantRecord[] = [];
  return {
    rows,
    pushes,
    async list(scope, after) {
      return rows.filter((r) => r.scope === scope && r.arriveAt >= after).sort((a, b) => a.departAt.localeCompare(b.departAt));
    },
    async get(scope, id) {
      return rows.find((r) => r.scope === scope && r.id === id) ?? null;
    },
    async listActive(departBefore, arriveAfter) {
      return rows.filter((r) => r.departAt <= departBefore && r.arriveAt >= arriveAfter);
    },
    async insert(t) {
      rows.push(structuredClone(t));
    },
    async setBoarding(id, boarding) {
      rows.find((r) => r.id === id)!.boarding = boarding;
    },
    async setAlternatives(id, alternatives) {
      rows.find((r) => r.id === id)!.alternatives = alternatives;
    },
    async setViewerEvents(id, marks) {
      rows.find((r) => r.id === id)!.viewerEvents = marks;
    },
    async addShare(x) {
      shares.push({ ...x });
    },
    async getShare(hash) {
      return shares.find((x) => x.tokenHash === hash) ?? null;
    },
    async listShares(scope, tripId) {
      return shares.filter((x) => x.scope === scope && x.tripId === tripId);
    },
    async deleteShare(scope, id) {
      const i = shares.findIndex((x) => x.scope === scope && x.id === id);
      if (i >= 0) shares.splice(i, 1);
    },
    async addGrant(g) {
      if (!grants.some((x) => x.scope === g.scope && x.tripId === g.tripId && x.viewer === g.viewer)) grants.push({ ...g });
    },
    async listGrants(scope, tripId) {
      return grants.filter((x) => x.scope === scope && x.tripId === tripId);
    },
    async getGrant(id) {
      return grants.find((x) => x.id === id) ?? null;
    },
    async grantsForViewer(viewer) {
      return grants.filter((x) => x.viewer === viewer);
    },
    async deleteGrant(scope, id) {
      const i = grants.findIndex((x) => x.scope === scope && x.id === id);
      if (i >= 0) grants.splice(i, 1);
    },
    async addPush(p) {
      pushes.set(p.endpoint, p);
    },
    async removePush(endpoint) {
      pushes.delete(endpoint);
    },
    async listPush(scope) {
      return [...pushes.values()].filter((p) => p.scope === scope);
    },
    async updateLive(id, journey, arriveAt, refreshedAt) {
      Object.assign(rows.find((r) => r.id === id)!, { journey, arriveAt, refreshedAt });
    },
    async delete(scope, id) {
      const i = rows.findIndex((r) => r.scope === scope && r.id === id);
      if (i >= 0) rows.splice(i, 1);
      for (let k = grants.length - 1; k >= 0; k--) if (grants[k].scope === scope && grants[k].tripId === id) grants.splice(k, 1);
    },
    async purge(before) {
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].arriveAt < before) rows.splice(i, 1);
    },
    async getPref(scope, key) {
      return prefs.get(`${scope}/${key}`) ?? null;
    },
    async setPref(scope, key, value) {
      prefs.set(`${scope}/${key}`, value);
    },
  };
}

const calls: string[] = [];
const fakeClient: TransitousClient = {
  async searchStops(q) {
    calls.push(`stops:${q}`);
    return [{ id: 'de-DELFI_de:06411:4734', name: 'Darmstadt Hauptbahnhof', modes: ['regional'] }];
  },
  async plan(p) {
    calls.push(`plan:${p.from}->${p.to}:${(p.modes ?? []).includes('coach')}`);
    return plan.itineraries.map(motisJourney);
  },
  async trip() {
    calls.push('trip');
    return trip.legs.map(motisLeg);
  },
};

const req = (path: string, init?: RequestInit) => new Request(`https://example.org/api${path}`, init);

test('Handler: suchen, anlegen, auflisten, löschen', async () => {
  const store = memoryStore();
  const service = createJourneyService({ store, userAgent: 'test/1', client: fakeClient, cache: null });
  const ctx = { scope: 'default', owner: 'me', canEdit: true };

  const stops = await (await handleJourneyRequest(service, req('/stops?q=Darmstadt'), '/stops', ctx)).json();
  assert.equal(stops.hits[0].name, 'Darmstadt Hauptbahnhof');

  const planRes = await handleJourneyRequest(service, req('/plan?from=a:1&to=b:2&fromName=Darmstadt%20Hbf&toName=Berlin%20Hbf&ticket=spar&dticket=1'), '/plan', ctx);
  assert.equal(planRes.status, 200);
  const planned = await planRes.json();
  assert.equal(planned.journeys.length, 2);
  assert.deepEqual(planned.journeys[0].title, { from: 'Darmstadt Hbf', to: 'Berlin Hbf' });
  assert.ok(calls.includes('plan:a:1->b:2:false'), 'Sparpreis sucht ohne Fernbus');

  const created = await handleJourneyRequest(
    service,
    req('/trips', { method: 'POST', body: JSON.stringify({ planId: planned.planId, index: 1, ticket: 'spar', dticket: true }) }),
    '/trips',
    ctx,
  );
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal(store.rows[0].ticket, 'spar');
  assert.equal(store.rows[0].arriveAt, '2026-11-15T06:22:00Z');

  // Reisen von 2026 liegen für den Test in der Vergangenheit → ausgeblendet/aufgeräumt; Ankunft in die Zukunft legen
  store.rows[0].arriveAt = new Date(Date.now() + 3600_000).toISOString();
  store.rows[0].departAt = new Date(Date.now() - 3600_000).toISOString();
  const list = await (await handleJourneyRequest(service, req('/trips'), '/trips', ctx)).json();
  assert.equal(list.trips.length, 1);
  assert.equal(list.dticket, true);
  assert.equal(list.trips[0].transfers.length, 1);

  // Check-in für den Nachtzug (Abschnitt 2), Fußweg (1) ist kein Fahrt-Abschnitt
  const post = (body: unknown) => req(`/trips/${id}/boarding`, { method: 'POST', body: JSON.stringify(body) });
  const ok = await handleJourneyRequest(service, post({ leg: 2, action: 'checkin' }), `/trips/${id}/boarding`, ctx);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).trip.boarding.checkins[0].leg, 2);
  assert.equal(store.rows[0].boarding.checkins.length, 1);
  assert.equal((await handleJourneyRequest(service, post({ leg: 1, action: 'checkin' }), `/trips/${id}/boarding`, ctx)).status, 400);
  assert.equal((await handleJourneyRequest(service, post({ leg: 2, action: 'fly' }), `/trips/${id}/boarding`, ctx)).status, 400);
  assert.equal((await handleJourneyRequest(service, post({ leg: 2, action: 'checkin' }), '/trips/unbekannt/boarding', ctx)).status, 404);
  const viewer = { ...ctx, canEdit: false };
  assert.equal((await handleJourneyRequest(service, post({ leg: 2, action: 'undo' }), `/trips/${id}/boarding`, viewer)).status, 403);

  const del = await handleJourneyRequest(service, req(`/trips/${id}`, { method: 'DELETE' }), `/trips/${id}`, ctx);
  assert.equal(del.status, 200);
  assert.equal(store.rows.length, 0);
});

test('Handler: ohne Bearbeitungsrecht nur ansehen', async () => {
  const service = createJourneyService({ store: memoryStore(), userAgent: 'test/1', client: fakeClient, cache: null });
  const ctx = { scope: 'default', owner: 'viewer', canEdit: false };
  const list = await (await handleJourneyRequest(service, req('/trips'), '/trips', ctx)).json();
  assert.deepEqual(list, { trips: [], avatar: null });
  assert.equal((await handleJourneyRequest(service, req('/stops?q=x'), '/stops', ctx)).status, 403);
  assert.equal((await handleJourneyRequest(service, req('/trips', { method: 'POST', body: '{}' }), '/trips', ctx)).status, 403);
});

test('Handler: abgelaufene Suche und falsche Eingaben', async () => {
  const service = createJourneyService({ store: memoryStore(), userAgent: 'test/1', client: fakeClient, cache: null });
  const ctx = { scope: 'default', owner: 'me', canEdit: true };
  const expired = await handleJourneyRequest(
    service,
    req('/trips', { method: 'POST', body: JSON.stringify({ planId: 'abcdefghijkl', index: 0, ticket: 'flex' }) }),
    '/trips',
    ctx,
  );
  assert.equal(expired.status, 400);
  assert.equal((await expired.json()).error, 'plan-expired');
  assert.equal((await handleJourneyRequest(service, req('/plan?from=a&to=b&ticket=gold'), '/plan', ctx)).status, 400);
  assert.equal((await handleJourneyRequest(service, req('/plan?from=a%20b&to=b&ticket=flex'), '/plan', ctx)).status, 400);
  assert.equal((await handleJourneyRequest(service, req('/nope'), '/nope', ctx)).status, 404);
});

test('App-Migration entspricht dem Paket-Schema', () => {
  const a = readFileSync(new URL('../migrations/0001_journey.sql', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../app/migrations/0002_journey.sql', import.meta.url), 'utf8');
  assert.equal(b, a);
});

test('Hintergrund: nur fällige Reisen auffrischen', async () => {
  const store = memoryStore();
  calls.length = 0;
  const service = createJourneyService({ store, userAgent: 'test/1', client: { ...fakeClient, trip: async () => (calls.push('trip'), null) }, cache: null });
  const base = motisJourney(plan.itineraries[1]);
  /** Reise so verschieben, dass die erste Abfahrt `offset` ms von jetzt liegt */
  const put = (offset: number, refreshedAgo: number) => {
    const j = shift(base, Date.now() + offset - Date.parse(base.legs[0].from.plannedDeparture!));
    store.rows.length = 0;
    store.rows.push({ id: 't', scope: 'default', owner: 'me', ticket: 'flex', dticket: false, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[2].to.plannedArrival!, refreshedAt: new Date(Date.now() - refreshedAgo).toISOString(), createdAt: '', boarding: emptyBoarding(), alternatives: null });
  };
  // läuft gerade, zuletzt vor 2 min aufgefrischt → fällig
  put(-3600_000, 120_000);
  assert.deepEqual(await service.refreshActive(), { checked: 1, refreshed: 1, events: 0 });
  assert.ok(calls.includes('trip'));
  // gerade aufgefrischt → nicht fällig
  assert.deepEqual(await service.refreshActive(), { checked: 1, refreshed: 0, events: 0 });
  // 2 h vor Abfahrt: nur alle 5 min
  put(2 * 3600_000, 120_000);
  assert.deepEqual(await service.refreshActive(), { checked: 1, refreshed: 0, events: 0 });
  put(2 * 3600_000, 6 * 60_000);
  assert.deepEqual(await service.refreshActive(), { checked: 1, refreshed: 1, events: 0 });
  // Ankunft vor über 30 min → nicht mehr aktiv
  put(-12 * 3600_000, 6 * 60_000);
  assert.deepEqual(await service.refreshActive(), { checked: 0, refreshed: 0, events: 0 });
});

test('App-Migrationen entsprechen dem Paket-Schema (Check-in)', () => {
  const a = readFileSync(new URL('../migrations/0002_boarding.sql', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../app/migrations/0003_boarding.sql', import.meta.url), 'utf8');
  assert.equal(b, a);
});

/** alle Zeitangaben einer Reise verschieben */
function shift(j: Journey, ms: number): Journey {
  return JSON.parse(JSON.stringify(j), (k, v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? new Date(Date.parse(v) + ms).toISOString() : v));
}

test('Anschluss platzt: Alternativen, eine Benachrichtigung, Übernehmen', async () => {
  const store = memoryStore();
  const sent: { title: string; body: string }[] = [];
  const jwk = await crypto.subtle.exportKey('jwk', ((await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair).privateKey);
  const client: TransitousClient = { ...fakeClient, trip: async () => null };
  const service = createJourneyService({
    store,
    userAgent: 'test/1',
    client,
    cache: null,
    push: { privateJwk: JSON.stringify(jwk), subject: 'mailto:a@b.de' },
    sendPush: async (_s, msg) => {
      sent.push(msg as { title: string; body: string });
      return 'ok';
    },
  });
  const ctx = { scope: 'w1', owner: 'me', canEdit: true };
  // S6 fährt in 10 min, kommt aber 28 min zu spät in Frankfurt Süd an → Umstieg zum NJ nicht erreichbar
  const base = motisJourney(plan.itineraries[1]);
  const j = shift(base, Date.now() + 10 * 60_000 - Date.parse(base.legs[0].from.plannedDeparture!));
  j.legs[0].to.arrival = new Date(Date.parse(j.legs[0].to.plannedArrival!) + 28 * 60_000).toISOString();
  const t = new Date().toISOString();
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'me', ticket: 'spar', dticket: false, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[2].to.plannedArrival!, refreshedAt: '2026-01-01T00:00:00Z', createdAt: t, boarding: emptyBoarding(), alternatives: null });
  await store.addPush({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', scope: 'w1', lang: 'de', keys: { p256dh: 'x', auth: 'y' } });

  assert.deepEqual(await service.refreshActive(), { checked: 1, refreshed: 1, events: 0 });
  const alt = store.rows[0].alternatives!;
  assert.equal(alt.reason, 'connection');
  assert.equal(alt.keepLegs, 1);
  assert.equal(alt.origin.name, 'Frankfurt (Main) Südbahnhof');
  assert.equal(alt.bindingLifted, true);
  assert.equal(alt.options.length, 2);
  assert.ok(alt.options.every((o) => o.covered), 'Sparpreis mit aufgehobener Zugbindung');
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, /^Anschluss .+ nicht erreichbar$/);
  assert.match(sent[0].body, /^2 Alternativen ab Frankfurt \(Main\) Südbahnhof – früheste Ankunft \d\d:\d\d$/);

  // gleicher Auslöser → keine zweite Nachricht
  store.rows[0].refreshedAt = '2026-01-01T00:00:00Z';
  await service.refreshActive();
  assert.equal(sent.length, 1);

  // Übernehmen: S6 bleibt, Rest = Alternative 0
  const res = await handleJourneyRequest(service, req('/trips/trip1/alternative', { method: 'POST', body: '{"index":0}' }), '/trips/trip1/alternative', ctx);
  assert.equal(res.status, 200);
  const trip = (await res.json()).trip;
  assert.equal(trip.alternatives, null);
  assert.equal(trip.journey.legs[0].line, 'S6');
  assert.equal(trip.journey.legs.length, 1 + alt.options[0].journey.legs.length);
  assert.equal(store.rows[0].alternatives, null);
  assert.equal(trip.replaced, true);
  assert.equal((await handleJourneyRequest(service, req('/trips/trip1/alternative', { method: 'POST', body: '{"index":0}' }), '/trips/trip1/alternative', ctx)).status, 400);

  // Zurück zur ursprünglichen Verbindung: Check-in in der S6 bleibt, Anschluss passt weiterhin nicht → wieder Alternativen
  store.rows[0].boarding = { checkins: [{ leg: 0, at: new Date().toISOString() }, { leg: 1, at: new Date().toISOString() }], missed: [] };
  const back = await handleJourneyRequest(service, req('/trips/trip1/original', { method: 'POST', body: '{}' }), '/trips/trip1/original', ctx);
  assert.equal(back.status, 200);
  const orig = (await back.json()).trip;
  assert.equal(orig.replaced, undefined);
  assert.deepEqual(
    orig.journey.legs.map((l: { line?: string }) => l.line),
    j.legs.map((l) => l.line),
  );
  assert.deepEqual(store.rows[0].boarding.checkins.map((e) => e.leg), [0]);
  assert.equal(store.rows[0].alternatives?.reason, 'connection');
  // ohne Recht nicht möglich
  assert.equal((await handleJourneyRequest(service, req('/trips/trip1/original', { method: 'POST', body: '{}' }), '/trips/trip1/original', { ...ctx, canEdit: false })).status, 403);
});

test('Push-Endpunkte', async () => {
  const jwk = await crypto.subtle.exportKey('jwk', ((await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair).privateKey);
  const store = memoryStore();
  const on = createJourneyService({ store, userAgent: 'test/1', client: fakeClient, cache: null, push: { privateJwk: JSON.stringify(jwk), subject: 'mailto:a@b.de' } });
  const off = createJourneyService({ store, userAgent: 'test/1', client: fakeClient, cache: null });
  const ctx = { scope: 'w1', owner: 'me', canEdit: true };
  const key = await (await handleJourneyRequest(on, req('/push/key'), '/push/key', ctx)).json();
  assert.equal(key.key.length, 87);
  assert.deepEqual(await (await handleJourneyRequest(off, req('/push/key'), '/push/key', ctx)).json(), { key: null });
  const p256dh = Buffer.from(new Uint8Array(65).fill(4)).toString('base64url');
  const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh, auth: Buffer.alloc(16, 1).toString('base64url') } };
  const post = (path: string, body: unknown) => req(path, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await handleJourneyRequest(on, post('/push/subscribe', { subscription: sub, lang: 'en' }), '/push/subscribe', ctx)).status, 200);
  assert.equal(store.pushes.get(sub.endpoint)?.lang, 'en');
  assert.equal((await handleJourneyRequest(on, post('/push/subscribe', { subscription: { ...sub, endpoint: 'https://evil.example/x' } }), '/push/subscribe', ctx)).status, 400);
  assert.equal((await handleJourneyRequest(off, post('/push/subscribe', { subscription: sub }), '/push/subscribe', ctx)).status, 409);
  assert.equal((await handleJourneyRequest(on, post('/push/subscribe', { subscription: sub }), '/push/subscribe', { ...ctx, canEdit: false })).status, 403);
  assert.equal((await handleJourneyRequest(on, post('/push/unsubscribe', { endpoint: sub.endpoint }), '/push/unsubscribe', ctx)).status, 200);
  assert.equal(store.pushes.size, 0);
});

test('Benachrichtigungstext ohne Alternativen', () => {
  const m = pushMessage({ alternatives: { key: 'k', reason: 'cancelled', keepLegs: 0, origin: { id: 'x', name: 'Mainz Hbf' }, time: '', line: 'RE 2', bindingLifted: true, computedAt: '', options: [] } }, 'de');
  assert.deepEqual(m, { title: 'RE 2 fällt aus', body: 'Keine passende Alternative gefunden – bitte selbst prüfen.' });
});

test('App-Migrationen entsprechen dem Paket-Schema (Alternativen)', () => {
  const a = readFileSync(new URL('../migrations/0003_alternatives.sql', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../app/migrations/0004_alternatives.sql', import.meta.url), 'utf8');
  assert.equal(b, a);
});

test('Teilen-Links: anlegen, ansehen ohne Ticket, Ablauf 2 h nach Ankunft, widerrufen, Lite-Seite', async () => {
  const store = memoryStore();
  const service = createJourneyService({ store, userAgent: 'test/1', client: { ...fakeClient, trip: async () => null }, cache: null });
  const ctx = { scope: 'w1', owner: 'me', canEdit: true, ownerName: 'Christian' };
  const base = motisJourney(plan.itineraries[1]);
  const j = { ...shift(base, Date.now() - 10 * 60_000 - Date.parse(base.legs[0].from.plannedDeparture!)), title: { from: 'Darmstadt Hbf', to: 'Berlin <Hbf>' } };
  const t = new Date().toISOString();
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'me', ticket: 'spar', dticket: true, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[2].to.plannedArrival!, refreshedAt: t, createdAt: t, boarding: { checkins: [{ leg: 0, at: t }], missed: [] }, alternatives: null });

  const post = (body: unknown) => req('/trips/trip1/shares', { method: 'POST', body: JSON.stringify(body) });
  const created = await handleJourneyRequest(service, post({ label: 'Mama' }), '/trips/trip1/shares', ctx);
  assert.equal(created.status, 201);
  const { share } = await created.json();
  assert.match(share.token, /^[\w-]{32}$/);
  assert.equal(share.label, 'Mama');
  assert.equal(Date.parse(share.expiresAt), Date.parse(j.legs[2].to.plannedArrival!) + 2 * 3600_000);
  // nur der Hash ist gespeichert
  assert.ok(!JSON.stringify(store.rows).includes(share.token));

  const list = await (await handleJourneyRequest(service, req('/trips/trip1/shares'), '/trips/trip1/shares', ctx)).json();
  assert.deepEqual(list.shares.map((x: { label: string }) => x.label), ['Mama']);
  assert.ok(!('token' in list.shares[0]));

  const pub = await handleSharedRequest(service, share.token);
  assert.equal(pub.status, 200);
  const data = await pub.json();
  assert.equal(data.sharedBy, 'Christian');
  assert.equal(data.trip.ticket, undefined);
  assert.equal(data.trip.dticket, undefined);
  assert.equal(data.trip.boarding.checkins[0].leg, 0);
  assert.equal(data.trip.progress.phase.onBoard, true);

  const html = renderSharedLite(await service.shared(share.token), 'de', { fullUrl: `/r/${share.token}` });
  assert.ok(html.includes(`<a href="/r/${share.token}">Ausführliche Ansicht</a>`), 'Link zurück zur ausführlichen Ansicht');
  assert.match(html, /<title>Darmstadt Hbf → Berlin &lt;Hbf&gt;<\/title>/);
  assert.match(html, /An Bord: S6/);
  assert.match(html, /meta http-equiv="refresh"/);
  assert.ok(!/<script/i.test(html));

  // falsches Token, Betrachter ohne Rechte, unbekannte Reise
  assert.equal((await handleSharedRequest(service, 'x'.repeat(32))).status, 404);
  assert.equal((await handleSharedRequest(service, '../etc')).status, 404);
  assert.equal((await handleJourneyRequest(service, post({}), '/trips/trip1/shares', { ...ctx, canEdit: false })).status, 403);
  assert.equal((await handleJourneyRequest(service, req('/trips/nope/shares', { method: 'POST', body: '{}' }), '/trips/nope/shares', ctx)).status, 404);

  // Ablauf: Ankunft vor mehr als 2 h → 410, Lite zeigt „abgelaufen“
  const arrive = store.rows[0].arriveAt;
  store.rows[0].arriveAt = new Date(Date.now() - 2 * 3600_000 - 60_000).toISOString();
  const gone = await handleSharedRequest(service, share.token);
  assert.equal(gone.status, 410);
  assert.match(renderSharedLite(await service.shared(share.token), 'de'), /Link ist abgelaufen/);
  assert.equal((await handleJourneyRequest(service, post({}), '/trips/trip1/shares', ctx)).status, 410);
  store.rows[0].arriveAt = arrive;

  // widerrufen
  const del = await handleJourneyRequest(service, req(`/trips/trip1/shares/${share.id}`, { method: 'DELETE' }), `/trips/trip1/shares/${share.id}`, ctx);
  assert.equal(del.status, 200);
  assert.equal((await handleSharedRequest(service, share.token)).status, 404);
});

test('Teilen-Links: höchstens 10 pro Reise', async () => {
  const store = memoryStore();
  const service = createJourneyService({ store, userAgent: 'test/1', client: fakeClient, cache: null });
  const j = shift(motisJourney(plan.itineraries[1]), 86400_000 * 400);
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'me', ticket: 'flex', dticket: false, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[2].to.plannedArrival!, refreshedAt: null, createdAt: '', boarding: emptyBoarding(), alternatives: null });
  for (let k = 0; k < 10; k++) await service.createShare('w1', 'trip1', {});
  await assert.rejects(service.createShare('w1', 'trip1', {}), /too-many/);
});

test('App-Migrationen entsprechen dem Paket-Schema (Teilen)', () => {
  const a = readFileSync(new URL('../migrations/0004_shares.sql', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../app/migrations/0005_shares.sql', import.meta.url), 'utf8');
  assert.equal(b, a);
});

test('Betrachtermodus: mit Person teilen, ohne Ticket und ohne andere Empfänger sehen, widerrufen, Ablauf', async () => {
  const store = memoryStore();
  const service = createJourneyService({ store, userAgent: 'test/1', client: { ...fakeClient, trip: async () => null }, cache: null });
  const targets = [
    { id: 'sascha', name: 'Sascha' },
    { id: 'mama', name: 'Mama' },
  ];
  const owner = { scope: 'w1', owner: 'christian', canEdit: true, ownerName: 'Christian', viewer: 'christian', shareTargets: async () => targets };
  const sascha = { scope: 'w2', owner: 'sascha', canEdit: true, viewer: 'sascha', shareTargets: async () => [] };
  const j = shift(motisJourney(plan.itineraries[1]), 86400_000 * 400);
  const t = new Date().toISOString();
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'christian', ticket: 'spar', dticket: true, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[2].to.plannedArrival!, refreshedAt: t, createdAt: t, boarding: emptyBoarding(), alternatives: null });
  const call = (path: string, ctx: Parameters<typeof handleJourneyRequest>[3], init?: RequestInit) => handleJourneyRequest(service, req(path, init), path, ctx);
  const post = (viewer: unknown, ctx = owner) => call('/trips/trip1/grants', ctx, { method: 'POST', body: JSON.stringify({ viewer }) });

  // Auswahl kommt von der App
  const g0 = await (await call('/trips/trip1/grants', owner)).json();
  assert.deepEqual(g0, { grants: [], targets });
  // nur Personen aus der Liste, nur mit Recht, nur wenn die App mitmacht
  assert.equal((await post('fremd')).status, 400);
  assert.equal((await post('sascha', { ...owner, canEdit: false })).status, 403);
  assert.equal((await post('sascha', { ...owner, shareTargets: undefined })).status, 404);

  const a = await post('sascha');
  assert.equal(a.status, 201);
  const { grant } = await a.json();
  assert.equal(grant.label, 'Sascha');
  assert.equal(Date.parse(grant.expiresAt), Date.parse(j.legs[2].to.plannedArrival!) + 2 * 3600_000);
  // doppelt teilen ändert nichts
  assert.equal((await (await post('sascha')).json()).grant.id, grant.id);
  await post('mama');
  const listed = await (await call('/trips/trip1/grants', owner)).json();
  assert.deepEqual(listed.grants.map((g: { label: string }) => g.label), ['Sascha', 'Mama']);

  // Sascha sieht die Reise im eigenen Widget – ohne Ticket und ohne andere Empfänger
  const own = await (await call('/trips', sascha)).json();
  assert.deepEqual(own.trips, []);
  assert.equal(own.viewing.length, 1);
  const v = own.viewing[0];
  assert.equal(v.id, grant.id);
  assert.equal(v.sharedBy, 'Christian');
  assert.equal(v.trip.id, 'trip1');
  assert.equal(v.trip.ticket, undefined);
  assert.equal(v.trip.dticket, undefined);
  const raw = JSON.stringify(own);
  assert.ok(!raw.includes('Mama') && !raw.includes('mama') && !raw.includes('spar'), 'keine anderen Empfänger, kein Ticket');
  // ohne viewer (fremdes Widget) nichts
  assert.equal((await (await call('/trips', { ...sascha, viewer: undefined })).json()).viewing, undefined);
  assert.equal((await call('/viewing', { ...sascha, viewer: undefined })).status, 404);
  // eigenständig (Seite ohne Widget)
  const page = await handleViewingRequest(service, req('/viewing'), '/viewing', 'sascha');
  assert.equal((await page.json()).viewing[0].id, grant.id);
  assert.equal((await handleViewingRequest(service, req('/viewing'), '/viewing', null)).status, 404);
  // Foto/Fahrzeug nur mit eigener Freigabe
  assert.equal((await handleViewingRequest(service, req(`/viewing/${grant.id}/avatar`), `/viewing/${grant.id}/avatar`, 'sascha')).status, 404, 'kein Foto hinterlegt');
  assert.equal((await handleViewingRequest(service, req(`/viewing/${grant.id}/legs/1/vehicle`), `/viewing/${grant.id}/legs/1/vehicle`, 'mama')).status, 404, 'fremde Freigabe');
  // Betrachter darf nicht weiterteilen oder ändern
  // (Reise liegt nicht in Saschas Bereich – selbst wenn Mama in seiner Liste stünde)
  const sascha2 = { ...sascha, shareTargets: async () => [{ id: 'mama', name: 'Mama' }] };
  assert.equal((await call('/trips/trip1/grants', sascha2, { method: 'POST', body: JSON.stringify({ viewer: 'mama' }) })).status, 404);
  assert.equal((await call('/trips/trip1', sascha, { method: 'DELETE' })).status, 200, 'löscht nur im eigenen Bereich (nichts)');
  assert.equal(store.rows.length, 1);

  // widerrufen → weg
  const del = await call(`/trips/trip1/grants/${grant.id}`, owner, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.deepEqual((await (await call('/trips', sascha)).json()).viewing, []);

  // Ablauf 2 h nach Ankunft
  await post('sascha');
  store.rows[0].arriveAt = new Date(Date.now() - 2 * 3600_000 - 60_000).toISOString();
  assert.deepEqual(await service.viewing('sascha'), []);
  assert.equal((await post('sascha')).status, 410);

  // Reise löschen → Freigaben weg
  store.rows[0].arriveAt = j.legs[2].to.plannedArrival!;
  assert.equal((await service.viewing('sascha')).length, 1);
  await call('/trips/trip1', owner, { method: 'DELETE' });
  assert.deepEqual(await service.viewing('sascha'), []);
  assert.deepEqual(await service.viewing('mama'), []);
});

test('App-Migrationen entsprechen dem Paket-Schema (Betrachtermodus)', () => {
  const a = readFileSync(new URL('../migrations/0005_grants.sql', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../app/migrations/0006_grants.sql', import.meta.url), 'utf8');
  assert.equal(b, a);
});

test('Foto: nur echte JPEG/PNG/WebP, für Betrachter sichtbar, über Teilen-Links, löschen', async () => {
  const store = memoryStore();
  const service = createJourneyService({ store, userAgent: 'test/1', client: { ...fakeClient, trip: async () => null }, cache: null });
  const edit = { scope: 'w1', owner: 'me', canEdit: true };
  const view = { scope: 'w1', owner: 'gast', canEdit: false };
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0xff, 0xd9]);
  const dataUrl = `data:image/jpeg;base64,${btoa(String.fromCharCode(...jpeg))}`;
  const put = (image: unknown, ctx = edit) => handleJourneyRequest(service, req('/avatar', { method: 'PUT', body: JSON.stringify({ image }) }), '/avatar', ctx);

  assert.equal((await handleJourneyRequest(service, req('/avatar'), '/avatar', view)).status, 404);
  // falscher Typ, gefälschter Inhalt, kein data:-URL, ohne Recht
  assert.equal((await put('data:image/svg+xml;base64,PHN2Zz4=')).status, 400);
  assert.equal((await put(`data:image/png;base64,${btoa(String.fromCharCode(...jpeg))}`)).status, 400);
  assert.equal((await put('https://example.org/a.jpg')).status, 400);
  assert.equal((await put(`data:image/jpeg;base64,${btoa('x'.repeat(210_000))}`)).status, 400);
  assert.equal((await put(dataUrl, view)).status, 403);

  const ok = await put(dataUrl);
  assert.equal(ok.status, 200);
  const { avatar } = await ok.json();
  assert.match(avatar, /^[\w-]{12}$/);
  const list = await (await handleJourneyRequest(service, req('/trips'), '/trips', view)).json();
  assert.equal(list.avatar, avatar);
  const img = await handleJourneyRequest(service, req(`/avatar?v=${avatar}`), '/avatar', view);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await img.arrayBuffer()), jpeg);

  // Teilen-Link: Version in den Daten, Bild nur solange der Link gilt
  const j = shift(motisJourney(plan.itineraries[1]), 86400_000 * 400);
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'me', ticket: 'flex', dticket: false, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[2].to.plannedArrival!, refreshedAt: null, createdAt: '', boarding: emptyBoarding(), alternatives: null });
  const share = await service.createShare('w1', 'trip1', {});
  assert.equal((await (await handleSharedRequest(service, share.token)).json()).avatar, avatar);
  assert.equal((await handleSharedAvatar(service, share.token)).status, 200);
  assert.equal((await handleSharedAvatar(service, 'x'.repeat(32))).status, 404);
  store.rows[0].arriveAt = new Date(Date.now() - 3 * 3600_000).toISOString();
  assert.equal((await handleSharedAvatar(service, share.token)).status, 404);

  assert.equal((await handleJourneyRequest(service, req('/avatar', { method: 'DELETE' }), '/avatar', edit)).status, 200);
  assert.equal((await handleJourneyRequest(service, req('/avatar'), '/avatar', view)).status, 404);
  assert.equal((await (await handleJourneyRequest(service, req('/trips'), '/trips', view)).json()).avatar, null);
});

test('„Alternativen anzeigen“ kurz vor dem Umstiegshalt: Fenster, Suche, bleibt stehen, ausblenden', async () => {
  const { changeWindow } = await import('../src/core/alternatives.ts');
  const base = motisJourney(plan.itineraries[1]); // S6 nach Frankfurt Süd (mit Echtzeit), danach NJ
  const s6arr = Date.parse(base.legs[0].to.arrival ?? base.legs[0].to.plannedArrival!);
  // S6 kommt in 8 min an → Fenster offen; 11 min vorher noch nicht; letzte Fahrt nie; nach Abfahrt des NJ nicht mehr
  const at = (min: number) => s6arr + min * 60_000;
  assert.equal(changeWindow(base, emptyBoarding(), at(-11)), null);
  const w = changeWindow(base, emptyBoarding(), at(-8))!;
  assert.equal(w.keepLegs, 1);
  assert.equal(w.origin.name, 'Frankfurt (Main) Südbahnhof');
  assert.ok(changeWindow(base, emptyBoarding(), at(3)), 'beim Umsteigen weiter angeboten');
  const njDep = Date.parse(base.legs[2].from.departure ?? base.legs[2].from.plannedDeparture!);
  assert.equal(changeWindow(base, emptyBoarding(), njDep + 60_000), null, 'nach Abfahrt des Anschlusses');
  assert.equal(changeWindow(base, emptyBoarding(), at(60)), null);

  // Service: Reise so verschoben, dass die S6 in 5 min in Frankfurt Süd ankommt
  const store = memoryStore();
  const calls: string[] = [];
  const service = createJourneyService({ store, userAgent: 'test/1', cache: null, client: { ...fakeClient, plan: async (p) => (calls.push(`plan:${p.from}`), plan.itineraries.map(motisJourney)), trip: async () => null } });
  const j = shift(base, Date.now() + 5 * 60_000 - s6arr);
  const t = new Date().toISOString();
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'me', ticket: 'flex', dticket: false, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[2].to.plannedArrival!, refreshedAt: t, createdAt: t, boarding: emptyBoarding(), alternatives: null });
  const ctx = { scope: 'w1', owner: 'me', canEdit: true };
  const res = await handleJourneyRequest(service, req('/trips/trip1/alternatives', { method: 'POST', body: '{}' }), '/trips/trip1/alternatives', ctx);
  assert.equal(res.status, 200);
  const trip = (await res.json()).trip;
  assert.equal(trip.alternatives.reason, 'manual');
  assert.equal(trip.alternatives.keepLegs, 1);
  assert.deepEqual(calls, [`plan:${j.legs[0].to.stop.id}`]);
  // die geplante Weiterfahrt (NJ) wird nicht noch einmal angeboten
  const nj = j.legs[2].tripId;
  assert.ok(trip.alternatives.options.every((o: { journey: Journey }) => o.journey.legs.find((l) => l.kind === 'ride')?.tripId !== nj));
  // Hintergrund-Abgleich überschreibt die selbst gesuchten Alternativen nicht
  store.rows[0].refreshedAt = '2026-01-01T00:00:00Z';
  await service.refreshActive();
  assert.equal(store.rows[0].alternatives?.reason, 'manual');
  // Empfänger von Teilen-Links: kein Recht zur Suche
  assert.equal((await handleJourneyRequest(service, req('/trips/trip1/alternatives', { method: 'POST', body: '{}' }), '/trips/trip1/alternatives', { ...ctx, canEdit: false })).status, 403);
  // ausblenden
  const hidden = await handleJourneyRequest(service, req('/trips/trip1/alternatives', { method: 'DELETE' }), '/trips/trip1/alternatives', ctx);
  assert.equal((await hidden.json()).trip.alternatives, null);
  // außerhalb des Fensters: 409
  store.rows[0] = { ...store.rows[0], journey: shift(j, 3600_000), plannedJourney: shift(j, 3600_000) };
  assert.equal((await handleJourneyRequest(service, req('/trips/trip1/alternatives', { method: 'POST', body: '{}' }), '/trips/trip1/alternatives', ctx)).status, 409);
});

// ---------- Nerd-Modus ----------

const vfix = (name: string) => readFileSync(new URL(`./fixtures/vehicle/${name}`, import.meta.url), 'utf8');

/** Wikipedia/Wikidata/Commons aus den Spike-Fixtures; bahn.de darf nie gefragt werden */
function wikiFetch(seen: string[]) {
  return (async (input: string) => {
    const url = String(input);
    const host = new URL(url).hostname;
    seen.push(host);
    assert.ok(!host.endsWith('bahn.de'), 'keine Abfrage bei bahn.de');
    const ok = (body: string) => new Response(body, { headers: { 'content-type': 'application/json' } });
    if (url.includes('/page/summary/ICE_4')) return ok(vfix('wiki-summary-ice-4.json'));
    if (url.includes('Special:EntityData/Q324870.json')) return ok(vfix('wikidata-Q324870-p18.json'));
    if (url.startsWith('https://commons.wikimedia.org/w/api.php')) return ok(vfix('commons-ice-4.json'));
    if (host === 'thumb.wikimedia.org') {
      assert.ok(!url.includes('utm_'), 'Bildadresse ohne Tracking-Parameter');
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { 'content-type': 'image/jpeg' } });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
}

function nerdSetup(vehicle?: Parameters<typeof createJourneyService>[0]['vehicle']) {
  const store = memoryStore();
  const seen: string[] = [];
  const service = createJourneyService({
    store,
    userAgent: 'test/1 (+test@example.org)',
    client: { ...fakeClient, trip: async () => null },
    cache: null,
    fetch: wikiFetch(seen),
    // S6 im Test „typisch“ als ICE 4, damit die Fixtures passen
    vehicle: vehicle ?? { typical: [{ line: /^S\s?6$/, series: { id: '412', name: 'ICE 4', wiki: 'ICE 4' } }] },
  });
  const base = motisJourney(plan.itineraries[1]);
  const j = shift(base, Date.now() - 10 * 60_000 - Date.parse(base.legs[0].from.plannedDeparture!));
  const t = new Date().toISOString();
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'me', ticket: 'spar', dticket: true, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs.at(-1)!.to.plannedArrival!, refreshedAt: t, createdAt: t, boarding: emptyBoarding(), alternatives: null });
  return { store, service, seen, j };
}

test('Nerd-Modus: Fahrzeug je Abschnitt über die Schnittstelle (typisch + Steckbrief + Foto über eigenen Server)', async () => {
  const { service, seen, j } = nerdSetup();
  const viewer = { scope: 'w1', owner: 'x', canEdit: false };
  assert.equal(j.legs[0].line, 'S6');
  const res = await handleJourneyRequest(service, req('/trips/trip1/legs/0/vehicle'), '/trips/trip1/legs/0/vehicle', viewer);
  assert.equal(res.status, 200, 'auch ohne Bearbeitungsrecht');
  const v = await res.json();
  assert.equal(v.leg, 0);
  assert.equal(v.accuracy, 'typical');
  assert.equal(v.name, 'ICE 4');
  assert.equal(v.wiki.title, 'ICE 4');
  assert.equal(v.wiki.image.credit.author, 'DeffiSK');
  assert.ok(!JSON.stringify(v).includes('wikimedia.org/wikipedia/commons/thumb'), 'keine direkte Bildadresse an Betrachter');
  assert.deepEqual(
    v.sources.map((x: { id: string }) => x.id),
    ['transitous', 'wikipedia', 'wikidata', 'commons'],
  );

  const img = await handleJourneyRequest(service, req('/trips/trip1/legs/0/vehicle/image'), '/trips/trip1/legs/0/vehicle/image', viewer);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal(img.headers.get('cache-control'), 'private, max-age=86400');
  assert.ok(seen.includes('thumb.wikimedia.org'));

  // Fußweg, unbekannter Abschnitt, unbekannte Reise
  const walk = j.legs.findIndex((l) => l.kind === 'walk');
  for (const p of [`/trips/trip1/legs/${walk}/vehicle`, '/trips/trip1/legs/99/vehicle', '/trips/trip1/legs/x/vehicle', '/trips/nope/legs/0/vehicle', '/trips/nope/legs/0/vehicle/image'])
    assert.equal((await handleJourneyRequest(service, req(p), p, viewer)).status, 404, p);

  // anderer Zug ohne Tabelleneintrag: nur Gattung
  const other = j.legs.findIndex((l, k) => k > 0 && l.kind === 'ride');
  const v2 = await service.vehicle('w1', 'trip1', other);
  assert.notEqual(v2.accuracy, 'typical');
});

test('Nerd-Modus: auf Teilen-Links, aus, Testfahrt ohne Abrufe', async () => {
  const { service, store } = nerdSetup();
  const share = await service.createShare('w1', 'trip1', {});
  const r = await handleSharedVehicle(service, share.token, '0');
  assert.equal(r.status, 200);
  assert.equal((await r.json()).name, 'ICE 4');
  assert.equal((await handleSharedVehicleImage(service, share.token, '0')).status, 200);
  assert.equal((await handleSharedVehicle(service, 'x'.repeat(32), '0')).status, 404);
  assert.equal((await handleSharedVehicleImage(service, 'x'.repeat(32), '0')).status, 404);
  // nach Ablauf nicht mehr
  store.rows[0].arriveAt = new Date(Date.now() - 3 * 3600_000).toISOString();
  assert.equal((await handleSharedVehicle(service, share.token, '0')).status, 404);

  // ausgeschaltet
  const off = nerdSetup(false);
  assert.equal(off.service.vehicleGuess, null);
  const p = '/trips/trip1/legs/0/vehicle';
  assert.equal((await handleJourneyRequest(off.service, req(p), p, { scope: 'w1', owner: 'x', canEdit: true })).status, 404);

  // Testfahrt: feste Daten, kein einziger Abruf
  const demo = nerdSetup();
  const dj = demoJourney(Date.now());
  const t = new Date().toISOString();
  demo.store.rows.push({ id: 'demo1', scope: 'w1', owner: 'me', ticket: 'flex', dticket: false, plannedJourney: dj, journey: dj, departAt: t, arriveAt: new Date(Date.now() + 3 * 3600_000).toISOString(), refreshedAt: t, createdAt: t, boarding: emptyBoarding(), alternatives: null });
  const re = dj.legs.findIndex((l) => l.line === 'RE 99');
  const dv = await demo.service.vehicle('w1', 'demo1', re);
  assert.equal(dv.demo, true);
  assert.equal(dv.name, 'Coradia Continental');
  assert.equal(dv.wiki?.title, 'Alstom Coradia Continental');
  assert.equal(dv.wiki?.image, undefined);
  assert.deepEqual(dv.sources, []);
  assert.equal((await demo.service.vehicle('w1', 'demo1', 0)).accuracy, undefined, 'Bus: unbekannt');
  assert.equal((await demo.service.vehicleImage('w1', 'demo1', re)).status, 404);
  assert.deepEqual(demo.seen, []);
});

test('Nerd-Modus in der einfachen Ansicht: Text mit Fahrzeug und geschätzter Position, Schalter', async () => {
  const { service } = nerdSetup();
  const share = await service.createShare('w1', 'trip1', {});
  const result = await service.shared(share.token);
  const on = renderSharedLite(result, 'de', { nerd: { on: true, toggleUrl: '/r/t/lite', guess: service.vehicleGuess } });
  assert.match(on, /Fahrzeug: ICE 4 \(typisch für diese Linie\)/);
  assert.match(on, /Position: (Zwischen|Hält in) .+ \(geschätzt aus Fahrplan und Echtzeit\)/);
  assert.match(on, /<p class="nerd">Position: Noch nicht abgefahren/, 'ohne Fahrzeug nur die Position');
  assert.ok(!on.includes('Fahrzeug unbekannt'));
  assert.match(on, /<a href="\/r\/t\/lite">Nerd-Modus ausschalten<\/a>/);
  assert.ok(!/<img|<script/i.test(on));
  const off = renderSharedLite(result, 'en', { nerd: { on: false, toggleUrl: '/r/t/lite?nerd=1', guess: service.vehicleGuess } });
  assert.match(off, /Turn on nerd mode/);
  assert.ok(!off.includes('Vehicle:'));
  assert.ok(!renderSharedLite(result, 'de').includes('Nerd-Modus'), 'ohne Option kein Schalter');
});

test('Nerd-Modus: Positionstext', () => {
  const i = i18n('de');
  const j = demoJourney(Date.parse('2026-12-04T10:00:00Z'));
  const bus = j.legs[0];
  assert.match(positionText(i, estimatePosition(bus, Date.parse('2026-12-04T09:50:00Z'))), /^Noch nicht abgefahren \(Abfahrt \d\d:\d\d\)$/);
  assert.equal(positionText(i, estimatePosition(bus, Date.parse('2026-12-04T10:01:00Z'))), 'Zwischen Testhaltestelle und Am Testweg, noch 2 Halte');
  assert.equal(positionText(i, estimatePosition(bus, Date.parse('2026-12-04T11:00:00Z'))), 'Angekommen in Musterplatz');
  assert.equal(positionText(i, undefined), '');
});

test('Eigene Angabe: Fahrzeugnummer eintippen, entfernen, Sichtung, Teilen-Link', async () => {
  const sightings: unknown[] = [];
  const { service, store } = nerdSetup({ typical: [{ line: /^S\s?6$/, series: '423' }], onObserved: (o) => void sightings.push(o) });
  const ctx = { scope: 'w1', owner: 'me', canEdit: true };
  const p = '/trips/trip1/legs/0/vehicle';
  const put = (body: unknown, c = ctx) => handleJourneyRequest(service, req(p, { method: 'PUT', body: JSON.stringify(body) }), p, c);

  assert.equal((await put({ number: 'quatsch' })).status, 400);
  assert.equal((await (await put({ number: 'quatsch' })).json()).error, 'bad-number');
  assert.equal((await put({ number: '423 412' }, { ...ctx, canEdit: false })).status, 403);

  const ok = await put({ number: '430 123' });
  assert.equal(ok.status, 200);
  const v = (await ok.json()).vehicle;
  assert.equal(v.accuracy, 'exact');
  assert.equal(v.name, 'S-Bahn-Triebzug 430');
  assert.deepEqual(v.observed && { number: v.observed.number, source: v.observed.source }, { number: '430 123', source: 'manual' });
  assert.ok(!v.sources.some((x: { id: string }) => x.id === 'db-wagenreihung'), 'keine Wagenreihung als Quelle');
  assert.equal(sightings.length, 1);
  assert.deepEqual(
    (({ line, seriesId, number, source }) => ({ line, seriesId, number, source }))(sightings[0] as Record<string, unknown>),
    { line: 'S6', seriesId: '430', number: '430 123', source: 'manual' },
  );

  // Empfänger eines Teilen-Links sehen die Angabe
  const share = await service.createShare('w1', 'trip1', {});
  const shared = await (await handleSharedVehicle(service, share.token, '0')).json();
  assert.equal(shared.observed.number, '430 123');

  // entfernen → wieder „typisch“
  const del = await (await handleJourneyRequest(service, req(p, { method: 'DELETE' }), p, ctx)).json();
  assert.equal(del.vehicle.accuracy, 'typical');
  assert.equal(del.vehicle.observed, undefined);
  assert.equal(del.vehicle.series, '423');

  // ohne Foto-Auswertung kein Foto-Knopf und 409
  assert.equal(del.vehicle.canIdentify, undefined);
  const photo = '/trips/trip1/legs/0/vehicle/photo';
  assert.equal((await handleJourneyRequest(service, req(photo, { method: 'POST', body: JSON.stringify({ image: 'data:image/jpeg;base64,AAAA' }) }), photo, ctx)).status, 409);

  // Testfahrt: keine Angaben
  const dj = demoJourney(Date.now());
  const t = new Date().toISOString();
  store.rows.push({ id: 'demo1', scope: 'w1', owner: 'me', ticket: 'flex', dticket: false, plannedJourney: dj, journey: dj, departAt: t, arriveAt: new Date(Date.now() + 3 * 3600_000).toISOString(), refreshedAt: t, createdAt: t, boarding: emptyBoarding(), alternatives: null });
  await assert.rejects(service.setVehicle('w1', 'demo1', 4, { number: '1440 213' }), /bad-request/);
});

test('Eigene Angabe per Foto: Nummer gelesen → exakt; nur Baureihe sicher → Baureihe; unsicher → nichts gespeichert', async () => {
  const seen: unknown[] = [];
  let answer: { number?: string | null; series?: string | null; confidence: 'high' | 'medium' | 'low'; reason?: string } = { number: '94 80 0430 123-1', series: '430', confidence: 'high' };
  const { service } = nerdSetup({
    typical: [{ line: /^S\s?6$/, series: '423' }],
    identifyPhoto: async (r) => {
      seen.push(r);
      return answer;
    },
  });
  const img = 'data:image/jpeg;base64,/9j/AAAA';
  assert.equal((await service.vehicle('w1', 'trip1', 0)).canIdentify, true);

  // gelesene Nummer mit falscher Prüfziffer wird nicht übernommen, die sichere Baureihe schon
  let r = await service.identifyVehicle('w1', 'trip1', 0, { image: img });
  const req0 = seen[0] as { mediaType: string; data: string; line: string; typical: { id: string }; candidates: { id: string }[] };
  assert.equal(req0.mediaType, 'image/jpeg');
  assert.equal(req0.data, '/9j/AAAA');
  assert.equal(req0.line, 'S6');
  assert.equal(req0.typical.id, '423');
  assert.ok(req0.candidates.some((c) => c.id === '430'));
  assert.equal(r.saved, true);
  assert.equal(r.vehicle.observed?.source, 'photo');
  assert.equal(r.vehicle.observed?.number, undefined);
  assert.equal(r.vehicle.series, '430');

  // richtige Nummer → exakt mit Nummer
  const { uicCheckDigit } = await import('../src/core/vehicle.ts');
  answer = { number: `94 80 0423 412-${uicCheckDigit('94800423412')}`, series: '423', confidence: 'high' };
  r = await service.identifyVehicle('w1', 'trip1', 0, { image: img });
  assert.equal(r.vehicle.observed?.number?.startsWith('423 412-'), true);
  assert.equal(r.vehicle.accuracy, 'exact');

  // unsicher → nichts gespeichert, alte Angabe bleibt
  answer = { number: null, series: '425', confidence: 'low', reason: 'Zug verdeckt' };
  r = await service.identifyVehicle('w1', 'trip1', 0, { image: img });
  assert.equal(r.saved, false);
  assert.equal(r.result?.reason, 'Zug verdeckt');
  assert.equal(r.vehicle.series, '423');

  // falsche Eingaben
  for (const image of ['data:image/gif;base64,AAAA', 'http://x/y.jpg', 'data:image/jpeg;base64,' + 'A'.repeat(1_600_000)])
    await assert.rejects(service.identifyVehicle('w1', 'trip1', 0, { image }), /bad-request/);
});

test('Nerd-Modus: nur Zuggattung → Text ohne Foto (Bild zum Gattungs-Artikel zeigt irgendeinen Zug)', async () => {
  const store = memoryStore();
  const ok = (body: string) => new Response(body, { headers: { 'content-type': 'application/json' } });
  const service = createJourneyService({
    store,
    userAgent: 'test/1 (+test@example.org)',
    client: { ...fakeClient, trip: async () => null },
    cache: null,
    // jeder Steckbrief hat ein Bild (Fixtures ICE 4)
    fetch: (async (input: string) => {
      const url = String(input);
      if (url.includes('/page/summary/')) return ok(vfix('wiki-summary-ice-4.json'));
      if (url.includes('Special:EntityData/')) return ok(vfix('wikidata-Q324870-p18.json'));
      if (url.startsWith('https://commons.wikimedia.org/w/api.php')) return ok(vfix('commons-ice-4.json'));
      return new Response(new Uint8Array([0xff, 0xd8]), { headers: { 'content-type': 'image/jpeg' } });
    }) as unknown as typeof fetch,
    vehicle: { typical: [{ line: /^S\s?1$/, series: '430' }] },
  });
  const base = motisJourney(plan.itineraries[1]);
  const j = shift(base, Date.now() - 10 * 60_000 - Date.parse(base.legs[0].from.plannedDeparture!));
  const t = new Date().toISOString();
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'me', ticket: 'spar', dticket: true, plannedJourney: j, journey: j, departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs.at(-1)!.to.plannedArrival!, refreshedAt: t, createdAt: t, boarding: emptyBoarding(), alternatives: null });
  // S6 ohne Tabelleneintrag → nur „S-Bahn“
  const v = await service.vehicle('w1', 'trip1', 0);
  assert.equal(v.accuracy, 'product');
  assert.ok(v.wiki?.extract, 'Text bleibt');
  assert.equal(v.wiki?.image, undefined, 'kein Foto');
  assert.deepEqual(v.sources.map((s) => s.id), ['transitous', 'wikipedia']);
  assert.equal((await service.vehicleImage('w1', 'trip1', 0)).status, 404);
  // mit Tabelleneintrag („typisch“) bleibt das Foto
  store.rows[0].journey = { ...j, legs: j.legs.map((l, k) => (k === 0 ? { ...l, line: 'S1' } : l)) };
  const typ = await service.vehicle('w1', 'trip1', 0);
  assert.equal(typ.accuracy, 'typical');
  assert.ok(typ.wiki?.image);
  assert.equal((await service.vehicleImage('w1', 'trip1', 0)).status, 200);
});

test('Fahrzeug zu einer Linie ohne Reise (Abfahrtstafel): typisch, Gattung ohne Foto, Eingaben geprüft', async () => {
  const { service } = nerdSetup({ typical: [{ line: /^S\s?6$/, operator: /S-Bahn Rhein-Main/, series: { id: '412', name: 'ICE 4', wiki: 'ICE 4' } }] });
  const v = await service.vehicleForLine({ line: 'S6', operator: 'DB Regio AG S-Bahn Rhein-Main', mode: 'suburban' });
  assert.equal(v.leg, -1);
  assert.equal(v.accuracy, 'typical');
  assert.equal(v.wiki?.title, 'ICE 4');
  assert.ok(v.wiki?.image);
  assert.equal((await service.vehicleImageForLine({ line: 'S6', operator: 'DB Regio AG S-Bahn Rhein-Main', mode: 'suburban' })).status, 200);
  // anderer Betreiber → nur Gattung, ohne Foto
  const p = await service.vehicleForLine({ line: 'S6', operator: 'Irgendwer', mode: 'suburban' });
  assert.equal(p.accuracy, 'product');
  assert.equal(p.wiki?.image, undefined);
  assert.equal((await service.vehicleImageForLine({ line: 'S6', operator: 'Irgendwer', mode: 'suburban' })).status, 404);
  // falsche Eingaben
  for (const bad of [{ line: '', mode: 'regional' }, { line: 'x'.repeat(30), mode: 'regional' }, { line: 'S6', mode: 'rakete' }])
    await assert.rejects(service.vehicleForLine(bad as never), /not-found/);
  assert.equal((await service.vehicleImageForLine({ line: '', mode: 'regional' } as never)).status, 404);
  // Nerd-Modus aus
  await assert.rejects(nerdSetup(false).service.vehicleForLine({ line: 'S6', mode: 'suburban' }), /not-found/);
});

test('Betrachter-Ereignisse: geteilt, losgefahren, verspätet, angekommen – je Empfänger genau einmal, über den Hintergrund-Lauf', async (t) => {
  const store = memoryStore();
  const events: { kind: string; viewer: string; title: string }[] = [];
  const service = createJourneyService({
    store,
    userAgent: 'test/1',
    client: { ...fakeClient, trip: async () => null },
    cache: null,
    onTripEvent: (e) => {
      events.push({ kind: e.kind, viewer: e.viewer, title: tripEventMessage(e, 'de').title });
    },
  });
  // S-Bahn ab 2026-11-14 22:35 → 400 Tage später; Uhr 30 min vor Abfahrt
  const j = shift(motisJourney(plan.itineraries[1]), 86400_000 * 400);
  const dep = Date.parse(j.legs[0].from.plannedDeparture!);
  const arr = Date.parse(j.legs[2].to.plannedArrival!);
  t.mock.timers.enable({ apis: ['Date'], now: dep - 30 * 60_000 });
  // nie fällig fürs Auffrischen (keine Abfragen im Test)
  store.rows.push({ id: 'trip1', scope: 'w1', owner: 'christian', ticket: 'spar', dticket: true, plannedJourney: j, journey: structuredClone(j), departAt: j.legs[0].from.plannedDeparture!, arriveAt: j.legs[2].to.plannedArrival!, refreshedAt: '2999-01-01T00:00:00Z', createdAt: new Date().toISOString(), boarding: emptyBoarding(), alternatives: null });
  const tick = async (now: number) => {
    t.mock.timers.setTime(now);
    events.length = 0;
    await service.refreshActive();
    return events.map((e) => `${e.kind}:${e.viewer}`);
  };

  // nie geteilt → keine Prüfung
  assert.deepEqual(await tick(dep + 60_000), []);
  assert.equal(store.rows[0].viewerEvents, undefined);
  t.mock.timers.setTime(dep - 30 * 60_000);

  await service.createGrant('w1', 'trip1', { id: 'sascha', name: 'Sascha' }, 'Christian');
  assert.deepEqual(events, [{ kind: 'shared', viewer: 'sascha', title: 'Christian hat eine Reise mit dir geteilt' }]);
  assert.deepEqual(await tick(dep - 60_000), []);
  assert.deepEqual(await tick(dep + 60_000), ['departed:sascha']);
  assert.equal(events[0].title, '🚆 Christian ist losgefahren');
  assert.deepEqual(await tick(dep + 2 * 60_000), []);

  // später geteilt: Nachricht „unterwegs“, kein eigenes „losgefahren“ mehr
  events.length = 0;
  await service.createGrant('w1', 'trip1', { id: 'mama', name: 'Mama' }, 'Christian');
  assert.deepEqual(events.map((e) => `${e.kind}:${e.viewer}`), ['shared:mama']);
  assert.deepEqual(await tick(dep + 3 * 60_000), []);

  // ICE 20 min später → „verspätet“ an beide
  const late = structuredClone(store.rows[0].journey);
  late.legs[2].to.arrival = new Date(arr + 20 * 60_000).toISOString();
  store.rows[0].journey = late;
  store.rows[0].arriveAt = late.legs[2].to.arrival;
  assert.deepEqual(await tick(dep + 60 * 60_000), ['delayed:sascha', 'delayed:mama']);
  assert.deepEqual(await tick(dep + 61 * 60_000), []);

  // angekommen (mit Verspätung) → an beide, danach nichts mehr
  assert.deepEqual(await tick(arr + 21 * 60_000), ['arrived:sascha', 'arrived:mama']);
  assert.equal(events[0].title, '🏁 Christian ist angekommen');
  assert.deepEqual(await tick(arr + 22 * 60_000), []);
});

test('App-Migrationen entsprechen dem Paket-Schema (Betrachter-Ereignisse)', () => {
  const a = readFileSync(new URL('../migrations/0006_viewer_events.sql', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../app/migrations/0007_viewer_events.sql', import.meta.url), 'utf8');
  assert.equal(b, a);
});
