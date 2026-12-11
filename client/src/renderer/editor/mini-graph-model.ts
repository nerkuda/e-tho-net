/**
 * Чистая модель локального графа редактора (вкладка «Граф», задача 6811d5e7;
 * модель шариков по свойствам — T1 тех.проекта 32e63179, задача 608c9f2f).
 *
 * Здесь нет ни DOM, ни d3 — только группировка рёбер, оформление и показатели.
 * Вынесено отдельно от `mini-graph.ts` (который тянет d3-selection и требует
 * живого DOM), чтобы правила группировки и счётчиков проверялись обычными
 * юнит-тестами без DOM-шима.
 *
 * Единственный источник этих правил — спецификация «Вкладка «Граф» редактора»
 * (мысль 9a23c3b1), требование R1 (be3371e9) и ADR «Шарик мини-графа — узел-
 * группа свойства центра» (7b4001a2).
 *
 * Группировка: единица — строка свойства-связи карточки центра
 * (`property_id` + `direction`), а не тип связи. Шарик — строка с двумя и
 * более ЖИВЫМИ связями; одна живая связь — одиночная линия с подписью
 * стороны. Структурные строки (`link_type_id = null`, «Родители»/«Потомки»)
 * не сворачиваются никогда. Рёбра, не попавшие ни в одну строку (рассинхрон
 * карточки и списка связей), образуют fallback-группу по
 * (`link_type_id`, `direction`) — ребро не теряется.
 *
 * Инвариант: каждое показываемое (активное) ребро мысли — либо одиночная
 * линия, либо внутри ровно одной группы (шарика/структурной строки/fallback).
 * Неактивные рёбра модель отбрасывает, как карточка скрывает их по умолчанию;
 * рёбра из корзины показывает с меткой, но живыми не считает. Свёрнутость
 * считается здесь же: свёрнутый шарик «скрывает» только те мысли, которые не
 * видны ни через одну развёрнутую группу.
 */

import type { Link, LinkStyle, LinkType, ThoughtLinksGrouped } from '@etn/shared';

import { t } from '../lib/i18n.js';
import { LINK_STYLE_DEFAULTS, resolveLinkTypeVisual } from '../lib/type-tree.js';

// Геометрия полос рёбер живёт в чистой раскладке T2 (задача 0a8eef07);
// реэкспорт сохраняет адреса прежних потребителей и тестов модели.
export { EDGE_LANE_GAP, assignParallelLanes, shiftEdgeByLane } from './mini-graph-layout.js';

/**
 * Слово вместо имени типа связи, когда тип не задан (п.3 задачи).
 * Функция: текст берётся в момент рендера (ошибка ebed42d3).
 */
export function untypedLinkLabel(): string {
  return t('clipboard.link');
}

/**
 * Ребро, ориентированное по ФАКТИЧЕСКОМУ направлению связи (source → target),
 * а не «от центра». Центр может быть как источником, так и целью.
 */
export interface OrientedLink {
  link: Link;
  /** Фактический источник ребра (по данным связи). */
  sourceId: string;
  /** Фактическая цель ребра (по данным связи). */
  targetId: string;
  /** Центральная мысль — источник связи (иначе — цель). */
  fromCenter: boolean;
}

/** Ориентирует связь относительно редактируемой мысли. */
export function orientLink(link: Link, centerId: string): OrientedLink {
  const fromCenter = link.source_id === centerId;
  return {
    link,
    // Фактическое направление — как записано в самой связи: центр может быть
    // как источником, так и целью, и это не меняет местами концы ребра.
    sourceId: link.source_id,
    targetId: link.target_id,
    fromCenter,
  };
}

/**
 * Имя типа связи в направлении source → target: прямое для связи «от центра»,
 * обратное — для входящей. Тип не задан — пустая строка (нейтральность).
 */
export function edgeTypeName(type: LinkType | undefined, fromCenter: boolean): string {
  if (type === undefined) return '';
  return fromCenter ? type.name_forward : type.name_reverse;
}

/** Пометка корзины в тултипе ребра (ошибка 355319d4); текст — в момент рендера. */
export function trashedEdgeTitleSuffix(): string {
  return t('miniGraph.inTrash');
}

/** Штрих помеченного на удаление ребра — приглушённый пунктир. */
export const TRASHED_EDGE_DASH = '4 4';

/**
 * Ребро помечено на удаление (корзина, S13). Правило живёт здесь, чтобы
 * оформление, тултип и метка корзины на графе не разъехались (ошибка
 * 355319d4). Ребро без записи связи (`null`) помеченным быть не может.
 */
export function isTrashedEdge(link: Link | null): boolean {
  return link !== null && link.marked_for_deletion === true;
}

/**
 * Живая связь — участвует в пороге шарика и в покрытии: активна и не помечена
 * на удаление (постановка T1, уточнение круга 2). Ребро из корзины остаётся
 * на графе с меткой корзины, но живым не считается; неактивное ребро в модель
 * не попадает вовсе — карточка скрывает его по умолчанию.
 */
export function isLiveLink(link: Link): boolean {
  return link.active === true && !isTrashedEdge(link);
}

/**
 * Тултип ребра: `«<имя типа связи>: <имя источника> -> <имя назначения>»`;
 * тип не задан — вместо имени слово «связь». Направление — фактическое.
 * `trashed` (ошибка 355319d4) добавляет пометку «(в корзине)» — помеченное
 * ребро остаётся на графе, но пользователь обязан видеть, что оно в корзине.
 */
