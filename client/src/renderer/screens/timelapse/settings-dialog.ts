/**
 * Диалог настроек таймлапса (волна 3 ТП aa432b2b, задача 17938f0d; требования
 * d32c34cd, 65e4d452; волна 7 — задача 9a50e758; волна 8 — задача 8c67e1ef;
 * волна 9 — ошибка 24bd993c, ревизия 9; волна 15 — перекомпоновка по схеме
 * заказчика).
 *
 * **Волна 15 (схема заказчика).** От схемы — только компоновка, вид — штатные
 * стили/фасады дизайн-системы. Две группы с заголовками `.settings-section-title`:
 * «Масштаб и ограничения» (детальность полосы хронологии — сегментный
 * переключатель День/Неделя/Месяц; «Отображаемый период» — строки «Начало» и
 * «Окончание», в каждой select режима и всегда видимое поле даты; флажок
 * «Скрывать неактуальные мысли»; «Показывать типы связей» — индикатор,
 * крестик сброса и кнопка «Выбрать») и «Параметры воспроизведения» («Скорость»
 * — числовое поле и подпись «дней в секунду»; «Качество ролика» —
 * переключатель). Содержимое группы с отступом от края заголовка, между
 * группами вертикальный отступ. Переключатель «Вся история сети / Ограничить
 * периодом» и пояснения (`periodHint`, `linkFilterHint`) убраны; обе границы
 * «без ограничений» дают `period: null` (сохранённая форма состояния и признак
 * режима периода у вида не меняются).
 *
 * **Период (волна 8, задача 8c67e1ef, решение 5 ТП; волна 9, ревизия 9).**
 * Каждая граница — штатный `fieldSelect` дизайн-системы с режимами «без
 * ограничений» / «текущая дата» (динамически = сегодня; следует за календарём
 * через общий источник `lib/today.ts`) / «указанная дата» (штатный компонент
 * дат `lib/date-field.ts` + существующий календарь `lib/date-period-dialog.ts`).
 * Поля дат всегда на месте и включаются (`disabled`) только в режиме
 * «указанная дата». «С» разворачивается в начало указанного дня, «по» — в
 * конец дня; сервер не меняется — срез периода на клиенте.
 *
 * **Фильтр типов связей (волна 7, решение 17 ТП; волна 15).** Индикатор:
 * «все типы» при незаданном фильтре, иначе склоняемое «n типов из <всего>»
 * (`tp`, всего — не-корневые типы связей плюс строка «Структура» пикера).
 * Крестик — штатная кнопка-иконка: при частичном выборе сбрасывает фильтр к
 * «все типы», при «все типы» виден и недоступен. «Выбрать» открывает общий
 * пикер карты (`canvas/link-filter-dialog.ts`, `pickLinkTypeFilter`); скрытые
 * типы связей не рисуются, мысли отбираются панелью условий отбора
 * (`filter-panel.ts`).
 *
 * **Волна 13 (решение 20 ТП).** Опция «Скрывать неактуальные мысли» —
 * штатный флажок `checkboxRow` в строке настроек.
 */

import type { LinkType, LinkTypeFilterInput } from '@etn/shared';

