/**
 * Диалог настроек таймлапса (волна 3 ТП aa432b2b, задача 17938f0d; требования
 * d32c34cd, 65e4d452; волна 7 — задача 9a50e758).
 *
 * Настройки: масштаб полосы (день/неделя/месяц), скорость воспроизведения
 * 0,1–30 дней/с (числовое поле с клавиатуры), качество ролика (720p / Full HD
 * / 4K, по умолчанию Full HD) и фильтр типов связей (волна 7). Отбор мыслей
 * переехал в отдельную панель условий отбора (`filter-panel.ts`): в диалоге
 * настроек остался только фильтр типов связей — общий пикер карты
 * (`canvas/link-filter-dialog.ts`, `pickLinkTypeFilter`). По умолчанию видны
 * все типы связей (отличие таймлапса от карты с её `show_on_map`); скрытые типы
 * не рисуются, мысли отбираются панелью условий отбора.
 */

import type { LinkType, LinkTypeFilterInput } from '@etn/shared';

import {
  linkFilterFromPickedIds,
  pickLinkTypeFilter,
} from '../../canvas/link-filter-dialog.js';
import { div } from '../../lib/dom.js';
import { showDialog } from '../../lib/dialog.js';
import { etn } from '../../lib/etn.js';
import { t } from '../../lib/i18n.js';
import {
  allTimelapseLinkTypesFilter,
  isTimelapseLinkFilterActive,
  normalizeTimelapseLinkFilter,
  timelapseLinkFilterSelectionCount,
} from '../../lib/timelapse/link-filter.js';
import { uiButton } from '../../lib/ui/button.js';
import { fieldInput } from '../../lib/ui/field.js';
import { segmentedControl } from '../../lib/ui/segmented.js';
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

/** Число для поля скорости: 0,1–30 с точностью до десятых. */
function formatSpeed(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/** Разбор ввода скорости: допускает запятую и точку; пусто/нечисло — `null`. */
function parseSpeedInput(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.');
  if (normalized === '') return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** Текст сводки фильтра типов связей («Все типы связей» или «Выбрано типов: N»). */
function linkFilterSummary(filter: LinkTypeFilterInput | null): string {
  if (!isTimelapseLinkFilterActive(filter)) return t('timelapse.settings.linkFilterAll');
  return t(
    'timelapse.settings.linkFilterCount',
    String(timelapseLinkFilterSelectionCount(filter)),
  );
}

/** Каталог типов связей для нормализации и команды «Пометить все». */
async function resolveLinkTypes(networkId: string): Promise<LinkType[]> {
  if (store.state.linkTypes.length > 0) return store.state.linkTypes;
  try {
    return await etn.types.listLinkTypes(networkId);
  } catch {
    return [];
  }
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
  let linkFilter: LinkTypeFilterInput | null = opts.settings.linkFilter;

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

  // Скорость — числовое поле ввода с клавиатуры (ревизия 6): диапазон
  // 0,1–30 дней/с, запятая и точка, по «change» нечисло возвращает прежнее
  // значение, выход за диапазон прижимается к границе.
  const speedRow = div('timelapse-settings-row');
  const speedLabelEl = div('timelapse-settings-label');
  speedLabelEl.textContent = t('timelapse.settings.speed');
  const speedInput = fieldInput({
    type: 'number',
    min: TIMELAPSE_SPEED_MIN,
    max: TIMELAPSE_SPEED_MAX,
    step: 0.1,
    value: formatSpeed(speed),
    extraClass: 'timelapse-settings-speed-input',
    ariaLabel: t('timelapse.settings.speed'),
    onInput: (value) => {
      const parsed = parseSpeedInput(value);
      if (
        parsed !== null &&
        parsed >= TIMELAPSE_SPEED_MIN &&
        parsed <= TIMELAPSE_SPEED_MAX
      ) {
        speed = parsed;
      }
    },
    onChange: (value) => {
      const parsed = parseSpeedInput(value);
      if (parsed !== null) speed = clampSpeed(parsed);
      speedInput.value = formatSpeed(speed);
    },
  });
  speedRow.append(speedLabelEl, speedInput);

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

  // Фильтр типов связей — общий пикер карты (волна 7, решение 17 ТП).
  const linkFilterRow = div('timelapse-settings-row');
  const linkFilterLabelEl = div('timelapse-settings-label');
  linkFilterLabelEl.textContent = t('timelapse.settings.linkFilter');
  const linkFilterHint = div('timelapse-settings-label');
  linkFilterHint.textContent = t('timelapse.settings.linkFilterHint');
  const linkFilterControl = div('timelapse-settings-link-filter');
  const linkFilterSummaryEl = div('timelapse-settings-link-filter-summary');
  linkFilterSummaryEl.textContent = linkFilterSummary(linkFilter);
  const linkFilterChangeBtn = uiButton({
    label: t('timelapse.settings.linkFilterChange'),
    role: 'secondary',
    size: 's',
    title: t('timelapse.settings.linkFilterChange'),
    onClick: () => {
      void chooseLinkFilter();
    },
  });
  linkFilterControl.append(linkFilterSummaryEl, linkFilterChangeBtn);
  linkFilterRow.append(linkFilterLabelEl, linkFilterHint, linkFilterControl);
  body.append(scaleRow, speedRow, qualityRow, linkFilterRow);

  async function chooseLinkFilter(): Promise<void> {
    if (linkFilterChangeBtn.disabled) return;
    linkFilterChangeBtn.disabled = true;
    try {
      const linkTypes = await resolveLinkTypes(networkId);
      const defaultFilter = allTimelapseLinkTypesFilter(linkTypes);
      const initial = linkFilter ?? defaultFilter;
      const picked = await pickLinkTypeFilter({
        networkId,
        title: t('timelapse.settings.linkFilterDialogTitle'),
        initial,
        defaultFilter,
        allTypeIds: linkTypes.filter((type) => !type.is_root).map((type) => type.id),
      });
      if (picked === null) return;
      linkFilter = normalizeTimelapseLinkFilter(linkFilterFromPickedIds(picked), linkTypes);
      linkFilterSummaryEl.textContent = linkFilterSummary(linkFilter);
    } finally {
      linkFilterChangeBtn.disabled = false;
    }
  }

  showDialog({
    title: t('timelapse.settings.title'),
    body,
    size: 'l',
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
            linkFilter,
          });
        },
      },
    ],
  });
}
