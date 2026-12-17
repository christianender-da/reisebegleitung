/** Client für die HTTP-Schnittstelle (server/handler.ts), eingehängt unter `base` */
import type { CarAction, Journey, NearbyView, StationView, StopHit, Ticket, VehicleView } from '../core/index.ts';
import type { GrantInfo, ShareInfo, ShareTarget, TripView, ViewingTrip } from '../server/service.ts';

export class JourneyApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export interface PlanParams {
  from: string;
  to: string;
  fromName?: string;
  toName?: string;
  time: string;
  arriveBy: boolean;
  ticket: Ticket;
  dticket: boolean;
}

export interface JourneyApi {
  /** viewing: Reisen, die andere mit der angemeldeten Person teilen (Betrachtermodus, nur wenn die App es einschaltet) */
  trips(): Promise<{ trips: TripView[]; viewing?: ViewingTrip[]; dticket?: boolean; avatar?: string | null }>;
  /** Adresse des Fotos zu einer Version (aus trips().avatar) */
  avatarUrl(version: string): string;
  setAvatar(image: string): Promise<{ avatar: string }>;
  deleteAvatar(): Promise<void>;
  createTrip(body: { planId: string; index: number; ticket: Ticket; dticket: boolean }): Promise<{ id: string }>;
  deleteTrip(id: string): Promise<void>;
  board(id: string, leg: number, action: 'checkin' | 'missed' | 'undo'): Promise<{ trip: TripView }>;
  chooseAlternative(id: string, index: number): Promise<{ trip: TripView }>;
  /** „Alternativen anzeigen“ kurz vor dem Umstiegshalt / selbst gesuchte ausblenden */
  searchAlternatives(id: string): Promise<{ trip: TripView }>;
  dismissAlternatives(id: string): Promise<{ trip: TripView }>;
  /** zurück zur ursprünglichen Verbindung */
  revertTrip(id: string): Promise<{ trip: TripView }>;
  shares(id: string): Promise<{ shares: ShareInfo[] }>;
  createShare(id: string, label: string): Promise<{ share: ShareInfo & { token: string } }>;
  revokeShare(id: string, shareId: string): Promise<void>;
  /** Betrachtermodus: mit Personen teilen (optional; 404 = App bietet es nicht an) */
  grants?(id: string): Promise<{ grants: GrantInfo[]; targets: ShareTarget[] }>;
  grant?(id: string, viewer: string): Promise<{ grant: GrantInfo }>;
  revokeGrant?(id: string, grantId: string): Promise<void>;
  /** Betrachtermodus: geteilte Reisen ohne Widget (Seite „Geteilte Reisen“) */
  viewing?(): Promise<{ viewing: ViewingTrip[] }>;
  viewingAvatarUrl?(grantId: string, version: string): string;
  viewingVehicle?(grantId: string, leg: number): Promise<VehicleView>;
  viewingVehicleImageUrl?(grantId: string, leg: number): string;
  pushKey(): Promise<{ key: string | null }>;
  subscribe(subscription: unknown, lang: string): Promise<void>;
  unsubscribe(endpoint: string): Promise<void>;
  testPush(lang: string): Promise<{ sent: number }>;
  /** Nerd-Modus: Fahrzeug eines Abschnitts (optional, damit eigene Umsetzungen nicht brechen) */
  vehicle?(id: string, leg: number): Promise<VehicleView>;
  /** Adresse des Fotos dazu */
  vehicleImageUrl?(id: string, leg: number): string;
  /** Nerd-Modus: Bahnhofs-Steckbrief, Foto, Umgebung (optional, damit eigene Umsetzungen nicht brechen) */
  station?(q: { dhid?: string; eva?: string }): Promise<StationView>;
  stationImageUrl?(q: { dhid?: string; eva?: string }): string;
  stationNearby?(lat: number, lon: number): Promise<NearbyView>;
  /** eigene Angabe zur Fahrzeugnummer / entfernen / Foto auswerten */
  setVehicle?(id: string, leg: number, number: string): Promise<{ vehicle: VehicleView }>;
  clearVehicle?(id: string, leg: number): Promise<{ vehicle: VehicleView }>;
  identifyVehicle?(id: string, leg: number, image: string): Promise<{ vehicle: VehicleView; result: { number?: string | null; series?: string | null; confidence: string; reason?: string } | null; saved: boolean }>;
  stops(q: string): Promise<{ hits: StopHit[]; error?: string }>;
  plan(p: PlanParams): Promise<{ planId: string; journeys: Journey[] }>;
  /** Autoreisen (ab 0.19.0, optional): Ortssuche, Route, Knöpfe (Losgefahren, Pause/Weiter, Dach) */
  places?(q: string): Promise<{ hits: StopHit[]; error?: string }>;
  planCar?(p: CarPlanParams): Promise<{ planId: string; journeys: Journey[] }>;
  car?(id: string, action: CarAction): Promise<{ trip: TripView }>;
}

export interface CarPlanParams {
  from: string;
  to: string;
  fromName?: string;
  toName?: string;
  time: string;
  arriveBy: boolean;
}

export interface ApiOptions {
  /** z. B. Login-Seite zeigen */
  onUnauthorized?: () => void;
  /** Version des Servers aus dem Kopf `X-App-Version` (ab 0.21.1), z. B. `bleibAktuell(VERSION)` */
  onVersion?: (v: string) => void;
}

