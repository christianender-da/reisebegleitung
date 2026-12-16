/**
 * HTTP-Schnittstelle der Reisebegleitung – ohne Framework (Request → Response), damit sie sich in jede
 * Worker-/Hono-/sonstige App einhängen lässt. Die Anmeldung macht die einbettende App und übergibt das Ergebnis.
 *
 *   GET    /trips          Reisen mit Live-Stand (+ dticket-Vorgabe, wenn canEdit)
 *   POST   /trips          { planId, index, ticket, dticket }          (canEdit)
 *   DELETE /trips/<id>                                                   (canEdit)
 *   POST   /trips/<id>/boarding  { leg, action: checkin|missed|undo }    (canEdit)
 *   POST   /trips/<id>/alternative  { index }                           (canEdit)
 *   POST   /trips/<id>/original     zurück zur ursprünglichen Verbindung  (canEdit)
 *   POST   /trips/<id>/alternatives  „Alternativen anzeigen“ kurz vor dem Umstiegshalt (canEdit; 409 not-now außerhalb)
 *   DELETE /trips/<id>/alternatives  selbst gesuchte Alternativen ausblenden (canEdit)
 *   GET    /trips/<id>/shares                                           (canEdit)  → { shares }
 *   POST   /trips/<id>/shares  { label }                                (canEdit)  → { share: { id, token, expiresAt, … } }
 *   DELETE /trips/<id>/shares/<shareId>                                 (canEdit)
 *
 * Betrachtermodus (nur wenn die App `shareTargets` bzw. `viewer` übergibt):
 *   GET    /trips/<id>/grants                                           (canEdit)  → { grants, targets }
 *   POST   /trips/<id>/grants  { viewer }   viewer aus targets           (canEdit)  → { grant }
 *   DELETE /trips/<id>/grants/<grantId>                                 (canEdit)
 *   GET    /trips liefert zusätzlich { viewing: [...] } (Reisen, die andere mit `viewer` teilen)
 *   GET    /viewing, /viewing/<grantId>/avatar, /viewing/<grantId>/legs/<k>/vehicle[/image]
 *          – auch eigenständig über handleViewingRequest() (z. B. Seite „Geteilte Reisen“ ohne Widget, dort auch /stations…)
 *
 * Teilen-Links (ohne Anmeldung): handleSharedRequest() bzw. renderSharedLite() unter einem eigenen Pfad einhängen.
 *   GET    /push/key                                                    (canEdit)  → { key } (null = Push nicht eingerichtet)
 *   POST   /push/subscribe   { subscription, lang }                    (canEdit)
 *   POST   /push/unsubscribe { endpoint }                              (canEdit)
 *   POST   /push/test        { lang }                                  (canEdit)  → { sent }
 *   GET    /avatar?v=…     Foto (für alle, die die Reisen sehen; 404 = keins)
 *   PUT    /avatar  { image: data:-URL (JPEG/PNG/WebP, ≤ 200 KB) }    (canEdit)  → { avatar: version }
 *   DELETE /avatar                                                      (canEdit)
 *   GET    /trips/<id>/legs/<k>/vehicle        Nerd-Modus: Fahrzeug, Steckbrief, Quellen (für alle, die die Reisen sehen)
 *   GET    /trips/<id>/legs/<k>/vehicle/image  Foto dazu (Durchreiche, 404 = keins)
 *   PUT    /trips/<id>/legs/<k>/vehicle  { number }   eigene Angabe (canEdit; 400 bad-number)
 *   DELETE /trips/<id>/legs/<k>/vehicle             Angabe entfernen (canEdit)
 *   POST   /trips/<id>/legs/<k>/vehicle/photo  { image: data:-URL }  Foto auswerten (canEdit; 409 photo-off)
 *   GET    /stations?dhid=…&eva=…              Nerd-Modus: Bahnhofs-Steckbrief (für alle, die die Reisen sehen)
 *   GET    /stations/image?dhid=…&eva=…        Foto dazu
 *   GET    /stations/nearby?lat=…&lon=…        Umgebung aus OpenStreetMap (erster Abruf langsam)
 *   GET    /stops?q=                                                     (canEdit)
 *   GET    /plan?from&to&time&arriveBy=1&ticket&dticket=1                (canEdit)
 */