export function edgeTooltip(
  typeName: string,
  sourceTitle: string,
  targetTitle: string,
  trashed = false,
): string {
  const name = typeName === '' ? untypedLinkLabel() : typeName;
  const suffix = trashed ? ` ${trashedEdgeTitleSuffix()}` : '';
  return `${name}: ${sourceTitle} -> ${targetTitle}${suffix}`;
}

/** Эффективное оформление линии: цвет/штрих/толщина в мировых px. */
export interface EdgeVisual {
  /** `null` — цвет не задан, линия берёт нейтральный цвет из CSS. */
  color: string | null;
  /** Значение `stroke-dasharray` (или `none`). */
  dash: string;
  /** Толщина линии. */
  width: number;
}

/** `stroke-dasharray` по стилю линии (те же значения, что на карте мыслей). */
export function edgeDash(style: LinkStyle): string {
  return style === 'dashed' ? '6 4' : style === 'dotted' ? '2 4' : 'none';
}

/**
 * Эффективное оформление ребра (п.4 задачи, как линии на карте): собственные
 * переопределения связи (`color`/`style`/`width`) сильнее настроек типа, а
 * настройки типа резолвятся по цепочке предков (L21,
 * {@link resolveLinkTypeVisual}). Связь БЕЗ типа получает нейтральное
 * оформление приложения, а не настройки корневого типа.
 */
export function resolveEdgeVisual(
  linkTypes: readonly LinkType[],
  link: Link,
): EdgeVisual {
  const type =
    link.type_id === null ? LINK_STYLE_DEFAULTS : resolveLinkTypeVisual(linkTypes, link.type_id);
  const color = link.color ?? type.color;
  const style = link.style ?? type.style;
  const width = link.width ?? type.width;
  return {
    color: color ?? LINK_STYLE_DEFAULTS.color,
    // Помеченное на удаление ребро всегда пунктирное (ошибка 355319d4) — стиль
    // типа его не «оживляет»; приглушение делает CSS-класс `.trashed`.
    dash: isTrashedEdge(link) ? TRASHED_EDGE_DASH : edgeDash(style),
    width,
  };
}

/** Нейтральное оформление линии — связь без типа или ребро без записи связи. */
export function neutralEdgeVisual(): EdgeVisual {
  return {
    color: LINK_STYLE_DEFAULTS.color,
    dash: edgeDash(LINK_STYLE_DEFAULTS.style),
    width: LINK_STYLE_DEFAULTS.width,
  };
}

// ---------------------------------------------------------------------------
// Модель шариков по свойствам карточки центра (T1, задача 608c9f2f)
// ---------------------------------------------------------------------------

/** Сторона связи относительно центральной мысли: центр — источник или цель. */
export type GraphSide = 'out' | 'in';

/**
 * Видимость мыслей и связей на графе по сетевым настройкам L3:
 * «Показывать неактуальные мысли и связи в этой сети» (`showInactive`) и
 * «Показывать содержимое корзины в этой сети» (`showTrash`). Тот же источник,
 * что у карты и «Структур», — срезы `store.state` (задача 2028c5e8).
 */
export interface GraphVisibility {
  showInactive: boolean;
  showTrash: boolean;
}

/** Умолчания клиента: неактуальные скрыты, корзина показана (`state.ts`). */
export const GRAPH_VISIBILITY_DEFAULTS: GraphVisibility = {
  showInactive: false,
  showTrash: true,
};

/** Дополнить частичные настройки умолчаниями клиента. */
export function resolveGraphVisibility(
  visibility?: Partial<GraphVisibility>,
): GraphVisibility {
  return { ...GRAPH_VISIBILITY_DEFAULTS, ...(visibility ?? {}) };
}

/**
 * Мысль видна на графе по настройкам сети. Центр графа вызывающий не
 * фильтрует: его редактируют независимо от настроек. Неизвестная активность
 * (`undefined`) считается актуальной — так приходят лёгкие ссылки соседей.
 */
export function isThoughtVisible(
  thought: { active?: boolean | null; marked_for_deletion?: boolean | null },
  visibility: GraphVisibility,
): boolean {
  return (
    (visibility.showInactive || thought.active !== false) &&
    (visibility.showTrash || thought.marked_for_deletion !== true)
  );
}

/** Связь видна на графе по настройкам сети. */
export function isLinkVisible(link: Link, visibility: GraphVisibility): boolean {
  return (
    (visibility.showInactive || link.active === true) &&
    (visibility.showTrash || link.marked_for_deletion !== true)
  );
}

/**
 * Строка свойства-связи карточки центра — подмножество `LinkPropertyValues`
 * (`GET /thoughts/:id/properties`). Берём только поля, от которых зависит
 * группировка; `values[].link_id` связывает живое ребро со строкой.
 */
export interface GraphPropertyRow {
  property_id: string;
  property_name: string;
  direction: GraphSide;
  link_type_id: string | null;
  values: readonly { link_id: string }[];
}

/** Сосед мысли — строка страницы `thoughts.neighborsPage`. */
export interface GraphNeighbour {
  id: string;
  title?: string;
  /**
   * Ребро между центром и соседом активно. `false` — строка пришла из
   * `show_inactive`-выборки: при выключенной настройке «Показывать
   * неактуальные» мини-граф её скрывает (задача 2028c5e8).
   */
  link_active?: boolean;
  /** Актуальность мысли-соседа — фильтр по той же настройке. */
  active?: boolean;
  /** Мысль помечена на удаление — фильтр по настройке корзины. */
  marked_for_deletion?: boolean;
}

/** Сосед для мини-графа: id и гарантированная подпись. */
export interface GraphNeighbourRef {
  id: string;
  title: string;
}

