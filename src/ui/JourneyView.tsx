/**
 * Reisebegleitung – Oberfläche (Preact): Reisen mit Live-Stand, Reise anlegen.
 * Eigenständig nutzbar und als Dashboard-Widget; Stile in styles.css (Klassen „rb-…“, Farben über CSS-Variablen).
 * Aktualisierung alle 60 s, solange sichtbar. Der Quellenlink zu Transitous ist Pflicht und bleibt sichtbar.
 */
import { createContext, type JSX } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  arrDelay,
  arrTime,
  boardingState,
  type AlternativeOption,
  type Boarding,
  type Coverage,
  depDelay,
  depTime,
  estimatePosition,
  journeyEnds,
  changeWindow,
  lineName,
  progress,
  rides,
  TRANSITOUS_SOURCES,
  transfers as transfersOf,
  type Journey,
  type CarJam,
  type Leg,
  type Mode,
  type StopHit,
  type Stopover,
  type Ticket,
  SOURCES,
  type SourceRef,
  type VehicleView,
  dhidFromStopId,
  isDemoStop,
  type NearbyView,
  type StationView,
  carProgress,
  isCarJourney,
  type CarAction,
} from '../core/index.ts';
import type { GrantInfo, ShareInfo, SharedTripView, ShareTarget, TripView, ViewingTrip } from '../server/service.ts';
import { JourneyApiError, stationQuery, type JourneyApi } from './api.ts';
import { prepareAvatar, preparePhoto } from './avatar.ts';
import { MissedIcon, VehicleIcon, WalkerIcon, walkPace } from './icons.tsx';
import { i18n, trackText, type I18n, type Key, type Lang } from './i18n.ts';
import { positionText } from './vehicleText.ts';
import { SzeneUnten } from './szene/szene.tsx';

/** avatar: Adresse des Fotos (falls vorhanden) */
/** compact: reduzierte Ansicht (ohne Zugnummern und Zwischenhalte) – nur in der geteilten Ansicht umschaltbar */
/** nerd: Nerd-Modus an; vehicle: Abruf von Fahrzeug und Foto (fehlt = Nerd-Modus nicht verfügbar) */
interface VehicleSource {
  load(tripId: string, leg: number): Promise<VehicleView>;
  image(tripId: string, leg: number): string;
  /** nur für Bearbeitende: eigene Angabe / Foto */
  edit?: {
    set(tripId: string, leg: number, number: string): Promise<VehicleView>;
    clear(tripId: string, leg: number): Promise<VehicleView>;
    identify(tripId: string, leg: number, image: string): Promise<{ vehicle: VehicleView; result: { reason?: string } | null; saved: boolean }>;
  };
}
/** Bahnhöfe im Nerd-Modus: Steckbrief, Foto, Umgebung */
interface StationSource {
  load(q: StationQ): Promise<StationView>;
  image(q: StationQ): string;
  nearby(lat: number, lon: number): Promise<NearbyView>;
}
type StationQ = { dhid?: string; eva?: string };

const Ctx = createContext<{
  station?: StationSource;
  api: JourneyApi;
  i: I18n;
  shareUrl: (token: string) => string;
  avatar?: string;
  compact?: boolean;
  nerd?: boolean;
  vehicle?: VehicleSource;
  /** Autoreisen: Schalter „Dach auf/zu“ anbieten (die App weiß, ob das Auto ein Cabrio ist) */
  cabrio?: boolean;
  /** Autoreisen: Kachel-URL der Karte ({z}/{x}/{y}); null = nur Linie */
  tiles?: string | null;
}>(null as never);
/** Reise in der Oberfläche: eigene (mit Ticket) oder geteilte (ohne Ticketangaben) */
type AnyTrip = Omit<TripView, 'ticket' | 'dticket'> & { ticket?: Ticket; dticket?: boolean };
const defaultShareUrl = (token: string) => `${location.origin}/r/${token}`;
const useI = () => useContext(Ctx).i;

const TICKET_KEYS: Record<Ticket, Key> = {
  flex: 'ticket_flex',
  spar: 'ticket_spar',
  bc100: 'ticket_bc100',
  dticket: 'ticket_dticket',
  other: 'ticket_other',
};

/** Testfahrt: zum nächsten Szenenwechsel neu laden */
function useDemoReload(trips: { demo?: { next: string } }[] | undefined, load: () => void) {
  const next = trips?.reduce((m, t) => (t.demo ? Math.min(m, Date.parse(t.demo.next)) : m), Infinity) ?? Infinity;
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = setTimeout(load, Math.max(1000, next - Date.now() + 1500));
    return () => clearTimeout(id);
  }, [next, load]);
}

function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    const id = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

const berlinDay = (x: string | number) => new Date(x).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });

/** Zeit relativ (bis 20 min) oder als Uhrzeit, an anderen Tagen mit Datum */
function when(i: I18n, iso: string) {
  const min = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (min <= 0 && min > -2) return i.t('now');
  if (min > 0 && min < 20) return i.t('inMin', { n: min });
  return berlinDay(iso) === berlinDay(Date.now()) ? i.time(iso) : `${i.day(iso)} ${i.time(iso)}`;
}

function modeClass(m: Mode) {
  if (m === 'highspeed' || m === 'longdistance' || m === 'night') return 'fv';
  if (m === 'regional') return 'rail';
  return m;
}

function Delay({ d }: { d?: number }) {
  if (d === undefined) return null;
  if (d <= 0) return <span class="rb-ontime">{d < 0 ? d : '+0'}</span>;
  return <span class={d >= 5 ? 'rb-late' : 'rb-slight'}>+{d}</span>;
}

function Track({ s, mode }: { s: Stopover; mode?: Mode }) {
  const i = useI();
  const tr = s.track ?? s.plannedTrack;
  if (!tr) return null;
  const changed = s.track && s.plannedTrack && s.track !== s.plannedTrack;
  return <span class={`rb-track ${changed ? 'changed' : ''}`}>{trackText(i, mode, tr)}</span>;
}

/** Ist das Fahrzeug laut Echtzeit (sonst Plan) schon losgefahren? */
const departed = (l: Leg, now: number) => {
  const d = Date.parse(depTime(l.from) ?? '');
  return Number.isFinite(d) && d <= now;
};

/** Zugnummern nur bei Zügen anzeigen (bei Tram/Bus sind es Umlaufnummern) */
const isTrain = (m: Mode) => ['highspeed', 'longdistance', 'night', 'regional', 'suburban'].includes(m);

function LineBadge({ l }: { l: Leg }) {
  return <span class={`rb-line mode-${modeClass(l.mode)}`}>{l.line ?? '?'}</span>;
}

function Status({ j, now, boarding }: { j: Journey; now: number; boarding: Boarding }) {
  const i = useI();
  const p = progress(j, now, boarding);
  const ph = p.phase;
  const bs = boardingState(j, boarding, now);
  let kind: 'on' | 'busy' | 'off' | 'warn' = 'on';
  let text = '';
  let sub = '';
  /** passendes Icon hinter dem Status: Fahrzeug, Person mit Rollkoffer oder (Anschluss weg) der weinende Zugkopf */
  let icon: JSX.Element | null = null;
  if (bs.prompt?.kind === 'missed') {
    const l = j.legs[bs.prompt.leg];
    icon = <MissedIcon />;
    kind = 'warn';
    text = i.t('altMissedTrain', { line: lineName(l.line, l.mode, i.lang) });
    sub = l.from.stop.name;
  } else if (ph.kind === 'before') {
    const l = j.legs[ph.legIndex];
    kind = 'off';
    icon = <VehicleIcon mode={l.mode} moving={false} />;
    // Tag nicht in die Überschrift, sondern davor in die zweite Zeile („Morgen · RB25 ab Merseburg Hbf · Gl. 2“)
    const today = berlinDay(ph.departsAt) === berlinDay(now);
    const tomorrow = berlinDay(ph.departsAt) === berlinDay(now + 86_400_000);
    text = today ? i.t('departsAt', { time: when(i, ph.departsAt) }) : i.t('departsAt', { time: i.time(ph.departsAt) });
    const tr = l.from.track ?? l.from.plannedTrack;
    sub = [today ? '' : tomorrow ? i.t('tomorrow') : i.day(ph.departsAt), i.t('lineFrom', { line: lineName(l.line, l.mode, i.lang), stop: l.from.stop.name }), tr ? trackText(i, l.mode, tr) : '']
      .filter(Boolean)
      .join(' · ');
  } else if (ph.kind === 'riding') {
    kind = 'busy';
    // eingestiegen, aber noch nicht abgefahren → Fahrzeug steht still
    icon = <VehicleIcon mode={j.legs[ph.legIndex].mode} moving={departed(j.legs[ph.legIndex], now)} />;
    text = i.t(ph.onBoard ? 'onBoard' : 'riding', { line: lineName(j.legs[ph.legIndex].line, j.legs[ph.legIndex].mode, i.lang) });
    const at = arrTime(ph.next) ?? depTime(ph.next);
    sub = i.t('nextStop', { name: ph.next.stop.name, time: at ? i.time(at) : '–' });
  } else if (ph.kind === 'transfer') {
    const l = j.legs[ph.legIndex];
    kind = 'busy';
    const change = transfersOf(j, { boarding }).find((x) => x.toLeg === ph.legIndex);
    icon =
      change && (change.state === 'missed' || change.state === 'cancelled') ? (
        <MissedIcon />
      ) : (
        <WalkerIcon pace={change ? walkPace(change.bufferMin - change.neededMin) : 'normal'} moving />
      );
    text = i.t('changeAt', { at: ph.at.stop.name });
    const tr = l.from.track ?? l.from.plannedTrack;
    sub = [l.kind === 'ride' ? i.t('nextLeg', { line: lineName(l.line, l.mode, i.lang), time: when(i, ph.departsAt) }) : '', tr ? trackText(i, l.mode, tr) : '']
      .filter(Boolean)
      .join(' · ');
  } else {
    text = i.t('arrived', { time: i.time(ph.arrivedAt) });
  }
  const pct = Math.round(p.fraction * 100);
  const ends = journeyEnds(j);
  const first = j.legs.find((l) => l.kind === 'ride') ?? j.legs[0];
  const last = j.legs.at(-1);
  return (
    <div class="rb-status">
      {/* Kachel mit Icon (Farbe = Zustand), daneben Überschrift und zweite Zeile */}
      <div class={`rb-state rb-state-${kind}`}>
        <span class="rb-state-tile" aria-hidden="true">
          {icon ?? <span class="rb-dot" />}
        </span>
        <span class="rb-state-main">
          <span class="rb-state-text">{text}</span>
          {sub && <span class="rb-muted rb-state-sub">{sub}</span>}
        </span>
      </div>
      {/* Gesamtstrecke: Abfahrt links, Ankunft rechts, Fortschritt dazwischen */}
      <div class="rb-span">
        <span class="rb-span-time">
          {first?.from.plannedDeparture ? i.time(first.from.plannedDeparture) : '–'} <Delay d={first ? depDelay(first.from) : undefined} />
        </span>
        <div class="rb-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span style={{ width: `${pct}%` }} />
        </div>
        <span class="rb-span-time end">
          {p.plannedArrival ? i.time(p.plannedArrival) : '–'} <Delay d={last ? arrDelay(last.to) : undefined} />
        </span>
        <span class="rb-span-names">
          <span>{ends.from}</span>
          <span class="end">
            {p.delayMin !== undefined && p.delayMin > 0 && p.arrival ? `${i.t('arrivalAt', { time: i.time(p.arrival) })} · ` : ''}
            {ends.to}
          </span>
        </span>
      </div>
    </div>
  );
}

