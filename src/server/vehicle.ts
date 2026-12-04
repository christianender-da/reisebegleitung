/**
 * Nerd-Modus – Abrufe: Wikipedia-Steckbrief, Bild aus Wikidata (P18) mit Nachweis aus Wikimedia Commons,
 * Bild-Durchreiche (Betrachter laden Bilder nur vom eigenen Server), optional Wagenreihung.
 *
 * Wagenreihung: Es gibt keine frei nutzbare Quelle. bahn.de lehnt Abfragen ab (Spike 2026-12-04: 403 `OPS_BLOCKED`),
 * DB RIS::Transports ist nur für Eisenbahnverkehrsunternehmen. Deshalb fragt das Paket selbst nichts ab; wer eine
 * berechtigte Quelle hat, reicht sie als `fetchSequence` ein. Ohne sie bleibt es bei „typisch“ bzw. der Gattung.
 *
 * Nur auf Anfrage aufrufen (Aufklappen), nie im Minuten-Cron. Unteranfragen: Wagenreihung 0–1, Steckbrief bis zu 3 (lange gecacht).
 */
import {
  creditComplete,
  CURATED_IMAGES,
  htmlToCredit,
  parseVehicleSequence,
  type ImageCredit,
  type VehicleGroup,
  type WikiProfile,
} from '../core/vehicle.ts';
import type { CacheLike } from './store.ts';

/** Anfrage für die Wagenreihung eines Zuges an einem Bahnhof */
export interface SequenceQuery {
  /** Gattung, z. B. „ICE“, „IC“, „RE“ */
  category: string;
  /** Zugnummer */
  number: string;
  /** EVA-Nummer des Bahnhofs */
  eva: string;
  /** geplante Abfahrt am Bahnhof, ISO */
  departure: string;
  /**
   * Betreiber-Code, z. B. aus IRIS `tl.o` (DB Fernverkehr „80“, Regio z. B. „800528“, „8005KG“, HLB „K4RB“;
   * Spike 2026-12-04)
   */
  administrationId?: string;
}

/** Eine eingereichte Quelle lehnt ab (z. B. Kontingent erschöpft) – Aufrufer zeigt „typisch“ */
export class SequenceBlocked extends Error {}

export interface VehicleOptions {
  userAgent: string;
  cache?: CacheLike | null;
  fetch?: typeof fetch;
  /**
   * Abruf der Wagenreihung aus einer berechtigten Quelle (Rohantwort im Format von `parseVehicleSequence` oder null =
   * keine Daten). Ohne diese Funktion gibt es keine Wagenreihung.
   */
  fetchSequence?: (q: SequenceQuery) => Promise<unknown | null>;
  /** Bildbreite für Vorschaubilder */
  imageWidth?: number;
}

const SEQ_TTL_S = 300;
const WIKI_TTL_S = 7 * 86400;
const IMG_TTL_S = 30 * 86400;

/** Nur gültige Werte an die Quelle weitergeben (Eingaben kommen aus Fahrplandaten, trotzdem prüfen) */
export function validSequenceQuery(q: SequenceQuery): boolean {
  return (
    /^[A-Z]{1,5}$/i.test(q.category) &&
    /^\d{1,6}$/.test(q.number) &&
    /^\d{6,8}$/.test(q.eva) &&
    Number.isFinite(Date.parse(q.departure)) &&
    (q.administrationId === undefined || /^[0-9A-Z]{1,8}$/i.test(q.administrationId))
  );
}

/** Hosts der Commons-Bilder (seit 2026 liefert die API Vorschaubilder von thumb.wikimedia.org) */
const WIKIMEDIA_IMAGE_HOSTS = new Set(['upload.wikimedia.org', 'thumb.wikimedia.org']);

/** Erlaubte Bildadressen für die Durchreiche (ohne Parameter, siehe `cleanThumbUrl`) */
export function isWikimediaThumb(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && WIKIMEDIA_IMAGE_HOSTS.has(u.hostname) && /^\/wikipedia\/commons\//.test(u.pathname) && !u.search && !u.hash;
  } catch {
    return false;
  }
}

