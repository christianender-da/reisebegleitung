#!/usr/bin/env node
/**
 * iOS-Startbilder (apple-touch-startup-image) erzeugen.
 * iOS zeigt ein Startbild nur, wenn es pixelgenau zur Fenstergröße passt – daher eine Datei je Gerät und Ausrichtung.
 * Android baut den Splash selbst aus dem Manifest (Icon + background_color #0f4f63), dafür ist hier nichts nötig.
 *
 * Braucht Playwright mit Chromium (nicht Teil der Abhängigkeiten); sharp (falls vorhanden) verkleinert die PNGs:
 *   npx -y playwright@1 install chromium && node scripts/render-splash.mjs
 *   (anderes Chrome: CHROME_PATH=/pfad/zu/chrome node scripts/render-splash.mjs)
 * Erzeugt: app/web/public/splash/<gerät>-<portrait|landscape>.png
 * Neues Gerät: in DEVICES ergänzen, Skript laufen lassen und die <link>-Zeilen in app/web/index.html ergänzen.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
let sharp = null;
try {
  sharp = require('sharp');
} catch {
  /* ohne sharp: unkomprimierte PNGs */
}

const dir = new URL('../app/web/public/splash/', import.meta.url).pathname;

// Geräte in CSS-Pixeln (Hochformat) + Pixeldichte
const DEVICES = [
  { name: 'iphone-402x874', w: 402, h: 874, dpr: 3 }, // iPhone 17 (auch 16 Pro / 17 Pro)
  { name: 'ipad-834x1194', w: 834, h: 1194, dpr: 2 }, // iPad Pro 11″ (M1/M2), iPad Air 11″
];

const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', Inter, system-ui, sans-serif";

// Motiv direkt aus icon.svg (ab 0.24.0, Zug und Auto): alles nach dem Hintergrund-Rechteck, dazu die <defs> (clipPath des Autos)
const ICON = readFileSync(new URL('../app/web/public/icon.svg', import.meta.url), 'utf8');
const MOTIV = ICON.replace(/^[\s\S]*?<rect width="512" height="512"[^>]*\/>/, '').replace(/<\/svg>\s*$/, '');

// Variante B „Markenverlauf“: Verlauf aus den Icon-Farben, Zug, Name, Beta
const BOX = [390, 440];
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%}
body{background:linear-gradient(160deg,#1f8f6a 0%,#0f4f63 70%);font-family:${FONT};display:flex;align-items:center;justify-content:center;overflow:hidden}
#c{display:flex;flex-direction:column;align-items:center}
</style></head><body><div id="c">
<svg viewBox="50 90 430 360" width="330" height="276">${MOTIV}</svg>
<div style="margin-top:30px;font-size:28px;font-weight:600;color:#fff">Reisebegleitung</div>
<div style="margin-top:10px;font-size:12px;font-weight:600;letter-spacing:.6px;padding:3px 10px;border-radius:999px;background:rgba(255,255,255,.16);color:#fff">BETA</div>
</div><script>
const s = Math.min(1, innerWidth / ${BOX[0]}, (innerHeight * 0.82) / ${BOX[1]});
document.getElementById('c').style.transform = 'scale(' + s + ')';
</script></body></html>`;

mkdirSync(dir, { recursive: true });
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
for (const d of DEVICES) {
  for (const o of ['portrait', 'landscape']) {
    const [w, h] = o === 'portrait' ? [d.w, d.h] : [d.h, d.w];
    const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: d.dpr });
    await p.setContent(html);
    await p.evaluate(() => document.fonts.ready);
    const png = await p.screenshot();
    await p.close();
    const file = `${dir}${d.name}-${o}.png`;
    if (sharp) await sharp(png).png({ palette: true, quality: 95, dither: 1, effort: 10, compressionLevel: 9 }).toFile(file);
    else writeFileSync(file, png);
    console.log(`splash/${d.name}-${o}.png  ${w * d.dpr}×${h * d.dpr}`);
  }
}
await browser.close();