import { errorCode, parseTicket, type Avatar, type JourneyService, type ShareTarget } from './service.ts';

export interface JourneyRequestContext {
  /** Anzeigename für Empfänger von Teilen-Links (optional) */
  ownerName?: string | null;
  /** getrennte Reiseliste, z. B. Widget-ID oder „default“ */
  scope: string;
  /** wer anlegt (für spätere Auswertung) */
  owner: string;
  /** darf suchen, anlegen, löschen */
  canEdit: boolean;
  /**
   * Betrachtermodus: angemeldete Person (Kennung in der App). Gesetzt → GET /trips liefert `viewing`
   * und /viewing/… ist erreichbar. Nur setzen, wo die Person geteilte Reisen sehen soll (z. B. eigene Widgets).
   */
  viewer?: string | null;
  /** Betrachtermodus: mit wem geteilt werden darf (ohne die Person selbst); fehlt = nur Teilen-Links */
  shareTargets?: () => Promise<ShareTarget[]>;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

/** Bild ausliefern; die Adresse enthält die Version (?v=…), darf also lange im Cache bleiben */
function image(a: Avatar | null, maxAge: number): Response {
  if (!a) return json({ error: 'not-found' }, 404);
  return new Response(a.bytes as Uint8Array<ArrayBuffer>, {
    headers: { 'Content-Type': a.type, 'Cache-Control': `private, max-age=${maxAge}`, 'X-Content-Type-Options': 'nosniff', ETag: `"${a.version}"` },
  });
}

/** Bahnhofs-Pfade (Steckbrief, Foto, Umgebung) – gemeinsam für angemeldete Ansicht und Teilen-Links */
async function stationRequest(service: JourneyService, rest: string[], url: URL): Promise<Response | null> {
  const q = { dhid: url.searchParams.get('dhid') ?? undefined, eva: url.searchParams.get('eva') ?? undefined };
  if (rest.length === 0) return json(await service.station(q));
  if (rest.length === 1 && rest[0] === 'image') return withPrivateCache(await service.stationImage(q));
  if (rest.length === 1 && rest[0] === 'nearby') return json(await service.stationNearby(url.searchParams.get('lat'), url.searchParams.get('lon')));
  return null;
}

/** Abschnitts-Index aus dem Pfad (nur Ziffern) */
const legIndex = (s: string | undefined) => (s && /^\d{1,3}$/.test(s) ? Number(s) : -1);

/** Foto-Antwort für Browser: privat cachen (gehört zu einer Reise), Fehler ohne Cache */
function withPrivateCache(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', res.ok ? 'private, max-age=86400' : 'no-store');
  return out;
}

const status = (code: string) =>
  code === 'bad-request' || code === 'plan-expired' || code === 'bad-number'
    ? 400
    : code === 'not-found'
      ? 404
      : code === 'push-off' || code === 'too-many' || code === 'not-now' || code === 'photo-off'
        ? 409
        : code === 'expired'
          ? 410
          : 502;

/**
 * path: Pfad unterhalb des Einhängepunkts, z. B. „/trips“ (bei Einhängen unter /api/journey der Rest nach /api/journey)
 */
export async function handleJourneyRequest(service: JourneyService, request: Request, path: string, ctx: JourneyRequestContext): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const parts = path.replace(/^\/+|\/+$/g, '').split('/');
  const q = (k: string) => url.searchParams.get(k) ?? '';
  try {
    if (parts[0] === 'trips' && parts.length === 1 && method === 'GET') {
      const [trips, viewing] = await Promise.all([service.trips(ctx.scope), ctx.viewer ? service.viewing(ctx.viewer).catch(() => []) : undefined]);
      return json({ trips, viewing, dticket: ctx.canEdit ? await service.dticketDefault(ctx.scope) : undefined, avatar: await service.avatarVersion(ctx.scope) });
    }
    if (parts[0] === 'viewing') {
      if (!ctx.viewer) return json({ error: 'not-found' }, 404);
      return viewingRequest(service, request, parts, ctx.viewer);
    }
    if (parts[0] === 'avatar' && parts.length === 1 && method === 'GET') return image(await service.avatar(ctx.scope), 31_536_000);
    if (parts[0] === 'stations' && method === 'GET') {
      const r = await stationRequest(service, parts.slice(1), url);
      if (r) return r;
    }
    if (parts[0] === 'trips' && parts[2] === 'legs' && parts[4] === 'vehicle' && method === 'GET') {
      if (parts.length === 5) return json(await service.vehicle(ctx.scope, decodeURIComponent(parts[1]), legIndex(parts[3])));
      if (parts.length === 6 && parts[5] === 'image') return withPrivateCache(await service.vehicleImage(ctx.scope, decodeURIComponent(parts[1]), legIndex(parts[3])));
    }
    if (!ctx.canEdit) return json({ error: 'forbidden' }, 403);
    let body: Record<string, unknown> = {};
    if (method === 'POST' || method === 'PUT') {
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        /* leer */
      }
    }
    if (parts[0] === 'trips' && parts.length === 1 && method === 'POST') {
      return json({ id: await service.createTrip(ctx.scope, ctx.owner, body) }, 201);
    }
    if (parts[0] === 'trips' && parts.length === 3 && parts[2] === 'car' && method === 'POST') {
      return json({ trip: await service.carAction(ctx.scope, decodeURIComponent(parts[1]), body.action) });
    }
    if (parts[0] === 'trips' && parts.length === 3 && parts[2] === 'boarding' && method === 'POST') {
      return json({ trip: await service.board(ctx.scope, decodeURIComponent(parts[1]), body.leg, body.action) });
    }
    if (parts[0] === 'trips' && parts.length === 2 && method === 'DELETE') {
      await service.deleteTrip(ctx.scope, decodeURIComponent(parts[1]));
      return json({ ok: true });
    }
    if (parts[0] === 'trips' && parts[2] === 'shares') {
      const tripId = decodeURIComponent(parts[1]);
      if (parts.length === 3 && method === 'GET') return json({ shares: await service.listShares(ctx.scope, tripId) });
      if (parts.length === 3 && method === 'POST') return json({ share: await service.createShare(ctx.scope, tripId, body, ctx.ownerName) }, 201);
      if (parts.length === 4 && method === 'DELETE') {
        await service.revokeShare(ctx.scope, tripId, decodeURIComponent(parts[3]));
        return json({ ok: true });
      }
    }
    if (parts[0] === 'trips' && parts[2] === 'grants') {
      if (!ctx.shareTargets) return json({ error: 'not-found' }, 404);
      const tripId = decodeURIComponent(parts[1]);
      if (parts.length === 3 && method === 'GET') {
        const [grants, targets] = await Promise.all([service.listGrants(ctx.scope, tripId), ctx.shareTargets()]);
        return json({ grants, targets });
      }
      if (parts.length === 3 && method === 'POST') {
        const target = typeof body.viewer === 'string' ? (await ctx.shareTargets()).find((t) => t.id === body.viewer) : undefined;
        if (!target) return json({ error: 'bad-request' }, 400);
        return json({ grant: await service.createGrant(ctx.scope, tripId, target, ctx.ownerName) }, 201);
      }
      if (parts.length === 4 && method === 'DELETE') {
        await service.revokeGrant(ctx.scope, tripId, decodeURIComponent(parts[3]));
        return json({ ok: true });
      }
    }
    if (parts[0] === 'trips' && parts[2] === 'legs' && parts[4] === 'vehicle') {
      const tripId = decodeURIComponent(parts[1]);
      const k = legIndex(parts[3]);
      if (parts.length === 5 && method === 'PUT') return json({ vehicle: await service.setVehicle(ctx.scope, tripId, k, body) });
      if (parts.length === 5 && method === 'DELETE') return json({ vehicle: await service.clearVehicle(ctx.scope, tripId, k) });
      if (parts.length === 6 && parts[5] === 'photo' && method === 'POST') return json(await service.identifyVehicle(ctx.scope, tripId, k, body));
    }
    if (parts[0] === 'trips' && parts.length === 3 && parts[2] === 'alternatives' && method === 'POST') {
      return json({ trip: await service.searchAlternatives(ctx.scope, decodeURIComponent(parts[1])) });
    }
    if (parts[0] === 'trips' && parts.length === 3 && parts[2] === 'alternatives' && method === 'DELETE') {
      return json({ trip: await service.dismissAlternatives(ctx.scope, decodeURIComponent(parts[1])) });
    }
    if (parts[0] === 'trips' && parts.length === 3 && parts[2] === 'original' && method === 'POST') {
      return json({ trip: await service.revertTrip(ctx.scope, decodeURIComponent(parts[1])) });
    }
    if (parts[0] === 'trips' && parts.length === 3 && parts[2] === 'alternative' && method === 'POST') {
      return json({ trip: await service.chooseAlternative(ctx.scope, decodeURIComponent(parts[1]), body.index) });
    }
    if (parts[0] === 'avatar' && parts.length === 1 && method === 'PUT') return json({ avatar: await service.setAvatar(ctx.scope, body) });
    if (parts[0] === 'avatar' && parts.length === 1 && method === 'DELETE') {
      await service.deleteAvatar(ctx.scope);
      return json({ ok: true });
    }
    if (parts[0] === 'push' && parts.length === 2) {
      if (parts[1] === 'key' && method === 'GET') return json({ key: service.pushKey() });
      if (parts[1] === 'subscribe' && method === 'POST') {
        await service.subscribe(ctx.scope, body);
        return json({ ok: true });
      }
      if (parts[1] === 'unsubscribe' && method === 'POST') {
        await service.unsubscribe(body);
        return json({ ok: true });
      }
      if (parts[1] === 'test' && method === 'POST') return json({ sent: await service.testPush(ctx.scope, body.lang) });
    }
    if (parts[0] === 'stops' && parts.length === 1 && method === 'GET') {
      try {
        return json({ hits: await service.searchStops(q('q')) });
      } catch (e) {
        return json({ hits: [], error: errorCode(e) });
      }
    }
    if (parts[0] === 'places' && parts.length === 1 && method === 'GET') {
      try {
        return json({ hits: await service.searchPlaces(q('q')) });
      } catch (e) {
        return json({ hits: [], error: errorCode(e) });
      }
    }
    if (parts[0] === 'plan-car' && parts.length === 1 && method === 'GET') {
      return json(await service.planCar({ from: q('from'), to: q('to'), fromName: q('fromName') || undefined, toName: q('toName') || undefined, time: q('time') || undefined, arriveBy: q('arriveBy') === '1' }));
    }
    if (parts[0] === 'plan' && parts.length === 1 && method === 'GET') {
      const ticket = parseTicket(q('ticket'));
      if (!ticket) return json({ error: 'bad-request' }, 400);
      return json(
        await service.plan({ from: q('from'), to: q('to'), fromName: q('fromName') || undefined, toName: q('toName') || undefined, time: q('time') || undefined, arriveBy: q('arriveBy') === '1', ticket, dticket: q('dticket') === '1' }),
      );
    }
    return json({ error: 'not-found' }, 404);
  } catch (e) {
    const code = errorCode(e);
    if (code === 'unavailable') console.warn('reisebegleitung', path, String(e));
    return json({ error: code }, status(code));
  }
}

