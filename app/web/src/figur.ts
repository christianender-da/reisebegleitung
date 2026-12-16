/**
 * Eigene Figur für die Reiseszene (ab 0.18.0): Betreiber können neben die App unter /eigene-figur/ eigene Bilder legen,
 * dazu /eigene-figur/bilder.json = { "<name>": "<url>" } mit Namen wie „fernverkehr-eigene-winter“ (siehe README).
 * Ohne diese Datei zeigt die Szene die neutrale Figur aus dem Paket. Wird einmal je Seitenaufruf geladen.
 */
let laden: Promise<Record<string, string> | null> | null = null;

export function eigeneBilder(): Promise<Record<string, string> | null> {
  laden ??= fetch('/eigene-figur/bilder.json', { credentials: 'omit' })
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, string>>) : null))
    .catch(() => null);
  return laden;
}