export function createJourneyApi(base: string, opts: ApiOptions = {}): JourneyApi {
  const root = base.replace(/\/$/, '');
  async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    const res = await fetch(root + path, {
      method: init?.method ?? (init?.body !== undefined ? 'POST' : 'GET'),
      headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      credentials: 'same-origin',
    });
    const v = res.headers.get('X-App-Version');
    if (v) opts.onVersion?.(v);
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      /* kein JSON */
    }
    if (!res.ok) {
      if (res.status === 401) opts.onUnauthorized?.();
      throw new JourneyApiError(res.status, (data as { error?: string } | null)?.error ?? String(res.status));
    }
    return data as T;
  }
  return {
    trips: () => call('/trips'),
    avatarUrl: (version) => `${root}/avatar?v=${encodeURIComponent(version)}`,
    setAvatar: (image) => call('/avatar', { method: 'PUT', body: { image } }),
    deleteAvatar: async () => {
      await call('/avatar', { method: 'DELETE' });
    },
    createTrip: (body) => call('/trips', { body }),
    deleteTrip: async (id) => {
      await call(`/trips/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    board: (id, leg, action) => call(`/trips/${encodeURIComponent(id)}/boarding`, { body: { leg, action } }),
    chooseAlternative: (id, index) => call(`/trips/${encodeURIComponent(id)}/alternative`, { body: { index } }),
    searchAlternatives: (id) => call(`/trips/${encodeURIComponent(id)}/alternatives`, { body: {} }),
    dismissAlternatives: (id) => call(`/trips/${encodeURIComponent(id)}/alternatives`, { method: 'DELETE' }),
    revertTrip: (id) => call(`/trips/${encodeURIComponent(id)}/original`, { body: {} }),
    shares: (id) => call(`/trips/${encodeURIComponent(id)}/shares`),
    createShare: (id, label) => call(`/trips/${encodeURIComponent(id)}/shares`, { body: { label } }),
    revokeShare: async (id, shareId) => {
      await call(`/trips/${encodeURIComponent(id)}/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' });
    },
    grants: (id) => call(`/trips/${encodeURIComponent(id)}/grants`),
    grant: (id, viewer) => call(`/trips/${encodeURIComponent(id)}/grants`, { body: { viewer } }),
    revokeGrant: async (id, grantId) => {
      await call(`/trips/${encodeURIComponent(id)}/grants/${encodeURIComponent(grantId)}`, { method: 'DELETE' });
    },
    viewing: () => call('/viewing'),
    viewingAvatarUrl: (grantId, version) => `${root}/viewing/${encodeURIComponent(grantId)}/avatar?v=${encodeURIComponent(version)}`,
    viewingVehicle: (grantId, leg) => call(`/viewing/${encodeURIComponent(grantId)}/legs/${leg}/vehicle`),
    viewingVehicleImageUrl: (grantId, leg) => `${root}/viewing/${encodeURIComponent(grantId)}/legs/${leg}/vehicle/image`,
    pushKey: () => call('/push/key'),
    subscribe: async (subscription, lang) => {
      await call('/push/subscribe', { body: { subscription, lang } });
    },
    unsubscribe: async (endpoint) => {
      await call('/push/unsubscribe', { body: { endpoint } });
    },
    testPush: (lang) => call('/push/test', { body: { lang } }),
    vehicle: (id, leg) => call(`/trips/${encodeURIComponent(id)}/legs/${leg}/vehicle`),
    station: (q) => call(`/stations?${stationQuery(q)}`),
    stationImageUrl: (q) => `${root}/stations/image?${stationQuery(q)}`,
    stationNearby: (lat, lon) => call(`/stations/nearby?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`),
    vehicleImageUrl: (id, leg) => `${root}/trips/${encodeURIComponent(id)}/legs/${leg}/vehicle/image`,
    setVehicle: (id, leg, number) => call(`/trips/${encodeURIComponent(id)}/legs/${leg}/vehicle`, { method: 'PUT', body: { number } }),
    clearVehicle: (id, leg) => call(`/trips/${encodeURIComponent(id)}/legs/${leg}/vehicle`, { method: 'DELETE' }),
    identifyVehicle: (id, leg, image) => call(`/trips/${encodeURIComponent(id)}/legs/${leg}/vehicle/photo`, { body: { image } }),
    stops: (q) => call(`/stops?q=${encodeURIComponent(q)}`),
    places: (q) => call(`/places?q=${encodeURIComponent(q)}`),
    planCar: (p) =>
      call(
        `/plan-car?${new URLSearchParams({ from: p.from, to: p.to, fromName: p.fromName ?? '', toName: p.toName ?? '', time: p.time, arriveBy: p.arriveBy ? '1' : '0' })}`,
      ),
    car: (id, action) => call(`/trips/${encodeURIComponent(id)}/car`, { body: { action } }),
    plan: (p) =>
      call(
        `/plan?${new URLSearchParams({
          from: p.from,
          to: p.to,
          fromName: p.fromName ?? '',
          toName: p.toName ?? '',
          time: p.time,
          arriveBy: p.arriveBy ? '1' : '0',
          ticket: p.ticket,
          dticket: p.dticket ? '1' : '0',
        })}`,
      ),
  };
}

/** Abfrage-Teil für Bahnhöfe (nur gesetzte Werte) */
export function stationQuery(q: { dhid?: string; eva?: string }): string {
  const p = new URLSearchParams();
  if (q.dhid) p.set('dhid', q.dhid);
  if (q.eva) p.set('eva', q.eva);
  return p.toString();
}