/** Betrachtermodus: /viewing[/<grantId>/(avatar|legs/<k>/vehicle[/image])] – nur Lesen */
async function viewingRequest(service: JourneyService, request: Request, parts: string[], viewer: string): Promise<Response> {
  if (request.method.toUpperCase() !== 'GET') return json({ error: 'not-found' }, 404);
  if (parts.length === 1) return json({ viewing: await service.viewing(viewer) });
  const grantId = decodeURIComponent(parts[1] ?? '');
  if (parts.length === 3 && parts[2] === 'avatar') return image(await service.viewingAvatar(viewer, grantId), 31_536_000);
  if (parts[2] === 'legs' && parts[4] === 'vehicle') {
    if (parts.length === 5) {
      const v = await service.viewingVehicle(viewer, grantId, legIndex(parts[3]));
      return v ? json(v) : json({ error: 'not-found' }, 404);
    }
    if (parts.length === 6 && parts[5] === 'image') {
      const res = await service.viewingVehicleImage(viewer, grantId, legIndex(parts[3]));
      return res ? withPrivateCache(res) : json({ error: 'not-found' }, 404);
    }
  }
  return json({ error: 'not-found' }, 404);
}

/**
 * Betrachtermodus ohne Widget (z. B. Seite „Geteilte Reisen“): `path` = Rest unterhalb des Einhängepunkts
 * („/viewing“, „/viewing/<grantId>/avatar“ …), `viewer` = angemeldete Person (Pflicht, sonst 404).
 */
