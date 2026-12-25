/**
 * Диалог фильтра типов связей на карте (задача «Фильтр типов связей на карте
 * мыслей», 0.8.1, элемент интерфейса «Диалог фильтра типов связей на карте»).
 *
 * Открывается кнопкой-воронкой в СТРОКЕ ПОИСКА карты, у правого края холста
 * (задача 4c1d1fa6, ADR d5430278; прежде — в полосе отборов справа от «+»).
 * Кнопку создаёт и связывает {@link bindSearchRowLinkFilter}: она действует на
 * весь холст, а не на мысль в фокусе, поэтому доступна всегда. Позволяет
 * пользователю ограничить типы связей, видимые на холсте: и состав зон
 * (родители/дети/родственники), и сами рёбра — сервер применяет тот же
 * `link_filter`, что и обход графа (`etn.thoughts.focus`), резолвя его из
 * сохранённого предпочтения пользователя (`PREF_KEY.CANVAS_LINK_FILTER`) или
 * из живого дефолта по `show_on_map`, когда предпочтение не задано (см.
 * `resolveCanvasLinkFilter` на сервере).
 *
 * Чек-лист рисует общий пикер сущностей (`lib/entity-picker.ts`, ADR «выбор
 * сущности — один пикер», задача a1f5141b): строки типов связей — облачками
 * фабрики, команды «Пометить все» / «Вернуть умолчания» — иконками в ОДНОЙ
 * строке с поиском (тултип = полное название); «Очистить» (ластик) пикер
 * добавляет сам. В футере — только «Отмена» и «Применить и закрыть»: ряд
 * текстовых кнопок-команд вылезал за границы диалога (ошибка bd8b78a0).
 *
 * Строка «Структура (Родители/Потомки)» — синтетическая: у структурных
 * связей нет типа в реестре, их присутствие в фильтре кодируется отдельным
 * флагом `include_structural`. По умолчанию отмечена.
 */

import type { LinkTypeFilterInput, NetworkProperty } from '@etn/shared';
import { t } from '../lib/i18n.js';
import { PREF_KEY, computeDefaultCanvasLinkFilter, parseStoredCanvasLinkFilter } from '@etn/shared';

import { refreshFocus } from '../app.js';
import { iconButton } from '../lib/ui/button.js';
import { svgIcon } from '../lib/ui/icon.js';
import { hidePanel as hideSearchPanel, isSearchPanelVisible } from '../search/search.js';
import {
  pickEntitiesModal,
  type EntityOption,
  type EntityPickerCommand,
  type EntityPickerDialogCtx,
} from '../lib/entity-picker.js';
import { etn } from '../lib/etn.js';
import { errText } from '../lib/dom.js';
import { notice } from '../lib/notice.js';
import { store } from '../state.js';

/** Synthetic row id for the structural («Родители»/«Потомки») checkbox —
 *  never a real link-type id, so it can share the same `checked` set. */
export const STRUCTURAL_ROW_ID = '__structural__';

/** Набор отметок пикера из фильтра типов связей (типы + синтетическая «Структура»). */
export function linkFilterPickedIds(filter: LinkTypeFilterInput): string[] {
  const picked = [...(filter.type_ids ?? [])];
  if (filter.include_structural === true) picked.push(STRUCTURAL_ROW_ID);
  return picked;
}

/** Фильтр типов связей из набора отметок пикера. */
export function linkFilterFromPickedIds(picked: Iterable<string>): LinkTypeFilterInput {
  const ids = [...picked];
  const includeStructural = ids.includes(STRUCTURAL_ROW_ID);
  const typeIds = ids.filter((id) => id !== STRUCTURAL_ROW_ID);
  return {
    include_structural: includeStructural,
    ...(typeIds.length > 0 ? { type_ids: typeIds } : {}),
  };
}

