/**
 * Nerd-Modus – Bahnhöfe: Zuordnung Haltestelle → Wikidata (DHID P12393, EVA P954), Steckbrief (Wikipedia-Text, Foto aus
 * Wikidata P18 mit Commons-Nachweis – über `createVehicleLookup().wiki`), Kurzdaten, Umgebung aus OpenStreetMap (Overpass).
 *
 * Nur auf Anfrage (Aufklappen). Caches: Zuordnung + Steckbrief 30 Tage, Umgebung 7 Tage. Overpass ist oft langsam
 * (Test 2026-12-04: 36–40 s) – deshalb eigener Abruf, getrennt vom Steckbrief.
 */
import { evaFromDhid, isDhid, isEva, nearbyFromOverpass, OSM_SOURCE, overpassQuery, type NearbyView, type StationView } from '../core/station.ts';
import { SOURCES, type WikiProfile } from '../core/vehicle.ts';
import type { CacheLike } from './store.ts';
import { createVehicleLookup, type VehicleLookup } from './vehicle.ts';

export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const ID_TTL_S = 30 * 86400;
const NEARBY_TTL_S = 7 * 86400;

export interface StationQuery {
  dhid?: string;
  eva?: string;
}

export interface StationOptions {
  userAgent: string;
  cache?: CacheLike | null;
  fetch?: typeof fetch;
  /** vorhandener Lookup (teilt Cache und Bild-Durchreiche) */
  vehicles?: VehicleLookup;
  /** andere Overpass-Instanz */
  overpassUrl?: string;
}

type Claim = { mainsnak?: { datavalue?: { value?: unknown } } };
type Entity = { id?: string; labels?: { de?: { value?: string } }; sitelinks?: { dewiki?: { title?: string } }; claims?: Record<string, Claim[]> };

const claimValues = (e: Entity, p: string) => (e.claims?.[p] ?? []).map((c) => c.mainsnak?.datavalue?.value);
const itemIds = (e: Entity, p: string) => claimValues(e, p).map((v) => (v as { id?: string } | undefined)?.id).filter((x): x is string => !!x && /^Q\d+$/.test(x));

