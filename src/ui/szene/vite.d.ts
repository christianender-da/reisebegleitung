/** Vite: import.meta.glob (Bilder der Reiseszene, eager mit ?url) – die einbindende App baut mit Vite */
interface ImportMeta {
  glob<T = unknown>(pattern: string, options?: { eager?: boolean; query?: string; import?: string }): Record<string, T>;
}