import {
  linkFilterFromPickedIds,
  pickLinkTypeFilter,
} from '../../canvas/link-filter-dialog.js';
import { dateField } from '../../lib/date-field.js';
import { openDatePeriodDialog } from '../../lib/date-period-dialog.js';
import { isValidLocalDay, resolveFirstDayOfWeek } from '../../lib/dates.js';
import { div, el, span } from '../../lib/dom.js';
import { showDialog } from '../../lib/dialog.js';
import { etn } from '../../lib/etn.js';
import { t, tp } from '../../lib/i18n.js';
import { dayClock } from '../../lib/today.js';
import {
  allTimelapseLinkTypesFilter,
  isTimelapseLinkFilterActive,
  normalizeTimelapseLinkFilter,
  timelapseLinkFilterSelectionCount,
} from '../../lib/timelapse/link-filter.js';
import { iconButton, uiButton } from '../../lib/ui/button.js';
import { checkboxRow } from '../../lib/ui/choice-row.js';
import { fieldInput, fieldSelect } from '../../lib/ui/field.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { segmentedControl } from '../../lib/ui/segmented.js';
import { store } from '../../state.js';
import {
  clampSpeed,
  isTimelapsePeriodBoundKind,
  isTimelapseQuality,
  isTimelapseScale,
  normalizeTimelapsePeriod,
  TIMELAPSE_QUALITIES,
  TIMELAPSE_QUALITY_DEFAULT,
  TIMELAPSE_SCALES,
  TIMELAPSE_SPEED_MAX,
  TIMELAPSE_SPEED_MIN,
  unboundedPeriodBound,
  type TimelapsePeriod,
  type TimelapsePeriodBound,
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

/** Всего строк в пикере фильтра: не-корневые типы связей + строка «Структура». */
function linkFilterTotal(linkTypes: readonly LinkType[]): number {
  return linkTypes.filter((type) => !type.is_root).length + 1;
}

/** Текст индикатора фильтра типов связей: «все типы» или «n типов из N». */
function linkFilterSummary(filter: LinkTypeFilterInput | null, total: number): string {
  if (!isTimelapseLinkFilterActive(filter)) return t('timelapse.settings.linkFilterAll');
  return tp(
    'plurals.timelapseLinkFilterCount',
    timelapseLinkFilterSelectionCount(filter),
    String(total),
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
  let hideInactive: boolean = opts.settings.hideInactive === true;
  const initialPeriod = normalizeTimelapsePeriod(opts.settings.period);
  const periodBounds: { from: TimelapsePeriodBound; to: TimelapsePeriodBound } = {
    from: initialPeriod?.from ?? unboundedPeriodBound(),
    to: initialPeriod?.to ?? unboundedPeriodBound(),
  };
  let linkTypes: LinkType[] = [...store.state.linkTypes];

  // Масштаб — сегментный переключатель; имя поля и значение в одной строке.
  const scaleRow = div('timelapse-settings-row');
  const scaleLabelEl = div('timelapse-settings-label');
  scaleLabelEl.textContent = t('timelapse.settings.scale');
  const scaleControl = segmentedControl({
    items: TIMELAPSE_SCALES.map((id) => ({ id, label: scaleLabel(id) })),
    activeId: scale,
    ariaLabel: t('timelapse.settings.scale'),
    extraClass: 'timelapse-settings-scale',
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
  const speedUnitEl = span(t('timelapse.settings.speedUnit'), 'timelapse-settings-speed-unit');
  speedRow.append(speedLabelEl, speedInput, speedUnitEl);

  // Качество ролика — сегментный переключатель.
  const qualityRow = div('timelapse-settings-row');
  const qualityLabelEl = div('timelapse-settings-label');
  qualityLabelEl.textContent = t('timelapse.settings.quality');
  const qualityControl = segmentedControl({
    items: TIMELAPSE_QUALITIES.map((id) => ({ id, label: qualityLabel(id) })),
    activeId: quality,
    ariaLabel: t('timelapse.settings.quality'),
    extraClass: 'timelapse-settings-quality',
    onChange: (id) => {
      if (isTimelapseQuality(id)) quality = id;
    },
  });
  qualityRow.append(qualityLabelEl, qualityControl.root);

  // Период истории (волна 8, задача 8c67e1ef; волна 9; волна 15): две строки
  // «Начало»/«Окончание», в каждой — штатный select режима и всегда видимое
  // поле даты, включаемое только для «указанной даты».
  /** Одна граница периода: имя, select режима, поле указанной даты. */
  function buildPeriodBoundRow(which: 'from' | 'to'): HTMLElement {
    const group = div(
      which === 'from'
        ? 'timelapse-settings-period-group timelapse-settings-period-from'
        : 'timelapse-settings-period-group timelapse-settings-period-to',
    );
    const labelEl = div('timelapse-settings-label');
    const labelKey =
      which === 'from' ? 'timelapse.settings.periodFrom' : 'timelapse.settings.periodTo';
    labelEl.textContent = t(labelKey);

    const dateWrap = div('timelapse-settings-period-date');
    const currentDate = (): string =>
      periodBounds[which].kind === 'date' ? periodBounds[which].date ?? '' : '';
    const dateHandle = dateField({
      value: currentDate(),
      ariaLabel: t(labelKey),
      disabled: periodBounds[which].kind !== 'date',
      // Штатный календарь — существующий диалог «Дата/период» в режиме одной
      // даты без времени (как у поля даты напоминания и точной даты фильтра).
      onPick: async (): Promise<string | null> => {
        const current = currentDate();
        const fallback = isValidLocalDay(current) ? current : dayClock.today();
        const picked = await openDatePeriodDialog({
          allowPeriod: false,
          allowTime: false,
          initial: { mode: 'date', from: fallback, to: fallback },
          firstDayOfWeek: resolveFirstDayOfWeek(() => store.state.network?.first_day_of_week),
          title: t('timelapse.settings.periodDateTitle'),
        });
        return picked === null ? null : picked.from;
      },
      onChange: (value) => {
        if (value === '') {
          periodBounds[which] = unboundedPeriodBound();
          modeSelect.value = 'unbounded';
          dateHandle.setDisabled(true);
          return;
        }
        periodBounds[which] = { kind: 'date', date: value };
        modeSelect.value = 'date';
        dateHandle.setDisabled(false);
      },
    });
    dateWrap.append(dateHandle.root);

    const modeSelect = fieldSelect({
      options: [
        { value: 'unbounded', label: t('timelapse.settings.periodBoundUnbounded') },
        { value: 'today', label: t('timelapse.settings.periodBoundToday') },
        { value: 'date', label: t('timelapse.settings.periodBoundDate') },
      ],
      value: periodBounds[which].kind,
      extraClass: 'timelapse-settings-period-mode',
      ariaLabel: t(labelKey),
      onChange: (value) => {
        if (!isTimelapsePeriodBoundKind(value)) return;
        if (value === 'date') {
          const prev = periodBounds[which];
          const current = dateHandle.value();
          const fallback =
            prev.kind === 'date' && prev.date !== undefined && isValidLocalDay(prev.date)
              ? prev.date
              : isValidLocalDay(current)
                ? current
                : dayClock.today();
          periodBounds[which] = { kind: 'date', date: fallback };
          dateHandle.setValue(fallback);
          dateHandle.setDisabled(false);
          return;
        }
        periodBounds[which] = value === 'today' ? { kind: 'today' } : unboundedPeriodBound();
        dateHandle.setDisabled(true);
      },
    });

    group.append(labelEl, modeSelect, dateWrap);
    return group;
  }

  const periodRow = div('timelapse-settings-row timelapse-settings-row--wrap');
  const periodLabelEl = div('timelapse-settings-label');
  periodLabelEl.textContent = t('timelapse.settings.period');
  const periodBoundsBox = div('timelapse-settings-period-bounds');
  periodBoundsBox.append(buildPeriodBoundRow('from'), buildPeriodBoundRow('to'));
  periodRow.append(periodLabelEl, periodBoundsBox);

  // Фильтр типов связей — общий пикер карты (волна 7, решение 17 ТП; волна
  // 15): индикатор, крестик сброса и кнопка «Выбрать».
  const linkFilterRow = div('timelapse-settings-row timelapse-settings-row--wrap');
  const linkFilterLabelEl = div('timelapse-settings-label');
  linkFilterLabelEl.textContent = t('timelapse.settings.linkFilter');
  const linkFilterControl = div('timelapse-settings-link-filter');
  const linkFilterSummaryEl = div('timelapse-settings-link-filter-summary');
  const linkFilterResetBtn = iconButton({
    icon: svgIcon('x', 16),
    title: t('timelapse.settings.linkFilterReset'),
    role: 'ghost',
    size: 's',
    class: 'timelapse-settings-link-filter-reset',
    disabled: !isTimelapseLinkFilterActive(linkFilter),
    onClick: () => {
      if (!isTimelapseLinkFilterActive(linkFilter)) return;
      linkFilter = null;
      updateLinkFilterState();
    },
  });
  const linkFilterSelectBtn = uiButton({
    label: t('actions.select'),
    role: 'secondary',
    size: 's',
    title: t('actions.select'),
    class: 'timelapse-settings-link-filter-select',
    onClick: () => {
      void chooseLinkFilter();
    },
  });
  linkFilterControl.append(linkFilterSummaryEl, linkFilterResetBtn, linkFilterSelectBtn);
  linkFilterRow.append(linkFilterLabelEl, linkFilterControl);

  // Волна 13 (решение 20 ТП): «Скрывать неактуальные мысли» — штатный флажок
  // дизайн-системы в строке настроек; по умолчанию выключен.
  const hideInactiveRow = div('timelapse-settings-row');
  const hideInactiveControl = checkboxRow({
    label: t('timelapse.settings.hideInactive'),
    checked: hideInactive,
    extraClass: 'timelapse-settings-hide-inactive',
    onChange: (checked) => {
      hideInactive = checked;
    },
  });
  hideInactiveRow.append(hideInactiveControl.row);

  // Две группы по схеме заказчика (волна 15): заголовки — штатный
  // `.settings-section-title`, содержимое группы — с отступом от края
  // заголовка, между группами вертикальный отступ (стили экрана).
  const groupScale = div('settings-section timelapse-settings-group');
  const groupScaleBody = div('timelapse-settings-group-body');
  groupScale.append(
    el('h3', 'settings-section-title', t('timelapse.settings.groupScale')),
    groupScaleBody,
  );
  groupScaleBody.append(scaleRow, periodRow, hideInactiveRow, linkFilterRow);

  const groupPlayback = div('settings-section timelapse-settings-group');
  const groupPlaybackBody = div('timelapse-settings-group-body');
  groupPlayback.append(
    el('h3', 'settings-section-title', t('timelapse.settings.groupPlayback')),
    groupPlaybackBody,
  );
  groupPlaybackBody.append(speedRow, qualityRow);

  const body = div('timelapse-settings');
  body.append(groupScale, groupPlayback);

  function updateLinkFilterState(): void {
    linkFilterSummaryEl.textContent = linkFilterSummary(linkFilter, linkFilterTotal(linkTypes));
    linkFilterResetBtn.disabled = !isTimelapseLinkFilterActive(linkFilter);
  }
  updateLinkFilterState();
  if (linkTypes.length === 0) {
    void resolveLinkTypes(networkId).then((loaded) => {
      if (loaded.length === 0) return;
      linkTypes = loaded;
      updateLinkFilterState();
    });
  }

  async function chooseLinkFilter(): Promise<void> {
    if (linkFilterSelectBtn.disabled) return;
    linkFilterSelectBtn.disabled = true;
    try {
      const loaded = await resolveLinkTypes(networkId);
      if (loaded.length > 0) linkTypes = loaded;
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
      updateLinkFilterState();
    } finally {
      linkFilterSelectBtn.disabled = false;
    }
  }

  /** Период для сохранения: обе границы «без ограничений» — вся история (`null`). */
  function currentPeriod(): TimelapsePeriod | null {
    if (periodBounds.from.kind === 'unbounded' && periodBounds.to.kind === 'unbounded') {
      return null;
    }
    return normalizeTimelapsePeriod(periodBounds);
  }

  showDialog({
    title: t('timelapse.settings.title'),
    body,
    size: 'm',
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
            period: currentPeriod(),
            hideInactive,
          });
        },
      },
    ],
  });
}