/** Параметры общего пикера фильтра типов связей (карта и настройки таймлапса). */
export interface LinkTypeFilterPickerOptions {
  networkId: string;
  title: string;
  /** Текущий набор (какие строки отмечены при открытии). */
  initial: LinkTypeFilterInput;
  /** Набор «Вернуть умолчания» (у карты — дефолт по `show_on_map`, у таймлапса — все типы). */
  defaultFilter: LinkTypeFilterInput;
  /** id типов связей для команды «Пометить все»; не задано — из store. */
  allTypeIds?: readonly string[];
  applyLabel?: string;
}

/**
 * Открыть общий пикер типов связей (единый компонент карты, задача a1f5141b):
 * возвращает отмеченные id (с синтетической строкой «Структура») или `null`
 * при отмене. Ничего не сохраняет — применение решает вызывающее место.
 */
export async function pickLinkTypeFilter(
  opts: LinkTypeFilterPickerOptions,
): Promise<string[] | null> {
  const checked = new Set<string>(linkFilterPickedIds(opts.initial));
  return pickEntitiesModal({
    networkId: opts.networkId,
    kind: 'link-types',
    title: opts.title,
    currentIds: [...checked],
    allowEmpty: false,
    applyLabel: opts.applyLabel ?? t('actions.applyClose'),
    extraOptions: [structuralOption()],
    commands: linkFilterCommands(opts.defaultFilter, opts.allTypeIds),
  });
}

/**
 * Синтетический вариант пикера — строка «Структура». Собирается при каждом
 * открытии: подпись берётся из словаря в момент рендера (ошибка ebed42d3).
 */
function structuralOption(): EntityOption {
  const title = t('linkFilter.strukturaParentsChildren');
  return {
    id: STRUCTURAL_ROW_ID,
    title,
    depth: 0,
    selectable: true,
    cloud: { id: STRUCTURAL_ROW_ID, title, icon: '🔗', icon_kind: 'emoji' },
  };
}

/** Opens the dialog. Fetches the current preference + property registry
 *  fresh on every open — infrequent action, no need to cache. */
export function openCanvasLinkFilterDialog(networkId: string): void {
  void loadAndOpen(networkId);
}

/**
 * Кнопка-воронка фильтра типов связей в строке поиска карты (задача
 * 4c1d1fa6, ADR d5430278): фасад `iconButton`, роль `ghost`, значок `filter`,
 * модификатор раскладки `search-row-filter` (прижат вправо, `margin-left:
 * auto`). Кнопка доступна всегда, в том числе без мысли в фокусе, и НЕ
 * дублируется в полосе отборов.
 *
 * **Политика закрывающего клика** (требование 5): клик по воронке при открытой
 * панели результатов закрывает панель и НЕ открывает диалог на этом же клике —
 * панель закрывается по `pointerup` (документная политика `search/search.ts`),
 * поэтому следующий `click` подавляется; следующее нажатие открывает диалог.
 * Флаг подавления живёт в замыкании ОДНОЙ кнопки и сбрасывается на
 * `pointerdown`/`pointercancel` — жест без `click` (палец ушёл с кнопки) не
 * съедает чужое нажатие. Второй политики закрытия не заводим: видимость панели
 * спрашиваем у `isSearchPanelVisible()`. Pointer-слушатели в этом файле —
 * закрывающий клик, а не drag строк: обоснованное исключение в стороже
 * `guard-row-reorder`.
 */
export function bindSearchRowLinkFilter(): HTMLButtonElement {
  let suppressNextClick = false;
  const button = iconButton({
    icon: svgIcon('filter', 14),
    title: t('strip.linkFilter'),
    role: 'ghost',
    class: 'search-row-filter',
    onClick: () => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      const networkId = store.state.networkId;
      if (networkId === null) return;
      openCanvasLinkFilterDialog(networkId);
    },
  });
  // Новый жест начинается заново: непотреблённый флаг прошлого жеста (клик не
  // пришёл — палец ушёл с кнопки) не должен гасить это нажатие.
  button.addEventListener('pointerdown', () => {
    suppressNextClick = false;
  });
  button.addEventListener('pointercancel', () => {
    suppressNextClick = false;
  });
  // Панель закрывается на `pointerup` (документная политика) — воронка делает
  // то же самое и помнит, что следующий `click` принадлежит закрытию.
  button.addEventListener('pointerup', () => {
    if (!isSearchPanelVisible()) return;
    suppressNextClick = true;
    hideSearchPanel();
  });
  return button;
}

