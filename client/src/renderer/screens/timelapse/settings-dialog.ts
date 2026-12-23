/**
 * Диалог настроек таймлапса (волна 3 ТП aa432b2b, задача 17938f0d; требования
 * d32c34cd, 65e4d452).
 *
 * Настройки: масштаб (день/неделя/месяц), скорость 0,1–30 дней/с, качество
 * ролика (720p / Full HD / 4K, по умолчанию Full HD) и отбор мыслей.
 * Контролы — фасады `lib/ui` (`segmentedControl`, `uiSlider`) и единый
 * редактор отбора (`lib/filter-editor`, профиль `thoughts`, кнопки модального
 * места погашены — «Отмена»/«Применить» живут в панели диалога). Отбор
 * возвращается AST-определением без дефолтов видимости: история таймлапса
 * включает и неактуальные мысли, и корзину, а ограничение видимости задаёт сам
 * пользователь условиями отбора.
 */

import type { FilterAst } from '@etn/shared';

import { div } from '../../lib/dom.js';
import { showDialog } from '../../lib/dialog.js';
import { t } from '../../lib/i18n.js';
import {
  buildFilterAst,
  defaultFilterCriteriaState,
  defaultFilterTreeGroup,
  filterTreeHasAnyCriteria,
  parseFilterAstState,
  type FilterCriteriaState,
} from '../../lib/filter-builder.js';
import { buildFilterEditor, type FilterEditorHandle } from '../../lib/filter-editor.js';
import { propertyCatalogueRows, reloadPropertyCatalogue } from '../../lib/property-catalogue.js';
import { segmentedControl } from '../../lib/ui/segmented.js';
import { uiSlider } from '../../lib/ui/slider.js';
import type { FilterTreeData } from '../../lib/filter-tree.js';
import { store } from '../../state.js';
import {
  clampSpeed,
  isTimelapseQuality,
  isTimelapseScale,
  TIMELAPSE_QUALITIES,
  TIMELAPSE_QUALITY_DEFAULT,
  TIMELAPSE_SCALES,
  TIMELAPSE_SPEED_MAX,
  TIMELAPSE_SPEED_MIN,
  type TimelapseQuality,
  type TimelapseScale,
  type TimelapseSettings,
} from '../../lib/timelapse/time-strip.js';

/** Опции открытия диалога настроек. */
export interface OpenTimelapseSettingsOptions {
  networkId: string;
  /** Текущие действующие настройки (масштаб — уже разрешённый по возрасту сети). */
  settings: TimelapseSettings;
  /** «Применить»: новые настройки (масштаб становится явно выбранным). */
  onApply: (settings: TimelapseSettings) => void;
}

/** Подпись масштаба в переключателе. */
function scaleLabel(scale: TimelapseScale): string {
  if (scale === 'week') return t('timelapse.scale.week');
  if (scale === 'month') return t('timelapse.scale.month');
  return t('timelapse.scale.day');
}

/** Подпись качества ролика в переключателе. */
function qualityLabel(quality: TimelapseQuality): string {
  if (quality === '720p') return t('timelapse.quality.720p');
  if (quality === '4k') return t('timelapse.quality.4k');
  return t('timelapse.quality.1080p');
}