export async function handleViewingRequest(service: JourneyService, request: Request, path: string, viewer: string | null | undefined): Promise<Response> {
  const parts = path.replace(/^\/+|\/+$/g, '').split('/');
  if (!viewer) return json({ error: 'not-found' }, 404);
  try {
    // Bahnhofs-Steckbriefe (Nerd-Modus) für die Seite ohne Widget
    if (parts[0] === 'stations' && request.method.toUpperCase() === 'GET') return (await stationRequest(service, parts.slice(1), new URL(request.url))) ?? json({ error: 'not-found' }, 404);
    if (parts[0] !== 'viewing') return json({ error: 'not-found' }, 404);
    return await viewingRequest(service, request, parts, viewer);
  } catch (e) {
    const code = errorCode(e);
    if (code === 'unavailable') console.warn('reisebegleitung viewing', String(e));
    return json({ error: code }, status(code));
  }
}

/**
 * Öffentliche Daten eines Teilen-Links (ohne Anmeldung): 200 { trip, expiresAt, sharedBy } · 410 { error: 'expired' } · 404.
 * Ungültige Tokens bitte in der einbettenden App per Rate-Limit begrenzen.
 */
export async function handleSharedRequest(service: JourneyService, token: string): Promise<Response> {
  try {
    const r = await service.shared(token);
    if (r.status === 'ok') return json({ trip: r.trip, expiresAt: r.expiresAt, sharedBy: r.sharedBy, avatar: r.avatar ?? null });
    return json({ error: r.status }, r.status === 'expired' ? 410 : 404);
  } catch (e) {
    console.warn('reisebegleitung shared', String(e));
    return json({ error: 'unavailable' }, 502);
  }
}