function TripCard({ trip, canEdit, onChanged, onReplan }: { trip: AnyTrip; canEdit: boolean; onChanged: () => void; onReplan: (from: StopHit, to: StopHit) => void }) {
  const { api, i, avatar, compact } = useContext(Ctx);
  const j = trip.journey;
  const boarding = trip.boarding ?? { checkins: [], missed: [] };
  const now = Date.now();
  const ends = journeyEnds(j);
  const bs = boardingState(j, boarding, now);
  const start = j.legs[0]?.from.plannedDeparture;
  // kurz vor dem Umstiegshalt: „Alternativen anzeigen“ (nur wer bearbeiten darf)
  const change = canEdit ? changeWindow(j, boarding, now) : null;
  // selbst gesuchte Alternativen sehen Empfänger von Teilen-Links nicht
  const alts = trip.alternatives && (canEdit || trip.alternatives.reason !== 'manual') ? trip.alternatives : null;

  const [sharing, setSharing] = useState(false);
  const car = isCarJourney(j);

  async function remove() {
    if (!confirm(i.t('confirmDelete'))) return;
    await api.deleteTrip(trip.id);
    onChanged();
  }

  return (
    <section class="rb-trip">
      <div class="rb-head">
        {avatar && <Avatar src={avatar} />}
        <div class="rb-head-text">
          <h3>
            {ends.from} → {ends.to}
          </h3>
          <div class="rb-muted rb-small">
            {(car
              ? [start ? i.day(start) : '', i.t('carTitle'), j.legs[0].distanceM ? i.t('km', { n: Math.round(j.legs[0].distanceM / 1000) }) : '']
              : [start ? i.day(start) : '', trip.ticket ? i.t(TICKET_KEYS[trip.ticket]) : '', trip.ticket && trip.dticket && trip.ticket !== 'dticket' ? i.t('withDTicket') : '']
            )
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
      </div>
      {trip.demo && (
        <p class="rb-demo rb-small">
          🧪{' '}
          {i.t('demoNote', { n: trip.demo.scene, total: trip.demo.scenes, scene: i.t(`demo_${trip.demo.key.replace(/-/g, '_')}` as Key), time: i.time(trip.demo.next) })}
        </p>
      )}
      {car && <CarStatus trip={trip} canEdit={canEdit} onChanged={onChanged} />}
      {!car && <Status j={j} now={now} boarding={boarding} />}
      {!car && trip.replaced && <RevertBox trip={trip} canEdit={canEdit} onChanged={onChanged} />}
      {!car && canEdit && change && trip.replacedFrom !== change.keepLegs && !(trip.alternatives && trip.alternatives.origin.id === change.origin.id) && (
        <ChangeOffer trip={trip} at={change.origin.name} arrives={change.time} onChanged={onChanged} />
      )}
      {!car &&
        alts &&
        (compact ? (
          <p class="rb-alt-note">
            <MissedIcon />
            <span>{altTitle(i, alts)}</span>
          </p>
        ) : (
          <AlternativesBox trip={trip} canEdit={canEdit} onChanged={onChanged} />
        ))}
      {!car && canEdit && bs.prompt && !(bs.prompt.kind === 'missed' && trip.alternatives?.options.length) && (
        <BoardingPrompt trip={trip} prompt={bs.prompt} onChanged={onChanged} onReplan={onReplan} />
      )}
      {car ? null : compact ? (
        <Whereabouts j={j} now={now} boarding={boarding} tripId={trip.id} />
      ) : (
        <>
          <Whereabouts j={j} now={now} boarding={boarding} detailed tripId={trip.id} />
        </>
      )}
      {trip.stale && trip.refreshedAt && <p class="rb-muted rb-small">{i.t('stale', { time: i.time(trip.refreshedAt) })}</p>}
      {canEdit && sharing && <SharePanel trip={trip} />}
      {canEdit && (
        <div class="rb-row">
          <button type="button" class={`rb-btn rb-btn-small ${sharing ? 'rb-primary' : ''}`} onClick={() => setSharing(!sharing)}>
            ↗ {i.t('share')}
          </button>
          <span class="rb-spacer" />
          <button type="button" class="rb-btn rb-btn-small rb-danger" onClick={remove}>
            {i.t('deleteTrip')}
          </button>
        </div>
      )}
    </section>
  );
}

export interface JourneyViewProps {
  api: JourneyApi;
  /** darf suchen, anlegen, löschen */
  canEdit: boolean;
  lang?: Lang;
  /** Aktualisierung in ms (Standard 60 s) */
  refreshMs?: number;
  /** Adresse eines Teilen-Links aus dem Token (Standard: <origin>/r/<token>) */
  shareUrl?: (token: string) => string;
  /** weitere Quellen der einbindenden App für „Quellen & Lizenzen“ */
  extraSources?: SourceRef[];
  /** nach jedem Laden: eigene und geteilte Reisen (z. B. für eine eigene Darstellung der einbindenden App) */
  onData?: (d: JourneyData) => void;
  /** Autoreisen: Schalter „Dach auf/zu“ anbieten (ab 0.19.0) */
  cabrio?: boolean;
  /** Autoreisen: Kartenkacheln (ab 0.20.0), Standard OpenStreetMap; null = nur Linie. Die App muss den Server in img-src erlauben. */
  tiles?: string | null;
}

/** Was `onData` bekommt: eigene Reisen dieses Bereichs und Reisen, die andere mit der Person teilen */
export interface JourneyData {
  trips: TripView[];
  viewing: ViewingTrip[];
}

/** Hauptansicht: alle Reisen mit Live-Stand + (für Berechtigte) „Reise anlegen“ */
export function JourneyView({ api, canEdit, lang = 'de', refreshMs = 60_000, shareUrl = defaultShareUrl, extraSources, onData, cabrio = false, tiles = OSM_TILES }: JourneyViewProps) {
  const i = useMemo(() => i18n(lang), [lang]);
  const [data, setData] = useState<{ trips: TripView[]; viewing?: ViewingTrip[]; dticket?: boolean; avatar?: string | null } | null>(null);
  const [failed, setFailed] = useState(false);
  /** false = Liste; sonst „Reise anlegen“, ggf. mit Start/Ziel vorbelegt */
  const [creating, setCreating] = useState<false | { from?: StopHit; to?: StopHit }>(false);
  const avatarVersion = data?.avatar ?? null;
  const [nerd, setNerd] = useNerd();
  const vehicle = useMemo<VehicleSource | undefined>(
    () =>
      api.vehicle && api.vehicleImageUrl
        ? {
            load: (id, leg) => api.vehicle!(id, leg),
            image: (id, leg) => api.vehicleImageUrl!(id, leg),
            edit:
              canEdit && api.setVehicle && api.clearVehicle && api.identifyVehicle
                ? {
                    set: async (id, leg, n) => (await api.setVehicle!(id, leg, n)).vehicle,
                    clear: async (id, leg) => (await api.clearVehicle!(id, leg)).vehicle,
                    identify: (id, leg, img) => api.identifyVehicle!(id, leg, img),
                  }
                : undefined,
          }
        : undefined,
    [api, canEdit],
  );
  const station = useMemo<StationSource | undefined>(
    () =>
      api.station && api.stationImageUrl && api.stationNearby
        ? { load: (q) => api.station!(q), image: (q) => api.stationImageUrl!(q), nearby: (lat, lon) => api.stationNearby!(lat, lon) }
        : undefined,
    [api],
  );
  const ctx = useMemo(
    () => ({ api, i, shareUrl, avatar: avatarVersion ? api.avatarUrl(avatarVersion) : undefined, nerd: nerd && !!vehicle, vehicle, station, cabrio, tiles }),
    [api, i, shareUrl, avatarVersion, nerd, vehicle, station, cabrio, tiles],
  );
  useTick(30_000);
  const onDataRef = useRef(onData);
  onDataRef.current = onData;

  const load = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    api
      .trips()
      .then((r) => {
        setData(r);
        setFailed(false);
        onDataRef.current?.({ trips: r.trips, viewing: r.viewing ?? [] });
      })
      .catch(() => setFailed(true));
  }, [api]);

  useEffect(() => {
    load();
    const id = setInterval(load, refreshMs);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', load);
    };
  }, [load, refreshMs]);
  useDemoReload(data?.trips, load);
  const viewing = data?.viewing ?? [];
  // Betrachtermodus: ohne eigene aktive Reise oben ausgeklappt, sonst unten zum Aufklappen
  const ownActive = !!data && data.trips.some((tr) => tripActive(tr, Date.now()));

  return (
    <Ctx.Provider value={ctx}>
      <div class="rb-root">
        {creating ? (
          <NewTrip
            initialFrom={creating.from}
            initialTo={creating.to}
            defaultDTicket={data?.dticket ?? false}
            onDone={(saved) => {
              setCreating(false);
              if (saved) load();
            }}
          />
        ) : (
          <>
            {!data && <p class="rb-muted">{failed ? i.t('unavailable') : i.t('loading')}</p>}
            {viewing.length > 0 && !ownActive && <ViewingSection items={viewing} api={api} nerd={nerd} />}
            {data && data.trips.length === 0 && viewing.length === 0 && <p class="rb-muted">{i.t('none')}</p>}
            {data?.trips.map((tr) => (
              <TripCard trip={tr} canEdit={canEdit} onChanged={load} onReplan={(from, to) => setCreating({ from, to })} key={tr.id} />
            ))}
            <SzeneUnten />
            {viewing.length > 0 && ownActive && <ViewingSection items={viewing} api={api} nerd={nerd} collapsible />}
            {data && failed && <p class="rb-muted rb-small">{i.t('unavailable')}</p>}
            <div class="rb-row">
              {canEdit && (
                <button type="button" class="rb-btn rb-btn-small" onClick={() => setCreating({})}>
                  + {i.t('newTrip')}
                </button>
              )}
              <span class="rb-spacer" />
              {vehicle && <NerdToggle on={nerd} onChange={setNerd} />}
              <a class="rb-muted rb-small" href={TRANSITOUS_SOURCES} target="_blank" rel="noopener noreferrer">
                {i.t('sources')}
              </a>
            </div>
            <Credits extra={extraSources} />
            {canEdit && <PushToggle />}
            {canEdit && data && <PhotoSetting hasPhoto={!!avatarVersion} onChanged={load} />}
            <Disclaimer />
          </>
        )}
      </div>
    </Ctx.Provider>
  );
}

/** Beta-Kennzeichen + Haftungsausschluss (bleibt in jeder Ansicht sichtbar) */
function Disclaimer() {
  const i = useI();
  return (
    <p class="rb-disclaimer rb-muted rb-small">
      <span class="rb-beta">{i.t('beta')}</span> {i.t('disclaimer')}
    </p>
  );
}