/**
 * Вид группы веера: шарик свойства (`ball`), одиночная строка (`single`) или
 * структурная строка «Родители»/«Потомки» (`structural`). Fallback-группа по
 * типу связи получает `ball`/`single` по тому же порогу и флаг `fallback`.
 */
export type MiniGraphGroupKind = 'ball' | 'single' | 'structural';

/** Одна группа веера — всё, что нужно раскладке (T2) и отрисовке (T3). */
export interface MiniGraphGroup {
  /**
   * Ключ свёрнутости: `property_id|direction` у строки карточки; у
   * fallback-группы — `type:<link_type_id>|direction` (property_id у неё нет).
   */
  key: string;
  kind: MiniGraphGroupKind;
  /** Подпись шарика/одиночной линии (с стороной при совпадении); у structural — имя строки. */
  label: string;
  direction: GraphSide;
  propertyId: string | null;
  propertyName: string | null;
  linkTypeId: string | null;
  /** `true` — ребро не нашлось ни в одной строке карточки (рассинхрон). */
  fallback: boolean;
  /** Шарик свёрнут (только для `kind: 'ball'`). */
  collapsed: boolean;
  /** Все рёбра группы, включая помеченные на удаление. */
  links: Link[];
  /** Уникальные мысли группы в порядке первого появления. */
  thoughtIds: string[];
  /** Живых рёбер (активна и не в корзине) — порог шарика. */
  liveLinks: number;
  /** Рёбер в корзине. */
  trashedLinks: number;
  /** Мысли, которые этот свёрнутый шарик реально скрывает (без видимых в других группах). */
  hiddenThoughtIds: string[];
}

/** Одиночная линия графа: ребро вне шарика. */
export interface MiniGraphLine {
  /** Ключ группы, которой принадлежит линия (строка карточки/структурная/fallback). */
  groupKey: string;
  link: Link;
  /** Мысль на другом конце ребра. */
  thoughtId: string;
  /** Подпись стороны на линии; у структурной линии пустая. */
  label: string;
  direction: GraphSide;
}

/** Показатели шапки графа. */
export interface GraphStats {
  /** Уникальные мысли-соседи (все прямые связи обеих сторон). */
  neighbours: number;
  /** Уникальные мысли, скрытые свёрнутыми шариками (0 — счётчик не показывается). */
  hiddenThoughts: number;
}

/** Покрытие рёбер моделью — проверяемый инвариант «ни одно ребро не потеряно». */
export interface MiniGraphCoverage {
  /** Сколько показываемых рёбер центр-мысли модель разложила (активные, включая корзину). */
  total: number;
  /** Сколько рёбер разложено по группам. */
  placed: number;
  /** id рёбер, не попавших ни в одну группу. */
  missing: string[];
  /** id рёбер, попавших более чем в одну группу. */
  duplicates: string[];
  ok: boolean;
}

/** Вход чистой модели: строки карточки + соседи + все связи мысли + свёрнутость. */
export interface MiniGraphInput {
  centerId: string;
  /**
   * Строки свойств карточки центра в порядке карточки. Уже отфильтрованы
   * `isLinkPropertyRow` (панель отсеивает скалярные свойства при чтении
   * карточки); модель повторно не фильтрует — иначе терялись бы строки,
   * переданные без служебного `value_type`.
   */
  properties: readonly GraphPropertyRow[];
  /** Соседи из `thoughts.neighborsPage` (родители + потомки, без дублей). */
  neighbours: readonly GraphNeighbour[];
  /** Все связи мысли из `links.listByThought`; невидимые по настройкам модель отбрасывает. */
  links: readonly Link[];
  /** Типы связей — для fallback-подписей. */
  linkTypes: readonly LinkType[];
  /**
   * Видимость по сетевым настройкам (L3). Не задано — умолчания клиента:
   * неактуальные скрыты, содержимое корзины показано.
   */
  visibility?: GraphVisibility;
  /** Ключи свёрнутых шариков (в памяти вкладки по владельцу). */
  collapsed?: ReadonlySet<string>;
}

/** Результат модели: группы веера, одиночные линии, счётчики и покрытие. */
export interface MiniGraphModel {
  centerId: string;
  /**
   * Группы в порядке веера: строки свойств карточки (неструктурные) в порядке
   * карточки, затем структурные строки и fallback-группы. Раскладка T2
   * сохраняет этот порядок.
   */
  groups: MiniGraphGroup[];
  /** Шарики (строки с 2+ живыми связями) — узел-группа свойства. */
  balls: MiniGraphGroup[];
  /** Структурные строки — всегда развёрнуты, каждая мысль отдельно. */
  structural: MiniGraphGroup[];
  /** Одиночные связи по элементам (label — имя стороны, у structural пусто). */
  lines: MiniGraphLine[];
  /** Ключи существующих свёрнутых шариков (эхо входа, пересечённое с моделью). */
  collapsedKeys: string[];
  /**
   * Уникальные ВИДИМЫЕ мысли (круг 4): у мысли есть прямая связь с центром
   * (структурная или одиночная типизированная) либо раскрыт хотя бы один её
   * шарик. Ровно один элемент на мысль — сколько бы строк её ни содержали.
   */
  visibleThoughtIds: string[];
  /**
   * Уникальные мысли, которых не видно по правилам круга 4: прямых связей нет
   * и все шарики, в которые мысль входит, свёрнуты. Счётчик «Скрыто мыслей».
   */
  hiddenThoughtIds: string[];
  /** Все уникальные мысли-соседи модели. */
  thoughtIds: string[];
  stats: GraphStats;
  coverage: MiniGraphCoverage;
}

/** Сторона ребра относительно центра. */
function sideOf(link: Link, centerId: string): GraphSide {
  return link.source_id === centerId ? 'out' : 'in';
}

