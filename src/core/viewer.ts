/**
 * Ereignisse für Betrachter (ab 0.22.0): Wer eine Reise mit jemandem teilt, kann ihn benachrichtigen lassen, wenn die Reise
 * losgeht, sich deutlich verspätet und ankommt. Hier nur die reine Logik (ohne Speicher, ohne Versand):
 *
 * - losgefahren: Check-in in einem Verkehrsmittel oder (Echtzeit-)Abfahrt des ersten Verkehrsmittels vorbei – ein Fußweg am
 *   Anfang zählt nicht; ist das erste Verkehrsmittel als verpasst markiert, erst mit dem Ersatz.
 *   Auto: Knopf „Losgefahren“ bzw. geplante Abfahrt.
 * - angekommen: (Echtzeit-)Ankunft des letzten Verkehrsmittels vorbei (Fußweg am Ende zählt nicht). Auto: geschätzt aus
 *   Fahrzeit und Pausen („voraussichtlich“), solange keine echte Position bekannt ist.
 * - verspätet: erwartete Ankunft ≥ 15 min nach der geplanten, danach erst wieder bei weiteren ≥ 15 min.
 *
 * Bereits gemeldete Ereignisse stehen je Reise in `ViewerMarks`, damit jedes genau einmal kommt.
 */
import { carProgress, isCarJourney } from './car.ts';
import type { Boarding } from './boarding.ts';
import { arrTime, depTime, firstRide, journeyEnd, journeyEnds, journeyPlannedEnd, journeyStart, lastRide, ms } from './journey.ts';
import type { Journey } from './types.ts';

export type ViewerEventKind = 'departed' | 'arrived' | 'delayed';

/** Schritt, ab dem eine Verspätung gemeldet wird (und um den sie danach wieder wachsen muss) */
export const VIEWER_DELAY_STEP_MIN = 15;

/** schon gemeldete Ereignisse einer Reise */
export interface ViewerMarks {
  departed?: string;
  arrived?: string;
  /** zuletzt gemeldete (bzw. beim Teilen bestehende) Verspätung in Minuten */
  delay?: number;
}

export interface ViewerStatus {
  from: string;
  to: string;
  /** Abfahrt (tatsächlich bzw. erwartet) */
  departAt: string;
  /** erwartete Ankunft */
  arriveAt: string;
  /** geplante Ankunft (wie gebucht) */
  plannedArriveAt: string;
  /** erwartete minus geplante Ankunft, mindestens 0 */
  delayMin: number;
  departed: boolean;
  arrived: boolean;
  car: boolean;
  /** Ankunft nur geschätzt (Auto ohne echte Position) */
  estimated: boolean;
}

/**
 * Stand für Betrachter. `planned` = Reise wie gebucht (Verspätung gegen deren Ankunft, auch wenn inzwischen eine Alternative
 * übernommen wurde).
 */
export function viewerStatus(j: Journey, boarding: Boarding | undefined, now = Date.now(), planned?: Journey): ViewerStatus {
  const { from, to } = journeyEnds(j);
  if (isCarJourney(j)) {
    const cp = carProgress(j, now);
    return {
      from,
      to,
      departAt: cp.departAt,
      arriveAt: cp.arriveAt,
      plannedArriveAt: cp.plannedArriveAt,
      delayMin: Math.max(0, Math.round((ms(cp.arriveAt) - ms(cp.plannedArriveAt)) / 60_000)) || 0,
      departed: cp.phase !== 'before',
      arrived: cp.phase === 'arrived',
      car: true,
      estimated: true,
    };
  }
  const fr = firstRide(j);
  const lr = lastRide(j);
  const firstIdx = fr ? j.legs.indexOf(fr) : -1;
  const checkedIn = !!boarding?.checkins.length;
  const missedFirst = !!boarding?.missed.some((m) => m.leg === firstIdx);
  const departAt = (fr ? depTime(fr.from) : journeyStart(j)) ?? '';
  const arriveAt = (lr ? arrTime(lr.to) : journeyEnd(j)) ?? '';
  const plannedArriveAt = (planned ? lastRide(planned)?.to.plannedArrival ?? journeyPlannedEnd(planned) : lr?.to.plannedArrival ?? journeyPlannedEnd(j)) ?? arriveAt;
  const departed = checkedIn || (!missedFirst && now >= ms(departAt));
  const arrived = departed && now >= ms(arriveAt);
  const delayMin = Math.max(0, Math.round((ms(arriveAt) - ms(plannedArriveAt)) / 60_000)) || 0;
  return { from, to, departAt, arriveAt, plannedArriveAt, delayMin, departed, arrived, car: false, estimated: false };
}

/** Ereignisse, die jetzt fällig sind (angekommen ersetzt ein nicht gemeldetes „losgefahren“ und jede Verspätung) */
export function dueViewerEvents(s: ViewerStatus, marks: ViewerMarks): ViewerEventKind[] {
  if (s.arrived) return marks.arrived ? [] : ['arrived'];
  const out: ViewerEventKind[] = [];
  if (s.departed && !marks.departed) out.push('departed');
  if (s.delayMin >= Math.max(VIEWER_DELAY_STEP_MIN, (marks.delay ?? 0) + VIEWER_DELAY_STEP_MIN)) out.push('delayed');
  return out;
}

/** Marken nach dem Melden (bzw. beim ersten Teilen: was schon vorbei ist, gilt als gemeldet) */
export function markViewerEvents(s: ViewerStatus, marks: ViewerMarks, now = Date.now(), all = false): ViewerMarks {
  const at = new Date(now).toISOString();
  const next: ViewerMarks = { ...marks };
  const due = all ? (['departed', 'arrived', 'delayed'] as ViewerEventKind[]) : dueViewerEvents(s, marks);
  if ((due.includes('departed') || due.includes('arrived')) && s.departed) next.departed ??= at;
  if (due.includes('arrived') && s.arrived) next.arrived ??= at;
  if (due.includes('delayed') || due.includes('arrived') || all) next.delay = Math.max(next.delay ?? 0, s.delayMin);
  return next;
}
