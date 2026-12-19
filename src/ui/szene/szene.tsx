/**
 * Reiseszene neben der Reise (ab 0.18.0, vorher nur im Dashboard): leicht animierte Illustration zu Phase und Verkehrsmittel.
 *
 * Nur wenn die Fläche breit genug ist (Querformat, ab ~860 px – iPads quer, Desktop): rechts ein Drittel, siehe MitSzene.
 * Welche Szene (Phase aus progress(), Verkehrsmittel aus Leg.mode):
 * - keine Reise bzw. noch nicht Zeit zum Losgehen / angekommen → Depot, schlafende Fahrzeuge (ohne Figur)
 * - vor der ersten Abfahrt: ab Abfahrt − (Fußweg + 5 min) Fußweg (pauschal 10 min), die letzten 3 min Warten
 * - Fußweg und Warten nach dem Verkehrsmittel der nächsten Fahrt: Zug → Bahnhof/Bahnsteig, Tram/U-Bahn → Tram-Haltestelle,
 *   Bus/Fernbus → Bushaltestelle; mit Wartenden aus dem Figurenkatalog
 * - unterwegs: Fernverkehr, Nahverkehr, Straßenbahn, Bus – mit Mitreisenden, Landschaft/Stadt hinter den Fenstern
 * - keine Reise angelegt (ab 0.23.2): Depot mit Zügen, Tram, Bus und dem schlafenden Auto (eigenes bzw. Alex')
 * - Auto (ab 0.19.0): schläft (bis zur Abfahrt, ab 0.21.2 ohne Zeitgrenze; nach dem Entladen wieder, solange die Reise in der Liste steht), beladen (letzte 10 min), Fahrt (Band Autobahn), Stau, Pause, entladen
 *   (bis 15 min nach Ankunft); eigene Figur im Auto der App (Fahrt/Stau nach Dach offen/zu), Alex im neutralen Auto
 * Figur: „neutral“ (Alex, Bilder im Paket) oder „eigene“ (Bilder der einbindenden App über `bilder`, Schlüssel mit `-eigene-`;
 * fehlt ein Bild, wird Alex genommen). Welche Figur zu einer Reise gehört, entscheidet die App (`figurFuer`).
 * Bilder: mit Codex erzeugt, Originale und Prompts in einem privaten Repo des Autors; hier WebP-Ableitungen.
 */
import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { progress } from '../../core/progress.ts';
import { carProgress, isCarJourney } from '../../core/car.ts';
import type { Journey, Leg } from '../../core/types.ts';
import type { Boarding } from '../../core/boarding.ts';
import type { JourneyData } from '../JourneyView.tsx';
import { i18n, type Lang } from '../i18n.ts';

