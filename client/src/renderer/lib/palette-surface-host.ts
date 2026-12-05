/**
 * Контейнеры поверхностей палитры команд — обратная связь рабочего стола
 * (задача `b6f37215`, ADR «Рамка области-источника палитры команд»).
 *
 * Правило состава палитры (`palette-surface.ts`) задаёт ВИД поверхности, но
 * рамке-источнику нужен её DOM-контейнер. По «правилу аналогов»
 * (`lib/screen-thought-source.ts`) экран регистрирует свой контейнер здесь:
 * ключ — тот же `PaletteSurface`, поэтому собственного перечня панелей и
 * второго определения поверхности не появляется. Рабочий стол регистрирует
 * контейнеры видов и редактора в `screens/workspace.ts`; без рабочего стола
 * регистраций нет — рамки нет.
 *
 * Модуль хранит только ссылки (никакого персиста): контейнер — часть живого
 * кадра вида, после пересборки рабочего стола регистрируется заново.
 */

import type { PaletteSurface } from './palette-surface.js';

/** Контейнеры смонтированных поверхностей (регистрируются экраном). */
const hosts = new Map<PaletteSurface, HTMLElement>();

/** Зарегистрировать контейнер поверхности; `null` — снять регистрацию. */
export function setPaletteSurfaceHost(surface: PaletteSurface, host: HTMLElement | null): void {
  if (host === null) hosts.delete(surface);
  else hosts.set(surface, host);
}

/**
 * Контейнер поверхности: весь регион вида рабочего стола либо контейнер
 * редактора. `null` — поверхности нет (вне рабочего стола) или экран её не
 * регистрировал.
 */
export function paletteSurfaceHost(surface: PaletteSurface | null): HTMLElement | null {
  if (surface === null) return null;
  return hosts.get(surface) ?? null;
}