/** Мысль на другом конце ребра от центра. */
function otherThoughtId(link: Link, centerId: string): string {
  return link.source_id === centerId ? link.target_id : link.source_id;
}

/** Ключ пары «тип связи + сторона» — общий для строк и fallback-групп. */
function pairKey(linkTypeId: string | null, direction: GraphSide): string {
  return `${linkTypeId ?? ''}|${direction}`;
}

/** Строка `properties.get` — свойство-связь с массивом живых рёбер. */
export function isLinkPropertyRow(
  value: unknown,
): value is GraphPropertyRow & { values: readonly { link_id: string }[] } {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  if (row['value_type'] !== 'link') return false;
  if (row['direction'] !== 'out' && row['direction'] !== 'in') return false;
  return Array.isArray(row['values']);
}

/** Имя стороны типа связи; `''` — тип не найден/не задан. */
function typeSideLabel(
  typeById: ReadonlyMap<string, LinkType>,
  linkTypeId: string | null,
  direction: GraphSide,
): string {
  if (linkTypeId === null) return '';
  const type = typeById.get(linkTypeId);
  return type === undefined ? '' : edgeTypeName(type, direction === 'out');
}

/** Черновик группы до разрешения коллизий подписей и свёрнутости. */
interface DraftGroup {
  key: string;
  kind: MiniGraphGroupKind;
  labelBase: string;
  direction: GraphSide;
  propertyId: string | null;
  propertyName: string | null;
  linkTypeId: string | null;
  fallback: boolean;
  links: Link[];
  thoughtIds: string[];
  liveLinks: number;
  trashedLinks: number;
}