/** Foto des Teilenden zu einem Teilen-Link (z. B. unter /r/<token>/avatar einhängen); 404 ohne Foto oder nach Ablauf */
export async function handleSharedAvatar(service: JourneyService, token: string): Promise<Response> {
  try {
    return image(await service.sharedAvatar(token), 86_400);
  } catch (e) {
    console.warn('reisebegleitung shared avatar', String(e));
    return json({ error: 'unavailable' }, 502);
  }
}

/** Nerd-Modus auf Teilen-Links (z. B. unter /r/<token>/vehicle/<k> einhängen): 200 VehicleView · 404 */
export async function handleSharedVehicle(service: JourneyService, token: string, leg: string): Promise<Response> {
  try {
    const v = await service.sharedVehicle(token, legIndex(leg));
    return v ? json(v) : json({ error: 'not-found' }, 404);
  } catch (e) {
    const code = errorCode(e);
    if (code === 'unavailable') console.warn('reisebegleitung shared vehicle', String(e));
    return json({ error: code }, status(code));
  }
}

/** Foto dazu (z. B. unter /r/<token>/vehicle/<k>/image); 404 ohne Foto oder nach Ablauf */
export async function handleSharedVehicleImage(service: JourneyService, token: string, leg: string): Promise<Response> {
  try {
    const res = await service.sharedVehicleImage(token, legIndex(leg));
    return res ? withPrivateCache(res) : json({ error: 'not-found' }, 404);
  } catch (e) {
    console.warn('reisebegleitung shared vehicle image', String(e));
    return json({ error: 'unavailable' }, 502);
  }
}

/**
 * Bahnhofsdaten auf Teilen-Links (z. B. unter /r/<token>/station, /station/image, /station/nearby einhängen):
 * nur mit gültigem Link; `rest` = Pfad nach „station“ ([] | ['image'] | ['nearby']).
 */
export async function handleSharedStation(service: JourneyService, token: string, rest: string[], request: Request): Promise<Response> {
  try {
    if (!(await service.shareValid(token))) return json({ error: 'not-found' }, 404);
    return (await stationRequest(service, rest, new URL(request.url))) ?? json({ error: 'not-found' }, 404);
  } catch (e) {
    const code = errorCode(e);
    return json({ error: code }, status(code));
  }
}