export function createStationLookup(opts: StationOptions) {
  const doFetch = opts.fetch ?? fetch;
  const cache = opts.cache ?? null;
  const vehicles = opts.vehicles ?? createVehicleLookup({ userAgent: opts.userAgent, cache, fetch: opts.fetch });
  const key = (path: string) => new Request(`https://cache.internal/reisebegleitung/station/${path}`);

  async function cached<T>(path: string, ttl: number, load: () => Promise<T>): Promise<T> {
    if (cache) {
      const hit = await cache.match(key(path));
      if (hit) return (await hit.json()) as T;
    }
    const value = await load();
    if (cache) await cache.put(key(path), new Response(JSON.stringify(value), { headers: { 'Cache-Control': `max-age=${ttl}` } }));
    return value;
  }

  async function getJson(url: string, timeoutMs = 8000): Promise<unknown> {
    const res = await doFetch(url, { headers: { 'User-Agent': opts.userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`${new URL(url).hostname} ${res.status}`);
    return res.json();
  }

  async function search(prop: 'P12393' | 'P954', value: string): Promise<string[]> {
    const u = new URL('https://www.wikidata.org/w/api.php');
    for (const [k, v] of Object.entries({ action: 'query', list: 'search', srsearch: `haswbstatement:${prop}=${value}`, srlimit: '3', srprop: '', format: 'json' })) u.searchParams.set(k, v);
    const d = (await getJson(u.toString())) as { query?: { search?: { title?: string }[] } };
    return (d.query?.search ?? []).map((x) => x.title ?? '').filter((t) => /^Q\d+$/.test(t));
  }

  async function entity(qid: string): Promise<Entity | null> {
    if (!/^Q\d+$/.test(qid)) return null;
    const d = (await getJson(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`)) as { entities?: Record<string, Entity> };
    return d.entities?.[qid] ?? null;
  }

  /**
   * Haltestelle → Wikidata-Eintrag mit deutschem Artikel. Reihenfolge: DHID (vom Fahrplan, genau die Haltestelle), dann EVA
   * (z. B. aus IRIS – kann bei Frankfurt Hbf den Tiefbahnhof treffen, Screenshot Christian 2026-12-04). Hat der Treffer keinen
   * Artikel (z. B. Straßenbahnhaltestelle „Hauptbahnhof“), dann über „Umsteigebahnhof“ (P833) bzw. „benannt nach“ (P138).
   * null = nichts Passendes.
   */
  async function find(q: StationQuery): Promise<Entity | null> {
    const dhid = isDhid(q.dhid) ? q.dhid : undefined;
    const eva = isEva(q.eva) ? q.eva : evaFromDhid(dhid);
    if (!dhid && !eva) return null;
    // „id2“: seit 0.14.1 DHID vor EVA – alte (teils falsche) Zuordnungen nicht mehr verwenden
    const qid = await cached(`id2/${eva ?? '-'}/${dhid ?? '-'}`, ID_TTL_S, async () => {
      const candidates = [...new Set([...(dhid ? await search('P12393', dhid) : []), ...(eva ? await search('P954', eva) : [])])];
      let fallback: string | null = null;
      for (const c of candidates) {
        const e = await entity(c).catch(() => null);
        if (!e) continue;
        if (e.sitelinks?.dewiki?.title) return c;
        // verlinkte Einträge: zuerst ein Bahnhof (mit EVA, P954), sonst eine andere Haltestelle mit Artikel
        const linked = [...new Set([...itemIds(e, 'P833'), ...itemIds(e, 'P138')])].slice(0, 4);
        const ents = (await Promise.all(linked.map((l) => entity(l).catch(() => null)))).filter((l): l is Entity => !!l?.sitelinks?.dewiki?.title);
        const pick = ents.find((l) => l.claims?.P954) ?? ents.find((l) => l.claims?.P12393);
        if (pick?.id) return pick.id;
        fallback ??= claimValues(e, 'P18').length ? c : null;
      }
      return fallback;
    });
    return qid ? entity(qid) : null;
  }

  function facts(e: Entity): StationView['facts'] {
    const time = claimValues(e, 'P1619')[0] as { time?: string } | undefined;
    const year = Number(time?.time?.match(/^[+-]?(\d{4})/)?.[1]);
    const tracks = Number((claimValues(e, 'P1103')[0] as { amount?: string } | undefined)?.amount);
    return {
      opened: Number.isFinite(year) && year > 1800 ? year : undefined,
      tracks: Number.isFinite(tracks) && tracks > 0 && tracks < 100 ? tracks : undefined,
      heritage: e.claims?.P1435?.length ? true : undefined,
    };
  }

  /** Steckbrief + Wikipedia-Profil (mit Bildadresse für die Durchreiche); null = kein passender Eintrag */
  async function station(q: StationQuery): Promise<{ view: StationView; wiki: WikiProfile | null } | null> {
    const e = await find(q);
    if (!e?.id) return null;
    const title = e.sitelinks?.dewiki?.title;
    // Foto immer das des Bahnhofs selbst (P18), nicht das Bild des Artikels
    const p18 = claimValues(e, 'P18')[0];
    let wiki = title ? await vehicles.wiki(title, 'de', typeof p18 === 'string' ? p18 : undefined).catch(() => null) : null;
    // Wikidata verlinkt teils eine Weiterleitung (Eberstadt: „Bahnhof Darmstadt-Eberstadt“ → „Darmstadt-Eberstadt#Verkehr“):
    // dann ist der Text der des Ziels (Stadtteil) – weglassen, Link auf die Weiterleitung (springt zum Abschnitt)
    const redirected = !!wiki && !!wiki.wikidata && wiki.wikidata !== e.id;
    if (wiki && redirected)
      wiki = { ...wiki, title: e.labels?.de?.value ?? title!, extract: '', description: undefined, url: `https://de.wikipedia.org/wiki/${encodeURIComponent(title!.replace(/ /g, '_'))}` };
    const coord = claimValues(e, 'P625')[0] as { latitude?: number; longitude?: number } | undefined;
    const { image, ...text } = wiki ?? ({} as Partial<WikiProfile>);
    const ids = new Set(['wikidata', ...(wiki ? ['wikipedia'] : []), ...(image ? ['commons'] : [])]);
    return {
      view: {
        id: e.id,
        name: (redirected ? e.labels?.de?.value : wiki?.title) ?? e.labels?.de?.value ?? title ?? e.id,
        facts: facts(e),
        wiki: wiki ? { ...(text as Omit<WikiProfile, 'image'>), image: image ? { width: image.width, height: image.height, credit: image.credit } : undefined } : undefined,
        coord: typeof coord?.latitude === 'number' && typeof coord.longitude === 'number' ? { lat: coord.latitude, lon: coord.longitude } : undefined,
        sources: SOURCES.filter((s) => ids.has(s.id)),
      },
      wiki,
    };
  }

  /** Umgebung (OpenStreetMap) im Umkreis von 300 m; langsam beim ersten Abruf, danach 7 Tage im Cache */
  async function nearby(lat: number, lon: number): Promise<NearbyView> {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error('bad coordinates');
    return cached(`nearby/${lat.toFixed(4)},${lon.toFixed(4)}`, NEARBY_TTL_S, async () => {
      const res = await doFetch(opts.overpassUrl ?? OVERPASS_URL, {
        method: 'POST',
        headers: { 'User-Agent': opts.userAgent, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ data: overpassQuery(lat, lon) }).toString(),
        signal: AbortSignal.timeout(50_000),
      });
      if (!res.ok) throw new Error(`overpass ${res.status}`);
      const raw = await res.json().catch(() => null);
      if (!raw) throw new Error('overpass: keine JSON-Antwort');
      return { items: nearbyFromOverpass(raw, { lat, lon }), at: new Date().toISOString(), sources: [OSM_SOURCE] };
    });
  }

  return { find, station, nearby, image: vehicles.image };
}

export type StationLookup = ReturnType<typeof createStationLookup>;