/** Собирает уникальные мысли группы в порядке рёбер. */
function thoughtIdsOf(links: readonly Link[], centerId: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const link of links) {
    const id = otherThoughtId(link, centerId);
    if (id === centerId || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** Досоздаёт черновик группы по строке карточки или fallback-паре. */
function draftOf(
  key: string,
  kind: MiniGraphGroupKind,
  labelBase: string,
  direction: GraphSide,
  links: readonly Link[],
  centerId: string,
  extra: {
    propertyId: string | null;
    propertyName: string | null;
    linkTypeId: string | null;
    fallback: boolean;
  },
): DraftGroup {
  return {
    key,
    kind,
    labelBase,
    direction,
    propertyId: extra.propertyId,
    propertyName: extra.propertyName,
    linkTypeId: extra.linkTypeId,
    fallback: extra.fallback,
    links: [...links],
    thoughtIds: thoughtIdsOf(links, centerId),
    liveLinks: links.filter(isLiveLink).length,
    trashedLinks: links.filter((link) => isTrashedEdge(link)).length,
  };
}

/**
 * Строит модель шариков по строкам свойств карточки центра.
 *
 * Порядок групп: неструктурные строки карточки в порядке входа, затем
 * структурные строки (тоже в порядке карточки), затем fallback-группы в
 * порядке появления рёбер — так раскладка T2 повторяет карточку и не
 * «прыгает» между пересборками.
 */
export function buildMiniGraphModel(input: MiniGraphInput): MiniGraphModel {
  const centerId = input.centerId;
  const visibility = resolveGraphVisibility(input.visibility);
  const typeById = new Map(input.linkTypes.map((type) => [type.id, type]));
  // Невидимые по настройкам сети связи исключаются так же, как их прячет
  // карточка: неактивные — при выключенной настройке неактуальных, помеченные
  // на удаление — при выключенной настройке корзины (задача 2028c5e8).
  const incident = input.links.filter(
    (link) =>
      (link.source_id === centerId || link.target_id === centerId) &&
      isLinkVisible(link, visibility),
  );
  const byLinkId = new Map(incident.map((link) => [link.id, link]));
  // Строки карточки приходят уже проверенными `isLinkPropertyRow` (graph-tab):
  // повторная фильтрация здесь отвергала бы строки без служебного
  // `value_type` и молча переводила их рёбра в fallback.
  const rows = input.properties;

  // 1. Живые рёбра — по link_id из значений строк карточки (порядок карточки).
  const rowLinks: Link[][] = rows.map(() => []);
  const assigned = new Set<string>();
  rows.forEach((row, index) => {
    for (const value of row.values) {
      const link = byLinkId.get(value.link_id);
      if (link === undefined || assigned.has(link.id)) continue;
      assigned.add(link.id);
      rowLinks[index]!.push(link);
    }
  });

  // 2. Связи из корзины и неактивные связи не приходят в значениях свойства
  // (сервер отдаёт только active = 1 AND marked_for_deletion = 0), но при
  // включённой настройке граф их показывает. Достаиваем их к строке по
  // уникальной паре (тип связи, сторона) — так метка корзины и неактивная
  // линия остаются у своего свойства и могут попасть в шарик. Скрытые
  // настройкой связи сюда не доходят: `incident` их уже отбросил.
  const rowByPair = new Map<string, number>();
  rows.forEach((row, index) => {
    const key = pairKey(row.link_type_id, row.direction);
    if (!rowByPair.has(key)) rowByPair.set(key, index);
  });
  for (const link of incident) {
    if (assigned.has(link.id)) continue;
    const index = rowByPair.get(pairKey(link.type_id, sideOf(link, centerId)));
    if (index === undefined) continue;
    assigned.add(link.id);
    rowLinks[index]!.push(link);
  }

  // 3. Остаток (рассинхрон карточки и связей) — fallback по (тип, сторона).
  const fallbackLinks = new Map<string, Link[]>();
  const fallbackOrder: string[] = [];
  for (const link of incident) {
    if (assigned.has(link.id)) continue;
    const key = pairKey(link.type_id, sideOf(link, centerId));
    const list = fallbackLinks.get(key);
    if (list === undefined) {
      fallbackLinks.set(key, [link]);
      fallbackOrder.push(key);
    } else {
      list.push(link);
    }
  }

  // 4. Черновики групп: сначала строки свойств (неструктурные, затем
  // структурные), потом fallback — в детерминированном порядке.
  const drafts: DraftGroup[] = [];
  const orderedRows = [
    ...rows.map((row, index) => ({ row, index })).filter(({ row }) => row.link_type_id !== null),
    ...rows.map((row, index) => ({ row, index })).filter(({ row }) => row.link_type_id === null),
  ];
  for (const { row, index } of orderedRows) {
    const links = rowLinks[index]!;
    if (links.length === 0) continue;
    const structural = row.link_type_id === null;
    const key = `${row.property_id}|${row.direction}`;
    const liveLinks = links.filter(isLiveLink).length;
    const labelBase =
      row.property_name.trim() !== ''
        ? row.property_name.trim()
        : typeSideLabel(typeById, row.link_type_id, row.direction) || untypedLinkLabel();
    drafts.push(
      draftOf(
        key,
        structural ? 'structural' : liveLinks >= 2 ? 'ball' : 'single',
        labelBase,
        row.direction,
        links,
        centerId,
        {
          propertyId: row.property_id,
          propertyName: row.property_name,
          linkTypeId: row.link_type_id,
          fallback: false,
        },
      ),
    );
  }
  for (const key of fallbackOrder) {
    const links = fallbackLinks.get(key)!;
    const [linkTypeRaw, directionRaw] = key.split('|');
    const linkTypeId = linkTypeRaw === '' ? null : linkTypeRaw!;
    const direction: GraphSide = directionRaw === 'in' ? 'in' : 'out';
    const liveLinks = links.filter(isLiveLink).length;
    const labelBase = typeSideLabel(typeById, linkTypeId, direction) || untypedLinkLabel();
    drafts.push(
      draftOf(
        `type:${linkTypeId ?? ''}|${direction}`,
        liveLinks >= 2 ? 'ball' : 'single',
        labelBase,
        direction,
        links,
        centerId,
        {
          propertyId: null,
          propertyName: null,
          linkTypeId,
          fallback: true,
        },
      ),
    );
  }

  // 5. Подписи: при совпадении базовых подписей (две строки разных свойств с
  // одинаковым property_name либо симметричные fallback-имена) добавляем
  // сторону — иначе шарики/линии неразличимы (R1, be3371e9).
  const labelCounts = new Map<string, number>();
  for (const draft of drafts) {
    if (draft.kind === 'structural') continue;
    labelCounts.set(draft.labelBase, (labelCounts.get(draft.labelBase) ?? 0) + 1);
  }
  const sideWord = (direction: GraphSide): string =>
    direction === 'out' ? t('miniGraph.outgoing') : t('miniGraph.incoming');
  const labelOf = (draft: DraftGroup): string => {
    if (draft.kind === 'structural') return draft.labelBase;
    return (labelCounts.get(draft.labelBase) ?? 0) > 1
      ? `${draft.labelBase} (${sideWord(draft.direction)})`
      : draft.labelBase;
  };

  // 6. Видимость и дедупликация (круг 4): у модели одна запись на мысль.
  // Прямая связь — структурная строка или одиночная типизированная линия —
  // держит мысль видимой всегда, независимо от свёрнутости её шариков.
  // Мысль без прямой связи видима, пока раскрыт хотя бы один её шарик.
  // Свёрнутый шарик «скрывает» только те свои мысли, которые не видны ни
  // прямой связью, ни другим раскрытым шариком.
  const collapsedInput = input.collapsed ?? new Set<string>();
  const groups: MiniGraphGroup[] = drafts.map((draft) => ({
    key: draft.key,
    kind: draft.kind,
    label: labelOf(draft),
    direction: draft.direction,
    propertyId: draft.propertyId,
    propertyName: draft.propertyName,
    linkTypeId: draft.linkTypeId,
    fallback: draft.fallback,
    collapsed: draft.kind === 'ball' && collapsedInput.has(draft.key),
    links: draft.links,
    thoughtIds: draft.thoughtIds,
    liveLinks: draft.liveLinks,
    trashedLinks: draft.trashedLinks,
    hiddenThoughtIds: [],
  }));
  const directThoughts = new Set<string>();
  const expandedThoughts = new Set<string>();
  const allThoughts = new Set<string>();
  for (const group of groups) {
    for (const id of group.thoughtIds) allThoughts.add(id);
    if (group.kind === 'ball') {
      if (!group.collapsed) {
        for (const id of group.thoughtIds) expandedThoughts.add(id);
      }
      continue;
    }
    for (const id of group.thoughtIds) directThoughts.add(id);
  }
  const visible = new Set<string>(directThoughts);
  for (const id of expandedThoughts) visible.add(id);
  for (const group of groups) {
    if (!group.collapsed) continue;
    group.hiddenThoughtIds = group.thoughtIds.filter((id) => !visible.has(id));
  }
  const hiddenThoughtIds = [...allThoughts].filter((id) => !visible.has(id));

  // 7. Одиночные линии: каждое ребро вне шарика — отдельная линия. У
  // структурных подписи нет, у одиночной строки/fallback — имя стороны
  // (после разрешения коллизий).
  const lines: MiniGraphLine[] = [];
  for (const group of groups) {
    if (group.kind === 'ball') continue;
    for (const link of group.links) {
      lines.push({
        groupKey: group.key,
        link,
        thoughtId: otherThoughtId(link, centerId),
        label: group.kind === 'structural' ? '' : group.label,
        direction: group.direction,
      });
    }
  }

  // 8. Инвариант покрытия: каждое ребро мысли — ровно в одной группе.
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const group of groups) {
    for (const link of group.links) {
      if (seen.has(link.id)) duplicates.push(link.id);
      else seen.add(link.id);
    }
  }
  const missing = incident.filter((link) => !seen.has(link.id)).map((link) => link.id);
  const placed = incident.length - missing.length;

  // 9. Счётчики: «Соседей» — уникальные мысли всех прямых связей (и страницы
  // соседей), «Скрыто мыслей» — уникальные мысли, скрытые свёрнутыми шариками.
  const neighbourIds = new Set<string>();
  for (const neighbour of input.neighbours) {
    if (neighbour.id === centerId) continue;
    // Соседи приходят и скрытыми настройкой (страница читается с полными
    // флагами): в фактический видимый набор они не входят (2028c5e8).
    if (!isThoughtVisible(neighbour, visibility)) continue;
    // Строка, достижимая только по неактивной связи, — не видимый сосед при
    // выключенной настройке неактуальных (`loadAllNeighbours` такие строки
    // отбрасывает; модель не полагается на это и считает сама).
    if (neighbour.link_active === false && !visibility.showInactive) continue;
    neighbourIds.add(neighbour.id);
  }
  for (const link of incident) neighbourIds.add(otherThoughtId(link, centerId));

  return {
    centerId,
    groups,
    balls: groups.filter((group) => group.kind === 'ball'),
    structural: groups.filter((group) => group.kind === 'structural'),
    lines,
    collapsedKeys: groups.filter((group) => group.collapsed).map((group) => group.key),
    visibleThoughtIds: [...visible],
    hiddenThoughtIds,
    thoughtIds: [...neighbourIds],
    stats: { neighbours: neighbourIds.size, hiddenThoughts: hiddenThoughtIds.length },
    coverage: {
      total: incident.length,
      placed,
      missing,
      duplicates,
      ok: missing.length === 0 && duplicates.length === 0 && placed === incident.length,
    },
  };
}

/**
 * Число в свёрнутом шарике — живые связи его свойства (решение заказчика
 * 10.12.2026), а не число скрываемых мыслей: если все мысли шарика видны через
 * другие развёрнутые строки, старый счётчик показывал 0 при живых связях.
 * Ноль невозможен по построению — шарик существует только при 2+ живых связях.
 */
export function ballBadgeCount(group: MiniGraphGroup): number {
  return group.liveLinks;
}

/**
 * Ребро-узел «центр ↔ шарик»: линия видна ВСЕГДА — и у свёрнутого, и у
 * развёрнутого шарика (круг 4, 11.12.2026). Направление стрелки детерминировано
 * стороной свойства: `out` — центр → шарик (стрелка на шарике), `in` — шарик →
 * центр (стрелка у центра). `null` — группы-узла нет (строка одиночная или
 * структурная): её рёбра — прямые линии.
 */
export function ballCenterEdge(group: MiniGraphGroup): { fromCenter: boolean } | null {
  if (group.kind !== 'ball') return null;
  return { fromCenter: group.direction === 'out' };
}

/**
 * Подсказка шарика: имя свойства, число мыслей группы и число живых связей.
 * Число связей совпадает с числом на бейдже (`ballBadgeCount`); число скрытых
 * мыслей — дело счётчика шапки «Скрыто мыслей» (уникальные мысли).
 * Текст берётся в момент рендера (как и остальные подписи модели).
 */
export function ballTooltip(group: MiniGraphGroup): string {
  return t('miniGraph.ballTooltip', [
    group.label,
    group.thoughtIds.length,
    group.liveLinks,
  ]);
}

/** Строка шапки: текст и понятное объяснение во всплывающей подсказке. */
export interface StatEntry {
  text: string;
  tooltip: string;
}

/**
 * Показатели шапки понятными словами: «Соседей: N» всегда, «Скрыто мыслей: M»
 * — только когда есть свёрнутые шарики (нулевые не показываются).
 */
export function graphStatEntries(stats: GraphStats): StatEntry[] {
  const entries: StatEntry[] = [
    {
      text: t('miniGraph.neighbours', stats.neighbours),
      tooltip: t('miniGraph.allPryamyeNeighboursThoughtStrukturnyeParents'),
    },
  ];
  if (stats.hiddenThoughts > 0) {
    entries.push({
      text: t('miniGraph.hiddenThoughts', stats.hiddenThoughts),
      tooltip: t('miniGraph.hiddenThoughtsTooltip'),
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Полная загрузка данных вкладки (T1, задача 608c9f2f)
// ---------------------------------------------------------------------------

/** Страница списка с общим числом — форма `NeighborPage`. */
export interface GraphPage<T> {
  items: readonly T[];
  total: number;
}

/**
 * Дочитывает страницы до `total` (больше не остаётся скрытого предела):
 * `thoughts.neighbors` с limit 200 обрезал соседей при 500 связях молча.
 * Останавливается, когда собрано не меньше total или сервер вернул пустую
 * страницу (total мог измениться между запросами).
 */
export async function collectAllPages<T>(
  fetchPage: (offset: number, limit: number) => Promise<GraphPage<T>>,
  limit = 200,
): Promise<T[]> {
  const items: T[] = [];
  for (let offset = 0; ; ) {
    const page = await fetchPage(offset, limit);
    items.push(...page.items);
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) break;
  }
  return items;
}

/**
 * Все прямые соседи мысли для мини-графа: обе зоны (`parents`/`children`)
 * страницами до `total`, без самого центра и без дублей между зонами.
 * `includeInactiveLinks` — настройка «Показывать неактуальные мысли и связи»:
 * при выключенной строки `link_active: false` (конец неактивного ребра)
 * скрываются — иначе на графе осталась бы пилюля без видимой линии (блокер
 * круга 3). Дубль учитывается по зонам: неактивная строка одной зоны не
 * скрывает активного соседа из другой. Содержимое корзины фильтрует
 * вызывающий по карточкам резолва: строка соседа не несёт пометки мысли.
 */
export async function loadAllNeighbours(
  ownerId: string,
  fetchPage: (
    dir: 'parents' | 'children',
    offset: number,
    limit: number,
  ) => Promise<GraphPage<GraphNeighbour>>,
  limit = 200,
  includeInactiveLinks = false,
): Promise<GraphNeighbourRef[]> {
  const byId = new Map<string, string>();
  for (const dir of ['parents', 'children'] as const) {
    const items = await collectAllPages(
      (offset, pageLimit) => fetchPage(dir, offset, pageLimit),
      limit,
    );
    for (const item of items) {
      if (item.id === ownerId) continue;
      if (item.link_active === false && !includeInactiveLinks) continue;
      if (byId.has(item.id)) continue;
      byId.set(item.id, item.title ?? '');
    }
  }
  return [...byId].map(([id, title]) => ({ id, title }));
}

/**
 * Резолв мыслей порциями не больше `batchSize` (лимит `thoughts.resolve` —
 * 100 id за вызов). Возвращает все карточки в порядке id: без остатка
 * нейтральных пилюль при сотнях соседей.
 */
export async function resolveAllInBatches<T>(
  ids: readonly string[],
  batchSize: number,
  resolve: (batch: readonly string[]) => Promise<readonly T[]>,
): Promise<T[]> {
  if (batchSize < 1) throw new RangeError('batchSize must be positive');
  const out: T[] = [];
  for (let start = 0; start < ids.length; start += batchSize) {
    out.push(...(await resolve(ids.slice(start, start + batchSize))));
  }
  return out;
}

/**
 * Разворачивает ответ `links.listByThought` в плоский список связей: группы
 * по типу и нетипизированные пары несут связь вложенной (`{ link, ... }`),
 * направление и тип берутся у самой связи, а не у обёртки (задача 6811d5e7).
 */
export function flattenThoughtLinks(grouped: ThoughtLinksGrouped): Link[] {
  return [
    ...grouped.by_type.flatMap((group) => group.items.map((item) => item.link)),
    ...grouped.untyped_parents.map((item) => item.link),
    ...grouped.untyped_children.map((item) => item.link),
  ];
}

// ---------------------------------------------------------------------------
// Что требует пересборки графа (ошибка 42a7c0a1, круг 3; T1 608c9f2f)
// ---------------------------------------------------------------------------

/**
 * Поля связи, которые видны на графе: концы (сосед/направление), тип
 * (подпись и оформление), собственные переопределения вида, активность и
 * метка корзины. Изменение любого из них обязано пересобрать группы;
 * правка прочих полей (комментарий и т.п.) граф не трогает — иначе панель
 * мигала бы на каждое сохранение.
 */
export const GRAPH_LINK_FIELDS = [
  'source_id',
  'target_id',
  'type_id',
  'color',
  'style',
  'width',
  'active',
  'marked_for_deletion',
] as const;

/**
 * Поля мысли, которые видны на графе: подпись пилюли, значок и оформление
 * (включая эффективные от типа), активность и метка корзины. Всё остальное
 * (комментарий, синонимы, версия) граф не перерисовывает.
 */
export const GRAPH_THOUGHT_FIELDS = [
  'title',
  'type_id',
  'icon',
  'icon_kind',
  'icon_attachment_id',
  'icon_color',
  'fg_color',
  'bg_color',
  'font_bold',
  'font_italic',
  'font_underline',
  'font_strike',
  'active',
  'marked_for_deletion',
] as const;

/**
 * Меняет ли обновление СВЯЗИ её отображение на графе. `before` — состояние до
 * обновления (нормализованный кэш): без него изменение считается значимым —
 * безопаснее пересобрать, чем показать устаревшую метку корзины (блокер
 * круга 3: restore из корзины не гасил метку корзины ребра).
 */
export function linkChangeAffectsGraph(before: Link | undefined, after: Link): boolean {
  if (before === undefined) return true;
  return GRAPH_LINK_FIELDS.some((field) => before[field] !== after[field]);
}

/** Меняет ли PATCH связи (тот же набор полей) её отображение на графе. */
export function linkPatchAffectsGraph(
  before: Link,
  patch: Readonly<Record<string, unknown>>,
): boolean {
  return GRAPH_LINK_FIELDS.some((field) => field in patch && patch[field] !== before[field]);
}

/** Меняет ли правка мысли её отображение на графе (пилюля/состав соседей). */
export function thoughtChangesAffectGraph(changes: Readonly<Record<string, unknown>>): boolean {
  return GRAPH_THOUGHT_FIELDS.some((field) => field in changes);
}

/**
 * Контекст события: снимок панели, по которому решается пересборка.
 * `propertyIds` — id свойств карточки центра: переименование постороннего
 * свойства реестра граф не трогает.
 */
export interface GraphEventContext {
  /** Мысль-центр открытой вкладки. */
  ownerId: string;
  /** id связей, показанных в текущем снимке панели. */
  linkIds: ReadonlySet<string>;
  /** id соседей из текущего снимка панели. */
  neighbourIds: ReadonlySet<string>;
  /**
   * id неактивных связей мысли (были в `listByThought`, но не на графе).
   * Активация такой связи (`active: true` без смены концов) возвращает ребро
   * на граф и обязана пересобрать панель — иначе ребро не появится до
   * следующего события (регрессия e4aa6cca, блокер круга 3).
   */
  inactiveLinkIds?: ReadonlySet<string>;
  /**
   * id связей, скрытых настройками (неактивные при выключенной настройке
   * неактуальных, помеченные при выключенной корзине, скрытый конец). Их
   * активация/восстановление возвращает ребро на граф без смены концов и
   * обязана пересобрать панель (задача 2028c5e8).
   */
  hiddenLinkIds?: ReadonlySet<string>;
  /** id свойств-связей карточки центра (фильтр `property-registry.*`). */
  propertyIds?: ReadonlySet<string>;
}

/** Минимальная форма события шины, достаточная для решения (без DOM/сети). */
export interface GraphEventLike {
  type: string;
  data: Readonly<Record<string, unknown>>;
}

/**
 * Требует ли событие шины пересборки открытого графа. Явный перечень
 * (T1 608c9f2f):
 *  • `link.created` — ребро центра (создание/перенос узла);
 *  • `link.updated` — связь из снимка, активация связи из `inactiveLinkIds`
 *    (ребро возвращается на граф без смены концов) или перенос конца на
 *    центр, меняющий видимые поля;
 *  • `link.deleted` — связь из снимка (purge из корзины);
 *  • `property-value.set/deleted` — серверная проекция того же изменения
 *    свойства-связи; событие приходит ВМЕСТЕ с `link.*`, поэтому панель
 *    коалесцирует пересборку (один пересчёт на пару событий, не два);
 *  • `property-definition.updated/deleted` — привязка свойства к типу:
 *    строка карточки и подпись шарика (`property_name`);
 *  • `property-registry.updated/deleted` — переименование/удаление свойства
 *    реестра: подпись шарика; постороннее свойство (не из карточки) фильтруется
 *    по `propertyIds`;
 *  • `thought.updated` — сосед/центр сменил подпись, вид, активность или
 *    корзину (trash/restore приходят этим же событием);
 *  • `thought.deleted` — окончательное удаление соседа или центра;
 *  • `link-type.*` / `thought-type.*` — эффективное оформление линий/пилюль.
 * Скалярное значение свойства рёбер не меняет — `property-value.*` для
 * посторонней мысли/связи отсекается по владельцу, а пересборка идёт только
 * на события своей мысли или своей связи.
 */
export function graphEventAffects(
  event: GraphEventLike,
  context: GraphEventContext,
): boolean {
  const data = event.data;
  switch (event.type) {
    case 'link.created': {
      const link = data.link as Link | undefined;
      if (link === undefined) return true;
      return link.source_id === context.ownerId || link.target_id === context.ownerId;
    }
    case 'link.updated': {
      const id = String(data.id);
      const changes = data.changes;
      const patch =
        typeof changes === 'object' && changes !== null
          ? (changes as Record<string, unknown>)
          : null;
      if (!context.linkIds.has(id)) {
        // Перенос конца на центр: связи ещё нет в снимке, но ребро появляется.
        // Активация неактивной связи концов не меняет: её id приходит только
        // в `inactiveLinkIds`, и без этой ветки ребро не вернулось бы на граф.
        if (patch === null) return false;
        if (patch['source_id'] === context.ownerId || patch['target_id'] === context.ownerId) {
          return true;
        }
        // Связь скрыта настройкой: её восстановление из корзины или
        // активация меняет видимое поле и возвращает ребро на граф без смены
        // концов. Пересобираем на любую видимую правку скрытой связи —
        // безопаснее, чем пропустить появление (задача 2028c5e8).
        if (
          context.hiddenLinkIds?.has(id) === true &&
          GRAPH_LINK_FIELDS.some((field) => field in patch)
        ) {
          return true;
        }
        return patch['active'] === true && context.inactiveLinkIds?.has(id) === true;
      }
      if (patch === null) return true;
      return GRAPH_LINK_FIELDS.some((field) => field in patch);
    }
    case 'link.deleted':
      return context.linkIds.has(String(data.id));
    case 'property-value.set':
    case 'property-value.deleted': {
      // Проекция ребра/значения свойства: реагируем только на свою мысль или
      // свою связь; скалярное свойство посторонней мысли — постороннее событие.
      const ownerType = data.owner_type;
      const ownerId = String(data.owner_id ?? '');
      if (ownerType === 'thought') return ownerId === context.ownerId;
      if (ownerType === 'link') return context.linkIds.has(ownerId);
      return true;
    }
    case 'property-definition.updated':
    case 'property-definition.deleted':
      return true;
    case 'property-registry.updated':
    case 'property-registry.deleted': {
      if (context.propertyIds === undefined) return true;
      return context.propertyIds.has(String(data.id));
    }
    case 'thought.updated': {
      // Центр графа — такая же пилюля, как соседи: его переименование/смена
      // вида приходят тем же `thought.updated`, но в `neighbourIds` его нет.
      const id = String(data.id);
      if (id !== context.ownerId && !context.neighbourIds.has(id)) return false;
      const changes = data.changes;
      if (typeof changes !== 'object' || changes === null) return true;
      return thoughtChangesAffectGraph(changes as Record<string, unknown>);
    }
    case 'thought.deleted': {
      const id = String(data.id);
      return id === context.ownerId || context.neighbourIds.has(id);
    }
    case 'link-type.updated':
    case 'link-type.deleted':
    case 'thought-type.updated':
    case 'thought-type.deleted':
      return true;
    default:
      return false;
  }
}
