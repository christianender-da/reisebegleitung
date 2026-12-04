/**
 * Foto/Avatar im Browser vorbereiten: quadratisch zuschneiden (bei Hochformat etwas nach oben versetzt, damit der Kopf
 * drin bleibt), auf 256 px verkleinern und neu als JPEG speichern. Durch das Neu-Speichern fallen Zusatzdaten wie
 * GPS-Position und Kameradaten (EXIF) weg. Ergebnis: data:-URL (typisch 15–40 KB).
 * Die Drehung aus den Kameradaten (Hochformat-Fotos vom iPhone) wendet der Browser beim Laden des Bildes an.
 */
export async function prepareAvatar(file: Blob, size = 256, quality = 0.85): Promise<string> {
  // Als data:-URL einlesen, nicht über URL.createObjectURL: blob:-Adressen blockiert eine strenge CSP
  // (img-src 'self' data:), wie sie die App und das Dashboard setzen.
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('read'));
    r.readAsDataURL(file);
  });
  const img = new Image();
  img.src = url;
  await img.decode();
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const s = Math.min(w, h);
  if (!s) throw new Error('empty');
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('canvas');
  ctx.fillStyle = '#ffffff'; // JPEG kennt keine Transparenz
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, (w - s) / 2, (h - s) * 0.3, s, s, 0, 0, size, size);
  return c.toDataURL('image/jpeg', quality);
}

/**
 * Foto für die Fahrzeugerkennung: längste Seite höchstens `max` px, als JPEG neu kodiert (entfernt EXIF/GPS),
 * als data:-URL (CSP-tauglich, siehe oben).
 */
export async function preparePhoto(file: Blob, max = 1024, quality = 0.8): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('read'));
    r.readAsDataURL(file);
  });
  const img = new Image();
  img.src = url;
  await img.decode();
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) throw new Error('empty');
  const f = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * f);
  c.height = Math.round(h * f);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('canvas');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}