/** Teilen-Links einer Reise: anlegen (Token nur einmal sichtbar), senden/kopieren, widerrufen */
function SharePanel({ trip }: { trip: AnyTrip }) {
  const { api, i, shareUrl } = useContext(Ctx);
  const [shares, setShares] = useState<ShareInfo[] | null>(null);
  const [label, setLabel] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  const [busy, setBusy] = useState(false);
  const ends = journeyEnds(trip.journey);

  const load = useCallback(() => {
    api
      .shares(trip.id)
      .then((r) => setShares(r.shares))
      .catch(() => setShares([]));
  }, [api, trip.id]);
  useEffect(load, [load]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const { share } = await api.createShare(trip.id, label);
      setFresh(shareUrl(share.token));
      setLabel('');
      setCopied(false);
      load();
    } catch (e) {
      setError(e instanceof JourneyApiError && e.code === 'too-many' ? 'shareTooMany' : 'shareFailed');
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh);
      setCopied(true);
    } catch {
      /* Zwischenablage gesperrt – Link steht ja im Feld */
    }
  }

  async function send() {
    if (!fresh) return;
    try {
      await navigator.share({ title: i.t('shareTitle'), text: i.t('shareText', { from: ends.from, to: ends.to }), url: fresh });
    } catch {
      /* abgebrochen */
    }
  }

  async function revoke(id: string) {
    if (!confirm(i.t('confirmDelete'))) return;
    await api.revokeShare(trip.id, id).catch(() => {});
    load();
  }

  return (
    <div class="rb-share">
      <p class="rb-share-title">{i.t('shareTitle')}</p>
      <PeopleShare trip={trip} />
      <p class="rb-muted rb-small">{i.t('shareHint')}</p>
      {fresh && (
        <div class="rb-share-new">
          <p class="rb-small">{i.t('shareNew')}</p>
          <input readOnly value={fresh} onFocus={(e) => (e.target as HTMLInputElement).select()} />
          <div class="rb-row rb-wrap">
            {'share' in navigator && (
              <button type="button" class="rb-btn rb-btn-small rb-primary" onClick={send}>
                {i.t('shareSend')}
              </button>
            )}
            <button type="button" class="rb-btn rb-btn-small" onClick={copy}>
              {copied ? i.t('shareCopied') : i.t('shareCopy')}
            </button>
          </div>
        </div>
      )}
      <div class="rb-row rb-wrap rb-share-form">
        <input value={label} maxLength={60} placeholder={i.t('shareLabel')} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} />
        <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={create}>
          {i.t('shareCreate')}
        </button>
      </div>
      {error && <p class="rb-error rb-small">{i.t(error)}</p>}
      {shares && shares.length === 0 && !fresh && <p class="rb-muted rb-small">{i.t('shareNone')}</p>}
      {shares && shares.length > 0 && (
        <ul class="rb-share-list">
          {shares.map((s) => (
            <li key={s.id}>
              <span>{s.label || i.t('shareUnnamed', { time: `${i.day(s.createdAt)} ${i.time(s.createdAt)}` })}</span>
              <span class="rb-muted rb-small"> · {i.t('linkValidUntil', { time: `${i.day(s.expiresAt)} ${i.time(s.expiresAt)}` })}</span>
              <button type="button" class="rb-btn rb-btn-small rb-danger" onClick={() => revoke(s.id)}>
                {i.t('shareRevoke')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Kurzer Hinweis, warum eine Alternative mit dem Ticket nutzbar ist (oder nicht) */
function CoverageNote({ option }: { option: AlternativeOption }) {
  const i = useI();
  if (!option.covered) return <span class="rb-chip rb-chip-bad">{i.t('covNot')}</span>;
  const set = new Set(option.coverage);
  return (
    <>
      {set.has('binding-lifted') && <span class="rb-chip">{i.t('covLifted')}</span>}
      {set.has('dticket') && <span class="rb-chip">{i.t('covDTicket')}</span>}
    </>
  );
}

/** Alternativen, wenn die Reise so nicht mehr klappt (Anschluss weg, Ausfall, Zug verpasst) */
/** Hinweis „Alternative übernommen“ + Zurück zur ursprünglichen Verbindung */
function RevertBox({ trip, canEdit, onChanged }: { trip: AnyTrip; canEdit: boolean; onChanged: () => void }) {
  const { api, i } = useContext(Ctx);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function revert() {
    if (!confirm(i.t('revertConfirm'))) return;
    setBusy(true);
    setError(false);
    try {
      await api.revertTrip(trip.id);
      onChanged();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="rb-revert rb-small">
      <span>{i.t('replacedNote')}</span>
      {canEdit && (
        <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={revert}>
          {i.t('revert')}
        </button>
      )}
      {error && <span class="rb-error">{i.t('revertFailed')}</span>}
    </div>
  );
}

/** Kurz vor dem Umstiegshalt: Hinweis + „Alternativen anzeigen“ (z. B. ein verspäteter früherer Zug) */
function ChangeOffer({ trip, at, arrives, onChanged }: { trip: AnyTrip; at: string; arrives: string; onChanged: () => void }) {
  const { api, i } = useContext(Ctx);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const min = Math.round((Date.parse(arrives) - Date.now()) / 60_000);

  async function search() {
    setBusy(true);
    setError(false);
    try {
      await api.searchAlternatives(trip.id);
      onChanged();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="rb-change-offer">
      <span>{min > 0 ? i.t('changeOfferSoon', { min, stop: at }) : i.t('changeOfferNow', { stop: at })}</span>
      <button type="button" class="rb-btn rb-btn-small rb-primary" disabled={busy} onClick={search}>
        {busy ? i.t('loading') : i.t('showAlternatives')}
      </button>
      {error && <span class="rb-error rb-small">{i.t('searchFailed')}</span>}
    </div>
  );
}

/** Überschrift zu Alternativen („Anschluss Bus 42 nicht erreichbar“ …) */
function altTitle(i: I18n, a: NonNullable<AnyTrip['alternatives']>) {
  if (a.reason === 'manual') return i.t('altManual', { stop: a.origin.name });
  return i.t(a.reason === 'connection' ? 'altConnection' : a.reason === 'cancelled' ? 'altCancelled' : 'altMissedTrain', {
    line: a.line || a.mode ? lineName(a.line, a.mode, i.lang) : '',
  });
}

/**
 * Reduzierte Ansicht (geteilte Reise): „Wo ist die Person gerade?“ – Start, Umstiegshalte und Ziel als Strecke,
 * die aktuelle Fahrt mit fahrendem Fahrzeug und eigenem Fortschritt, beim Umsteigen die Person mit Rollkoffer am Halt.
 */
function Whereabouts({ j, now, boarding, detailed = false, tripId }: { j: Journey; now: number; boarding: Boarding; detailed?: boolean; tripId: string }) {
  const i = useI();
  const { avatar, nerd, vehicle, station } = useContext(Ctx);
  const bs = boardingState(j, boarding, now);
  const p = progress(j, now, boarding);
  const ph = p.phase;
  const trs = transfersOf(j, { boarding });
  const rides = j.legs.flatMap((l, k) => (l.kind === 'ride' ? [k] : []));
  const at = (s: Stopover, kind: 'dep' | 'arr') => (kind === 'dep' ? depTime(s) : arrTime(s) ?? depTime(s));
  const reached = (s: Stopover, kind: 'dep' | 'arr') => {
    const t = Date.parse(at(s, kind) ?? '');
    return Number.isFinite(t) && t <= now;
  };
  const rows: JSX.Element[] = [];
  const stop = (s: Stopover, kind: 'dep' | 'arr', key: string, extra?: JSX.Element | null, here = false, mode?: Mode) => {
    const planned = kind === 'dep' ? s.plannedDeparture : s.plannedArrival;
    rows.push(
      <li class={`rb-where-stop ${reached(s, kind) ? 'passed' : ''} ${here ? 'here' : ''}`} key={key}>
        <span class="rb-where-dot" aria-hidden="true" />
        <span class="rb-where-name">
          {s.stop.name}
          {detailed && <Track s={s} mode={mode} />}
        </span>
        <span class="rb-where-time">
          {planned ? i.time(planned) : '–'} <Delay d={kind === 'dep' ? depDelay(s) : arrDelay(s)} />
        </span>
        {extra && <span class="rb-where-extra">{extra}</span>}
        {nerd && station && <StationDetails s={s} source={station} />}
      </li>,
    );
  };
  rides.forEach((k, n) => {
    const l = j.legs[k];
    if (n === 0) stop(l.from, 'dep', `s${k}`, null, ph.kind === 'before', l.mode);
    const checkin = boarding.checkins.find((e) => e.leg === k);
    const riding = ph.kind === 'riding' && ph.legIndex === k;
    const done = !riding && reached(l.to, 'arr');
    const fraction = riding ? Math.max(0, Math.min(1, (now - Date.parse(depTime(l.from) ?? '')) / (Date.parse(arrTime(l.to) ?? '') - Date.parse(depTime(l.from) ?? '')))) : 0;
    rows.push(
      <li class={`rb-where-ride ${riding ? 'current' : ''} ${done ? 'passed' : ''}`} key={`r${k}`}>
        <VehicleIcon mode={l.mode} moving={riding && departed(l, now)} />
        {detailed ? (
          <>
            <LineBadge l={l} />
            <span class="rb-where-line">{l.headsign ? i.t('towards', { d: l.headsign }) : ''}</span>
            {l.number && isTrain(l.mode) && !(l.line ?? '').includes(l.number) && <span class="rb-muted rb-small">{i.t('train', { n: l.number })}</span>}
            {l.cancelled && <span class="rb-late">{i.t('cancelled')}</span>}
            {bs.onBoard === k ? (
              <span class={`rb-onboard ${avatar ? 'with-photo' : ''}`}>
                {avatar && <img class="rb-onboard-photo" src={avatar} alt="" width={20} height={20} />}
                {i.t('onBoardBadge')}
              </span>
            ) : checkin ? (
              <span class="rb-muted rb-small">✓ {i.t('checkedIn', { time: i.time(checkin.at) })}</span>
            ) : null}
            {n > 0 && (
              // Abfahrt der Fahrt (am Umstiegshalt) mit Gleis
              <span class="rb-where-dep rb-small">
                {i.t('depShort')} {l.from.plannedDeparture ? i.time(l.from.plannedDeparture) : '–'} <Delay d={depDelay(l.from)} />
                <Track s={l.from} mode={l.mode} />
              </span>
            )}
            {l.stopovers.length > 0 && (
              <details class="rb-where-inner rb-small" open={riding}>
                <summary class="rb-muted">{l.stopovers.length === 1 ? i.t('stop1') : i.t('stops', { n: l.stopovers.length })}</summary>
                {l.stopovers.map((s, x) => (
                  <span class={`rb-where-via ${reached(s, 'arr') ? 'passed' : ''} ${s.cancelled ? 'cancelled' : ''}`} key={x}>
                    <span class="rb-where-via-time">
                      {s.plannedArrival ? i.time(s.plannedArrival) : s.plannedDeparture ? i.time(s.plannedDeparture) : '–'} <Delay d={arrDelay(s)} />
                    </span>
                    <span>{s.stop.name}</span>
                    <Track s={s} mode={l.mode} />
                  </span>
                ))}
              </details>
            )}
          </>
        ) : (
          <>
            <span class="rb-where-line">{lineName(l.line, l.mode, i.lang)}</span>
            {/* in welchem Zug die Person laut Check-in sitzt – mit Foto */}
            {bs.onBoard === k && (
              <span class={`rb-onboard ${avatar ? 'with-photo' : ''}`}>
                {avatar && <img class="rb-onboard-photo" src={avatar} alt="" width={20} height={20} />}
                {i.t('onBoardBadge')}
              </span>
            )}
          </>
        )}
        {nerd && vehicle && <VehicleDetails tripId={tripId} leg={l} k={k} now={now} source={vehicle} />}
        {riding && ph.kind === 'riding' && (
          <span class="rb-where-progress">
            <span class="rb-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
              <span style={{ width: `${Math.round(fraction * 100)}%` }} />
            </span>
          </span>
        )}
      </li>,
    );
    // Halt am Ende der Fahrt: Ziel oder Umstieg
    const next = rides[n + 1];
    const tr = next !== undefined ? trs.find((x) => x.toLeg === next) : undefined;
    const changing = next !== undefined && ph.kind === 'transfer' && ph.legIndex === next;
    const lost = tr && (tr.state === 'missed' || tr.state === 'cancelled');
    const extra = lost ? (
      <>
        <MissedIcon /> <strong class="rb-late">{i.t(tr.state === 'cancelled' ? 'transferCancelled' : 'missed')}</strong>
      </>
    ) : tr ? (
      // an jedem Umstiegshalt die Person mit Rollkoffer; nur beim aktuellen Umstieg läuft sie (und ist größer)
      <span class={`rb-where-change ${changing ? 'here' : ''} state-${tr.state}`}>
        <WalkerIcon pace={walkPace(tr.bufferMin - tr.neededMin)} moving={changing} />
        {changing ? i.t('changeTo', { line: lineName(j.legs[next].line, j.legs[next].mode, i.lang) }) : tr.state === 'done' ? i.t('transferDone') : i.t('buffer', { n: tr.bufferMin })}
        {detailed && tr.state !== 'done' && (
          <>
            {(() => {
              const walk = j.legs.slice(tr.fromLeg + 1, tr.toLeg).reduce((sum, w) => sum + (w.walkMin ?? 0), 0);
              return walk ? <span> · {i.t('walk', { n: walk })}</span> : null;
            })()}
            {tr.state === 'tight' && <strong class="rb-busy-text"> · {i.t('tight')}</strong>}
          </>
        )}
      </span>
    ) : null;
    stop(l.to, 'arr', `e${k}`, extra, changing || (next === undefined && ph.kind === 'arrived'), l.mode);
  });
  const last = j.legs.at(-1);
  return (
    <>
      <ol class="rb-where" data-title={i.t(detailed ? 'connectionTitle' : 'whereTitle')}>
        {rows}
      </ol>
      {detailed && last?.kind === 'walk' && last.walkMin ? <p class="rb-muted rb-small">{i.t('walk', { n: last.walkMin })}</p> : null}
    </>
  );
}

function AlternativesBox({ trip, canEdit, onChanged }: { trip: AnyTrip; canEdit: boolean; onChanged: () => void }) {
  const { api, i } = useContext(Ctx);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const a = trip.alternatives!;
  const title = altTitle(i, a);
  const manual = a.reason === 'manual';

  async function dismiss() {
    setBusy(true);
    try {
      await api.dismissAlternatives(trip.id);
      onChanged();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  async function take(index: number) {
    if (!confirm(i.t('altConfirm'))) return;
    setBusy(true);
    setError(false);
    try {
      await api.chooseAlternative(trip.id, index);
      onChanged();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class={`rb-alts ${manual ? 'manual' : ''}`}>
      <div class="rb-row">
        <p class="rb-alts-title">{title}</p>
        <span class="rb-spacer" />
        {manual && canEdit && (
          <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={dismiss}>
            {i.t('altHide')}
          </button>
        )}
      </div>
      <p class="rb-muted rb-small">
        {i.t('altFrom', { stop: a.origin.name, time: i.time(a.time) })}
        {a.bindingLifted && trip.ticket === 'spar' ? ` · ${i.t('altLiftedNote')}` : ''}
      </p>
      {a.options.length > 0 ? (
        <ul class="rb-results">
          {a.options.map((o, k) => (
            <ResultItem j={o.journey} option={o} busy={busy} onTake={canEdit ? () => take(k) : undefined} key={k} />
          ))}
        </ul>
      ) : (
        <p class="rb-small">{a.error ? i.t('altRetry') : i.t('altNone')}</p>
      )}
      <p class="rb-muted rb-small">{i.t('altAsOf', { time: i.time(a.computedAt) })}</p>
      {error && <p class="rb-error rb-small">{i.t('boardFailed')}</p>}
    </div>
  );
}

function urlKey(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Rundes Foto; verschwindet, wenn es nicht lädt */
function Avatar({ src, size = 40 }: { src: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  if (broken) return null;
  return <img class="rb-avatar" src={src} alt="" width={size} height={size} style={{ width: `${size}px`, height: `${size}px` }} onError={() => setBroken(true)} />;
}

/** Foto hochladen/ändern/entfernen (nur wer bearbeiten darf) */
function PhotoSetting({ hasPhoto, onChanged }: { hasPhoto: boolean; onChanged: () => void }) {
  const { api, i, avatar } = useContext(Ctx);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  async function choose(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = '';
    if (!file) return;
    setBusy(true);
    setNote('');
    try {
      await api.setAvatar(await prepareAvatar(file));
      onChanged();
    } catch {
      setNote(i.t('photoFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm(i.t('confirmDelete'))) return;
    setBusy(true);
    try {
      await api.deleteAvatar();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="rb-photo rb-small">
      <div class="rb-row rb-wrap">
        {hasPhoto && avatar ? <Avatar src={avatar} size={32} /> : <span class="rb-avatar rb-avatar-empty" aria-hidden="true" />}
        <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={() => input.current?.click()}>
          {hasPhoto ? i.t('photoChange') : i.t('photoChoose')}
        </button>
        {hasPhoto && (
          <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={remove}>
            {i.t('photoRemove')}
          </button>
        )}
        <input ref={input} type="file" accept="image/*" hidden onChange={choose} />
      </div>
      <p class="rb-muted">{note || i.t('photoHint')}</p>
    </div>
  );
}

/** Benachrichtigungen (Web Push) für dieses Gerät ein-/ausschalten */
function PushToggle() {
  const { api, i } = useContext(Ctx);
  const [key, setKey] = useState<string | null | undefined>(undefined);
  const [state, setState] = useState<'unsupported' | 'off' | 'on' | 'denied' | 'busy'>('busy');
  const [note, setNote] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      const k = await api.pushKey().then((r) => r.key).catch(() => null);
      if (!alive) return;
      setKey(k);
      if (!k) return;
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return setState('unsupported');
      if (Notification.permission === 'denied') return setState('denied');
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (alive) setState(sub ? 'on' : 'off');
    })().catch(() => alive && setState('unsupported'));
    return () => {
      alive = false;
    };
  }, [api]);

  if (!key) return null;

  async function enable() {
    setState('busy');
    setNote('');
    try {
      if ((await Notification.requestPermission()) !== 'granted') return setState('denied');
      const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.ready);
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlKey(key!) }));
      await api.subscribe(sub.toJSON(), i.lang);
      setState('on');
    } catch {
      setState('off');
      setNote(i.t('pushFailed'));
    }
  }

  async function disable() {
    setState('busy');
    try {
      const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
      if (sub) {
        await api.unsubscribe(sub.endpoint);
        await sub.unsubscribe();
      }
    } finally {
      setState('off');
    }
  }

  async function test() {
    const r = await api.testPush(i.lang).catch(() => ({ sent: 0 }));
    setNote(r.sent ? i.t('pushTestSent') : i.t('pushFailed'));
  }

  return (
    <div class="rb-push rb-small">
      {state === 'on' && (
        <div class="rb-row rb-wrap">
          <span>🔔 {i.t('pushOn')}</span>
          <button type="button" class="rb-btn rb-btn-small" onClick={test}>
            {i.t('pushTest')}
          </button>
          <button type="button" class="rb-btn rb-btn-small" onClick={disable}>
            {i.t('pushDisable')}
          </button>
        </div>
      )}
      {state === 'off' && (
        <button type="button" class="rb-btn rb-btn-small" onClick={enable}>
          🔔 {i.t('pushEnable')}
        </button>
      )}
      {state === 'denied' && <span class="rb-muted">{i.t('pushDenied')}</span>}
      {state === 'unsupported' && <span class="rb-muted">{i.t('pushUnsupported')}</span>}
      {note && <span class="rb-muted"> {note}</span>}
    </div>
  );
}

/** Check-in-Nachfrage für den nächsten Zug bzw. „Zug verpasst?“ (nur wer bearbeiten darf) */
function BoardingPrompt({
  trip,
  prompt,
  onChanged,
  onReplan,
}: {
  trip: AnyTrip;
  prompt: NonNullable<ReturnType<typeof boardingState>['prompt']>;
  onChanged: () => void;
  onReplan: (from: StopHit, to: StopHit) => void;
}) {
  const { api, i } = useContext(Ctx);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const j = trip.journey;
  const l = j.legs[prompt.leg];
  const line = lineName(l.line, l.mode, i.lang);
  const dep = depTime(l.from);
  const track = l.from.track ?? l.from.plannedTrack;

  async function act(action: 'checkin' | 'missed' | 'undo') {
    setBusy(true);
    setError(false);
    try {
      await api.board(trip.id, prompt.leg, action);
      onChanged();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  function replan() {
    const last = j.legs.at(-1)!;
    onReplan(
      { id: l.from.stop.id, name: l.from.stop.name, modes: [] },
      { id: last.to.stop.id, name: journeyEnds(j).to, modes: [] },
    );
  }

  let text: string;
  let buttons: JSX.Element;
  if (prompt.kind === 'checkin') {
    text = i.t('checkinQuestion', { line, time: dep ? when(i, dep) : '–', track: track ? `, ${trackText(i, l.mode, track)}` : '' });
    buttons = (
      <button type="button" class="rb-btn rb-primary" disabled={busy} onClick={() => act('checkin')}>
        {i.t('checkinBtn')}
      </button>
    );
  } else if (prompt.kind === 'missed?') {
    text = i.t('missedQuestion', { line });
    buttons = (
      <>
        <button type="button" class="rb-btn rb-primary" disabled={busy} onClick={() => act('checkin')}>
          {i.t('yesBoarded')}
        </button>
        <button type="button" class="rb-btn" disabled={busy} onClick={() => act('missed')}>
          {i.t('noMissed')}
        </button>
      </>
    );
  } else {
    text = i.t('missedText', { line });
    buttons = (
      <>
        <button type="button" class="rb-btn rb-primary" disabled={busy} onClick={replan}>
          {i.t('replan', { stop: l.from.stop.name })}
        </button>
        <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={() => act('undo')}>
          {i.t('undo')}
        </button>
      </>
    );
  }
  return (
    <div class={`rb-prompt rb-prompt-${prompt.kind === 'checkin' ? 'checkin' : 'missed'}`}>
      <p>{text}</p>
      <div class="rb-row rb-wrap">{buttons}</div>
      {error && <p class="rb-error rb-small">{i.t('boardFailed')}</p>}
    </div>
  );
}

// ---------- Reise anlegen ----------

function StopField({ label, value, onChange, places = false }: { label: string; value: StopHit | null; onChange: (h: StopHit | null) => void; places?: boolean }) {
  const { api, i } = useContext(Ctx);
  const [text, setText] = useState('');
  const [hits, setHits] = useState<StopHit[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) {
      setHits(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      (places && api.places ? api.places(q) : api.stops(q))
        .then((r) => {
          if (!alive) return;
          setHits(r.hits);
          setError(Boolean(r.error));
        })
        .catch(() => alive && setError(true));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [text, api, places]);

  return (
    <div class="rb-field">
      <label>
        {label}
        <input
          type="search"
          value={value && !text ? value.name : text}
          placeholder={i.t(places ? 'placePlaceholder' : 'stopPlaceholder')}
          autocomplete="off"
          onInput={(e) => {
            setText((e.target as HTMLInputElement).value);
            if (value) onChange(null);
          }}
        />
      </label>
      {error && <p class="rb-muted rb-small">{i.t('searchFailed')}</p>}
      {!error && hits?.length === 0 && <p class="rb-muted rb-small">{i.t('noHits')}</p>}
      {hits && hits.length > 0 && (
        <ul class="rb-hits">
          {hits.map((h) => (
            <li key={h.id}>
              <button
                type="button"
                onClick={() => {
                  onChange(h);
                  setText('');
                  setHits(null);
                }}
              >
                <span>{h.name}</span>
                {h.place && <span class="rb-muted rb-small"> {h.place}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function duration(j: Journey) {
  const a = Date.parse(depTime(j.legs[0].from) ?? '');
  const b = Date.parse(arrTime(j.legs.at(-1)!.to) ?? '');
  const min = Math.round((b - a) / 60000);
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} h`;
}

function ResultItem({ j, onTake, busy, option }: { j: Journey; onTake?: () => void; busy: boolean; option?: AlternativeOption }) {
  const i = useI();
  const r = rides(j);
  const cov = (l: Leg): Coverage | undefined => option?.coverage[j.legs.indexOf(l)];
  const depTr = r[0] ? (r[0].from.track ?? r[0].from.plannedTrack) : undefined;
  const lastRide = r.at(-1);
  const arrTr = lastRide ? (lastRide.to.track ?? lastRide.to.plannedTrack) : undefined;
  const first = j.legs[0];
  const last = j.legs.at(-1)!;
  const n = r.length - 1;
  return (
    <li class="rb-result">
      <div class="rb-result-times">
        <strong>
          <span class="rb-nowrap">
            {first.from.plannedDeparture ? i.time(first.from.plannedDeparture) : '–'} <Delay d={depDelay(first.from)} />
          </span>
          {' → '}
          <span class="rb-nowrap">
            {last.to.plannedArrival ? i.time(last.to.plannedArrival) : '–'} <Delay d={arrDelay(last.to)} />
          </span>
        </strong>
        <span class="rb-muted rb-small">
          {duration(j)} · {n === 0 ? i.t('direct') : n === 1 ? i.t('transfer1') : i.t('transfers', { n })}
        </span>
        {(depTr || arrTr) && (
          <span class="rb-muted rb-small">
            {[depTr ? i.t('depTrack', { t: trackText(i, r[0]?.mode, depTr) }) : '', arrTr ? i.t('arrTrack', { t: trackText(i, r.at(-1)?.mode, arrTr) }) : '']
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
      </div>
      <div class="rb-result-lines">
        {r.map((l, k) => (
          <span class={cov(l) === 'not-covered' ? 'rb-uncovered' : ''} key={k}>
            <LineBadge l={l} />
          </span>
        ))}
        {r.some((l) => l.cancelled) && <span class="rb-late">{i.t('cancelled')}</span>}
        {option && <CoverageNote option={option} />}
      </div>
      {onTake && (
        <button type="button" class="rb-btn rb-btn-small rb-primary" disabled={busy} onClick={onTake}>
          {i.t('take')}
        </button>
      )}
    </li>
  );
}

function NewTrip({
  defaultDTicket,
  onDone,
  initialFrom,
  initialTo,
}: {
  defaultDTicket: boolean;
  onDone: (saved: boolean) => void;
  initialFrom?: StopHit;
  initialTo?: StopHit;
}) {
  const { api, i } = useContext(Ctx);
  const [from, setFrom] = useState<StopHit | null>(initialFrom ?? null);
  const [to, setTo] = useState<StopHit | null>(initialTo ?? null);
  const [time, setTime] = useState(localInput(new Date()));
  const [arriveBy, setArriveBy] = useState(false);
  const [ticket, setTicket] = useState<Ticket>('flex');
  const [dticket, setDticket] = useState(defaultDTicket);
  const [result, setResult] = useState<{ planId: string; journeys: Journey[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  const hasD = dticket || ticket === 'dticket';
  const [art, setArt] = useArt();
  // Autoreisen nur, wenn die API sie anbietet (eigene Umsetzungen ohne places/planCar bleiben reine Bahn)
  const carOk = !!(api.places && api.planCar);
  if (carOk && art === 'auto') return <CarForm onDone={onDone} switcher={<ArtSwitch art={art} onChange={setArt} />} />;

  async function search(at?: string, later = false) {
    if (!from || !to) {
      setError('pickStops');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setResult(await api.plan({ from: from.id, to: to.id, fromName: from.name, toName: to.name, time: at ?? new Date(time).toISOString(), arriveBy: arriveBy && !later, ticket, dticket: hasD }));
    } catch {
      setError('unavailable');
    } finally {
      setBusy(false);
    }
  }

  async function take(index: number) {
    if (!result) return;
    setBusy(true);
    try {
      await api.createTrip({ planId: result.planId, index, ticket, dticket: hasD });
      onDone(true);
    } catch (e) {
      setError(e instanceof JourneyApiError && e.code === 'plan-expired' ? 'planExpired' : 'unavailable');
      setBusy(false);
    }
  }

  const laterFrom = () => {
    const starts = result?.journeys.map((j) => Date.parse(j.legs[0].from.plannedDeparture ?? '')).filter(Number.isFinite) ?? [];
    return starts.length ? new Date(Math.max(...starts) + 60_000).toISOString() : undefined;
  };

  return (
    <form
      class="rb-new"
      onSubmit={(e) => {
        e.preventDefault();
        search();
      }}
    >
      <h3>{i.t('newTrip')}</h3>
      {carOk && <ArtSwitch art={art} onChange={setArt} />}
      <StopField label={i.t('from')} value={from} onChange={setFrom} />
      <div class="rb-row">
        <span class="rb-spacer" />
        <button
          type="button"
          class="rb-btn rb-btn-small"
          aria-label={i.t('swap')}
          title={i.t('swap')}
          onClick={() => {
            setFrom(to);
            setTo(from);
          }}
        >
          ⇅
        </button>
      </div>
      <StopField label={i.t('to')} value={to} onChange={setTo} />
      <div class="rb-row rb-wrap">
        <select value={arriveBy ? '1' : '0'} onChange={(e) => setArriveBy((e.target as HTMLSelectElement).value === '1')}>
          <option value="0">{i.t('depart')}</option>
          <option value="1">{i.t('arrive')}</option>
        </select>
        <input type="datetime-local" value={time} onInput={(e) => setTime((e.target as HTMLInputElement).value)} />
      </div>
      <label>
        {i.t('ticket')}
        <select value={ticket} onChange={(e) => setTicket((e.target as HTMLSelectElement).value as Ticket)}>
          {(Object.keys(TICKET_KEYS) as Ticket[]).map((k) => (
            <option value={k} key={k}>
              {i.t(TICKET_KEYS[k])}
            </option>
          ))}
        </select>
      </label>
      <label class="rb-check">
        <input type="checkbox" checked={hasD} disabled={ticket === 'dticket'} onChange={(e) => setDticket((e.target as HTMLInputElement).checked)} />
        {i.t('hasDTicket')}
      </label>
      {ticket === 'dticket' && <p class="rb-muted rb-small">{i.t('dticketOnlyHint')}</p>}
      <div class="rb-row">
        <button type="submit" class="rb-btn rb-primary" disabled={busy}>
          {busy ? i.t('searching') : i.t('search')}
        </button>
        <button type="button" class="rb-btn" onClick={() => onDone(false)}>
          {i.t('cancel')}
        </button>
      </div>
      {error && (
        <div class="rb-row rb-wrap">
          <p class="rb-error rb-small">{i.t(error)}</p>
          {error === 'unavailable' && (
            <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={() => search()}>
              {i.t('retry')}
            </button>
          )}
        </div>
      )}
      {result && result.journeys.length === 0 && <p class="rb-muted">{i.t('noResults')}</p>}
      {result && result.journeys.length > 0 && (
        <>
          <ul class="rb-results">
            {result.journeys.map((j, k) => (
              <ResultItem j={j} key={k} busy={busy} onTake={() => take(k)} />
            ))}
          </ul>
          <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={() => search(laterFrom(), true)}>
            {i.t('later')}
          </button>
        </>
      )}
      <Disclaimer />
    </form>
  );
}

// ---------- Empfängerseite eines Teilen-Links ----------

export interface SharedViewProps {
  /** JSON-Adresse des Links (handleSharedRequest), z. B. /r/<token>/data */
  dataUrl: string;
  /** Adresse des Fotos (handleSharedAvatar); Standard: dataUrl mit /avatar statt /data */
  avatarUrl?: string;
  lang?: Lang;
  /** Adresse der einfachen Ansicht ohne JavaScript (optional) */
  liteUrl?: string;
  refreshMs?: number;
  /**
   * Nerd-Modus: Basisadresse für Fahrzeugdaten (handleSharedVehicle), `<base>/<k>` bzw. `<base>/<k>/image`;
   * Standard: dataUrl mit /vehicle statt /data. `null` = kein Nerd-Modus.
   */
  vehicleUrl?: string | null;
  /** weitere Quellen der einbindenden App für „Quellen & Lizenzen“ */
  extraSources?: SourceRef[];
  /** nach jedem Laden: die geteilte Reise samt allen Feldern der Antwort (auch zusätzlichen der einbindenden App) */
  onData?: (d: SharedData) => void;
}

/** Antwort eines Teilen-Links; die einbindende App darf weitere Felder ergänzen */
export interface SharedData {
  trip: SharedTripView;
  expiresAt: string;
  sharedBy: string | null;
  avatar?: string | null;
  [extra: string]: unknown;
}

const noApi = new Proxy({}, { get: () => () => Promise.reject(new Error('read-only')) }) as JourneyApi;

/** Nur ansehen: Reise mit Live-Stand, ohne Anmeldung und ohne Ticketangaben; „abgelaufen“ nach Ablauf */
export function SharedView({ dataUrl, avatarUrl, lang = 'de', liteUrl, refreshMs = 60_000, vehicleUrl, extraSources, onData }: SharedViewProps) {
  const i = useMemo(() => i18n(lang), [lang]);
  const [data, setData] = useState<{ trip: SharedTripView; expiresAt: string; sharedBy: string | null; avatar?: string | null } | null>(null);
  const version = data?.avatar ?? null;
  const [compact, choose] = useSharedCompact();
  const [nerd, setNerd] = useNerd();
  const vBase = vehicleUrl === null ? null : (vehicleUrl ?? dataUrl.replace(/\/data$/, '/vehicle'));
  const vehicle = useMemo<VehicleSource | undefined>(
    () =>
      vBase
        ? {
            load: async (_id, leg) => {
              const res = await fetch(`${vBase}/${leg}`, { credentials: 'omit' });
              if (!res.ok) throw new Error(String(res.status));
              return (await res.json()) as VehicleView;
            },
            image: (_id, leg) => `${vBase}/${leg}/image`,
          }
        : undefined,
    [vBase],
  );
  const sBase = vehicleUrl === null ? null : dataUrl.replace(/\/data$/, '/station');
  const station = useMemo<StationSource | undefined>(() => {
    if (!sBase) return undefined;
    const get = async <T,>(u: string) => {
      const res = await fetch(u, { credentials: 'omit' });
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as T;
    };
    return {
      load: (q) => get<StationView>(`${sBase}?${stationQuery(q)}`),
      image: (q) => `${sBase}/image?${stationQuery(q)}`,
      nearby: (lat, lon) => get<NearbyView>(`${sBase}/nearby?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`),
    };
  }, [sBase]);
  const ctx = useMemo(
    () => ({
      api: noApi,
      i,
      shareUrl: defaultShareUrl,
      compact,
      nerd: nerd && !!vehicle,
      vehicle,
      station,
      avatar: version ? `${avatarUrl ?? dataUrl.replace(/\/data$/, '/avatar')}?v=${encodeURIComponent(version)}` : undefined,
    }),
    [i, version, avatarUrl, dataUrl, compact, nerd, vehicle, station],
  );
  const [state, setState] = useState<'loading' | 'ok' | 'expired' | 'not-found' | 'error'>('loading');
  useTick(30_000);

  const onSharedRef = useRef(onData);
  onSharedRef.current = onData;
  const load = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    fetch(dataUrl, { credentials: 'omit' })
      .then(async (res) => {
        if (res.status === 410) return setState('expired');
        if (res.status === 404) return setState('not-found');
        if (!res.ok) return setState((s) => (s === 'ok' ? 'ok' : 'error'));
        const d = (await res.json()) as SharedData;
        setData(d);
        setState('ok');
        onSharedRef.current?.(d);
      })
      .catch(() => setState((s) => (s === 'ok' ? 'ok' : 'error')));
  }, [dataUrl]);

  useEffect(() => {
    load();
    const id = setInterval(load, refreshMs);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', load);
    };
  }, [load, refreshMs]);

  useDemoReload(data ? [data.trip] : undefined, load);

  useEffect(() => {
    if (data) document.title = `${journeyEnds(data.trip.journey).from} → ${journeyEnds(data.trip.journey).to}`;
  }, [data]);

  return (
    <Ctx.Provider value={ctx}>
      <div class="rb-root rb-shared">
        {state === 'loading' && <p class="rb-muted">{i.t('loading')}</p>}
        {state === 'expired' && <p class="rb-shared-msg">{i.t('sharedExpired')}</p>}
        {state === 'not-found' && <p class="rb-shared-msg">{i.t('sharedNotFound')}</p>}
        {state === 'error' && <p class="rb-shared-msg">{i.t('unavailable')}</p>}
        {state === 'ok' && data && (
          <>
            <ViewSwitch compact={compact} onChange={choose} />
            <TripCard trip={data.trip} canEdit={false} onChanged={load} onReplan={() => {}} />
            <SzeneUnten />
            <p class="rb-muted rb-small">
              {[data.sharedBy ? i.t('sharedBy', { name: data.sharedBy }) : '', i.t('linkValidUntil', { time: `${i.day(data.expiresAt)} ${i.time(data.expiresAt)}` })]
                .filter(Boolean)
                .join(' · ')}
              {liteUrl && (
                <>
                  {' · '}
                  <a href={liteUrl}>{i.t('liteLink')}</a>
                </>
              )}
            </p>
          </>
        )}
        <div class="rb-row">
          <span class="rb-spacer" />
          {vehicle && state === 'ok' && <NerdToggle on={nerd} onChange={setNerd} />}
          <a class="rb-muted rb-small" href={TRANSITOUS_SOURCES} target="_blank" rel="noopener noreferrer">
            {i.t('sources')}
          </a>
        </div>
        <Credits extra={extraSources} />
        <Disclaimer />
      </div>
    </Ctx.Provider>
  );
}

// ---------- Betrachtermodus ----------

/** Reduziert (Standard) oder detailliert für geteilte Reisen; die Wahl merkt sich nur dieser Browser */
function useSharedCompact(): [boolean, (c: boolean) => void] {
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem('rb-shared-view') !== 'detailed';
    } catch {
      return true;
    }
  });
  const choose = (c: boolean) => {
    setCompact(c);
    try {
      localStorage.setItem('rb-shared-view', c ? 'compact' : 'detailed');
    } catch {
      /* privat */
    }
  };
  return [compact, choose];
}

function ViewSwitch({ compact, onChange }: { compact: boolean; onChange: (c: boolean) => void }) {
  const i = useI();
  return (
    <div class="rb-switch" role="group" aria-label={i.t('viewLabel')}>
      <button type="button" class={compact ? 'on' : ''} aria-pressed={compact} onClick={() => onChange(true)}>
        {i.t('viewCompact')}
      </button>
      <button type="button" class={compact ? '' : 'on'} aria-pressed={!compact} onClick={() => onChange(false)}>
        {i.t('viewDetailed')}
      </button>
    </div>
  );
}

/** Eigene Reise „aktiv“: im Live-Fenster (ab 3 h vor Abfahrt) und noch nicht angekommen */
function tripActive(tr: AnyTrip, now: number): boolean {
  const legs = tr.journey.legs;
  const first = legs[0]?.from;
  const last = legs[legs.length - 1]?.to;
  const dep = Date.parse(first?.departure ?? first?.plannedDeparture ?? '');
  const arr = Date.parse(last?.arrival ?? last?.plannedArrival ?? '');
  return Number.isFinite(dep) && Number.isFinite(arr) && now >= dep - 3 * 3600_000 && now <= arr;
}

/** Teilen-Dialog: mit Personen der App teilen (Häkchen je Person); fehlt, wenn die App es nicht anbietet */
function PeopleShare({ trip }: { trip: AnyTrip }) {
  const { api, i } = useContext(Ctx);
  const [data, setData] = useState<{ grants: GrantInfo[]; targets: ShareTarget[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    if (!api.grants) return;
    api
      .grants(trip.id)
      .then(setData)
      .catch(() => setData(null));
  }, [api, trip.id]);
  useEffect(load, [load]);
  if (!data || !api.grant || !api.revokeGrant) return null;
  // auch Personen, die nicht mehr zur Auswahl stehen, aber noch zuschauen (zum Entfernen)
  const people = [...data.targets, ...data.grants.filter((g) => !data.targets.some((t) => t.id === g.viewer)).map((g) => ({ id: g.viewer, name: g.label || '?' }))];
  if (people.length === 0) return null;

  async function toggle(viewer: string) {
    setBusy(viewer);
    setFailed(false);
    try {
      const g = data!.grants.find((x) => x.viewer === viewer);
      if (g) await api.revokeGrant!(trip.id, g.id);
      else await api.grant!(trip.id, viewer);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
      load();
    }
  }

  return (
    <div class="rb-people">
      <p class="rb-people-title">{i.t('sharePeople')}</p>
      <ul>
        {people.map((p) => (
          <li key={p.id}>
            <label>
              <input type="checkbox" checked={data.grants.some((g) => g.viewer === p.id)} disabled={busy !== null} onChange={() => toggle(p.id)} />
              <span>{p.name}</span>
            </label>
          </li>
        ))}
      </ul>
      <p class="rb-muted rb-small">{i.t('sharePeopleHint')}</p>
      {failed && <p class="rb-error rb-small">{i.t('sharePeopleFailed')}</p>}
    </div>
  );
}

/** Eine Reise, die jemand mit mir teilt: wie auf einem Teilen-Link (ohne Ticket, ohne Knöpfe) */
function ViewingCard({ item, api, nerd, compact }: { item: ViewingTrip; api: JourneyApi; nerd: boolean; compact: boolean }) {
  const outer = useContext(Ctx);
  const { i } = outer;
  const vehicle = useMemo<VehicleSource | undefined>(
    () =>
      api.viewingVehicle && api.viewingVehicleImageUrl
        ? { load: (_id, leg) => api.viewingVehicle!(item.id, leg), image: (_id, leg) => api.viewingVehicleImageUrl!(item.id, leg) }
        : undefined,
    [api, item.id],
  );
  const ctx = useMemo(
    () => ({
      api: noApi,
      i,
      shareUrl: outer.shareUrl,
      compact,
      nerd: nerd && !!vehicle,
      vehicle,
      station: outer.station,
      avatar: item.avatar && api.viewingAvatarUrl ? api.viewingAvatarUrl(item.id, item.avatar) : undefined,
    }),
    [i, outer.shareUrl, outer.station, compact, nerd, vehicle, item.avatar, item.id, api],
  );
  return (
    <Ctx.Provider value={ctx}>
      <div class="rb-viewing-item">
        <TripCard trip={item.trip} canEdit={false} onChanged={() => {}} onReplan={() => {}} />
        <p class="rb-muted rb-small">
          {[item.sharedBy ? i.t('sharedBy', { name: item.sharedBy }) : '', i.t('viewingUntil', { time: `${i.day(item.expiresAt)} ${i.time(item.expiresAt)}` })].filter(Boolean).join(' · ')}
        </p>
      </div>
    </Ctx.Provider>
  );
}

/** Abschnitt „Unterwegs: …“ – offen oder (bei eigener aktiver Reise) zum Aufklappen */
function ViewingSection({ items, api, nerd, collapsible = false }: { items: ViewingTrip[]; api: JourneyApi; nerd: boolean; collapsible?: boolean }) {
  const i = useI();
  const [compact, setCompact] = useSharedCompact();
  const names = [...new Set(items.map((x) => x.sharedBy).filter((n): n is string => !!n))];
  const title = names.length ? i.t('viewingTitle', { names: names.join(', ') }) : i.t('viewingTitleAny');
  const body = (
    <div class="rb-viewing-body">
      <ViewSwitch compact={compact} onChange={setCompact} />
      {items.map((it) => (
        <ViewingCard item={it} api={api} nerd={nerd} compact={compact} key={it.id} />
      ))}
    </div>
  );
  return collapsible ? (
    <details class="rb-viewing">
      <summary>{title}</summary>
      {body}
    </details>
  ) : (
    <section class="rb-viewing rb-viewing-open">
      <p class="rb-viewing-title">{title}</p>
      {body}
    </section>
  );
}

export interface ViewingViewProps {
  /** Client mit `viewing()` (z. B. createJourneyApi auf den Einhängepunkt von handleViewingRequest) */
  api: JourneyApi;
  lang?: Lang;
  refreshMs?: number;
  extraSources?: SourceRef[];
  /** nach jedem Laden (wie bei JourneyView; trips ist hier immer leer) */
  onData?: (d: JourneyData) => void;
}

/** Seite „Geteilte Reisen“ ohne Widget: alle Reisen, die andere gerade mit der angemeldeten Person teilen */
export function ViewingView({ api, lang = 'de', refreshMs = 60_000, extraSources, onData }: ViewingViewProps) {
  const i = useMemo(() => i18n(lang), [lang]);
  const [items, setItems] = useState<ViewingTrip[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [nerd, setNerd] = useNerd();
  const station = useMemo<StationSource | undefined>(
    () =>
      api.station && api.stationImageUrl && api.stationNearby
        ? { load: (q) => api.station!(q), image: (q) => api.stationImageUrl!(q), nearby: (lat, lon) => api.stationNearby!(lat, lon) }
        : undefined,
    [api],
  );
  const ctx = useMemo(() => ({ api: noApi, i, shareUrl: defaultShareUrl, station }), [i, station]);
  useTick(30_000);
  const onViewingRef = useRef(onData);
  onViewingRef.current = onData;
  const load = useCallback(() => {
    if (document.visibilityState !== 'visible' || !api.viewing) return;
    api
      .viewing()
      .then((r) => {
        setItems(r.viewing);
        setFailed(false);
        onViewingRef.current?.({ trips: [], viewing: r.viewing });
      })
      .catch(() => setFailed(true));
  }, [api]);
  useEffect(() => {
    load();
    const id = setInterval(load, refreshMs);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', load);
    };
  }, [load, refreshMs]);
  useDemoReload(items?.map((x) => x.trip), load);
  const hasVehicle = !!(api.viewingVehicle && api.viewingVehicleImageUrl);
  return (
    <Ctx.Provider value={ctx}>
      <div class="rb-root rb-shared">
        {!items && <p class="rb-muted">{failed ? i.t('unavailable') : i.t('loading')}</p>}
        {items && items.length === 0 && <p class="rb-shared-msg">{i.t('viewingNone')}</p>}
        {items && items.length > 0 && <ViewingSection items={items} api={api} nerd={nerd} />}
        {items && items.length > 0 && <SzeneUnten />}
        <div class="rb-row">
          <span class="rb-spacer" />
          {hasVehicle && !!items?.length && <NerdToggle on={nerd} onChange={setNerd} />}
          <a class="rb-muted rb-small" href={TRANSITOUS_SOURCES} target="_blank" rel="noopener noreferrer">
            {i.t('sources')}
          </a>
        </div>
        <Credits extra={extraSources} />
        <Disclaimer />
      </div>
    </Ctx.Provider>
  );
}

// ---------- Nerd-Modus ----------

/** Nerd-Modus an/aus – gemerkt nur in diesem Browser (für alle Reisen und Teilen-Links) */
function useNerd(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem('rb-nerd') === '1';
    } catch {
      return false;
    }
  });
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem('rb-nerd', v ? '1' : '0');
    } catch {
      /* privat */
    }
  };
  return [on, set];
}

function NerdToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const i = useI();
  return (
    <button type="button" class={`rb-btn rb-btn-small rb-nerd-toggle ${on ? 'rb-primary' : ''}`} aria-pressed={on} title={i.t('nerdHint')} onClick={() => onChange(!on)}>
      🤓 {i.t('nerd')}
    </button>
  );
}

const ACC_KEYS: Record<NonNullable<VehicleView['accuracy']>, Key> = { exact: 'acc_exact', typical: 'acc_typical', product: 'acc_product' };

/** Aufklappbar je Fahrt: geschätzte Position sofort, Fahrzeug + Steckbrief erst beim Aufklappen (dann ein Abruf) */
function VehicleDetails({ tripId, leg, k, now, source }: { tripId: string; leg: Leg; k: number; now: number; source: VehicleSource }) {
  const i = useI();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<VehicleView | null | 'failed'>(null);
  const pos = positionText(i, estimatePosition(leg, now));
  useEffect(() => {
    if (!open || data) return;
    let alive = true;
    source
      .load(tripId, k)
      .then((v) => alive && setData(v))
      .catch(() => alive && setData('failed'));
    return () => {
      alive = false;
    };
  }, [open, data, source, tripId, k]);
  return (
    <details class="rb-vehicle rb-small" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary class="rb-muted">🤓 {i.t('vehicleTitle')}</summary>
      {pos && (
        <p class="rb-vehicle-pos">
          {pos} <span class="rb-muted">({i.t('estimated')})</span>
        </p>
      )}
      {open && !data && <p class="rb-muted">{i.t('loading')}</p>}
      {data === 'failed' && <p class="rb-muted">{i.t('vehicleFailed')}</p>}
      {data && data !== 'failed' && (
        <VehicleCard v={data} image={data.wiki?.image ? `${source.image(tripId, k)}?t=${encodeURIComponent(data.wiki.title)}` : undefined} />
      )}
      {data && data !== 'failed' && !data.demo && source.edit && <VehicleEdit v={data} tripId={tripId} k={k} edit={source.edit} onChange={setData} />}
    </details>
  );
}

/** Fahrzeug mit Steckbrief; Foto mit Nachweis direkt darunter; Quellenzeile je tatsächlich genutzter Quelle */
function VehicleCard({ v, image }: { v: VehicleView; image?: string }) {
  const i = useI();
  const w = v.wiki;
  const credit = w?.image?.credit;
  return (
    <div class="rb-vehicle-card">
      <p class="rb-vehicle-name">
        <strong>{v.name ?? i.t('vehicleUnknown')}</strong>
        {v.accuracy && (
          <span class={`rb-vehicle-acc acc-${v.accuracy}`}>
            {i.t(v.observed ? (v.observed.source === 'photo' ? 'acc_photo' : 'acc_manual') : ACC_KEYS[v.accuracy])}
          </span>
        )}
      </p>
      {(v.observed?.number || v.observed?.tz) && <p>{i.t('vehicleNumber', { n: v.observed.number ?? `Tz ${v.observed.tz}` })}</p>}
      {v.groups?.some((g) => g.tz) && (
        <p class="rb-muted">
          {v.groups
            .filter((g) => g.tz)
            .map((g) => [i.t('tz', { tz: g.tz! }), g.destination ? `→ ${g.destination}` : ''].filter(Boolean).join(' '))
            .join(' · ')}
        </p>
      )}
      {v.demo && <p class="rb-demo">🧪 {i.t('demoVehicle')}</p>}
      {image && credit && (
        <figure class="rb-vehicle-photo">
          <img src={image} alt={w?.title ?? ''} loading="lazy" decoding="async" width={w?.image?.width} height={w?.image?.height} />
          <figcaption class="rb-muted">
            {credit.author && (
              <>
                {i.t('photoBy', { author: '' })}
                {credit.authorUrl ? (
                  <a href={credit.authorUrl} target="_blank" rel="noopener noreferrer">
                    {credit.author}
                  </a>
                ) : (
                  credit.author
                )}
                {' · '}
              </>
            )}
            {credit.licenseUrl ? (
              <a href={credit.licenseUrl} target="_blank" rel="noopener noreferrer">
                {credit.license}
              </a>
            ) : (
              credit.license
            )}
            {' · '}
            <a href={credit.fileUrl} target="_blank" rel="noopener noreferrer">
              Wikimedia Commons
            </a>
          </figcaption>
        </figure>
      )}
      {w && (
        <div class="rb-vehicle-wiki">
          {w.description && <p class="rb-muted">{w.description}</p>}
          <p>{v.demo ? i.t('demoWiki', { title: w.title }) : w.extract}</p>
          <p class="rb-muted">
            {!v.demo && (
              <>
                {i.t('wikiText')},{' '}
                <a href={WIKI_LICENSE.url} target="_blank" rel="noopener noreferrer">
                  {WIKI_LICENSE.name}
                </a>
                {' · '}
              </>
            )}
            <a href={w.url} target="_blank" rel="noopener noreferrer">
              {i.t('moreWiki')}
            </a>
          </p>
        </div>
      )}
      {v.sources.length > 0 && (
        <p class="rb-muted rb-vehicle-sources">
          {i.t('dataFrom')}:{' '}
          {v.sources.map((src, n) => (
            <span key={src.id}>
              {n > 0 && ' · '}
              <a href={src.url} target="_blank" rel="noopener noreferrer">
                {src.name}
              </a>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

const WIKI_LICENSE = { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/deed.de' };

/**
 * „Quellen & Lizenzen“: alle externen Projekte mit Link und Bedingungen (Paket + einbindende App).
 * Die Wagenreihung erscheint nur, wenn die App sie in `extra` mitgibt (das Paket fragt sie nicht selbst ab).
 */
export function Credits({ extra, lang }: { extra?: SourceRef[]; lang?: Lang }) {
  const ctx = useContext(Ctx);
  const i = ctx?.i ?? i18n(lang ?? 'de');
  const own = SOURCES.filter((s) => s.id !== 'db-wagenreihung');
  const list = [...own, ...(extra ?? []).filter((x) => !own.some((s) => s.id === x.id))];
  return (
    <details class="rb-credits rb-small">
      <summary class="rb-muted">{i.t('credits')}</summary>
      <p class="rb-muted">{i.t('creditsIntro')}</p>
      <ul>
        {list.map((s) => (
          <li key={s.id}>
            <a href={s.url} target="_blank" rel="noopener noreferrer">
              {s.name}
            </a>{' '}
            – {s.use[i.lang]}
            {s.terms && (
              <>
                {' · '}
                {s.termsUrl ? (
                  <a href={s.termsUrl} target="_blank" rel="noopener noreferrer">
                    {s.terms[i.lang]}
                  </a>
                ) : (
                  s.terms[i.lang]
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Eigene Angabe: Fahrzeugnummer eintippen oder per Foto bestimmen (nur Bearbeitende, nicht in der Testfahrt) */
function VehicleEdit({
  v,
  tripId,
  k,
  edit,
  onChange,
}: {
  v: VehicleView;
  tripId: string;
  k: number;
  edit: NonNullable<VehicleSource['edit']>;
  onChange: (v: VehicleView) => void;
}) {
  const i = useI();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<false | 'save' | 'photo'>(false);
  const [msg, setMsg] = useState('');
  const file = useRef<HTMLInputElement>(null);

  async function run(kind: 'save' | 'photo', f: () => Promise<void>) {
    setBusy(kind);
    setMsg('');
    try {
      await f();
    } catch (e) {
      setMsg(e instanceof JourneyApiError && e.code === 'bad-number' ? i.t('numberBad') : i.t(kind === 'photo' ? 'vehiclePhotoFailed' : 'unavailable'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="rb-vehicle-edit">
      <form
        class="rb-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim())
            void run('save', async () => {
              onChange(await edit.set(tripId, k, value));
              setValue('');
            });
        }}
      >
        <input
          type="text"
          inputMode="text"
          autoComplete="off"
          placeholder="423 412"
          aria-label={i.t('numberLabel')}
          value={value}
          onInput={(e) => setValue((e.currentTarget as HTMLInputElement).value)}
        />
        <button type="submit" class="rb-btn rb-btn-small" disabled={!!busy || !value.trim()}>
          {i.t('numberSave')}
        </button>
        {v.observed && (
          <button type="button" class="rb-btn rb-btn-small" disabled={!!busy} onClick={() => void run('save', async () => onChange(await edit.clear(tripId, k)))}>
            {i.t('numberRemove')}
          </button>
        )}
      </form>
      <p class="rb-muted">{i.t('numberHint')}</p>
      {v.canIdentify && (
        <>
          <input
            ref={file}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              const f = (e.currentTarget as HTMLInputElement).files?.[0];
              (e.currentTarget as HTMLInputElement).value = '';
              if (!f) return;
              void run('photo', async () => {
                const r = await edit.identify(tripId, k, await preparePhoto(f));
                onChange(r.vehicle);
                if (!r.saved) setMsg(i.t('photoNone', { reason: r.result?.reason ? ` – ${r.result.reason}` : '' }));
              });
            }}
          />
          <button type="button" class="rb-btn rb-btn-small" disabled={!!busy} onClick={() => file.current?.click()}>
            {busy === 'photo' ? i.t('photoBusy') : i.t('photoButton')}
          </button>
          <p class="rb-muted">{i.t('vehiclePhotoHint')}</p>
        </>
      )}
      {msg && <p class="rb-late">{msg}</p>}
    </div>
  );
}

export interface VehiclePanelProps {
  /** lädt die Fahrzeug-Anzeige (z. B. GET …/vehicle?line=…) */
  load: () => Promise<VehicleView>;
  /** Adresse des Fotos (wird nur genutzt, wenn die Anzeige ein Foto hat) */
  imageUrl: string;
  lang?: Lang;
}

/**
 * Fahrzeug-Karte für andere Ansichten (z. B. Abfahrtstafel): lädt beim ersten Anzeigen, zeigt Fahrzeug, Kennzeichnung,
 * Foto mit Nachweis, Steckbrief und Quellen – wie im Nerd-Modus der Reisebegleitung.
 */
export function VehiclePanel({ load, imageUrl, lang = 'de' }: VehiclePanelProps) {
  const ctx = useMemo(() => ({ api: noApi, i: i18n(lang), shareUrl: defaultShareUrl }), [lang]);
  const [data, setData] = useState<VehicleView | null | 'failed'>(null);
  useEffect(() => {
    let alive = true;
    load()
      .then((v) => alive && setData(v))
      .catch(() => alive && setData('failed'));
    return () => {
      alive = false;
    };
  }, [load]);
  return (
    <Ctx.Provider value={ctx}>
      <div class="rb-root rb-vehicle-panel rb-small">
        {!data && <p class="rb-muted">{ctx.i.t('loading')}</p>}
        {data === 'failed' && <p class="rb-muted">{ctx.i.t('vehicleFailed')}</p>}
        {data && data !== 'failed' && <VehicleCard v={data} image={data.wiki?.image ? `${imageUrl}${imageUrl.includes('?') ? '&' : '?'}t=${encodeURIComponent(data.wiki.title)}` : undefined} />}
      </div>
    </Ctx.Provider>
  );
}

/** Bahnhof im Nerd-Modus (Start, Umstiege, Ziel): Steckbrief beim Aufklappen, Umgebung als eigener Abschnitt */
function StationDetails({ s, source }: { s: Stopover; source: StationSource }) {
  const i = useI();
  const q = useMemo<StationQ>(() => ({ dhid: dhidFromStopId(s.stop.id), eva: s.irisRef?.eva }), [s.stop.id, s.irisRef?.eva]);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<StationView | null | 'failed' | 'none'>(null);
  useEffect(() => {
    if (!open || data) return;
    let alive = true;
    source
      .load(q)
      .then((v) => alive && setData(v.wiki || v.facts.opened || v.facts.tracks ? v : 'none'))
      .catch((e) => alive && setData(String(e?.message ?? e).includes('404') || (e instanceof JourneyApiError && e.status === 404) ? 'none' : 'failed'));
    return () => {
      alive = false;
    };
  }, [open, data, source, q]);
  if (isDemoStop(s.stop.id) || (!q.dhid && !q.eva)) return null;
  return (
    <details class="rb-station rb-small" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary class="rb-muted">🏛 {i.t('stationTitle')}</summary>
      {open && !data && <p class="rb-muted">{i.t('loading')}</p>}
      {data === 'failed' && <p class="rb-muted">{i.t('stationFailed')}</p>}
      {data === 'none' && <p class="rb-muted">{i.t('stationNone')}</p>}
      {data && typeof data === 'object' && (
        <StationCard v={data} image={data.wiki?.image ? source.image(q) : undefined} nearby={() => {
          const c = data.coord ?? (typeof s.stop.lat === 'number' && typeof s.stop.lon === 'number' ? { lat: s.stop.lat, lon: s.stop.lon } : null);
          return c ? source.nearby(c.lat, c.lon) : Promise.reject(new Error('no-coord'));
        }} />
      )}
    </details>
  );
}

function StationCard({ v, image, nearby }: { v: StationView; image?: string; nearby: () => Promise<NearbyView> }) {
  const i = useI();
  const w = v.wiki;
  const credit = w?.image?.credit;
  const facts = [v.facts.opened ? i.t('stationOpened', { y: v.facts.opened }) : '', v.facts.tracks ? i.t('stationTracks', { n: v.facts.tracks }) : '', v.facts.heritage ? i.t('stationHeritage') : '']
    .filter(Boolean)
    .join(' · ');
  return (
    <div class="rb-vehicle-card rb-station-card">
      <p class="rb-vehicle-name">
        <strong>{v.name}</strong>
      </p>
      {facts && <p class="rb-muted">{facts}</p>}
      {image && credit && (
        <figure class="rb-vehicle-photo">
          <img src={image} alt={v.name} loading="lazy" decoding="async" width={w?.image?.width} height={w?.image?.height} />
          <figcaption class="rb-muted">
            {credit.author && (
              <>
                {i.t('photoBy', { author: '' })}
                {credit.authorUrl ? (
                  <a href={credit.authorUrl} target="_blank" rel="noopener noreferrer">
                    {credit.author}
                  </a>
                ) : (
                  credit.author
                )}
                {' · '}
              </>
            )}
            {credit.licenseUrl ? (
              <a href={credit.licenseUrl} target="_blank" rel="noopener noreferrer">
                {credit.license}
              </a>
            ) : (
              credit.license
            )}
            {' · '}
            <a href={credit.fileUrl} target="_blank" rel="noopener noreferrer">
              Wikimedia Commons
            </a>
          </figcaption>
        </figure>
      )}
      {w && (
        <div class="rb-vehicle-wiki">
          {w.description && <p class="rb-muted">{w.description}</p>}
          {w.extract && <p>{w.extract}</p>}
          <p class="rb-muted">
            {w.extract && (
              <>
                {i.t('wikiText')},{' '}
                <a href={WIKI_LICENSE.url} target="_blank" rel="noopener noreferrer">
                  {WIKI_LICENSE.name}
                </a>
                {' · '}
              </>
            )}
            <a href={w.url} target="_blank" rel="noopener noreferrer">
              {i.t('moreWiki')}
            </a>
          </p>
        </div>
      )}
      <NearbyDetails load={nearby} />
      {v.sources.length > 0 && (
        <p class="rb-muted rb-vehicle-sources">
          {i.t('dataFrom')}:{' '}
          {v.sources.map((src, n) => (
            <span key={src.id}>
              {n > 0 && ' · '}
              <a href={src.url} target="_blank" rel="noopener noreferrer">
                {src.name}
              </a>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

/** Umgebung aus OpenStreetMap – eigener Abruf beim Aufklappen (erstes Mal langsam), Nachweis direkt darunter */
function NearbyDetails({ load }: { load: () => Promise<NearbyView> }) {
  const i = useI();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<NearbyView | null | 'failed'>(null);
  useEffect(() => {
    if (!open || data) return;
    let alive = true;
    load()
      .then((v) => alive && setData(v))
      .catch(() => alive && setData('failed'));
    return () => {
      alive = false;
    };
    // load ändert sich mit jedem Rendern der Karte – Abruf nur beim Aufklappen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, data]);
  return (
    <details class="rb-nearby" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary class="rb-muted">📍 {i.t('nearbyTitle')}</summary>
      {open && !data && <p class="rb-muted">{i.t('nearbyLoading')}</p>}
      {data === 'failed' && <p class="rb-muted">{i.t('nearbyFailed')}</p>}
      {data && data !== 'failed' && data.error && (
        <p class="rb-muted">
          {i.t('nearbyFailed')} ({data.error})
        </p>
      )}
      {data && data !== 'failed' && !data.error && (
        <>
          {data.items.length === 0 ? (
            <p class="rb-muted">{i.t('nearbyNone')}</p>
          ) : (
            <ul class="rb-nearby-list">
              {data.items.map((x) => (
                <li key={x.kind}>
                  <span aria-hidden="true">{x.icon}</span>
                  <a href={x.url} target="_blank" rel="noopener noreferrer">
                    {i.t(`nearby_${x.kind}` as Key)}
                    {x.name ? `: ${x.name}` : ''}
                  </a>
                  <span class="rb-muted">{x.distance} m</span>
                  {x.openingHours && <span class="rb-muted rb-nearby-hours">{x.openingHours}</span>}
                </li>
              ))}
            </ul>
          )}
          <p class="rb-muted">
            {i.t('nearbyHint')}{' '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
              {i.t('osmCredit')}
            </a>
          </p>
        </>
      )}
    </details>
  );
}

export interface StationPanelProps {
  /** lädt den Steckbrief (z. B. GET …/station) */
  load: () => Promise<StationView>;
  /** Adresse des Fotos */
  imageUrl: string;
  /** lädt die Umgebung (erst beim Aufklappen; beim ersten Mal langsam) */
  nearby: () => Promise<NearbyView>;
  lang?: Lang;
}

/** Bahnhofs-Steckbrief für andere Ansichten (z. B. Abfahrtstafel) – wie im Nerd-Modus der Reisebegleitung */
export function StationPanel({ load, imageUrl, nearby, lang = 'de' }: StationPanelProps) {
  const ctx = useMemo(() => ({ api: noApi, i: i18n(lang), shareUrl: defaultShareUrl }), [lang]);
  const [data, setData] = useState<StationView | null | 'failed' | 'none'>(null);
  useEffect(() => {
    let alive = true;
    load()
      .then((v) => alive && setData(v.wiki || v.facts.opened || v.facts.tracks ? v : 'none'))
      .catch((e) => alive && setData(e instanceof JourneyApiError && e.status === 404 ? 'none' : String(e?.message ?? e).includes('404') ? 'none' : 'failed'));
    return () => {
      alive = false;
    };
  }, [load]);
  return (
    <Ctx.Provider value={ctx}>
      <div class="rb-root rb-station-panel rb-small">
        {!data && <p class="rb-muted">{ctx.i.t('loading')}</p>}
        {data === 'failed' && <p class="rb-muted">{ctx.i.t('stationFailed')}</p>}
        {data === 'none' && <p class="rb-muted">{ctx.i.t('stationNone')}</p>}
        {data && typeof data === 'object' && <StationCard v={data} image={data.wiki?.image ? imageUrl : undefined} nearby={nearby} />}
      </div>
    </Ctx.Provider>
  );
}

// ---------- Autoreisen (ab 0.19.0) ----------

type Art = 'bahn' | 'auto';

/** zuletzt gewähltes Verkehrsmittel beim Anlegen (nur dieses Gerät) */
function useArt(): [Art, (a: Art) => void] {
  const [art, setArt] = useState<Art>(() => {
    try {
      return localStorage.getItem('rb-art') === 'auto' ? 'auto' : 'bahn';
    } catch {
      return 'bahn';
    }
  });
  return [
    art,
    (a) => {
      setArt(a);
      try {
        localStorage.setItem('rb-art', a);
      } catch {
        /* privat */
      }
    },
  ];
}

const TrainSvg = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="5" y="3" width="14" height="14" rx="3" />
    <path d="M5 11h14M9 21l2-4M15 21l-2-4" />
  </svg>
);
const CarSvg = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3 16v-3l2-5h14l2 5v3z" />
    <path d="M3 13h18" />
    <circle cx="7.5" cy="16.5" r="1.8" />
    <circle cx="16.5" cy="16.5" r="1.8" />
  </svg>
);

/** Umschalter Bahn | Auto (Platz für weitere, z. B. Flug) */
function ArtSwitch({ art, onChange }: { art: Art; onChange: (a: Art) => void }) {
  const i = useI();
  const b = (a: Art, icon: JSX.Element, label: string, exp = false) => (
    <button type="button" role="radio" aria-checked={art === a} onClick={() => onChange(a)}>
      {icon}
      {label}
      {exp && <span class="rb-beta rb-exp">{i.t('experimental')}</span>}
    </button>
  );
  return (
    <div class="rb-modes" role="radiogroup" aria-label={i.t('modeSwitch')}>
      {b('bahn', <TrainSvg />, i.t('modeRail'))}
      {b('auto', <CarSvg />, i.t('modeCar'), true)}
    </div>
  );
}

/** Dauer „4 h 05“ bzw. „25 min“ */
function dauer(min: number) {
  const m = Math.max(0, Math.round(min));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

/** Reise anlegen – Auto: Start und Ziel als Adresse/Ort, eine Route von Transitous */
function CarForm({ onDone, switcher }: { onDone: (saved: boolean) => void; switcher: JSX.Element }) {
  const { api, i } = useContext(Ctx);
  const [from, setFrom] = useState<StopHit | null>(null);
  const [to, setTo] = useState<StopHit | null>(null);
  const [time, setTime] = useState(localInput(new Date()));
  const [arriveBy, setArriveBy] = useState(false);
  const [result, setResult] = useState<{ planId: string; journeys: Journey[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  const label = (h: StopHit) => (h.place && h.kind === 'address' ? `${h.name}, ${h.place}` : h.name);

  async function search() {
    if (!from || !to) {
      setError('pickStops');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setResult(await api.planCar!({ from: from.id, to: to.id, fromName: label(from), toName: label(to), time: new Date(time).toISOString(), arriveBy }));
    } catch {
      setError('unavailable');
    } finally {
      setBusy(false);
    }
  }

  async function take() {
    if (!result) return;
    setBusy(true);
    try {
      await api.createTrip({ planId: result.planId, index: 0, ticket: 'other', dticket: false });
      onDone(true);
    } catch (e) {
      setError(e instanceof JourneyApiError && e.code === 'plan-expired' ? 'planExpired' : 'unavailable');
      setBusy(false);
    }
  }

  const j = result?.journeys[0];
  return (
    <form
      class="rb-new"
      onSubmit={(e) => {
        e.preventDefault();
        search();
      }}
    >
      <h3>{i.t('newTrip')}</h3>
      {switcher}
      <StopField label={i.t('from')} value={from} onChange={setFrom} places />
      <div class="rb-row">
        <span class="rb-spacer" />
        <button
          type="button"
          class="rb-btn rb-btn-small"
          aria-label={i.t('swap')}
          title={i.t('swap')}
          onClick={() => {
            setFrom(to);
            setTo(from);
          }}
        >
          ⇅
        </button>
      </div>
      <StopField label={i.t('to')} value={to} onChange={setTo} places />
      <div class="rb-row rb-wrap">
        <select value={arriveBy ? '1' : '0'} onChange={(e) => setArriveBy((e.target as HTMLSelectElement).value === '1')}>
          <option value="0">{i.t('depart')}</option>
          <option value="1">{i.t('arrive')}</option>
        </select>
        <input type="datetime-local" value={time} onInput={(e) => setTime((e.target as HTMLInputElement).value)} />
      </div>
      <p class="rb-muted rb-small">
        <span class="rb-beta rb-exp">{i.t('experimental')}</span> {i.t('carHint')}
      </p>
      <div class="rb-row">
        <button type="submit" class="rb-btn rb-primary" disabled={busy}>
          {busy ? i.t('searching') : i.t('carSearch')}
        </button>
        <button type="button" class="rb-btn" onClick={() => onDone(false)}>
          {i.t('cancel')}
        </button>
      </div>
      {error && <p class="rb-error rb-small">{i.t(error)}</p>}
      {result && !j && <p class="rb-muted">{i.t('carNoRoute')}</p>}
      {j && (
        <ul class="rb-results">
          <li class="rb-result rb-car-result">
            <div class="rb-result-times">
              <strong>
                {i.time(j.legs[0].from.plannedDeparture!)} → {i.time(j.legs[0].to.plannedArrival!)}
              </strong>
              <span class="rb-muted rb-small">
                {[i.t('carDrive', { d: dauer(carProgress(j).driveMin) }), j.legs[0].distanceM ? i.t('km', { n: Math.round(j.legs[0].distanceM / 1000) }) : '']
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
            <CarLine leg={j.legs[0]} />
            <button type="button" class="rb-btn rb-btn-small rb-primary" disabled={busy} onClick={take}>
              {i.t('take')}
            </button>
          </li>
        </ul>
      )}
      <Disclaimer />
    </form>
  );
}

/** Standard-Kacheln für die Autokarte (OpenStreetMap, Nutzungsregeln: Namensnennung, Referrer); null = nur Linie */
export const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

/** Breite eines Elements (für die Karte), ohne Messung 320 */
function useBreite(ref: { current: HTMLElement | null }) {
  const [w, setW] = useState(320);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mess = () => setW(Math.max(200, Math.round(el.clientWidth)));
    mess();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(mess);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/** Web-Mercator: Pixel bei Zoom z (256er-Kacheln) */
const merc = (p: [number, number], z: number): [number, number] => {
  const n = 256 * 2 ** z;
  const lat = (Math.max(-85, Math.min(85, p[0])) * Math.PI) / 180;
  return [((p[1] + 180) / 360) * n, ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n];
};

/**
 * Strecke auf einer Karte (ab 0.20.0; vorher nur Linie): OpenStreetMap-Kacheln als statisches Bild (kein Verschieben/Zoomen,
 * keine Zusatzbibliothek), darüber die Strecke, gefahrener Teil farbig, Auto an der geschätzten Position.
 * Kacheln kommen direkt vom Kachelserver (die App muss ihn in img-src erlauben); tiles = null → nur Linie.
 */
function CarLine({ leg, fraction = 0, pos, jams }: { leg: Leg; fraction?: number; pos?: [number, number]; jams?: CarJam[] }) {
  const { tiles = OSM_TILES, i } = useContext(Ctx);
  const ref = useRef<HTMLDivElement>(null);
  // unterwegs (Auto auf der Karte): Ausschnitt ~20 km um das Auto, sonst ganze Strecke (ab 0.23.0; Rückmeldung 2026-12-18:
  // auf der ganzen Strecke rückt das Auto pro Aktualisierung weniger als ein Pixel – wirkte für Betrachter wie stehengeblieben)
  const [ganz, setGanz] = useState(false);
  const umgebung = !!pos && !ganz;
  const W = useBreite(ref);
  const H = 190;
  const pad = 18;
  const pts = leg.shape?.length ? leg.shape : [[leg.from.stop.lat ?? 0, leg.from.stop.lon ?? 0] as [number, number], [leg.to.stop.lat ?? 0, leg.to.stop.lon ?? 0] as [number, number]];
  let z = 14;
  if (umgebung) {
    // Zoom, bei dem die Breite etwa 20 km zeigt (Meter je Pixel bei Web-Mercator: 156543 · cos(Breite) / 2^z)
    const mpp = 20_000 / W;
    z = Math.max(8, Math.min(14, Math.floor(Math.log2((156_543 * Math.cos((pos![0] * Math.PI) / 180)) / mpp))));
  } else {
    // größter Zoom, bei dem die ganze Strecke ins Feld passt
    for (; z > 2; z--) {
      const m = pts.map((p) => merc(p, z));
      const xs = m.map((q) => q[0]);
      const ys = m.map((q) => q[1]);
      if (Math.max(...xs) - Math.min(...xs) <= W - 2 * pad && Math.max(...ys) - Math.min(...ys) <= H - 2 * pad) break;
    }
  }
  const m = pts.map((p) => merc(p, z));
  const xs = m.map((q) => q[0]);
  const ys = m.map((q) => q[1]);
  const mitte = umgebung ? merc(pos!, z) : [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const left = mitte[0] - W / 2;
  const top = mitte[1] - H / 2;
  const all = m.map((q) => [q[0] - left, q[1] - top] as [number, number]);
  // gefahrener Teil nach Länge in der Zeichnung (genügt für die Anzeige)
  const seg = all.slice(1).map((p, n) => Math.hypot(p[0] - all[n][0], p[1] - all[n][1]));
  const total = seg.reduce((a, b) => a + b, 0);
  let rest = Math.min(1, Math.max(0, fraction)) * total;
  const done: [number, number][] = [all[0]];
  for (let n = 0; n < seg.length && rest > 0; n++) {
    if (rest >= seg[n]) {
      done.push(all[n + 1]);
      rest -= seg[n];
    } else {
      const t = rest / seg[n];
      done.push([all[n][0] + (all[n + 1][0] - all[n][0]) * t, all[n][1] + (all[n + 1][1] - all[n][1]) * t]);
      rest = 0;
    }
  }
  const str = (a: [number, number][]) => a.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const auto = pos ? ((q) => [q[0] - left, q[1] - top] as [number, number])(merc(pos, z)) : null;
  const a = all[0];
  const b = all[all.length - 1];
  const kacheln: { x: number; y: number; src: string }[] = [];
  if (tiles) {
    const max = 2 ** z;
    for (let tx = Math.floor(left / 256); tx <= Math.floor((left + W) / 256); tx++)
      for (let ty = Math.floor(top / 256); ty <= Math.floor((top + H) / 256); ty++)
        if (ty >= 0 && ty < max)
          kacheln.push({ x: tx * 256 - left, y: ty * 256 - top, src: tiles.replace('{z}', String(z)).replace('{x}', String(((tx % max) + max) % max)).replace('{y}', String(ty)) });
  }
  return (
    <div class={`rb-carmap${tiles ? '' : ' rb-carmap-ohne'}`} ref={ref} style={{ height: `${H}px` }}>
      {kacheln.map((k) => (
        <img src={k.src} alt="" loading="lazy" referrerpolicy="origin" style={{ left: `${k.x.toFixed(0)}px`, top: `${k.y.toFixed(0)}px` }} key={k.src} />
      ))}
      <svg class="rb-carline" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${leg.from.stop.name} → ${leg.to.stop.name}`}>
        <polyline points={str(all)} class="rb-carline-rest" />
        {fraction > 0 && <polyline points={str(done)} class="rb-carline-done" />}
        {jams
          ?.filter((x) => x.line.length >= 2)
          .map((x, n) => (
            <polyline points={str(x.line.map((q) => ((r) => [r[0] - left, r[1] - top] as [number, number])(merc(q, z))))} class={`rb-carline-stau rb-carline-stau-${x.kind}`} key={n} />
          ))}
        <circle cx={a[0]} cy={a[1]} r="6" class="rb-carline-start" />
        <circle cx={b[0]} cy={b[1]} r="6" class="rb-carline-ziel" />
        {auto && (
          <g class="rb-carline-auto" transform={`translate(${auto[0].toFixed(1)} ${auto[1].toFixed(1)})`}>
            <circle r="12" class="rb-carline-puls" />
            <circle r="9" />
            <g transform="translate(-6 -6) scale(0.5)">
              <path d="M3 16v-3l2-5h14l2 5v3z M3 13h18" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round" />
            </g>
          </g>
        )}
      </svg>
      {pos && (
        <button type="button" class="rb-carmap-zoom" onClick={() => setGanz(!ganz)}>
          {i.t(ganz ? 'carMapNear' : 'carMapAll')}
        </button>
      )}
      {tiles && (
        <a class="rb-carmap-osm" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
          © OpenStreetMap
        </a>
      )}
    </div>
  );
}

/** Stand einer Autoreise: Zeiten, Strecke mit geschätzter Position, Knöpfe (nur wer bearbeiten darf) */
function CarStatus({ trip, canEdit, onChanged }: { trip: AnyTrip; canEdit: boolean; onChanged: () => void }) {
  const { api, i, cabrio } = useContext(Ctx);
  const [busy, setBusy] = useState(false);
  const j = trip.journey;
  const leg = j.legs[0];
  const p = carProgress(j, Date.now());
  const roof = j.car?.roof ?? 'auto';
  async function act(a: CarAction) {
    if (!api.car) return;
    setBusy(true);
    try {
      await api.car(trip.id, a);
      onChanged();
    } finally {
      setBusy(false);
    }
  }
  const restMin = (Date.parse(p.arriveAt) - Date.now()) / 60_000;
  const zeile =
    p.phase === 'before'
      ? i.t('carBefore', { when: when(i, p.departAt) })
      : p.phase === 'riding'
        ? i.t('carRiding', { rest: dauer(restMin), time: i.time(p.arriveAt) })
        : p.phase === 'paused'
          ? p.pausePlace
            ? i.t('carPausedAt', { place: p.pausePlace, time: i.time(p.pausedSince!), arr: i.time(p.arriveAt) })
            : i.t('carPaused', { time: i.time(p.pausedSince!), arr: i.time(p.arriveAt) })
          : i.t('carArrived', { time: i.time(p.arriveAt) });
  const km = (m: number) => Math.round(m / 1000);
  // Verkehrslage (ab 0.24.0, nur mit echter Position und Verkehrsquelle der App)
  const tr = p.traffic;
  const vorne = tr?.next && !(tr.inJam && tr.next.kind === 'jam' && tr.next.fromM <= 300) ? tr.next : undefined;
  const verkehr = tr
    ? [
        tr.inJam ? i.t('carInJam') : '',
        tr.delayMin > 0 ? i.t('carDelay', { n: tr.delayMin }) : '',
        vorne
          ? i.t(vorne.delayMin > 0 ? 'carJamAhead' : 'carJamAheadNoDelay', {
              kind: i.t(`jamKind_${vorne.kind}`),
              km: Math.max(1, km(vorne.fromM)),
              len: Math.max(1, km(vorne.lengthM)),
              n: vorne.delayMin,
            })
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  return (
    <div class="rb-car">
      <p class="rb-car-line">
        <span class="rb-beta rb-exp" title={i.t('carExperimental')}>
          {i.t('experimental')}
        </span>{' '}
        <strong>{zeile}</strong>
      </p>
      {verkehr && <p class={`rb-small rb-car-verkehr${tr?.inJam || (tr?.delayMin ?? 0) >= 5 ? ' rb-car-stau' : ''}`}>{verkehr}</p>}
      <p class="rb-muted rb-small">
        {[p.totalM ? i.t('carDone', { done: km(p.doneM), total: km(p.totalM) }) : '', p.pauseMin > 0 ? i.t('carPauseSum', { n: p.pauseMin }) : '', p.phase === 'paused' && p.pauseAuto ? i.t('carPauseAuto') : '', p.phase === 'arrived' ? '' : p.liveAt ? i.t('carLiveAt', { time: i.time(p.liveAt) }) : i.t('carEstimated'), tr ? i.t('carTrafficSource', { src: tr.source }) : '']
          .filter(Boolean)
          .join(' · ')}
      </p>
      <CarLine leg={leg} fraction={p.fraction} pos={p.phase === 'arrived' ? undefined : p.pos} jams={tr ? j.car?.traffic?.jams : undefined} />
      {canEdit && api.car && (
        <div class="rb-row rb-wrap">
          {p.phase === 'before' && (
            <button type="button" class="rb-btn rb-btn-small rb-primary" disabled={busy} onClick={() => act('start')}>
              {i.t('carStart')}
            </button>
          )}
          {p.phase === 'riding' && (
            <button type="button" class="rb-btn rb-btn-small" disabled={busy} onClick={() => act('pause')}>
              ☕ {i.t('carPause')}
            </button>
          )}
          {p.phase === 'paused' && (
            <button type="button" class="rb-btn rb-btn-small rb-primary" disabled={busy} onClick={() => act('resume')}>
              {i.t('carResume')}
            </button>
          )}
          <span class="rb-spacer" />
          {cabrio && p.phase !== 'arrived' && (
            <div class="rb-modes rb-modes-klein" role="radiogroup" aria-label={i.t('carRoof')}>
              <span class="rb-muted rb-small">{i.t('carRoof')}</span>
              {(['auto', 'open', 'closed'] as const).map((r) => (
                <button type="button" role="radio" aria-checked={roof === r} disabled={busy} onClick={() => act(r === 'auto' ? 'roof-auto' : r === 'open' ? 'roof-open' : 'roof-closed')} key={r}>
                  {i.t(r === 'auto' ? 'roofAuto' : r === 'open' ? 'roofOpen' : 'roofClosed')}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