/** Число для подписи скорости: 0,1–30 с точностью до десятых. */
function formatSpeed(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/** Начальное состояние редактора отбора: AST из настроек либо пустое дерево. */
function initialState(filter: FilterAst | null): FilterCriteriaState {
  const state =
    filter === null ? defaultFilterCriteriaState() : parseFilterAstState(filter, { profile: 'thoughts' });
  if (state.tree === null) state.tree = defaultFilterTreeGroup('and');
  return state;
}

/** Отбор из состояния редактора: нет условий — без отбора (`null`). */
function filterFromState(state: FilterCriteriaState): FilterAst | null {
  if (!filterTreeHasAnyCriteria(state.tree ?? null)) return null;
  return buildFilterAst(state, { profile: 'thoughts', sort: false });
}

/**
 * Открывает модальный диалог настроек таймлапса. «Применить» отдаёт новые
 * настройки в `onApply`; закрытие без применения ничего не меняет.
 */
export function openTimelapseSettingsDialog(opts: OpenTimelapseSettingsOptions): void {
  const { networkId } = opts;
  let scale: TimelapseScale = isTimelapseScale(opts.settings.scale)
    ? opts.settings.scale
    : 'day';
  let speed: number = clampSpeed(opts.settings.speedDaysPerSec);
  let quality: TimelapseQuality = isTimelapseQuality(opts.settings.quality)
    ? opts.settings.quality
    : TIMELAPSE_QUALITY_DEFAULT;
  const state = initialState(opts.settings.filter);

  const body = div('timelapse-settings');

  // Масштаб — сегментный переключатель.
  const scaleRow = div('timelapse-settings-row');
  const scaleLabelEl = div('timelapse-settings-label');
  scaleLabelEl.textContent = t('timelapse.settings.scale');
  const scaleControl = segmentedControl({
    items: TIMELAPSE_SCALES.map((id) => ({ id, label: scaleLabel(id) })),
    activeId: scale,
    ariaLabel: t('timelapse.settings.scale'),
    onChange: (id) => {
      if (isTimelapseScale(id)) scale = id;
    },
  });
  scaleRow.append(scaleLabelEl, scaleControl.root);

  // Скорость — ползунок фасада lib/ui с подписью текущего значения.
  const speedRow = div('timelapse-settings-row');
  const speedLabelEl = div('timelapse-settings-label');
  speedLabelEl.textContent = t('timelapse.settings.speed');
  const speedLine = div('timelapse-settings-speed');
  const speedValue = div('timelapse-settings-speed-value');
  const syncSpeedText = (value: number): void => {
    speedValue.textContent = t('timelapse.settings.speedValue', formatSpeed(value));
  };
  const speedSlider = uiSlider({
    min: TIMELAPSE_SPEED_MIN,
    max: TIMELAPSE_SPEED_MAX,
    step: 0.1,
    value: speed,
    ariaLabel: t('timelapse.settings.speed'),
    formatValue: (value) => t('timelapse.settings.speedValue', formatSpeed(value)),
    onInput: (value) => {
      speed = clampSpeed(value);
      syncSpeedText(speed);
    },
  });
  syncSpeedText(speed);
  speedLine.append(speedSlider.root, speedValue);
  speedRow.append(speedLabelEl, speedLine);

  // Качество ролика — сегментный переключатель.
  const qualityRow = div('timelapse-settings-row');
  const qualityLabelEl = div('timelapse-settings-label');
  qualityLabelEl.textContent = t('timelapse.settings.quality');
  const qualityControl = segmentedControl({
    items: TIMELAPSE_QUALITIES.map((id) => ({ id, label: qualityLabel(id) })),
    activeId: quality,
    ariaLabel: t('timelapse.settings.quality'),
    onChange: (id) => {
      if (isTimelapseQuality(id)) quality = id;
    },
  });
  qualityRow.append(qualityLabelEl, qualityControl.root);

  // Отбор мыслей — единый редактор отбора (профиль «мысли»).
  const filterRow = div('timelapse-settings-row');
  const filterLabelEl = div('timelapse-settings-label');
  filterLabelEl.textContent = t('timelapse.settings.filter');
  const filterHint = div('timelapse-settings-label');
  filterHint.textContent = t('timelapse.settings.filterHint');
  const filterHost = div('timelapse-settings-filter');
  filterRow.append(filterLabelEl, filterHint, filterHost);

  body.append(scaleRow, speedRow, qualityRow, filterRow);

  const data: FilterTreeData = {
    registry: propertyCatalogueRows(networkId),
    linkTypes: store.state.linkTypes,
    thoughtTypes: store.state.thoughtTypes,
    contextual: ['keywords', 'parents', 'children', 'type', 'link_type'],
  };

  let editor: FilterEditorHandle | null = null;
  editor = buildFilterEditor({
    profile: 'thoughts',
    networkId,
    firstDayOfWeek: () => store.state.network?.first_day_of_week,
    data,
    getState: () => state,
    touch: () => editor?.refresh(),
    touchValue: () => undefined,
    title: t('filterEditor.conditionsTitle'),
    sort: false,
    buttons: { standard: false },
    host: { apply: () => undefined },
  });
  filterHost.append(editor.root);

  // Реестр свойств мог ещё не быть прочитан — обновляем и перерисовываем
  // редактор, если чтение удалось (условия по свойствам станут доступны).
  void reloadPropertyCatalogue(networkId, { fresh: true }).then((ok) => {
    if (ok) editor?.refresh();
  });

  showDialog({
    title: t('timelapse.settings.title'),
    body,
    size: 'l',
    onClose: () => {
      editor?.destroy();
      editor = null;
    },
    buttons: [
      { label: t('actions.cancel') },
      {
        label: t('actions.apply'),
        primary: true,
        onClick: () => {
          opts.onApply({
            scale,
            speedDaysPerSec: clampSpeed(speed),
            quality,
            filter: filterFromState(state),
          });
        },
      },
    ],
  });
}
