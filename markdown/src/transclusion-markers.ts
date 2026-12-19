/**
 * Константы формата маркеров трансклюзий (ADR `85a7a01e`, ТП2).
 *
 * Отдельный листовой модуль: константы нужны и развёртке
 * (`transclusion.ts` — эмитит маркеры), и блочной обёртке рендерера
 * (`transclusion-block.ts` — распознаёт их). Вынесены сюда, чтобы
 * `transclusion.ts` мог брать грамматику кода у единого рендерера
 * (`renderer.ts`) без цикла импортов: `renderer.ts` тянет
 * `transclusion-block.ts`, а тот — эти значения, а не сам разворачиватель.
 *
 * Публичный API не меняется: `@etn/markdown` по-прежнему экспортирует обе
 * константы (через `index.ts`).
 */

/** Depth cap of the recursive expansion (requirement `166a7555`, const). */
export const TRANSCLUSION_MAX_DEPTH = 5;

/** Prefix of every boundary marker (ADR `85a7a01e`). */
export const TRANSCLUSION_MARKER_PREFIX = 'etn:transclusion';
