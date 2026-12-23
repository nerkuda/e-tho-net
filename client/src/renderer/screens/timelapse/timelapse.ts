/**
 * Вид «Таймлапс» (задача f94af44b, элемент `76bf1cdc`, требования 7c98ebca,
 * 44ab45ce, bd2c865a; волна 1 ТП aa432b2b).
 *
 * **Волна 1 — каркас вида.** Хост вида несёт класс `canvas`: тот же фон, что у
 * карты во всех трёх вариантах настройки `canvas_background` (`none`, `image`,
 * `color`) — общие модули `lib/canvas-background.ts` и `canvas/wallpaper.ts`
 * пишут переменные на `document.documentElement`, а правила `styles/canvas.css`
 * привязаны к `.canvas`. Своего CSS-класса под фон не заводится. Внутри —
 * заглушка холста под движок: пустое состояние вида (`lib/ui/empty-state`).
 *
 * **Дальше по волнам.** Полоса времени, настройки, строка поиска, «Старт»/
 * «Стоп» — задача 17938f0d (волна 3); движок и воспроизведение — ff013396
 * (волна 4); «Скриншот» и запись ролика — de752e56 (волна 5).
 */

import { div } from '../../lib/dom.js';
import { t } from '../../lib/i18n.js';
import { emptyState } from '../../lib/ui/empty-state.js';
import { declarePanel } from '../../lib/ui/panel-nav.js';

/**
 * Ленивая инициализация вида при первом показе (единый шаг смены вида —
 * `screens/active-view.ts`, как у остальных экранов).
 *
 * Волна 1: у каркаса нет данных сети — заглушка холста строится синхронно в
 * `mountTimelapse`. Точка входа оставлена швом, чтобы волны 3–4 подключили
 * здесь чтение границ истории и метаданных, не меняя переключатель вида.
 */
export function ensureTimelapseInitialised(): Promise<void> {
  return Promise.resolve();
}

/**
 * Доступен ли проигрыватель таймлапса: команда «Старт»/«Стоп» (`timelapse.play`)
 * имеет смысл только с подключённым движком. Волна 1 — движка нет, команда
 * зарегистрирована в реестре и в контексте панели, но недоступна (как
 * `filter.apply` до монтажа панели отбора).
 */
export function timelapsePlaybackAvailable(): boolean {
  return false;
}

/** «Старт»/«Стоп» вида — делегат команды `timelapse.play`. Волна 1: движка нет. */
export function toggleTimelapsePlayback(): boolean {
  return false;
}

/**
 * Монтирует каркас вида в хост рабочего стола; возвращает teardown (снимает
 * экранную панель из обхода F6 — `guard-screen-panels`).
 */
export function mountTimelapse(hostEl: HTMLElement): () => void {
  hostEl.replaceChildren();
  // Заглушка холста под движок: центр холста, подсказка вида. Класс
  // `canvas-empty` — существующее правило `styles/canvas.css`: центрирование и
  // читаемость на фоновой картинке и фоновом цвете карты.
  const canvasRoot = div('canvas-empty');
  canvasRoot.append(
    emptyState({ title: t('timelapse.stub.title'), hint: t('timelapse.stub.hint') }),
  );
  hostEl.append(canvasRoot);
  // Центральная область вида — экранная панель F6-обхода (`screen.<вид>`).
  const screenPanel = declarePanel({
    id: 'screen.timelapse',
    labelKey: 'panel.timelapse',
    root: canvasRoot,
    caretContainerId: null,
  });
  return () => {
    screenPanel.remove();
  };
}
