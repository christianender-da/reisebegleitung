/** Empfängerseite eines Teilen-Links (/r/<token>): ohne Anmeldung, nur ansehen */
import { render } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import '../../../src/ui/styles.css';
import './app.css';
import { syncThemeColor } from './theme.ts';
import { MitSzene, SharedView, type Figurart, type JourneyData, type Lang, type SharedData } from '../../../src/ui/index.ts';
import { eigeneBilder } from './figur.ts';

syncThemeColor();

const lang: Lang = navigator.language?.toLowerCase().startsWith('de') ? 'de' : 'en';
document.documentElement.lang = lang;
const token = location.pathname.split('/')[2] ?? '';

/** ab 0.18.0 mit Reiseszene rechts (Querformat, breit genug) – geteilt werden nur Reisen des Betreibers → eigene Figur, wenn vorhanden */
function Seite() {
  const [d, setD] = useState<SharedData | null>(null);
  const [bilder, setBilder] = useState<Record<string, string> | null>(null);
  // stabil, ändert sich nur, wenn die eigenen Bilder geladen sind (die Szene merkt sich die Figur je Funktion)
  const figurFuer = useMemo(() => (): Figurart => (bilder ? 'eigene' : 'neutral'), [bilder]);
  useEffect(() => {
    eigeneBilder().then(setBilder);
  }, []);
  const data: JourneyData | null = d
    ? { trips: [], viewing: [{ id: 'link', trip: d.trip, sharedBy: d.sharedBy, expiresAt: d.expiresAt, avatar: d.avatar ?? null, scope: 'link' }] }
    : null;
  return (
    <main class="shell plain">
      <MitSzene data={data} scope="link" lang={lang} bilder={bilder ?? undefined} figurFuer={figurFuer}>
        <SharedView dataUrl={`/r/${encodeURIComponent(token)}/data`} liteUrl={`/r/${encodeURIComponent(token)}/lite`} lang={lang} onData={setD} />
      </MitSzene>
    </main>
  );
}

render(<Seite />, document.getElementById('app')!);
