# reisebegleitung

> **Beta** – in Entwicklung, Funktionen und Schnittstellen können sich noch ändern. Angaben ohne Gewähr,
> siehe [Haftungsausschluss](#haftungsausschluss).

Persönliche Reisebegleitung für Bahnreisen – im Stil eines Bahn-Navigators, auf Basis offener Fahrplandaten von
[Transitous](https://transitous.org) (MOTIS 2, in Deutschland mit Echtzeit aus DELFI).

*A personal journey companion for train trips on top of the open Transitous/MOTIS API – usable as a library,
as building blocks for your own dashboard, or as a self-hosted Cloudflare app with passkey login.*

- Verbindungen suchen (Abfahrt/Ankunft) mit Ticketregeln: Flexpreis, Sparpreis, BahnCard 100, Deutschlandticket
- Live-Fortschritt: vor Abfahrt · unterwegs mit nächstem Halt · Umstieg · angekommen
- Abschnitte mit allen Zwischenhalten, Abfahrts- und Ankunftsgleisen (Zug) bzw. Steigen (Tram/Bus), Gleiswechseln und Verspätungen.
  Fehlen Zuggleise in den offenen Daten (häufig bei Regionalzügen und S-Bahnen), ergänzt sie die App optional aus DB IRIS
  (`IRIS_PLATFORMS`, inoffizielle Schnittstelle ohne Key, kann wegfallen) – erst für die gewählte Reise, nicht in der Suche, mit
  höchstens 16 Unteranfragen je Aufruf (Cloudflare Free erlaubt 50); einmal gefunden, kostet das Auffrischen nur die Gleiswechsel-Abfrage.
- Umstiegsampel: ok · knapp · nicht erreichbar · fällt aus · geschafft
- Check-in je Zug („Eingestiegen“): Status „An Bord“, Nachfrage „Zug verpasst?“, neue Verbindung ab dem Halt
- Aktualisierung im Hintergrund (Cron jede Minute), auch wenn niemand die Seite offen hat
- **Alternativen**, sobald ein Anschluss nicht erreichbar ist, ein Zug ausfällt oder ein Zug verpasst wurde – mit
  Hinweis, ob sie mit dem Ticket nutzbar sind (Zugbindung aufgehoben, Deutschlandticket); „Übernehmen“ ersetzt die
  restliche Reise; **jederzeit zurück zur ursprünglichen Verbindung** („↩ Zurück zur ursprünglichen Verbindung“, Check-ins auf dem
  gemeinsamen Anfang bleiben, danach Live-Abgleich – passt sie weiterhin nicht, erscheinen wieder Alternativen)
- **„Alternativen anzeigen“** ab 10 min vor der Ankunft am Umstiegshalt (und beim Umsteigen, bis der Anschluss abfährt): andere
  Verbindungen ab dort mit Echtzeit – z. B. ein verspäteter früherer Zug; nur auf Knopfdruck, ohne Benachrichtigung, „Übernehmen“
  und „Zurück“ wie bei anderen Alternativen
- **Benachrichtigungen** per Web Push (ohne Zusatz-App; auf iPhone/iPad nach „Zum Home-Bildschirm“)
- **Teilen-Links** für Familie und Freunde: Reise live verfolgen ohne Anmeldung (inkl. „An Bord“, ohne Ticketangaben),
  gültig bis 2 h nach der tatsächlichen Ankunft, jederzeit widerrufbar; Umschalter „Reduziert“ (Standard: Fokus auf den aktuellen Ort –
  Strecke mit Start, Umstiegen und Ziel, aktuelle Fahrt mit eigenem Fortschritt) / „Detailliert“, die Wahl merkt sich der Browser; dazu eine einfache Ansicht ohne JavaScript
  (alte Browser, Kindle). Gespeichert wird nur ein Hash des Links.
- **Betrachtermodus** (nur in Apps mit mehreren Personen, z. B. einem Dashboard): Reise direkt mit Personen der App teilen
  (Häkchen im Teilen-Dialog). Sie sehen sie angemeldet im eigenen Widget – wie auf einem Teilen-Link ohne Ticketangaben und ohne Knöpfe,
  ohne zu sehen, wer sonst noch zuschaut; gleiche Laufzeit wie Teilen-Links. In der eigenständigen App (eine Person) nicht sichtbar.
- **Foto** der reisenden Person an den Reisen und auf Teilen-Links: wird im Browser quadratisch auf 256 px verkleinert und
  neu gespeichert (Standort- und Kameradaten fallen weg), liegt in D1 (`journey_prefs`), jederzeit entfernbar
- **Animierte Icons** an den Reiseschritten (eigene Zeichnungen, ohne Marken): Zug, Tram, Bus und Fähre fahren im aktuellen
  Abschnitt; beim Umstieg läuft eine Person mit Rollkoffer – gemütlich ab 10 min Puffer, zügig bei 4–10 min, rennend darunter;
  ist der Anschluss nicht zu schaffen, dreht sich ein Zugkopf auf den Kopf und weint. Bei „Bewegung reduzieren“ stehen alle still.
- **Testhaltestelle**: „Testhaltestelle“ in der Suche wählen (Start oder Ziel) → Testfahrt, die alle Zustände live zeigt und **jede Minute
  die Szene wechselt** (9 Szenen): vor Abfahrt · im Bus · Umstieg gemütlich · Tram · Umstieg zügig · Regionalzug mit Verspätung und
  Gleiswechsel · Umstieg knapp · S-Bahn mit nicht erreichbarem Anschluss und Alternativen (inkl. Fähre, Ticket-Hinweise) · angekommen.
  Ohne Transitous/IRIS-Abfragen und ohne Benachrichtigungen; Check-ins gelten für die laufende Runde (mit Szene 1 beginnt alles neu). „Übernehmen“ einer
  Alternative wirkt (die Szenen laufen mit der neuen Verbindung weiter), „Zurück“ stellt die ursprüngliche wieder her.
  Die Testfahrt bleibt einen Tag (Teilen-Links funktionieren auch).

## Drei Arten der Nutzung

| | Was | Import |
|---|---|---|
| **Bibliothek** | Transitous-Client, Datenmodell, Fortschritt, Umstiege, Ticketregeln – ohne Abhängigkeiten | `reisebegleitung` |
| **Bausteine** | Server-Handler (Request → Response, mit D1-Speicher) und Preact-Oberfläche – zum Einbauen in eigene Apps/Dashboards | `reisebegleitung/server`, `reisebegleitung/ui`, `reisebegleitung/ui/styles.css` |
| **Eigenständige App** | fertige Web-App auf Cloudflare (Worker + D1), Anmeldung mit Passkey | Ordner `app/` |

## Eigenständige App einrichten (ca. 10 Minuten)

Voraussetzungen: kostenloses [Cloudflare-Konto](https://dash.cloudflare.com/sign-up), Node.js ≥ 22.18.

```bash
git clone https://github.com/christianender-da/reisebegleitung.git
cd reisebegleitung
npm ci
npx wrangler login
npx wrangler d1 create reisebegleitung      # gibt eine database_id aus
```

In `app/wrangler.jsonc`:

1. `database_id` durch die ausgegebene ID ersetzen.
2. **`CONTACT`** setzen – Pflicht laut Transitous-Nutzungsregeln: deine E-Mail-Adresse oder eine URL
   (z. B. deinen Fork). Sie wird bei jeder Anfrage im `User-Agent` mitgeschickt.
3. Optional eine eigene Domain unter `routes` eintragen (sonst `reisebegleitung.<konto>.workers.dev`).
4. Optional `OWNER_NAME`: dein Name, den Empfänger von Teilen-Links sehen („Geteilt von …“).

```bash
npm run app:migrate       # Tabellen anlegen
npm run app:deploy        # Oberfläche bauen und Worker hochladen
npm run app:setup-code    # einmaliger Einrichtungscode (30 min gültig), erscheint nur im Terminal
```

Dann die Seite öffnen, den Einrichtungscode eingeben und einen **Passkey** anlegen (Face ID, Touch ID, Windows Hello …).
Danach wird **einmal** ein Wiederherstellungscode angezeigt – sicher aufbewahren. Weitere Geräte: angemeldet
„Passkey hinzufügen“ (iCloud-/Google-Schlüsselbund synchronisiert Passkeys ohnehin). Auf dem iPhone über „Teilen →
Zum Home-Bildschirm“ als App installieren.

**Benachrichtigungen (optional):** einmal einen VAPID-Schlüssel erzeugen und als Secret hinterlegen, dann neu deployen:

```bash
npm run vapid-keys | npx wrangler secret put VAPID_PRIVATE_JWK --config app/wrangler.jsonc
```

Danach in der App „🔔 Benachrichtigungen bei Problemen“ antippen (je Gerät). Als Absender-Kontakt für die Push-Dienste
wird `CONTACT` verwendet.

Updates: `git pull && npm ci && npm run app:migrate && npm run app:deploy`.

Die App frischt laufende Reisen per Cron jede Minute auf (`triggers` in `app/wrangler.jsonc`; im kostenlosen Plan
sind einige Cron Trigger pro Konto enthalten).

### Als Abhängigkeit in einem eigenen Repo betreiben

Wer seine Konfiguration (Domain, Datenbank, Name) nicht in einem Fork pflegen will: Paket als Abhängigkeit einbinden
(`npm i github:christianender-da/reisebegleitung#<commit>`) und eine eigene `wrangler.jsonc` anlegen, die Worker, Oberfläche
und Migrationen aus `node_modules/reisebegleitung/app/` verwendet:

```jsonc
{
  "name": "meine-reise",
  "main": "../node_modules/reisebegleitung/app/src/worker.ts",
  "compatibility_date": "2026-11-01",
  "compatibility_flags": ["nodejs_compat"],
  "assets": { "directory": "./dist", "binding": "ASSETS", "run_worker_first": true, "not_found_handling": "single-page-application" },
  "vars": { "CONTACT": "du@example.org" },
  "d1_databases": [{ "binding": "DB", "database_name": "meine-reise", "database_id": "…", "migrations_dir": "../node_modules/reisebegleitung/app/migrations" }],
  "triggers": { "crons": ["* * * * *"] }
}
```

Oberfläche bauen: `vite build --config node_modules/reisebegleitung/app/web/vite.config.ts --outDir "$PWD/<ordner>/dist" --emptyOutDir`.

### Lokal entwickeln

```bash
npm run app:migrate:local
npm run app:dev -- --var CONTACT:you@example.org     # http://localhost:8787
npm run app:setup-code -- --local
```

Passkeys funktionieren lokal nur über `http://localhost` (nicht über eine IP-Adresse).

## Bausteine in eine eigene App einbauen

Server (z. B. Cloudflare Worker, D1-Schema aus `migrations/` übernehmen):

```ts
import { createJourneyService, d1Store, handleJourneyRequest } from 'reisebegleitung/server';

const service = createJourneyService({ store: d1Store(env.DB), userAgent: 'meine-app/1.0 (+mail@example.org)' });
// Anmeldung prüft deine App; scope trennt Reiselisten (z. B. je Widget)
return handleJourneyRequest(service, request, '/trips', { scope: 'default', owner: 'me', canEdit: true });

// Hintergrund (Cron jede Minute): laufende Reisen auffrischen
export default { fetch, scheduled: (_e, env, ctx) => ctx.waitUntil(service.refreshActive()) };
```

Benachrichtigungen: `createJourneyService({ …, push: { privateJwk: env.VAPID_PRIVATE_JWK, subject: 'mailto:…' } })` und
im Service Worker der Seite `push`/`notificationclick` behandeln (Vorlage: `app/web/public/sw.js`).

Teilen-Links: `handleSharedRequest(service, token)` (JSON) und `renderSharedLite(await service.shared(token), 'de', { fullUrl: '/r/' + token })` (HTML ohne
JavaScript, mit `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` ausliefern) unter einem öffentlichen Pfad
einhängen, z. B. `/r/<token>/data` und `/r/<token>/lite`; die Seite `/r/<token>` rendert `<SharedView dataUrl=… />`.
Das Foto zum Link liefert `handleSharedAvatar(service, token)`, z. B. unter `/r/<token>/avatar` (Standardadresse von `SharedView`).
Ungültige Tokens per Rate-Limit bremsen.

Betrachtermodus (Apps mit mehreren Personen): im Kontext von `handleJourneyRequest` `viewer` (angemeldete Person, nur dort setzen,
wo sie geteilte Reisen sehen soll – z. B. eigene Widgets) und `shareTargets: async () => [{ id, name }, …]` (mit wem geteilt werden darf,
ohne die Person selbst) übergeben. Dann liefert `GET /trips` zusätzlich `viewing`, der Teilen-Dialog zeigt „Mit Personen teilen“
(`/trips/<id>/grants`). Für eine Seite ohne Widget: `handleViewingRequest(service, request, path, viewer)` (z. B. unter `/api/journey`)
und `<ViewingView api={createJourneyApi('/api/journey')} />`. Schema: `migrations/0005_grants.sql` (`journey_grants`).

**Reiseszene** (ab 0.18.0): `<MitSzene data={…} scope="…">{inhalt}</MitSzene>` legt rechts neben den Inhalt eine leicht animierte
Illustration zu Phase und Verkehrsmittel – nur im Querformat ab ~860 px Breite (iPads quer, Desktop), darunter wird nichts geladen.
Szenen: Depot (keine Reise), Fußweg und Warten je nach nächstem Verkehrsmittel (Bahnhof/Bahnsteig, Tram-, Bushaltestelle, mit
Wartenden), unterwegs Fernverkehr, Nahverkehr, Straßenbahn, Bus (mit Mitreisenden, Landschaft hinter den Fenstern, „Nächster Halt“),
Bewegung erst ab der Abfahrt; `prefers-reduced-motion` ohne Animation. Daten kommen über `onData` der Ansichten. Optionen:
`figurFuer(scope)` → `'eigene' | 'neutral'`, `bilder` (eigene Figur: Bilder mit `-eigene-` im Namen, z. B. `fernverkehr-eigene-winter`,
`fussweg-eigene-sommer-koffer`; fehlende Bilder fallen auf die neutrale Figur zurück), `saison` (`'winter' | 'sommer'`, sonst nach Monat; im Winter auch die Landschaft vor dem Fenster, ab 0.20.0),
`demoErlaubt` (Durchblättern), `lang`. Abstand oben beim Mitwandern: CSS-Variable `--rs-szene-oben`.
Schmale Flächen (iPhone, iPad hochkant; ab 0.21.0): Szene **unter der Reise** im selben Format wie auf dem iPad – `JourneyView`,
`SharedView` und `ViewingView` setzen dafür innerhalb von `MitSzene` automatisch `<SzeneUnten />` ein (immer, ohne Reise das
schlafende Depot bzw. Auto; „Ausblenden“ je Gerät gemerkt, im Datensparmodus anfangs ausgeblendet, Bilder erst beim Hinscrollen).
Die eigenständige App zeigt die Szene im Reise-Bereich und auf Teilen-Links; eine eigene Figur lässt sich als statische Dateien
neben die App legen: `/eigene-figur/bilder.json` = `{ "<name>": "<url>" }`. Ohne diese Datei erscheint die neutrale Figur.
Bilder (WebP, ~5 MB) mit Codex erzeugt, Originale und Prompts in einem privaten Repo des Autors.

**Autoreisen** (ab 0.19.0, **experimentell** – in der Oberfläche so markiert): Beim Anlegen schaltet „Bahn | Auto“ um. Auto: Start und Ziel als Adresse oder Ort
(`GET /places?q=`, Transitous-Geocoder), eine Route mit Fahrzeit und Länge (`GET /plan-car?from=lat,lon&to=lat,lon&…`, Transitous
`directModes=CAR`, ohne ÖPNV-Suche, ohne Verkehrslage); gespeichert als Reise mit einem Abschnitt `mode: 'car'` (Linie in
`shape`, Länge in `distanceM`, Zustand in `journey.car`). Kein Live-Abgleich: Position und Ankunft rechnet `carProgress()` aus
Abfahrt, Fahrzeit und Pausen. Knöpfe (`POST /trips/<id>/car`, `{ action }`): `start` (Losgefahren), `pause`/`resume`,
`roof-open`/`roof-closed`/`roof-auto` (Schalter „Dach“ nur mit `<JourneyView cabrio />`). Die Strecke erscheint ab 0.20.0 auf einer
Karte (statische OpenStreetMap-Kacheln, `<JourneyView tiles="…{z}/{x}/{y}…" />`, `tiles={null}` = nur Linie; die App muss den
Kachelserver in `img-src` erlauben, Standard `https://tile.openstreetmap.org`) mit der geschätzten Position. Reiseszene: schläft (bis zur Abfahrt und nach der Ankunft, solange die Reise in der Liste steht, statt Depot; ohne angelegte Reise Depot mit schlafendem Auto `depot-<eigene|alex>-mit-auto`), beladen (letzte 10 min), Fahrt (Band
Autobahn), Stau, Pause, entladen (15 min nach Ankunft); Alex im neutralen Auto, eigene Figur über `bilder`
(`auto-<zustand>-eigene-<saison>`, Fahrt/Stau `auto-fahrt-eigene-offen|zu`), Dach ohne Angabe nach `dachOffen` bzw. Saison.

**Ereignisse für Betrachter** (ab 0.22.0): `createJourneyService({ …, onTripEvent(e) { … } })` meldet je Freigabe an eine Person
`shared` (beim Teilen), `departed` (Check-in bzw. Abfahrt des ersten Verkehrsmittels; Auto: „Losgefahren“ bzw. Plan), `delayed`
(Ankunft ≥ 15 min später als gebucht, danach in 15-min-Schritten) und `arrived` (Ankunft des letzten Verkehrsmittels; Auto geschätzt,
`status.estimated`). Geprüft wird im Hintergrund-Lauf `refreshActive()` – nur Reisen, die mit Personen geteilt sind (Spalte
`viewer_events`, Migration 0006), jedes Ereignis genau einmal; was beim Teilen schon vorbei ist, steht in der `shared`-Nachricht.
`tripEventMessage(e, 'de' | 'en')` liefert Titel und Text; ob und wie benachrichtigt wird, entscheidet die App (die eigenständige App
nutzt es nicht). Testfahrten lösen die Ereignisse im Zeitraffer aus (ohne Abfragen).

**Echte Position bei Autoreisen** (ab 0.23.0): `createJourneyService({ carPosition: async ({ owner, scope }) => ({ lat, lon, at, speed?, acc? }) | null })`
– die App liefert die aktuelle Messung (z. B. iPhone über Home Assistant). Sie wird beim Abruf an laufende Autoreisen gehängt (eigene
Ansicht, Teilen-Links, Betrachter, Ereignisse), nicht gespeichert. `carProgress()` legt sie auf die Route (bis 3 km Abstand, höchstens
20 min alt), rechnet mit dem gemessenen Tempo weiter und bestimmt die Ankunft aus dem Rest der Strecke; steht das Auto nach der
geplanten Abfahrt noch am Start (ohne „Losgefahren“), gilt die Reise als noch nicht losgefahren. Karte unterwegs: Ausschnitt ~20 km
um das Auto, Knopf „Ganze Strecke“; Hinweis „Standort 12:08“ statt „geschätzt“.

**Automatische Pause** (ab 0.24.0, nur mit `carPosition`): Steht das Auto – letzte Meldung ≥ 8 min alt (in Fahrt meldet ein iPhone
etwa alle 5 min) oder langsamer als 2 m/s und ≥ 4 min alt – und liegt dort eine Rastanlage, ein Parkplatz oder eine Tankstelle,
beginnt eine Pause ab der letzten Meldung („Pause · Rastanlage Reinhardshain Süd seit 09:36“, „automatisch erkannt“). Orte: zuerst
die Rast- und Parkplätze der Autobahnen der Route (Autobahn GmbH, `verkehr.autobahn.de`, frei ohne Schlüssel, 1 Tag im Cache;
die Route merkt sich ihre Autobahnen in `leg.roads`), sonst OpenStreetMap über Overpass (`overpassUrl`, 30 Tage im Cache, nach
Fehlern 5 min Ruhe). Ohne solchen Ort (Stau, Ampel) keine Pause. Sie endet, sobald eine neue Meldung > 300 m entfernt oder schneller
als 5 m/s ist; nach „Weiter“ von Hand beginnt am selben Halt keine neue. Der Pause-Knopf bleibt.

**Verkehrslage** (ab 0.24.0, nur mit `carPosition`): `createJourneyService({ traffic: { tomtomKey } })` – TomTom-Schlüssel mit
„Routing API“ (developer.tomtom.com, ohne Kreditkarte). In Fahrt höchstens alle 5 min je Reise eine Abfrage vom Standort zum Ziel
mit Live-Verkehr (`calculateRoute`, `traffic=true`, `sectionType=traffic`): Ankunft mit Stau, „+12 min Verkehr“, nächste Störung
(„Stau in 8 km (3 km, +10 min)“, Baustelle, Sperrung), Staus rot auf der Karte; liegt das Auto in einem Stauabschnitt: „Im Stau“,
Reiseszene Stau und keine automatische Pause. Nicht gespeichert; Abfragen älter als 15 min zählen nicht. Ohne Schlüssel wie bisher.

**Neue Version** (ab 0.21.1): Die App schickt `X-App-Version` in jeder API-Antwort; `createJourneyApi(base, { onVersion: bleibAktuell(VERSION) })`
lädt offene Seiten bei abweichender Version neu, sobald sie sichtbar sind und niemand etwas eingibt (keine zusätzlichen Anfragen).

Eigene Darstellung der App (z. B. eine Illustration neben der Reise): `<JourneyView onData={(d) => …} />` liefert nach jedem
Laden `{ trips, viewing }` (Typ `JourneyData`) – ohne zusätzliche Abrufe. Ebenso `<ViewingView onData={…} />` (ab 0.17.0, `trips` leer)
und `<SharedView onData={(d) => …} />` (Typ `SharedData`: die Antwort des Teilen-Links samt eventueller Zusatzfelder der App). Geteilte Reisen (`ViewingTrip`) tragen `scope`, den
Bereich der Teilenden in der App, damit die App sie eigenen Daten zuordnen kann.

Oberfläche (Preact):

```tsx
import { createJourneyApi, JourneyView } from 'reisebegleitung/ui';
import 'reisebegleitung/ui/styles.css';

<JourneyView api={createJourneyApi('/api/journey')} canEdit lang="de" />;
```

Die Stile nutzen die CSS-Variablen der Seite (`--bg`, `--card`, `--text`, `--muted`, `--line`, `--accent`, `--on`, `--busy`,
`--danger`), sonst helle Standardfarben. Die Quellen sind TypeScript (`.ts`-Importe): im Projekt
`allowImportingTsExtensions` aktivieren; Vite und Wrangler bündeln sie direkt.

Bibliothek allein:

```ts
import { createClient, progress, refreshJourney, transfers } from 'reisebegleitung';

const client = createClient({ userAgent: 'meine-app/1.0 (+https://example.org/kontakt)' });
const [from] = await client.searchStops('Darmstadt Hbf');
const [to] = await client.searchStops('Kassel-Wilhelmshöhe');
const [journey] = await client.plan({ from: from.id, to: to.id });
const { journey: live } = await refreshJourney(journey, (tripId) => client.trip(tripId));
console.log(progress(live).phase, transfers(live));
```

### Nerd-Modus

Schalter „🤓 Nerd-Modus“ unter der Reiseliste bzw. auf Teilen-Links (gemerkt nur im jeweiligen Browser). Eingeschaltet hat
jede Fahrt einen aufklappbaren Bereich „Fahrzeug & Position“:

- **Position:** sofort, nur aus Fahrplan und Echtzeit berechnet und immer als „geschätzt“ gekennzeichnet (keine GPS-Daten).
- **Fahrzeug:** erst beim Aufklappen ein Abruf. Kennzeichnung „laut Wagenreihung“ (nur mit eingereichter Quelle),
  „typisch für diese Linie“ (Tabelle der einbindenden App) oder „nur die Zuggattung ist bekannt“.
- **Steckbrief:** Anfang des Artikels aus der deutschsprachigen Wikipedia (CC BY-SA 4.0, mit Link) und Foto aus
  Wikimedia Commons mit Urheber, Lizenz und Dateiseite direkt darunter – **ohne vollständigen Nachweis kein Foto**.
  Das Foto kommt über den eigenen Server, Betrachter laden nichts direkt von Wikimedia.
- **„Quellen & Lizenzen“** (aufklappbar unten): alle genutzten externen Projekte mit Link und Bedingungen; eigene Quellen
  der App über `extraSources` (`JourneyView`, `SharedView`, `Credits`).
- **Einfache Ansicht** (`/lite?nerd=1`): Fahrzeug und geschätzte Position als Text, ohne Bild und ohne Abrufe.
- **Testhaltestelle:** feste Beispieldaten, es wird nichts abgefragt.

Einbinden:

- `createJourneyService({ …, vehicle: { typical: [{ line: /^S\s?\d$/, operator: /Rhein-Main/, series: '430' }] } })`;
  `vehicle: false` schaltet den Nerd-Modus ab. Tabelle über `typicalTable` (Zeilen Linie/Betreiber → Baureihe aus `SERIES`/
  `LOCOMOTIVES` oder eigener Eintrag); regionales Wissen gehört in die App, nicht ins Paket.
- Schnittstelle: `GET /trips/<id>/legs/<k>/vehicle` und `…/vehicle/image` (in `handleJourneyRequest`, für alle, die die
  Reisen sehen). Teilen-Links: `handleSharedVehicle(service, token, k)` und `handleSharedVehicleImage(service, token, k)`
  unter `/r/<token>/vehicle/<k>` bzw. `/r/<token>/vehicle/<k>/image` einhängen (Standardadresse von `SharedView`, sonst
  `vehicleUrl`; `vehicleUrl={null}` blendet den Schalter aus). Lite: `renderSharedLite(…, { nerd: { on, toggleUrl,
  guess: service.vehicleGuess } })`.
- Bausteine: `guessVehicle`, `typicalTable`, `seriesFromUic`, `parseVehicleSequence`, `estimatePosition`, `vehicleView`,
  `SOURCES`/`vehicleSources`; Server: `createVehicleLookup({ userAgent, cache, fetchSequence? })` mit `wiki()`, `image()`
  (Durchreiche nur für Commons-Vorschaubilder von `upload.wikimedia.org` bzw. `thumb.wikimedia.org`) und `coachSequence()`.

**Typisches Fahrzeug je Linie (ab 0.10.0-beta.1):** eingebaute Tabellen für den Rhein-Main-Verkehrsverbund (`TYPICAL_RMV`,
68 RE/RB/S-Linien) und Sachsen-Anhalt (`TYPICAL_ST`, ab 0.11.0-beta.1: 49 Linien inkl. Halle/Merseburg und S-Bahn
Mitteldeutschland, Fotos in Betreiberfarben, Länderbahn-Mireo auf S5/S5X) und Thüringen (`TYPICAL_TH`, 53 Linien inkl. Erfurt) aus
den Wikipedia-Linienlisten (Spalte „Fahrzeuge im Regelbetrieb“, CC BY-SA 4.0 – Nachweis
erscheint am Fahrzeug). Einschalten: `createJourneyService({ vehicle: { typical: TYPICAL_RMV } })`, in der eigenständigen
App per Variable `TYPICAL_TABLES="rmv,sachsen-anhalt,thueringen"`. Aktualisieren: `npm run typical` (liest die Liste über die Wikipedia-API und
schreibt `src/core/typical-rmv.generated.ts`; kein Abruf zur Laufzeit). Eigene Listen: `typicalFromLines(lines, sourceId)`; genauere Baureihe/Foto je Linie oder Betreiber: `TypicalDetail`.

**Eigene Angabe (ab 0.9.0-beta.1):** Wer bearbeiten darf, tippt in „Fahrzeug & Position“ die Fahrzeugnummer ein
(„423 412“, 12-stellige UIC-Nummer mit Prüfziffer, ICE „Tz 9004“) – dann heißt es „laut deiner Angabe“, auch auf
Teilen-Links. Mit `vehicle.identifyPhoto` (z. B. ein Bildmodell der einbindenden App, Key bleibt dort) erscheint
„📷 Per Foto bestimmen“: Foto im Browser auf 1024 px verkleinert und ohne Metadaten, nicht gespeichert; gelesene Nummer →
exakt, sonst Baureihe nur bei sicherer Erkennung. `vehicle.onObserved` meldet jede Angabe als Sichtung (Linie, Betreiber,
Baureihe, Nummer – ohne Foto), z. B. um eine „typisch“-Tabelle zu verbessern. Gespeichert wird die Angabe je Abschnitt in
`journey_prefs` (keine Migration). Schnittstelle: `PUT`/`DELETE /trips/<id>/legs/<k>/vehicle`, `POST …/vehicle/photo`.

**Ohne Reise (ab 0.12.0-beta.1), z. B. für eine Abfahrtstafel:** `service.vehicleForLine({ line, operator, mode })`
(Tabelle „typisch“ bzw. Gattung + Steckbrief, `leg: -1`) und `service.vehicleImageForLine(…)` (Foto-Durchreiche); in
der Oberfläche `<VehiclePanel load={…} imageUrl={…} lang="de" />` (lädt beim Anzeigen; `load` bitte stabil halten, z. B.
`useCallback`).

**Straßenbahn (ab 0.14.0-beta.1):** `TYPICAL_TRAM` für Darmstadt (HEAG mobilo: ST12–ST15, Linie 3 nur Niederflur), Halle
(HAVAG: MGT6D, MGT-K, Stadler Tina) und Erfurt (EVAG: MGT6D, Combino, Tramlink) – typischer Einsatz je Linie aus den
Wikipedia-Artikeln der Betriebe, Fotos aus der jeweiligen Stadt. Wagennummern („101“, „Tw 0786“) ergeben den Wagentyp,
immer zusammen mit dem Betreiber (`tramTypeFor`; Halle und Erfurt nutzen beide 6xx-Nummern). App: `TYPICAL_TABLES` um
`strassenbahn` ergänzen. Baustein `<StationPanel load imageUrl nearby lang>` für Bahnhöfe außerhalb der Reisebegleitung.

**Bahnhöfe (ab 0.13.0-beta.1):** Im Nerd-Modus klappt bei Start, Umstiegen und Ziel „🏛 Bahnhof“ auf: Name, Kurzdaten
(eröffnet, Gleise, Kulturdenkmal), Foto mit Nachweis, Anfang des Wikipedia-Artikels. Zuordnung ohne Raten über Wikidata:
DHID (IFOPT, P12393 – steckt in Transitous-IDs) bzw. EVA (IBNR, P954); trifft die DHID eine Straßenbahn-/Bushaltestelle
ohne Artikel, geht es über „Umsteigebahnhof“ (P833) zum Bahnhof (bevorzugt mit EVA). Darunter „📍 Umgebung“ aus
OpenStreetMap (Overpass): je Art die nächste Stelle im Umkreis von 300 m – WC, Bäcker, Café, Supermarkt, Apotheke,
Geldautomat, Fahrradstellplätze, Taxi, Schließfächer – mit Entfernung, Öffnungszeiten und Link; Nachweis
„© OpenStreetMap-Mitwirkende“. Overpass ist oft langsam (Test: 36–40 s), deshalb eigener Abruf beim Aufklappen und 7 Tage
Cache; Steckbrief 30 Tage. Schnittstelle: `GET /stations?dhid=…&eva=…`, `/stations/image`, `/stations/nearby?lat=…&lon=…`;
Teilen-Links: `handleSharedStation(service, token, rest, request)` unter `/r/<token>/station…`. Server-Baustein:
`createStationLookup({ userAgent, cache })`; Kern: `dhidFromStopId`, `nearbyFromOverpass`, `StationView`.

Last: Abrufe nur beim Aufklappen (nie im Minuten-Cron), Steckbrief 7 Tage und Fotos 30 Tage im Cache.

**Wagenreihung:** Es gibt keine frei nutzbare Quelle. Die inoffizielle bahn.de-Schnittstelle lehnte im Spike (2026-12-04)
jede Anfrage mit 403 `OPS_BLOCKED` ab (Bot-Schutz), die offizielle DB-API RIS::Transports ist Eisenbahnverkehrsunternehmen
vorbehalten. Das Paket fragt deshalb selbst keine Wagenreihung ab – Standard ist „typisch“ bzw. die Gattung. Wer berechtigt
ist, reicht eine Quelle als `vehicle.fetchSequence` ein.

## App-Icon

Quelle ist `app/web/public/icon.svg` (Zug mit Strecke und Ziel-Pin, 512 × 512, vollflächiger Hintergrund – Ecken rundet das System).
**iOS nimmt für den Home-Bildschirm kein SVG**, sondern nur `apple-touch-icon.png` (180 × 180, ohne Transparenz); fehlt es, zeigt
das iPhone ein verkleinertes Bild der Seite. Das Manifest nutzt `icon-192.png`, `icon-512.png` und `icon-maskable-512.png`
(Inhalt in der sicheren Zone, 80 %), Benachrichtigungen `icon-192.png`. Nach einer Änderung am SVG die PNGs neu erzeugen:

```bash
npx -y playwright@1 install chromium   # einmalig
node scripts/render-icons.mjs
```

Ein schon abgelegtes Home-Bildschirm-Symbol übernimmt ein neues Icon erst nach Entfernen und erneutem „Zum Home-Bildschirm“.

### Startbild (Splash-Screen)

**Android** baut den Startbildschirm selbst aus dem Manifest: Icon auf `background_color` (`#0f4f63`).
**iOS/iPadOS** zeigt nur ein `apple-touch-startup-image`, das pixelgenau zur Fenstergröße passt – deshalb liegt in
`app/web/public/splash/` je Gerät und Ausrichtung ein PNG (Zug mit Strecke auf dem Verlauf der Icon-Farben), eingebunden in
`app/web/index.html`. Abgedeckt sind iPhone 17 (402 × 874 pt, @3x) und iPad Pro 11″ (834 × 1194 pt, @2x); andere Geräte
starten wie bisher ohne Bild. Neu erzeugen bzw. ein Gerät ergänzen (Liste `DEVICES` im Skript, dann die `<link>`-Zeilen):

```bash
node scripts/render-splash.mjs
```

Auch das Startbild erscheint erst nach Entfernen und erneutem Ablegen auf dem Home-Bildschirm.

## Nutzungsregeln von Transitous

Transitous wird von Freiwilligen betrieben. Wer `api.transitous.org` nutzt, muss die
[Nutzungsregeln](https://transitous.org/api/) einhalten, u. a.:

- nur Open-Source- und nicht-kommerzielle Nutzung,
- `User-Agent` mit Anwendungsname, Version und Kontakt (die App verlangt `CONTACT`),
- sichtbarer Link auf <https://transitous.org/sources/> (ist in der Oberfläche eingebaut) und Beachtung der Lizenzen der Quellen,
- wenig Last: mehr als ca. 720 Verbindungssuchen pro Tag nur nach Absprache. Die Live-Verfolgung nutzt den
  günstigeren Fahrtverlauf mit 60 s Cache und läuft nur von 3 h vor Abfahrt bis kurz nach Ankunft.

Bitte nicht als öffentlichen Dienst für viele Nutzer betreiben – gedacht ist eine Installation pro Person/Familie.

## Entwicklung

```bash
npm test            # node --test, mit echten (gekürzten) Transitous-Antworten in test/fixtures
npm run typecheck
```

Die Ticketregeln sind eine Vereinfachung der Fahrgastrechte (Stand 2026) und keine Rechtsauskunft.

## Haftungsausschluss

Dieses Projekt ist eine **Beta-Version** und ein privates Open-Source-Projekt. Es ist **kein Angebot der Deutschen Bahn**
oder eines anderen Verkehrsunternehmens und steht mit ihnen in keiner Verbindung.

- **Keine Gewähr für die Daten:** Fahrplan- und Echtzeitdaten stammen aus offenen Quellen (Transitous und deren
  Datenlieferanten). Sie können unvollständig, verspätet oder falsch sein; Gleiswechsel, Ausfälle, Ersatzverkehr oder
  Umleitungen fehlen unter Umständen. Maßgeblich sind die Auskünfte der Verkehrsunternehmen (Aushänge, Ansagen,
  offizielle Apps).
- **Keine Rechtsberatung:** Die Ticketregeln (z. B. Aufhebung der Zugbindung, Nutzung mit Deutschlandticket) sind
  vereinfacht und können von den Beförderungsbedingungen und Fahrgastrechten im Einzelfall abweichen.
- **Anschlüsse und Alternativen** sind Vorschläge. Ob ein Anschluss erreicht wird oder eine Alternative mit dem Ticket
  genutzt werden darf, liegt in der eigenen Verantwortung.
- **Haftung:** Die Software wird ohne Gewährleistung bereitgestellt (siehe [LICENSE](LICENSE)). Für Schäden aus der Nutzung,
  z. B. verpasste Verbindungen, zusätzliche Fahrt- oder Übernachtungskosten, wird – soweit gesetzlich zulässig – keine
  Haftung übernommen. Die Haftung für Vorsatz und grobe Fahrlässigkeit sowie für Schäden aus der Verletzung des Lebens,
  des Körpers oder der Gesundheit bleibt unberührt.
- **Eigene Installationen** betreibt jede und jeder in eigener Verantwortung, einschließlich Datenschutz gegenüber Personen,
  mit denen Reisen geteilt werden, und der Einhaltung der Nutzungsregeln von Transitous.

*Disclaimer (English): Beta software, provided "as is" without warranty. Not affiliated with Deutsche Bahn or any transport
operator. Timetable and real-time data come from open sources and may be incomplete or wrong; ticket rules are simplified
and not legal advice. Always check official operator information. Self-hosted instances are operated at your own
responsibility.*

## Lizenz

MIT – siehe [LICENSE](LICENSE). Fahrplandaten: siehe <https://transitous.org/sources/>.
