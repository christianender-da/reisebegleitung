/**
 * Neue Version → Seite neu laden (ab 0.21.1). Hintergrund: Auf dem iPhone bleiben Web-Apps oft stundenlang offen und holen
 * jede Minute frische Daten, laufen aber mit altem Code weiter (2026-12-17: eine Autoreise erschien in einem seit dem Morgen offenen
 * Tab als Zugfahrt „?“). Der Server schickt seine Version im Kopf `X-App-Version` mit; weicht sie ab, lädt die Seite neu – erst,
 * wenn sie sichtbar ist und niemand gerade etwas eingibt (kein Formular „Reise anlegen“, kein Eingabefeld im Fokus).
 * Keine zusätzlichen Anfragen: es zählt jede Antwort, die die App ohnehin holt.
 */
let wartet = false;

function tippt(): boolean {
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a as HTMLElement).isContentEditable)) return true;
  // „Reise anlegen“ offen: Eingaben nicht verlieren
  return !!document.querySelector('.rb-new');
}

function versuchen() {
  if (wartet && document.visibilityState === 'visible' && !tippt()) location.reload();
}

/**
 * Für `createJourneyApi(base, { onVersion: bleibAktuell(VERSION) })` bzw. eigene Abrufe: liefert eine Funktion, die mit der
 * Version des Servers aufgerufen wird.
 */
export function bleibAktuell(eigene: string): (server: string) => void {
  return (server) => {
    if (!server || server === eigene || wartet) return;
    wartet = true;
    document.addEventListener('visibilitychange', versuchen);
    setInterval(versuchen, 30_000);
    versuchen();
  };
}