async function loadAndOpen(networkId: string): Promise<void> {
  let properties: NetworkProperty[];
  let storedRaw: unknown;
  try {
    const [propsResp, prefs] = await Promise.all([
      etn.propertyRegistry.list(networkId),
      etn.networks.getPreferences(networkId),
    ]);
    properties = propsResp;
    storedRaw = prefs.find((p) => p.key === PREF_KEY.CANVAS_LINK_FILTER)?.value;
  } catch (err) {
    notice(formatError(err, t('linkFilter.notSucceededLoadFiltrTypesLinks')), 'error');
    return;
  }
  const defaultFilter = computeDefaultCanvasLinkFilter(properties);
  const stored = parseStoredCanvasLinkFilter(storedRaw);
  const initial = stored ?? defaultFilter;

  const picked = await pickLinkTypeFilter({
    networkId,
    title: t('linkFilter.filtrTypesLinksMap'),
    initial,
    defaultFilter,
  });
  if (picked === null) return;
  await applyFilter(networkId, new Set(picked));
}

/**
 * Команды верхней строки диалога — иконками с тултипами (ошибка bd8b78a0):
 * «Пометить все» и «Вернуть умолчания». «Очистить» (ластик) пикер добавляет
 * сам и делает ровно то, что делала прежняя текстовая «Снять все пометки», —
 * держать две одинаковые кнопки незачем. Экспортируется для юнит-теста
 * состава иконок.
 */
export function linkFilterCommands(
  defaultFilter: LinkTypeFilterInput,
  allTypeIds?: readonly string[],
): (ctx: EntityPickerDialogCtx) => EntityPickerCommand[] {
  return (ctx) => [
    {
      icon: 'check-check',
      title: t('listActions.checkAll'),
      onClick: () => {
        const typeIds =
          allTypeIds ?? store.state.linkTypes.filter((type) => !type.is_root).map((type) => type.id);
        const all = [...typeIds, STRUCTURAL_ROW_ID];
        for (const id of all) ctx.checked.add(id);
        ctx.rerender();
      },
    },
    {
      icon: 'rotate-ccw',
      title: t('linkFilter.title.vernutUmolchaniya'),
      onClick: () => {
        ctx.checked.clear();
        for (const id of defaultFilter.type_ids ?? []) ctx.checked.add(id);
        if (defaultFilter.include_structural === true) ctx.checked.add(STRUCTURAL_ROW_ID);
        ctx.rerender();
      },
    },
  ];
}

async function applyFilter(networkId: string, checked: ReadonlySet<string>): Promise<void> {
  // Guard is also enforced by the picker's disabled «Применить» button, but
  // a defensive check here keeps the invariant even if the flow is driven
  // programmatically — an empty `{ type_ids: [], include_structural: false }`
  // is rejected by the server as an invalid `link_filter` (see requirement
  // «Дефолт и хранение фильтра типов связей на карте»).
  if (checked.size === 0) {
    notice(t('linkFilter.ostavteHotyaOdinTypeLink'));
    return;
  }
  const value = linkFilterFromPickedIds(checked);
  try {
    await etn.networks.setPreference(networkId, PREF_KEY.CANVAS_LINK_FILTER, value);
    store.update({ canvasLinkFilter: value });
    await refreshFocus();
  } catch (err) {
    notice(formatError(err, t('linkFilter.notSucceededSaveFiltrTypesLinks')), 'error');
  }
}

function formatError(err: unknown, fallback: string): string {
  // Причина — локализованный текст по коду (ADR daab6ac4 §4); серверный
  // `message` английский и пользователю не показывается.
  const text = errText(err);
  return text === '' ? fallback : `${fallback} ${text}`;
}