/** Vorschaubild-Adresse aus der Commons-API ohne Tracking-Parameter (`?utm_source=…`); ungültig → undefined */
export function cleanThumbUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    return isWikimediaThumb(u.toString()) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function createVehicleLookup(opts: VehicleOptions) {
  const doFetch = opts.fetch ?? fetch;
  const cache = opts.cache ?? null;
  const width = opts.imageWidth ?? 640;
  const key = (path: string) => new Request(`https://cache.internal/reisebegleitung/vehicle/${path}`);

  async function cachedJson<T>(path: string, ttl: number, load: () => Promise<T>): Promise<T> {
    if (cache) {
      const hit = await cache.match(key(path));
      if (hit) return (await hit.json()) as T;
    }
    const value = await load();
    if (cache) await cache.put(key(path), new Response(JSON.stringify(value), { headers: { 'Cache-Control': `max-age=${ttl}` } }));
    return value;
  }

  async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown | null> {
    const res = await doFetch(url, { headers: { 'User-Agent': opts.userAgent, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(6000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${new URL(url).hostname} ${res.status}`);
    return res.json();
  }

  /**
   * Wagenreihung → Zugteile mit Baureihe; [] = keine Daten oder keine Quelle eingereicht (`fetchSequence`).
   * Wirft SequenceBlocked, wenn die Quelle ablehnt.
   */
  async function coachSequence(q: SequenceQuery): Promise<VehicleGroup[]> {
    const source = opts.fetchSequence;
    if (!source || !validSequenceQuery(q)) return [];
    const path = `seq/${q.administrationId ?? '-'}/${q.category}/${q.number}/${q.eva}/${q.departure}`;
    return cachedJson(path, SEQ_TTL_S, async () => parseVehicleSequence(await source(q)));
  }

  /** Nachweis eines Commons-Bildes (Dateiname ohne „File:“) */
  async function commonsImage(file: string): Promise<WikiProfile['image'] | undefined> {
    const u = new URL('https://commons.wikimedia.org/w/api.php');
    for (const [k, v] of Object.entries({
      action: 'query',
      format: 'json',
      formatversion: '2',
      prop: 'imageinfo',
      iiprop: 'url|extmetadata',
      iiurlwidth: String(width),
      titles: `File:${file}`,
    }))
      u.searchParams.set(k, v);
    const data = (await getJson(u.toString())) as {
      query?: { pages?: { imageinfo?: { thumburl?: string; thumbwidth?: number; thumbheight?: number; descriptionurl?: string; extmetadata?: Record<string, { value?: string }> }[] }[] };
    } | null;
    const info = data?.query?.pages?.[0]?.imageinfo?.[0];
    const src = cleanThumbUrl(info?.thumburl);
    if (!info || !src) return undefined;
    const meta = info.extmetadata ?? {};
    const artist = htmlToCredit(meta.Artist?.value);
    const credit: Partial<ImageCredit> = {
      author: artist.text,
      authorUrl: artist.url,
      license: htmlToCredit(meta.LicenseShortName?.value).text,
      licenseUrl: meta.LicenseUrl?.value && /^https?:\/\//.test(meta.LicenseUrl.value) ? meta.LicenseUrl.value.replace(/^http:/, 'https:') : undefined,
      fileUrl: info.descriptionurl,
    };
    if (!creditComplete(credit)) return undefined;
    return { src, width: info.thumbwidth, height: info.thumbheight, credit };
  }

  /** Bild aus Wikidata (P18) – das Lead-Bild eines Artikels zeigt nicht immer das Fahrzeug */
  async function wikidataImage(qid: string): Promise<string | undefined> {
    if (!/^Q\d+$/.test(qid)) return undefined;
    const data = (await getJson(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`)) as {
      entities?: Record<string, { claims?: { P18?: { mainsnak?: { datavalue?: { value?: unknown } } }[] } }>;
    } | null;
    const v = data?.entities?.[qid]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
    return typeof v === 'string' && v ? v : undefined;
  }

  /** Steckbrief eines Artikels (Titel aus der eigenen Tabelle, nie geraten); null = nicht gefunden */
  async function wiki(title: string, lang = 'de', imageFile?: string): Promise<WikiProfile | null> {
    if (!/^[a-z]{2,3}$/.test(lang) || !title.trim()) return null;
    // „wiki2“: seit 0.10.1 mit ausgewählten Fotos (CURATED_IMAGES, SeriesInfo.image) – alte Einträge nicht mehr verwenden
    const key = `wiki2/${lang}/${encodeURIComponent(title)}${imageFile ? `/${encodeURIComponent(imageFile)}` : ''}`;
    return cachedJson(key, WIKI_TTL_S, async () => {
      const s = (await getJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`)) as {
        type?: string;
        title?: string;
        extract?: string;
        description?: string;
        wikibase_item?: string;
        content_urls?: { desktop?: { page?: string } };
      } | null;
      if (!s || s.type === 'disambiguation' || !s.extract) return null;
      const profile: WikiProfile = {
        title: s.title ?? title,
        lang,
        extract: s.extract,
        description: s.description,
        url: s.content_urls?.desktop?.page ?? `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
        wikidata: s.wikibase_item,
      };
      const curated = imageFile ?? CURATED_IMAGES[s.title ?? title] ?? CURATED_IMAGES[title];
      const file = curated ?? (s.wikibase_item ? await wikidataImage(s.wikibase_item).catch(() => undefined) : undefined);
      const image = file ? await commonsImage(file).catch(() => undefined) : undefined;
      if (image) profile.image = image;
      return profile;
    });
  }

  /**
   * Bild-Durchreiche: nur Vorschaubilder von upload.wikimedia.org, lange gecacht. So lädt der Browser der Betrachter
   * (auch auf Teilen-Links) nichts direkt von Dritten.
   */
  async function image(url: string): Promise<Response> {
    if (!isWikimediaThumb(url)) return new Response('not allowed', { status: 400 });
    const k = key(`img/${encodeURIComponent(url)}`);
    if (cache) {
      const hit = await cache.match(k);
      if (hit) return hit;
    }
    const res = await doFetch(url, { headers: { 'User-Agent': opts.userAgent }, signal: AbortSignal.timeout(8000) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/^image\/(jpeg|png|webp|gif)/.test(type)) return new Response('unavailable', { status: 502 });
    const out = new Response(await res.arrayBuffer(), {
      headers: { 'Content-Type': type, 'Cache-Control': `public, max-age=${IMG_TTL_S}, immutable`, 'X-Content-Type-Options': 'nosniff' },
    });
    if (cache) await cache.put(k, out.clone());
    return out;
  }

  return { coachSequence, wiki, image };
}

export type VehicleLookup = ReturnType<typeof createVehicleLookup>;