const intern = import.meta.glob('./bilder/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

/** Bild-URL: erst die der App (bilder), dann die des Pakets; „eigene“ ohne Bild → Alex (ohne Koffer) */
function holeBild(name: string, extra?: Record<string, string>): string | undefined {
  const x = extra?.[name] ?? intern[`./bilder/${name}.webp`];
  if (x) return x;
  if (name.includes('-eigene-')) return holeBild(name.replace('-eigene-', '-alex-').replace(/-koffer$/, ''), extra);
  return undefined;
}

/** Welche Figur gehört zu einer Reise? eigene = Bilder der App, neutral = Alex */
export type Figurart = 'eigene' | 'neutral';

export type Fahrzeug = 'fernverkehr' | 'nahverkehr' | 'tram' | 'bus';
type Figur = `${'eigene' | 'alex'}-${Saison}`;
export type Saison = 'winter' | 'sommer';

/** Fußweg zum Start, pauschal (später einstellbar) */
export const FUSSWEG_MIN = 10;
const PUFFER_MIN = 5;
const BAHNSTEIG_MIN = 3;

export const GRUPPEN: Record<Fahrzeug, string[]> = {
  fernverkehr: ['sekt', 'jogger', 'business'],
  nahverkehr: ['mamil', 'jugendliche', 'pendler'],
  tram: ['dame-hund', 'pendlerin', 'jugendliche', 'punk'],
  bus: ['pendler', 'herbert', 'punk', 'herr-hund'],
};

/** Lage der Anzeige „Nächster Halt“ und des Bands hinter den Fenstern (Prozent des Bildes 1024 × 1536) */
const FZ: Record<Fahrzeug, { anzeige: [number, number, number, number]; band: [number, number]; draussen: 'land' | 'stadt'; tempo: number; fenster: Fenster }> = {
  fernverkehr: { anzeige: [40, 14.8, 43.9, 4.1], band: [17, 45], draussen: 'land', tempo: 40, fenster: { links: 50 } },
  nahverkehr: { anzeige: [43, 26.4, 24.4, 5.5], band: [10, 52], draussen: 'land', tempo: 60, fenster: { links: 50, rechts: 50 } },
  tram: { anzeige: [33.2, 15.6, 44.4, 5.9], band: [13, 53], draussen: 'stadt', tempo: 90, fenster: { links: 50, rechts: 50 } },
  bus: { anzeige: [31.7, 14.6, 42.7, 9.8], band: [6, 50], draussen: 'stadt', tempo: 75, fenster: { links: 37, rechts: 65, hinten: [37, 65, 28, 46] } },
};

/**
 * Wo die Fenster liegen (Prozent der Bildbreite/-höhe, vermessen an den grünen Scheiben 2026-12-17): links bis x %, rechts ab x %,
 * hinten [x0, x1, y0, y1]. Wir sitzen der Figur gegenüber, sie (und bei Auto der Fahrer) fährt auf uns zu – draußen läuft die
 * Landschaft also in allen Scheiben von vorn nach hinten in die Tiefe: links vom linken Rand zur Mitte, rechts gespiegelt,
 * hinten wird sie kleiner (Wunsch Christian 2026-12-17: „so wie in der Realität“).
 */
interface Fenster {
  links: number;
  rechts?: number;
  hinten?: [number, number, number, number];
}

/** Landschaft hinter den Scheiben, je Fensterbereich in die Tiefe laufend (Bahn, Tram, Bus, Auto) */
function Draussen({
  src,
  heck,
  fp = 45,
  strasse,
  winter = false,
  band: [top, hoehe],
  tempo,
  fenster,
}: {
  src: string | undefined;
  heck?: string;
  fp?: number;
  /** Rückblick: perspektivische Fahrbahn, die zum Horizont wegläuft (ab 0.22.1); fehlt = Bild steht (z. B. Stau) */
  strasse?: 'autobahn' | 'stadt';
  winter?: boolean;
  band: [number, number];
  tempo: number;
  fenster: Fenster;
}) {
  const ursprung = `50% ${top + hoehe / 2}%`;
  const ebene = (
    <div class="rs-band" style={{ top: `${top}%`, height: `${hoehe}%`, animationDuration: `${tempo}s` }}>
      <img src={src} alt="" />
      <img src={src} alt="" />
    </div>
  );
  return (
    <div class="rs-draussen">
      {fenster.hinten && (
        <div
          class="rs-heck"
          style={{
            left: `${fenster.hinten[0]}%`,
            width: `${fenster.hinten[1] - fenster.hinten[0]}%`,
            top: `${fenster.hinten[2]}%`,
            height: `${fenster.hinten[3] - fenster.hinten[2]}%`,
            // Fluchtpunkt (Höhe des Horizonts im Rückblick-Bild, Prozent)
            '--rs-fp': `${fp}%`,
          }}
        >
          {/* Himmel, Horizont, ferne Landschaft stehen (wie in echt); darunter läuft die Fahrbahn zum Horizont weg */}
          <img src={heck ?? src} alt="" />
          {strasse && (
            <div class="rs-strasse-raum">
              <div class={`rs-strasse rs-strasse-${strasse}${winter ? ' rs-strasse-winter' : ''}`} />
            </div>
          )}
        </div>
      )}
      {fenster.links > 0 && (
        <div class="rs-seite" style={{ perspectiveOrigin: ursprung, '--rs-bis': `${fenster.links}%` }}>
          {ebene}
        </div>
      )}
      {fenster.rechts !== undefined && (
        // gespiegelt: im eigenen Koordinatensystem ist das der linke Teil
        <div class="rs-seite rs-seite-rechts" style={{ perspectiveOrigin: ursprung, '--rs-bis': `${100 - fenster.rechts}%` }}>
          {ebene}
        </div>
      )}
    </div>
  );
}

/**
 * Wo gewartet wird bzw. wohin der Fußweg führt : nach dem Verkehrsmittel der nächsten Fahrt –
 * Zug → Bahnhof/Bahnsteig, Straßenbahn und U-Bahn → Tram-Haltestelle, Bus und Fernbus → Bushaltestelle. Auch beim Umstieg vom Zug zu
 * Bus/Tram ist es der Fußweg zur Haltestelle (kein Bahnhofsvorplatz). An Bahnsteig und Haltestellen je Fahrt fest eine Gruppe Wartender
 * aus dem Figurenkatalog oder keine.
 */
export type Ort = 'bahn' | 'tram' | 'bus';
const ORT: Record<Ort, { warten: string; fussweg: string; tafel: [number, number, number, number]; uhr: boolean; gruppen: string[] }> = {
  bahn: { warten: 'bahnsteig', fussweg: 'fussweg', tafel: [12.5, 30.6, 58.5, 9.6], uhr: true, gruppen: ['mamil', 'jugendliche', 'pendler'] },
  tram: { warten: 'tram-haltestelle', fussweg: 'fussweg-tram', tafel: [10.8, 23.8, 48.5, 9.8], uhr: false, gruppen: ['dame-hund', 'punk', 'jugendliche'] },
  bus: { warten: 'bushaltestelle', fussweg: 'fussweg-bus', tafel: [29.2, 16.2, 32, 6.2], uhr: false, gruppen: ['herbert', 'herr-hund', 'pendler'] },
};

export function ortVon(mode: Leg['mode']): Ort {
  const fz = fahrzeug(mode);
  return fz === 'tram' ? 'tram' : fz === 'bus' ? 'bus' : 'bahn';
}

/** nächste Fahrt ab Abschnitt i (Fußwege übersprungen) */
function naechsteFahrt(j: Journey, i: number): Leg | undefined {
  for (let k = i; k < j.legs.length; k++) if (j.legs[k].kind !== 'walk') return j.legs[k];
  return undefined;
}

export type Szene =
  /** mitAuto: Depot mit dem schlafenden Auto (sonst nur, wenn keine Reise angelegt ist; ab 0.25.0 auch für die Demo) */
  | { art: 'depot'; mitAuto?: boolean }
  /** ort: wohin es geht bzw. wo gewartet wird – nach dem Verkehrsmittel der nächsten Fahrt  */
  | { art: 'fussweg'; ort: Ort; abfahrt: string; min: number; koffer?: boolean }
  | { art: 'bahnsteig'; ort: Ort; gleis?: string; linie?: string; ziel?: string; abfahrt: string; min: number; koffer?: boolean; gruppe: string | null }
  /** faehrt: zwischen tatsächlicher Abfahrt und Ankunft und nicht gerade an einem Zwischenhalt  */
  | { art: 'fahrt'; fz: Fahrzeug; halt?: string; gruppe: string | null; faehrt: boolean }
  /** Autoreise; zeit = Abfahrt (vorher), Ankunft (unterwegs/danach) bzw. Pausenbeginn; dach nur für die eigene Figur */
  | { art: 'auto'; zustand: AutoZustand; zeit: string; min?: number; km?: number; dach?: Dach; halt?: string };

export type AutoZustand = 'schlaeft' | 'beladen' | 'fahrt' | 'stau' | 'pause' | 'entladen';
export type Dach = 'offen' | 'zu';
const AUTO_BELADEN_MIN = 10;
const AUTO_ENTLADEN_MIN = 15;
/** Auto: Fenster vermessen (206 CC zu/offen, Alex' Kompaktwagen fast gleich): Seitenscheiben 0–13 % und 87–100 %, Heckscheibe 31–65 % */
const AUTO_FENSTER: Record<'zu' | 'offen', { band: [number, number]; fenster: Fenster }> = {
  zu: { band: [16, 32], fenster: { links: 30, rechts: 70, hinten: [30, 70, 26, 42] } },
  // offen: ein einziger Rückblick über die ganze offene Fläche (auch hinter dem Windschott-Netz), keine Seitenbänder (2026-12-17)
  offen: { band: [2, 46], fenster: { links: 0, hinten: [0, 100, 0, 62] } },
};

function autoSzene(j: Journey, now: number): Szene {
  const p = carProgress(j, now);
  const roof = j.car?.roof;
  const dach: Dach | undefined = roof === 'open' ? 'offen' : roof === 'closed' ? 'zu' : undefined;
  const bis = (iso: string) => Math.max(0, Math.round((ms(iso) - now) / 60_000));
  const km = p.totalM ? Math.round((p.totalM - p.doneM) / 1000) : undefined;
  if (p.phase === 'before') {
    const min = (ms(p.departAt) - now) / 60_000;
    // vor einer Autoreise schläft das Auto statt des Depots – egal wie weit die Abfahrt weg ist (Wunsch Christian 2026-12-17)
    return { art: 'auto', zustand: min > AUTO_BELADEN_MIN ? 'schlaeft' : 'beladen', zeit: p.departAt, min: bis(p.departAt), dach };
  }
  if (p.phase === 'paused') return { art: 'auto', zustand: 'pause', zeit: p.pausedSince!, km, dach, halt: p.pausePlace };
  if (p.phase === 'riding') return { art: 'auto', zustand: p.traffic?.inJam ? 'stau' : 'fahrt', zeit: p.arriveAt, min: bis(p.arriveAt), km, dach };
  if (now < ms(p.arriveAt) + AUTO_ENTLADEN_MIN * 60_000) return { art: 'auto', zustand: 'entladen', zeit: p.arriveAt, dach };
  // danach schläft das Auto (statt Depot), solange die Reise in der Liste steht (Wunsch Christian 2026-12-18)
  return { art: 'auto', zustand: 'schlaeft', zeit: '' };
}

export function fahrzeug(mode: Leg['mode']): Fahrzeug {
  if (mode === 'highspeed' || mode === 'longdistance' || mode === 'night') return 'fernverkehr';
  if (mode === 'tram' || mode === 'subway') return 'tram';
  if (mode === 'bus' || mode === 'coach') return 'bus';
  return 'nahverkehr';
}

const ms = (iso?: string) => (iso ? Date.parse(iso) : NaN);
const dep = (l: Leg) => l.from.departure ?? l.from.plannedDeparture ?? '';
const arr = (l: Leg) => l.to.arrival ?? l.to.plannedArrival ?? '';

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** je Fahrt fest eine Gruppe Mitreisender oder keine */
export function gruppeFuer(tripId: string, legIndex: number, fz: Fahrzeug): string | null {
  const g = GRUPPEN[fz];
  const i = hash(`${tripId}:${legIndex}`) % (g.length + 1);
  return i < g.length ? g[i] : null;
}

/**
 * Bewegt sich das Fahrzeug gerade? Erst ab der tatsächlichen Abfahrt (Echtzeit, sonst Plan) – nicht schon nach dem Check-in –,
 * bis zur Ankunft, und nicht während der Haltezeit an Zwischenhalten.
 */
export function faehrtGerade(l: Leg, now: number): boolean {
  const ab = ms(dep(l));
  const an = ms(arr(l));
  if (!(now >= ab && now < an)) return false;
  for (const s of l.stopovers) {
    const a = ms(s.arrival ?? s.plannedArrival);
    const d = ms(s.departure ?? s.plannedDeparture);
    if (Number.isFinite(a) && Number.isFinite(d) && now >= a && now < d) return false;
  }
  return true;
}

function bahnsteig(l: Leg, now: number, tripId: string, legIndex: number): Szene {
  const abfahrt = dep(l);
  const ort = ortVon(l.mode);
  const g = ORT[ort].gruppen;
  const i = hash(`${tripId}:${legIndex}:warten`) % (g.length + 1);
  return {
    art: 'bahnsteig',
    ort,
    gruppe: i < g.length ? g[i] : null,
    gleis: l.from.track ?? l.from.plannedTrack,
    linie: l.line,
    ziel: l.headsign ?? l.to.stop.name,
    abfahrt,
    min: Math.max(0, Math.round((ms(abfahrt) - now) / 60_000)),
  };
}

/** Längere Reise (Fernverkehr dabei oder ≥ 3 h): die eigene Figur hat neben dem Rucksack einen kleinen Rollkoffer dabei (Wunsch 2026-12-16) */
export function langeReise(j: Journey): boolean {
  const legs = j.legs;
  if (legs.some((l) => l.kind !== 'walk' && fahrzeug(l.mode) === 'fernverkehr')) return true;
  const ab = ms(legs[0] ? dep(legs[0]) : undefined);
  const an = ms(legs.length ? arr(legs[legs.length - 1]) : undefined);
  return Number.isFinite(ab) && Number.isFinite(an) && an - ab >= 3 * 3600_000;
}

/** Szene für eine Reise zum Zeitpunkt now (reine Funktion, ohne Bilder) */
export function szeneFuer(trip: { id: string; journey: Journey; boarding?: Boarding }, now = Date.now()): Szene {
  const s = szeneOhneKoffer(trip, now);
  return s.art === 'fussweg' || s.art === 'bahnsteig' ? { ...s, koffer: langeReise(trip.journey) } : s;
}

function szeneOhneKoffer(trip: { id: string; journey: Journey; boarding?: Boarding }, now: number): Szene {
  const j = trip.journey;
  if (isCarJourney(j)) return autoSzene(j, now);
  const ph = progress(j, now, trip.boarding).phase;
  if (ph.kind === 'arrived') return { art: 'depot' };
  if (ph.kind === 'before') {
    const l = j.legs[ph.legIndex];
    const min = (ms(ph.departsAt) - now) / 60_000;
    // beginnt die Verbindung selbst mit einem Fußweg, gilt dessen Dauer
    const walk = j.legs.slice(0, ph.legIndex).reduce((s, x) => s + (x.walkMin ?? 0), 0) || FUSSWEG_MIN;
    if (min > walk + PUFFER_MIN) return { art: 'depot' };
    if (min > BAHNSTEIG_MIN) return { art: 'fussweg', ort: ortVon(l.mode), abfahrt: ph.departsAt, min: Math.round(min) };
    return bahnsteig(l, now, trip.id, ph.legIndex);
  }
  if (ph.kind === 'riding') {
    const l = j.legs[ph.legIndex];
    if (l.kind === 'walk') {
      const n = naechsteFahrt(j, ph.legIndex);
      return { art: 'fussweg', ort: n ? ortVon(n.mode) : 'bahn', abfahrt: arr(l), min: Math.max(0, Math.round((ms(arr(l)) - now) / 60_000)) };
    }
    const fz = fahrzeug(l.mode);
    return { art: 'fahrt', fz, halt: ph.next?.stop.name, gruppe: gruppeFuer(trip.id, ph.legIndex, fz), faehrt: faehrtGerade(l, now) };
  }
  // Umstieg (bzw. Fußweg am Ende)
  const next = j.legs[ph.legIndex];
  if (!next || next.kind === 'walk') {
    const n = naechsteFahrt(j, ph.legIndex);
    return { art: 'fussweg', ort: n ? ortVon(n.mode) : 'bahn', abfahrt: ph.departsAt, min: Math.max(0, Math.round((ms(ph.departsAt) - now) / 60_000)) };
  }
  let prevRide = ph.legIndex - 1;
  while (prevRide >= 0 && j.legs[prevRide].kind === 'walk') prevRide--;
  const walk = j.legs.slice(prevRide + 1, ph.legIndex).reduce((s, x) => s + (x.walkMin ?? 0), 0);
  const ankunft = prevRide >= 0 ? ms(arr(j.legs[prevRide])) : NaN;
  if (walk >= 5 && Number.isFinite(ankunft) && now < ankunft + walk * 60_000)
    return { art: 'fussweg', ort: ortVon(next.mode), abfahrt: ph.departsAt, min: Math.max(0, Math.round((ms(ph.departsAt) - now) / 60_000)) };
  return bahnsteig(next, now, trip.id, ph.legIndex);
}

interface Kandidat {
  id: string;
  journey: Journey;
  boarding?: Boarding;
  scope: string;
}

/** welche Reise die Szene zeigt: eigene vor geteilten, die erste mit einer Szene außer Depot */
export function waehleReise(d: JourneyData | null, scope: string, now = Date.now()): { k: Kandidat; s: Szene } | null {
  if (!d) return null;
  const alle: Kandidat[] = [
    ...d.trips.map((tr) => ({ id: tr.id, journey: tr.journey, boarding: tr.boarding, scope })),
    ...d.viewing.map((v) => ({ id: `${v.scope}:${v.trip.id}`, journey: v.trip.journey, boarding: v.trip.boarding, scope: v.scope })),
  ];
  for (const k of alle) {
    const s = szeneFuer(k, now);
    if (s.art !== 'depot') return { k, s };
  }
  return null;
}

/**
 * Figur je Bereich, für alle Szenen-Instanzen gemerkt (nach dem Remount nicht erst wieder „neutral“) – je Abfrage-Funktion:
 * liefert die App eine neue Funktion (z. B. sobald ihre Bilder geladen sind), wird neu gefragt (Fehler 0.22.2–0.23.2: ein früher
 * „neutral“-Wert blieb hängen, reise.christianender.com zeigte Alex statt der eigenen Figur).
 */
type FigurFrage = (scope: string) => Figurart | Promise<Figurart>;
const figurCaches = new WeakMap<FigurFrage, Map<string, Figurart>>();
function figurCache(f: FigurFrage): Map<string, Figurart> {
  let c = figurCaches.get(f);
  if (!c) figurCaches.set(f, (c = new Map()));
  return c;
}

/** null = noch unbekannt (dann zeigt die Szene noch nichts statt kurz Alex bzw. das falsche Auto, 2026-12-17) */
function useFigur(scope: string | null, figurFuer?: (scope: string) => Figurart | Promise<Figurart>): Figurart | null {
  const sofort = !scope || !figurFuer ? 'neutral' : (figurCache(figurFuer).get(scope) ?? null);
  const [f, setF] = useState<Figurart | null>(sofort);
  useEffect(() => {
    if (!scope || !figurFuer) return setF('neutral');
    const c = figurCache(figurFuer).get(scope);
    if (c) return setF(c);
    setF(null);
    let alive = true;
    Promise.resolve(figurFuer(scope))
      .then((r) => {
        figurCache(figurFuer).set(scope, r);
        if (alive) setF(r);
      })
      .catch(() => alive && setF('neutral'));
    return () => {
      alive = false;
    };
  }, [scope, figurFuer]);
  // im selben Durchlauf schon richtig, wenn der Bereich wechselt und die Figur bekannt ist
  return scope && figurFuer ? (figurCache(figurFuer).get(scope) ?? f) : 'neutral';
}

/** Jahreszeit der Kleidung: von der App vorgegeben (z. B. nach Außentemperatur), sonst Juni–August Sommer */
function saisonNachMonat(): Saison {
  const m = new Date().getMonth();
  return m >= 5 && m <= 7 ? 'sommer' : 'winter';
}

/**
 * Kategorien des Demomodus (ab 0.25.1, Wunsch Christian 2026-12-19): Person › Jahreszeit › ÖP(N)V/Zug bzw. Auto. Die Pfeile
 * blättern nur innerhalb der Kategorie; das Depot mit dem schlafenden Auto gehört zu beiden.
 */
export type DemoKategorie = 'oepnv' | 'auto';
export const DEMO_KATEGORIEN: DemoKategorie[] = ['oepnv', 'auto'];

export interface DemoSzene {
  kategorie: DemoKategorie;
  s: Szene;
}

/**
 * Alle Szenen zum Durchschalten (Demomodus, nur Admin, nur dieses Gerät), nach Kategorie. Person (eigene Figur/Alex) und Jahreszeit
 * stellt der Demomodus separat um – so ist jedes Bild erreichbar, ohne dass die Liste sich vervierfacht (Hinweis Christian 2026-12-19:
 * im Winter fehlten die Sommerbilder, Alex, Depot mit Auto und die Koffer an Tram/Bus).
 */
export function demoKatalog(now = Date.now()): DemoSzene[] {
  const in8 = new Date(now + 8 * 60_000).toISOString();
  const in2 = new Date(now + 2 * 60_000).toISOString();
  const oe: Szene[] = [{ art: 'depot' }, { art: 'depot', mitAuto: true }];
  const warten: Record<Ort, [string, string]> = { bahn: ['RE 60', 'Frankfurt (Main) Hbf'], tram: ['8', 'Alsbach'], bus: ['K55', 'Ober-Ramstadt'] };
  for (const ort of ['bahn', 'tram', 'bus'] as Ort[]) {
    // Koffer (längere Reise) gibt es nur für die eigene Figur; bei Alex sieht die Szene gleich aus
    oe.push({ art: 'fussweg', ort, abfahrt: in8, min: 8 }, { art: 'fussweg', ort, abfahrt: in8, min: 8, koffer: true });
    const gleis = ort === 'bahn' ? '7' : undefined;
    oe.push({ art: 'bahnsteig', ort, gleis, linie: warten[ort][0], ziel: warten[ort][1], abfahrt: in2, min: 2, koffer: true, gruppe: null });
    for (const g of [null, ...ORT[ort].gruppen]) oe.push({ art: 'bahnsteig', ort, gleis, linie: warten[ort][0], ziel: warten[ort][1], abfahrt: in2, min: 2, gruppe: g });
  }
  const halte: Record<Fahrzeug, string> = { fernverkehr: 'Frankfurt (Main) Flughafen', nahverkehr: 'Langen (Hess)', tram: 'Luisenplatz', bus: 'Bahnhof' };
  for (const fz of Object.keys(GRUPPEN) as Fahrzeug[]) for (const g of [null, ...GRUPPEN[fz]]) oe.push({ art: 'fahrt', fz, halt: halte[fz], gruppe: g, faehrt: true });
  const in3h = new Date(now + 3 * 3600_000).toISOString();
  const auto: Szene[] = [
    { art: 'depot', mitAuto: true },
    { art: 'auto', zustand: 'schlaeft', zeit: new Date(now + 90 * 60_000).toISOString(), min: 90 },
    { art: 'auto', zustand: 'beladen', zeit: in8, min: 8 },
    { art: 'auto', zustand: 'fahrt', zeit: in3h, min: 180, km: 280, dach: 'zu' },
    { art: 'auto', zustand: 'fahrt', zeit: in3h, min: 180, km: 280, dach: 'offen' },
    { art: 'auto', zustand: 'stau', zeit: in3h, min: 195, km: 240, dach: 'zu' },
    { art: 'auto', zustand: 'stau', zeit: in3h, min: 195, km: 240, dach: 'offen' },
    { art: 'auto', zustand: 'pause', zeit: new Date(now - 12 * 60_000).toISOString(), km: 150, halt: 'Rastanlage Gräfenhausen West' },
    { art: 'auto', zustand: 'entladen', zeit: new Date(now - 3 * 60_000).toISOString() },
    { art: 'auto', zustand: 'schlaeft', zeit: '' },
  ];
  return [...oe.map((s): DemoSzene => ({ kategorie: 'oepnv', s })), ...auto.map((s): DemoSzene => ({ kategorie: 'auto', s }))];
}

/** Nur die Szenen (bis 0.24.x die Demo-Liste; das Depot mit Auto steht hier zweimal) */
export function demoSzenen(now = Date.now()): Szene[] {
  return demoKatalog(now).map((d) => d.s);
}

/** Demo: Figur fest auf Alex (stabile Funktion, damit der Figur-Zwischenspeicher greift) */
const nurAlex = (): Figurart => 'neutral';

/** Hat die App eigene Bilder? Dann lässt sich im Demomodus zwischen eigener Figur und Alex umschalten */
const hatEigene = (bilder?: Record<string, string>) => !!bilder && Object.keys(bilder).some((k) => k.includes('-eigene-'));

/** Zustand des Demomodus, gemeinsam für die Szene rechts (breit) und unter der Reise (schmal) */
function useDemo(saisonVorgabe?: Saison) {
  const katalog = useMemo(() => demoKatalog(), []);
  const [kat, setKat] = useState<DemoKategorie>('oepnv');
  const [pos, setPos] = useState<number | null>(null);
  const [saison, setSaison] = useState<Saison | null>(null);
  const [alex, setAlex] = useState(false);
  const liste = useMemo(() => katalog.filter((d) => d.kategorie === kat).map((d) => d.s), [katalog, kat]);
  const n = liste.length;
  return {
    an: pos !== null,
    /** Position in der Kategorie (0-basiert) */
    pos: pos ?? 0,
    n,
    szene: pos === null ? null : liste[Math.min(pos, n - 1)],
    kat,
    saison: saison ?? saisonVorgabe ?? saisonNachMonat(),
    alex,
    start: () => setPos(0),
    stop: () => setPos(null),
    vor: () => setPos(((pos ?? -1) + 1) % n),
    zurueck: () => setPos(((pos ?? 0) + n - 1) % n),
    setKat: (k: DemoKategorie) => {
      if (k === kat) return;
      setKat(k);
      setPos(0);
    },
    setSaison: (s: Saison) => setSaison(s),
    setAlex,
  };
}
type Demo = ReturnType<typeof useDemo>;

/** Umschalter aus zwei Knöpfen (aktiver hervorgehoben) */
function Wahl<T extends string>({ label, wert, optionen, setze }: { label: string; wert: T; optionen: [T, string, string?][]; setze: (v: T) => void }) {
  return (
    <span class="rs-wahl" role="group" aria-label={label}>
      {optionen.map(([v, text, titel]) => (
        <button key={v} type="button" class={v === wert ? 'an' : undefined} aria-pressed={v === wert} title={titel} aria-label={titel} onClick={() => setze(v)}>
          {text}
        </button>
      ))}
    </span>
  );
}

/** Demo-Einstellungen in der Reihenfolge Person › Jahreszeit › Kategorie, dahinter die Position in der Kategorie */
function DemoOptionen({ d, t, eigene }: { d: Demo; t: ReturnType<typeof i18n>['t']; eigene: boolean }) {
  if (!d.an) return null;
  return (
    <div class="rs-demo-opt">
      {eigene && (
        <Wahl
          label={t('rsDemoPerson')}
          wert={d.alex ? 'alex' : 'eigene'}
          optionen={[
            ['eigene', t('rsDemoOwn')],
            ['alex', 'Alex'],
          ]}
          setze={(v) => d.setAlex(v === 'alex')}
        />
      )}
      <Wahl
        label={t('rsDemoSeason')}
        wert={d.saison}
        optionen={[
          ['sommer', '☀️', t('rsDemoSummer')],
          ['winter', '❄️', t('rsDemoWinter')],
        ]}
        setze={d.setSaison}
      />
      <Wahl
        label={t('rsDemoCategory')}
        wert={d.kat}
        optionen={[
          ['oepnv', '🚆', t('rsDemoK_oepnv')],
          ['auto', '🚗', t('rsDemoK_auto')],
        ]}
        setze={d.setKat}
      />
      <span class="rs-demo-k">
        {d.pos + 1}/{d.n}
      </span>
    </div>
  );
}

const Z = ({ x, y, d }: { x: number; y: number; d: number }) => (
  <span class="rs-z" style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${d}s` }}>
    z<span>z</span>
    <span>z</span>
  </span>
);

function Uhr() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 20_000);
    return () => clearInterval(id);
  }, []);
  const m = now.getMinutes();
  const h = (now.getHours() % 12) + m / 60;
  return (
    <svg class="rs-uhr" viewBox="-50 -50 100 100" aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => (
        <rect x="-1.5" y="-46" width="3" height={i % 3 ? 7 : 11} fill="#1f2937" transform={`rotate(${i * 30})`} />
      ))}
      <rect x="-2.5" y="-26" width="5" height="30" rx="2" fill="#111827" transform={`rotate(${h * 30})`} />
      <rect x="-1.8" y="-40" width="3.6" height="44" rx="1.5" fill="#111827" transform={`rotate(${m * 6})`} />
      <circle r="3.5" fill="#b91c1c" />
    </svg>
  );
}

/** Rollkoffer gibt es nur für die eigene Figur (Bilder der App); Alex bleibt beim Rucksack */
const mitKoffer = (figur: Figur, koffer?: boolean) => (koffer && figur.startsWith('eigene') ? `${figur}-koffer` : figur);

/** Text unten über der sichtbaren Fläche (nicht am Bild, das oben/unten beschnitten wird) */
const mitText = (stage: preact.JSX.Element, text: string) => (
  <>
    {stage}
    <p class="rs-unten">{text}</p>
  </>
);

export interface TravelSceneProps {
  data: JourneyData | null;
  /** Bereich der eigenen Reisen (für figurFuer) */
  scope: string;
  demo?: Szene | null;
  lang?: Lang;
  /** Figur je Bereich (eigene Reisen: scope, geteilte: ViewingTrip.scope); ohne → immer Alex */
  figurFuer?: (scope: string) => Figurart | Promise<Figurart>;
  /** Kleidung; ohne → Juni–August Sommer */
  saison?: Saison;
  /** Bilder der App (Name ohne Endung → URL), z. B. die eigene Figur „fernverkehr-eigene-winter“ */
  bilder?: Record<string, string>;
  /** Autoreisen, eigene Figur: Dach offen, wenn in der Reise nichts gestellt ist (z. B. nach Wetter: warm und trocken); ohne → Sommer offen */
  dachOffen?: boolean;
}

export function TravelScene({ data, scope, demo, lang = 'de', figurFuer, saison: saisonVorgabe, bilder, dachOffen }: TravelSceneProps) {
  const i = useMemo(() => i18n(lang), [lang]);
  const t = i.t;
  const fmtTime = i.time;
  const bild = (name: string) => holeBild(name, bilder);
  // Landschaft hinter den Fenstern: im Winter das Winterband (ab 0.20.0), fehlt es → Sommerband
  const mitSaison = (name: string) => ((saisonVorgabe ?? saisonNachMonat()) === 'winter' ? (bild(`${name}-winter`) ?? bild(name)) : bild(name));
  const band = (name: string) => mitSaison(`band-${name}`);
  // Rückblick durch die Heckscheibe (ab 0.21.1): Straße in Zentralperspektive, zieht sich zum Fluchtpunkt zusammen
  const heck = (name: string) => mitSaison(`heck-${name}`);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const gewaehlt = useMemo(() => waehleReise(data, scope, now), [data, scope, now]);
  const szene0: Szene = demo ?? gewaehlt?.s ?? { art: 'depot' };
  // ohne Reise gehört die Szene zum eigenen Bereich (Figur des Bereichs für das kombinierte Depot mit Auto)
  const figurArt = useFigur(demo ? scope : (gewaehlt?.k.scope ?? scope), figurFuer);
  // keine Reise angelegt (weder eigene noch geteilte): Depot mit Zügen, Tram, Bus und dem Auto (Wunsch Christian 2026-12-18)
  const keineReise = !demo && !!data && data.trips.length === 0 && data.viewing.length === 0;
  const szene: Szene = szene0;
  const saison = saisonVorgabe ?? saisonNachMonat();
  const figur: Figur = `${figurArt === 'eigene' ? 'eigene' : 'alex'}-${saison}`;
  // Reisedaten noch nicht geladen bzw. Figur noch unbekannt: ruhige leere Fläche statt kurz Depot oder falschem Auto (2026-12-17)
  if (!demo && (data === null || ((szene.art !== 'depot' || keineReise) && figurArt === null))) return <div class="rs-stage rs-leer" aria-hidden="true" />;

  if (szene.art === 'auto') {
    const eigene = figurArt === 'eigene';
    const dach: Dach = szene.dach ?? ((dachOffen ?? saison === 'sommer') ? 'offen' : 'zu');
    const z = szene.zustand;
    // eigene Figur: Fahrt/Stau nach Dach, sonst nach Saison; fehlt ein Bild der App → Alex im neutralen Auto
    const name = eigene && (z === 'fahrt' || z === 'stau') ? `auto-${z}-eigene-${dach}` : `auto-${z}-${eigene ? 'eigene' : 'alex'}-${saison}`;
    const src = bilder?.[name] ?? holeBild(`auto-${z}-alex-${saison}`, bilder);
    const innen = z === 'fahrt' || z === 'stau';
    const rest = szene.min !== undefined ? (szene.min >= 60 ? `${Math.floor(szene.min / 60)} h ${String(szene.min % 60).padStart(2, '0')}` : `${szene.min} min`) : '';
    const text =
      z === 'schlaeft'
        ? szene.zeit
          ? t('rsCarSleep', { time: fmtTime(szene.zeit) })
          : t('rsCarSleepAfter')
        : z === 'beladen'
          ? t('rsCarLoad', { time: fmtTime(szene.zeit), min: szene.min ?? 0 })
          : z === 'fahrt'
            ? t('rsCarDrive', { rest, km: szene.km ?? '–' })
            : z === 'stau'
              ? t('rsCarJam', { time: fmtTime(szene.zeit) })
              : z === 'pause'
                ? szene.halt
                  ? t('rsCarPauseAt', { time: fmtTime(szene.zeit), place: szene.halt })
                  : t('rsCarPause', { time: fmtTime(szene.zeit) })
                : t('rsCarUnload');
    return mitText(
      <div class={`rs-stage rs-auto${z === 'stau' ? ' rs-steht' : ''}`} role="img" aria-label={text}>
        {innen && (
          <Draussen
            src={band(z === 'stau' ? 'stau' : 'autobahn')}
            heck={heck(z === 'stau' ? 'stau' : 'autobahn')}
            strasse={z === 'stau' ? undefined : 'autobahn'}
            winter={saison === 'winter'}
            fp={36}
            tempo={30}
            {...AUTO_FENSTER[eigene && dach === 'offen' ? 'offen' : 'zu']}
          />
        )}
        <div class={innen ? 'rs-ruetteln' : z === 'schlaeft' ? 'rs-atmen rs-ebene' : 'rs-ebene'}>
          <img class="rs-ebene" src={src} alt="" />
        </div>
        {z === 'schlaeft' && (
          <>
            <Z x={38} y={44} d={0} />
            <Z x={58} y={40} d={1.3} />
          </>
        )}
      </div>,
      text,
    );
  }
  if (szene.art === 'depot')
    return mitText(
      <div class="rs-stage" role="img" aria-label={t('rsDepot')}>
        <img class="rs-ebene rs-atmen" src={((keineReise || szene.mitAuto) && bild(`depot-${figurArt === 'eigene' ? 'eigene' : 'alex'}-mit-auto`)) || bild('depot')} alt="" />
        <Z x={22} y={48} d={0} />
        <Z x={44} y={49} d={1.1} />
        <Z x={62} y={43} d={2.2} />
        <Z x={86} y={48} d={0.6} />
        {(keineReise || szene.mitAuto) && <Z x={70} y={64} d={1.7} />}
      </div>,
      t('rsDepot'),
    );
  if (szene.art === 'fussweg')
    return mitText(
      <div class="rs-stage" role="img" aria-label={t('rsWalk')}>
        <img class="rs-ebene" src={bild(`${ORT[szene.ort].fussweg}-grund`)} alt="" />
        <img class="rs-ebene rs-gehen" src={bild(`${ORT[szene.ort].fussweg}-${mitKoffer(figur, szene.koffer)}`)} alt="" />
      </div>,
      t('rsWalkLine', { time: fmtTime(szene.abfahrt), min: szene.min, walk: FUSSWEG_MIN }),
    );
  if (szene.art === 'bahnsteig') {
    const o = ORT[szene.ort];
    const [tl, tt, tw, th] = o.tafel;
    return (
      <div class="rs-stage" role="img" aria-label={t(szene.ort === 'bahn' ? 'rsPlatform' : 'rsStop')}>
        <img class="rs-ebene" src={bild(`${o.warten}-grund`)} alt="" />
        {szene.gruppe && <img class="rs-ebene" src={bild(`${o.warten}-mit-${szene.gruppe}-${saison}`)} alt="" />}
        <div class={`rs-tafel rs-tafel-${szene.ort}`} style={{ left: `${tl}%`, top: `${tt}%`, width: `${tw}%`, height: `${th}%` }}>
          <span class="rs-tafel-gleis">{szene.gleis ? t('rsTrack', { track: szene.gleis }) : szene.linie ?? ''}</span>
          <span class="rs-tafel-min">{t('rsInMin', { min: szene.min })}</span>
          <span class="rs-tafel-zeile">
            {fmtTime(szene.abfahrt)} {szene.gleis ? (szene.linie ?? '') : ''}
          </span>
          <span class="rs-tafel-ziel">{szene.ziel ?? ''}</span>
        </div>
        {o.uhr && <Uhr />}
        <img class="rs-ebene" src={bild(`${o.warten}-${mitKoffer(figur, szene.koffer)}`)} alt="" />
      </div>
    );
  }
  const c = FZ[szene.fz];
  return (
    <div class={`rs-stage rs-${szene.fz}${szene.faehrt ? '' : ' rs-steht'}`} role="img" aria-label={t('rsRide')}>
      {/* draußen: je Fensterbereich perspektivisch von vorn nach hinten in die Tiefe */}
      <Draussen src={band(c.draussen)} heck={c.fenster.hinten ? heck(c.draussen === 'stadt' ? 'stadt' : 'autobahn') : undefined} fp={c.draussen === 'stadt' ? 47 : 36} strasse={c.draussen === 'stadt' ? 'stadt' : 'autobahn'} winter={saison === 'winter'} band={c.band} tempo={c.tempo} fenster={c.fenster} />
      {szene.fz === 'tram' && szene.faehrt && <div class="rs-blitz" />}
      <div class="rs-ruetteln">
        <img class="rs-ebene" src={bild(`${szene.fz}-${figur}`)} alt="" />
        {szene.gruppe && <img class="rs-ebene" src={bild(`${szene.fz}-mit-${szene.gruppe}-${saison}`)} alt="" />}
        {szene.fz === 'fernverkehr' && <span class="rs-dampf" />}
        <div class="rs-anzeige" style={{ left: `${c.anzeige[0]}%`, top: `${c.anzeige[1]}%`, width: `${c.anzeige[2]}%`, height: `${c.anzeige[3]}%` }}>
          <span>{szene.halt ? t('rsNextStop', { stop: szene.halt }) : ''}</span>
        </div>
      </div>
    </div>
  );
}

/** Ab dieser Innenbreite (und nur im Querformat) erscheint rechts die Szene – alle iPads quer, Mac */
const SZENE_AB_PX = 860;

/** Breit genug für die Szene? Unter der Grenze wird sie gar nicht gerendert (iPhone/Kindle laden keine Bilder). */
function useBreit(ref: { current: HTMLElement | null }) {
  const [breit, setBreit] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const quer = window.matchMedia('(orientation: landscape)');
    const pruefen = () => setBreit(quer.matches && el.clientWidth >= SZENE_AB_PX);
    const ro = new ResizeObserver(pruefen);
    ro.observe(el);
    quer.addEventListener('change', pruefen);
    pruefen();
    return () => {
      ro.disconnect();
      quer.removeEventListener('change', pruefen);
    };
  }, [ref]);
  return breit;
}

export interface MitSzeneProps extends Omit<TravelSceneProps, 'demo'> {
  /** Demomodus „Szenen ansehen“ (z. B. nur für Bearbeiter) */
  demoErlaubt?: boolean;
  /** zusätzliche CSS-Klasse der Hülle */
  klasse?: string;
  children: ComponentChildren;
}

/**
 * Hülle: links der Inhalt (z. B. JourneyView), rechts – nur wenn breit genug und im Querformat – die Reiseszene (Aufteilung 2:1,
 * Bild 5:6 in voller Spaltenbreite, wandert beim Scrollen mit). Unter der Grenze wird die Szene nicht gerendert (lädt nichts).
 */
export function MitSzene({ data, scope, demoErlaubt = false, klasse = '', lang = 'de', figurFuer, saison, bilder, dachOffen, children }: MitSzeneProps) {
  const i = useMemo(() => i18n(lang), [lang]);
  const t = i.t;
  const ref = useRef<HTMLDivElement>(null);
  const breit = useBreit(ref);
  // Demomodus (nur dieses Gerät): große Pfeile links/rechts schalten durch alle Szenen, ✕ beendet; Gruppe/Jahreszeit/Figur oben
  const demo = useDemo(saison);
  // schmal (iPhone, iPad hochkant, ab 0.21.0): Szene unter der Reise – die Ansichten setzen dafür <SzeneUnten /> ein
  const platz = useMemo<SzenePlatzWert | null>(
    () => (breit ? null : { data, scope, lang, figurFuer, saison, bilder, dachOffen, demoErlaubt }),
    [breit, data, scope, lang, figurFuer, saison, bilder, dachOffen, demoErlaubt],
  );
  return (
    <div class={`${klasse}${breit ? ' rs-split' : ''}`} ref={ref}>
      <div class="rs-links">
        <SzenePlatz.Provider value={platz}>{children}</SzenePlatz.Provider>
      </div>
      {breit && (
        <div class="rs-szene">
          <TravelScene
            data={data}
            scope={scope}
            demo={demo.szene}
            lang={lang}
            figurFuer={demo.an && demo.alex ? nurAlex : figurFuer}
            saison={demo.an ? demo.saison : saison}
            bilder={bilder}
            dachOffen={dachOffen}
          />
          {demoErlaubt &&
            (!demo.an ? (
              <div class="rs-demo">
                <button type="button" onClick={demo.start}>
                  {t('rsDemo')}
                </button>
              </div>
            ) : (
              <>
                <div class="rs-demo">
                  <DemoOptionen d={demo} t={t} eigene={hatEigene(bilder)} />
                  <button type="button" aria-label={t('rsDemoStop')} onClick={demo.stop}>
                    ✕
                  </button>
                </div>
                <button type="button" class="rs-pfeil rs-pfeil-zurueck" aria-label={t('rsDemoPrev')} onClick={demo.zurueck}>
                  ‹
                </button>
                <button type="button" class="rs-pfeil rs-pfeil-vor" aria-label={t('rsDemoNext')} onClick={demo.vor}>
                  ›
                </button>
              </>
            ))}
        </div>
      )}
    </div>
  );
}

// ---------- Szene unter der Reise (schmal: iPhone, iPad hochkant; ab 0.21.0) ----------

interface SzenePlatzWert extends Omit<TravelSceneProps, 'demo'> {
  demoErlaubt?: boolean;
}

/** von MitSzene gesetzt, wenn die Fläche zu schmal für die Szene rechts ist; sonst null (dann zeigt SzeneUnten nichts) */
const SzenePlatz = createContext<SzenePlatzWert | null>(null);

const AUS_KEY = 'rs-mobil-aus';

/** ausgeblendet? (je Gerät gemerkt; ohne Wahl im Datensparmodus ausgeblendet) */
function useAusgeblendet(): [boolean, (aus: boolean) => void] {
  const [aus, setAus] = useState(() => {
    try {
      const v = localStorage.getItem(AUS_KEY);
      if (v !== null) return v === '1';
    } catch {
      /* privat */
    }
    return Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);
  });
  return [
    aus,
    (a) => {
      setAus(a);
      try {
        localStorage.setItem(AUS_KEY, a ? '1' : '0');
      } catch {
        /* privat */
      }
    },
  ];
}

/** erst rendern (und Bilder laden), wenn der Platz in die Nähe des sichtbaren Bereichs kommt */
function useNahe(el: HTMLElement | null) {
  const [nahe, setNahe] = useState(false);
  useEffect(() => {
    if (!el || nahe) return;
    if (typeof IntersectionObserver === 'undefined') return setNahe(true);
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNahe(true), { rootMargin: '400px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [el, nahe]);
  return nahe;
}

/**
 * Reiseszene unter der Reise (Format wie auf dem iPad, volle Breite), nur innerhalb von MitSzene und nur, wenn die Fläche schmal ist.
 * Immer sichtbar (ohne Reise schlafendes Depot bzw. vor einer Autoreise das schlafende Auto), ausblendbar; lädt erst beim Hinscrollen.
 */
export function SzeneUnten() {
  const p = useContext(SzenePlatz);
  const [aus, setAus] = useAusgeblendet();
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const nahe = useNahe(el);
  const demo = useDemo(p?.saison);
  const i = useMemo(() => i18n(p?.lang ?? 'de'), [p?.lang]);
  if (!p) return null;
  const t = i.t;
  // immer da (Entscheidung Christian 2026-12-17): ohne Reise das schlafende Depot, vor einer Autoreise das schlafende Auto
  return (
    <div class="rs-unter" ref={setEl}>
      {aus ? (
        <div class="rs-unter-zu">
          <span>{t('rsHidden')}</span>
          <button type="button" onClick={() => setAus(false)}>
            {t('rsShow')}
          </button>
        </div>
      ) : (
        <>
          <div class="rs-unter-kopf">
            <span>{t('rsTitle')}</span>
            {p.demoErlaubt &&
              (!demo.an ? (
                <button type="button" onClick={demo.start}>
                  {t('rsDemo')}
                </button>
              ) : (
                <>
                  {/* Pfeile nebeneinander an fester Stelle, Position dahinter (springen nicht, Lehre 2026-12-19) */}
                  <button type="button" aria-label={t('rsDemoPrev')} onClick={demo.zurueck}>
                    ‹
                  </button>
                  <button type="button" aria-label={t('rsDemoNext')} onClick={demo.vor}>
                    ›
                  </button>
                  <button type="button" aria-label={t('rsDemoStop')} onClick={demo.stop}>
                    ✕
                  </button>
                </>
              ))}
            <button type="button" onClick={() => setAus(true)}>
              {t('rsHide')}
            </button>
          </div>
          {demo.an && (
            <div class="rs-unter-demo">
              <DemoOptionen d={demo} t={t} eigene={hatEigene(p.bilder)} />
            </div>
          )}
          <div class="rs-szene rs-mobil">
            {nahe && (
              <TravelScene
                data={p.data}
                scope={p.scope}
                demo={demo.szene}
                lang={p.lang}
                figurFuer={demo.an && demo.alex ? nurAlex : p.figurFuer}
                saison={demo.an ? demo.saison : p.saison}
                bilder={p.bilder}
                dachOffen={p.dachOffen}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
