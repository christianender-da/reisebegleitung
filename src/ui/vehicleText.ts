/** Texte zum Nerd-Modus, gemeinsam für Oberfläche und einfache Ansicht (lite) */
import type { VehicleGuess, VehiclePosition } from '../core/vehicle.ts';
import type { I18n } from './i18n.ts';

/** „Zwischen X und Y, noch n Halte“ usw. – immer geschätzt */
export function positionText(i: I18n, p: VehiclePosition | undefined): string {
  if (!p) return '';
  if (p.kind === 'before') return i.t('posBefore', { time: i.time(p.departsAt) });
  if (p.kind === 'at') return i.t('posAt', { name: p.stop.stop.name, n: p.stopsLeft });
  if (p.kind === 'between') return i.t('posBetween', { from: p.from.stop.name, to: p.to.stop.name, n: p.stopsLeft });
  return i.t('posArrived', { name: p.at.stop.name });
}

/** Anzeigename des Fahrzeugs aus der Schätzung */
export function vehicleName(i: I18n, g: Pick<VehicleGuess, 'series' | 'product'> | undefined): string {
  return g?.series?.name ?? g?.product?.name ?? i.t('vehicleUnknown');
}
