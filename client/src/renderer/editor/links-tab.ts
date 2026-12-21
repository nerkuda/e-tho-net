/**
 * Editor tab «Упоминания» (задача 8ab775d9, единая модель связей;
 * 08-ui-spec.md §6.7). Для мысли — три плоские сворачиваемые группы:
 *  - «Ссылки на мысль» (`links.backlinks`, явные `[[#<id>]]` в body_md);
 *  - «Упоминания в тексте» (`links.text-mentions`, FTS5 по title/synonyms);
 *  - «Публикации» (`links.publications`, использования в публикациях).
 * Строки открывают упоминающую мысль (focus) или связь (link editor);
 * активная вкладка не меняется.
 *
 * Раскладка (ревизия 0.17.3, ошибка e47ed4f3): развёрнутые группы делят
 * высоту вкладки пропорционально весам (по умолчанию — поровну); веса
 * хранятся под ключами групп в L4 `ui_state.editor_list_heights`; разделитель
 * есть только между двумя соседними развёрнутыми группами, иначе скрыт и
 * бездействует для мыши и клавиатуры; одна развёрнутая занимает всё место,
 * все свёрнуты — тел и разделителей нет. Чистая раскладка — `links-layout.ts`,
 * перетаскивание пары — `groupWeightSplitter` (`splitter.ts`).
 *
 * Прямые типизированные связи и структурные «Родители»/«Потомки» живут
 * на вкладке «Свойства» как свойства-связи (счётчики + чипы). Мини-граф
 * переехал на отдельную вкладку «Граф».
 *
 * For a link the tab is «Мысли» (задача 95775cfd): два блока — «Источник»
 * (`link.source_id`) и «Назначение» (`link.target_id`), в каждом подпись-роль
 * и под ней облачко мысли, ведущее себя как облачко мысли в любом другом
 * месте клиента (клик/двойной клик/Ctrl+клик/Ctrl+наведение/правая кнопка/
 * Enter). Счётчиков-иконок 📝/📅/📎 у этих облачков нет.
 */

import type {
  BacklinkHit,
  Link,
  MentionHit,
  PublicationUsageItem,
  RecordHit,
  ThoughtRef,
} from '@etn/shared';

import { focusFromUi, requireNetworkId } from '../app.js';
// Облачка мыслей во вкладке «Связи» (эндпоинты и строки упоминаний) собирает
// общая фабрика: значок, цвета, начертание, бледность и единые жесты.
import {
  createThoughtCloud,
  thoughtVisualSignature,
  type ThoughtCloudActions,
} from '../lib/thought-cloud.js';
import { t } from '../lib/i18n.js';
import { showOutOfCanvasThoughtMenu } from '../canvas/context-menu.js';
import { div, el, isConnectionLostError, renderHtml, span } from '../lib/dom.js';
import { operationError } from '../lib/ui/messages.js';
import { createListNav } from '../lib/ui/list.js';
import { etn } from '../lib/etn.js';
import { markCommentPreview, markThoughtCommentPreview } from '../lib/hover-preview.js';
import { cachedHomeId, getHomeId } from '../lib/home.js';
import { openRecordTarget, type RecordOpenActions } from '../lib/record-open.js';
import { mountRecordRowsBlock, type RecordRowsBlock } from '../lib/record-rows-block.js';
import {
  REALTIME_REFETCH_MAX_WAIT_MS,
  REALTIME_REFETCH_WINDOW_MS,
  asRealtimeCause,
  matchesKeyPrefix,
  onQueryInvalidated,
  queryKeys,
} from '../lib/live/index.js';
import { toggleSelection } from '../selection/selection.js';
import { isMapViewActive, onReconnected, store } from '../state.js';
import { openPublicationInWorkspace } from '../screens/active-view.js';
import {
  openLinkInEditor,
  openRecordInEditor,
  openThoughtInEditor,
  registerTabContent,
  registerTabRetarget,
  type EditorContext,
  type TabPaneLifecycle,
} from './editor.js';
import { groupSection } from './group.js';
import { getListClamp, saveGroupWeights } from './list-heights.js';
import { distributeGroupHeights, LINKS_MIN_BODY_PX } from './links-layout.js';
import { paintWikiIdsInSnippet, resolveWikiIdsInSnippet } from './wiki-link-resolver.js';
import {
  groupWeightSplitter,
  type GroupWeightMap,
  type WeightedGroupSnapshot,
} from './splitter.js';

/** Cap on the batched resolve call — server-side limit of `thoughts.resolve`. */
const RESOLVE_BATCH = 100;

/** Высота полосы `.row-splitter` по CSS — запасной размер, если она скрыта. */
const SPLITTER_FALLBACK_PX = 14;

/**
 * Слот группы-списка «Упоминаний»: перечитывание, пока её тело построено.
 *
 * Раскрытие группы и потолок строк живут в САМОМ теле, и realtime-обновление
 * идёт через слот, а не через пересборку вкладки: активная вкладка, раскрытие
 * групп и подпись «Показано N из M» не сбрасываются (ошибка 91b8afbb).
 */
interface MentionsSlot {
  /** Перечитать тело, пока оно построено; `null` — тела нет (свёрнута/скрыта). */
  reload: (() => void) | null;
  /** Волна пришла, пока вкладка была скрыта: перечитать при показе. */
  dirty: boolean;
  /**
   * Класс инвалидаций слоя, который перечитывает эту группу: `mentions` —
   * `comment.*`/`link.*` (ошибка 91b8afbb); `publications` — `pub-assembly`
   * (ошибка b351a692).
   */
  kind: 'mentions' | 'publications';
}

/** Тело группы снято (свёрнута) — перечитывать нечего, слот очищается. */
function dropMentionsSlot(slot: MentionsSlot): void {
  slot.reload = null;
  slot.dirty = false;
}

/** События комментариев: строки обеих групп «Упоминаний» (ошибка 91b8afbb). */
const MENTIONS_COMMENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  'comment.created',
  'comment.updated',
  'comment.deleted',
]);

/** События ребра: строки-владельцы-связи вкладки «Упоминания» (91b8afbb). */
const MENTIONS_LINK_EVENT_TYPES: ReadonlySet<string> = new Set([
  'link.created',
  'link.deleted',
  'link.updated',
]);

/**
 * События мыслей-концов связи во вкладке «Мысли» редактора связи (ошибка
 * e77a8aae): изменение мысли (название, тип/визуал, активность, пометка
 * корзины) и её удаление. События `link.*` вкладку не касаются.
 */
const LINK_THOUGHTS_EVENT_TYPES: ReadonlySet<string> = new Set([
  'thought.updated',
  'thought.deleted',
]);

/**
 * Слот одного конца связи во вкладке «Мысли»: ролевая сборка блока и
 * построенные узлы. Слоты сопоставляются по РОЛИ (источник/назначение), а не
 * по id мысли: самопетля `source_id === target_id` даёт два блока одной мысли.
 */
interface LinkEndpointSlot {
  /** Собрать блок конца: подпись роли + облачко мысли. */
  build: (ref: ThoughtRef) => HTMLElement;
  /** Построенный блок `.link-endpoint`; `null` — конца нет (удалён/нет в ответе). */
  block: HTMLElement | null;
  /** Облачко мысли внутри блока; `null` пока блока нет. */
  cloud: HTMLElement | null;
  /** id мысли в облачке: репойнт на другую мысль с той же подписью пересобирает облачко. */
  thoughtId: string | null;
  /** Визуальная подпись облачка — пересборка только при её смене. */
  signature: string | null;
}

/**
 * Перецеливание построенной вкладки «Мысли» редактора связи на новые концы
 * (ошибка 2ad817d8): редактор зовёт его из хука `registerTabRetarget('links')`
 * при `link.updated` с `source_id`/`target_id` и при смене открытой связи.
 * Ключ — корень `.link-thoughts-tab`: состояние слотов и подписки живёт в
 * замыкании сборки вкладки.
 */
const linkThoughtsRetargets = new WeakMap<HTMLElement, (nextLink: Link) => void>();

/**
 * Realtime-свежесть вкладки «Упоминания» (ошибки 91b8afbb и b351a692;
 * 08-ui-spec.md §6.7, ревизия 2026-11-11). Механизм — как у вкладки
 * «Свойства» (прецедент cb875d0c/343448b6): подписка `onQueryInvalidated` на
 * слой данных и коалесирование волны тем же окном реестра запросов.
 *
 * **Адресация.** `comment.*` — глобальный сигнал {@link queryKeys.mentionsAll}:
 * строку «Ссылок на мысль» порождает постоянный комментарий ЛЮБОГО владельца
 * (явная ID-ссылка `[[#<id>]]` в `body_md`), а «Упоминаний в текстах» —
 * упоминание в теле или привязка дневниковой записи. Одной мыслью такую строку
 * не адресовать, поэтому перечитываются только ПОСТРОЕННЫЕ (развёрнутые)
 * группы: свёрнутая ленивая группа прочитает свежее при раскрытии. `link.*` —
 * концы ребра: роутер гасит `focus:@<end>`, вкладка реагирует только если конец
 * — показанная мысль (чужая окрестность — не её дело, урок cb875d0c).
 * Окрестность фокуса на `comment.*` не гасится сознательно (ошибка 206e33a1).
 * «Публикации» слушают инвалидацию `pub-assembly` (все и `pub-assembly:@id`):
 * её гасят события публикаций (`publication.updated|order.reordered|
 * exclusions.changed|rebuilt|trashed|restored|purged`) и всё, что меняет
 * состав/роли мысли в публикациях (свойства-значения, мысли, рёбра,
 * комментарии, определения типов/свойств). Классы не смешиваются: волна
 * `thought.updated`/`property-value.*` перечитывает только «Публикации», а не
 * списки упоминаний.
 *
 * **Поведение.** Повторы событий волны схлопываются окном
 * {@link REALTIME_REFETCH_WINDOW_MS} с жёстким сроком
 * {@link REALTIME_REFETCH_MAX_WAIT_MS} от первого события (как у «Свойств»,
 * ошибка da7bbb53): одна волна — один проход по затронутым развёрнутым
 * группам. Скрытая вкладка не читает: копит «грязные» слоты и перечитывает их
 * на `lifecycle.onShow` — та же граница чтения, что у вкладки «Свойства».
 */
function createMentionsRefresher(
  root: HTMLElement,
  ownerId: string,
  slots: readonly MentionsSlot[],
  lifecycle: TabPaneLifecycle,
): void {
  let windowTimer: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Set<MentionsSlot>();

  const clearTimers = (): void => {
    if (windowTimer !== null) {
      clearTimeout(windowTimer);
      windowTimer = null;
    }
    if (maxWaitTimer !== null) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
  };

  /** Закрытие окна: перечитываем ровно построенные тела показанной вкладки. */
  const flush = (): void => {
    clearTimers();
    const targets = new Set<MentionsSlot>(pending);
    pending.clear();
    for (const slot of slots) if (slot.dirty) targets.add(slot);
    for (const slot of targets) {
      if (slot.reload === null) {
        slot.dirty = false;
        continue;
      }
      if (!root.isConnected) {
        slot.dirty = true;
        continue;
      }
      slot.dirty = false;
      slot.reload();
    }
  };

  /** Завести/продлить окно волны для слотов указанного класса. */
  const request = (kind: MentionsSlot['kind']): void => {
    const targets = slots.filter((slot) => slot.kind === kind && slot.reload !== null);
    if (targets.length === 0) return;
    // Скрытая вкладка не читает: помечаем построенные тела и выходим — их
    // перечитает `onShow` (иначе фоновая вкладка грузила бы сервер зря).
    if (!root.isConnected) {
      for (const slot of targets) slot.dirty = true;
      return;
    }
    for (const slot of targets) pending.add(slot);
    if (windowTimer !== null) clearTimeout(windowTimer);
    windowTimer = setTimeout(flush, REALTIME_REFETCH_WINDOW_MS);
    if (maxWaitTimer === null) maxWaitTimer = setTimeout(flush, REALTIME_REFETCH_MAX_WAIT_MS);
  };

  const unsubscribe = onQueryInvalidated((prefix, _keys, cause) => {
    const evt = asRealtimeCause(cause);
    if (evt === null) return;
    if (MENTIONS_COMMENT_EVENT_TYPES.has(evt.type) && prefix === queryKeys.mentionsAll()) {
      // Сигнал один: на прочие префиксы события (`structures-page`,
      // `chronicle-feed`, …) вкладка не реагирует и не плодит перечитываний;
      // `pub-assembly` того же события проверяется ниже.
      request('mentions');
      return;
    }
    if (MENTIONS_LINK_EVENT_TYPES.has(evt.type) && prefix === queryKeys.focus(ownerId)) {
      request('mentions');
      return;
    }
    if (matchesKeyPrefix(prefix, queryKeys.publicationAssemblyAll())) request('publications');
  });

  lifecycle.onShow(() => {
    if (pending.size > 0 || slots.some((slot) => slot.dirty)) flush();
  });
  lifecycle.onDispose(() => {
    clearTimers();
    pending.clear();
    unsubscribe();
    for (const slot of slots) dropMentionsSlot(slot);
  });
}

/** Registers the «Упоминания» tab content (thoughts and links). */
export function registerLinksTab(): void {
  registerTabContent('links', buildLinksTab);
  // Хук общий для владельцев мысли и связи (id вкладки — `links`): связь
  // перецеливает концы «Мыслей» на месте (ошибка 2ad817d8), владелец-мысль
  // возвращает `false` — редактор сохраняет для «Упоминаний» прежний путь
  // пересборки/отложенной сборки скрытой вкладки.
  registerTabRetarget('links', retargetLinksTab);
}

/**
 * Хук `registerTabRetarget('links')`. Для открытой связи перецеливает
 * построенную вкладку «Мысли» на концы нового `ctx.link` (корень и блоки
 * концов сохраняют узлы, облачка пересобираются внутри блоков; скрытая
 * вкладка копит dirty и читает на показе). Для владельца-мысли возвращает
 * `false`: «Упоминания» хук не меняет.
 */
function retargetLinksTab(pane: HTMLElement, ctx: EditorContext): boolean {
  if (ctx.ownerType !== 'link' || ctx.link === null) return false;
  const root = pane.querySelector<HTMLElement>('.link-thoughts-tab');
  if (root === null) return false;
  const retarget = linkThoughtsRetargets.get(root);
  if (retarget === undefined) return false;
  retarget(ctx.link);
  return true;
}

/**
 * Builds the whole tab pane content for the entity. Публичный вход — монтаж
 * панели вне каркаса редактора (тесты): каркас регистрирует тот же построитель
 * через {@link registerLinksTab}.
 */
export function buildLinksTab(ctx: EditorContext, lifecycle: TabPaneLifecycle): HTMLElement {
  if (ctx.ownerType === 'link' && ctx.link !== null) {
    return buildLinkThoughtsTab(ctx, lifecycle);
  }

  const root = div('links-tab');

  // Все три группы получают слот realtime-перечитывания: строки «Ссылок на
  // мысль» и «Упоминаний в текстах» порождают комментарии и рёбра (ошибка
  // 91b8afbb), «Публикаций» — события публикаций и изменения состава/ролей
  // мысли в них (ошибка b351a692); раскрытие и потолок строк обязаны пережить
  // волну.
  const backlinksSlot: MentionsSlot = { reload: null, dirty: false, kind: 'mentions' };
  const textMentionsSlot: MentionsSlot = { reload: null, dirty: false, kind: 'mentions' };
  const publicationsSlot: MentionsSlot = { reload: null, dirty: false, kind: 'publications' };

  // Три плоские группы на верхнем уровне вкладки — больше нет родительской
  // группы-обёртки и нет отдельной группы «Локальный граф» (мини-граф
  // переехал на собственную вкладку «Граф»).
  const backlinks = groupSection({
    id: 'links.backlinks',
    title: t('linksTab.title.linkRefThought'),
    lazyCount: true,
    defaultCollapsed: true,
    // Тело снято (свёрнуто) — перечитывать нечего; при раскрытии оно прочитает
    // свежие данные само.
    onBeforeHide: () => dropMentionsSlot(backlinksSlot),
    buildBody: () => buildBacklinksBody(ctx, lifecycle, backlinksSlot),
  });
  const textMentions = groupSection({
    id: 'links.text-mentions',
    title: t('linksTab.title.mentionsTekstah'),
    lazyCount: true,
    defaultCollapsed: true,
    onBeforeHide: () => dropMentionsSlot(textMentionsSlot),
    buildBody: () => buildMentionsBody(ctx, lifecycle, textMentionsSlot),
  });
  // Группа «Публикации» (0.11.1, задача 3275fd8d, элемент интерфейса 928fb3fc):
  // ленивая загрузка с прелоадером, роли с хлебными крошками разделов.
  const publications = groupSection({
    id: 'links.publications',
    title: t('publications.mentions.title'),
    lazyCount: true,
    defaultCollapsed: true,
    onBeforeHide: () => dropMentionsSlot(publicationsSlot),
    buildBody: () => buildPublicationsBody(ctx, lifecycle, publicationsSlot),
  });
  // Раскладка групп (ревизия 0.17.3, ошибка e47ed4f3): три группы делят
  // высоту вкладки пропорционально весам; полоса есть только между двумя
  // соседними развёрнутыми группами, иначе скрыта и бездействует. Веса
  // хранятся под ключами групп; прежний ключ links.mentions не читается.
  const groups = [backlinks, textMentions, publications];
  const groupKeys = ['links.backlinks', 'links.text-mentions', 'links.publications'];
  const bodyOf = (group: HTMLElement): HTMLElement | null =>
    group.querySelector(':scope > .group-body') as HTMLElement | null;
  const headerOf = (group: HTMLElement): HTMLElement | null =>
    group.querySelector(':scope > .group-header') as HTMLElement | null;
  const storedWeight = (key: string): number | null => {
    const value = getListClamp(key);
    return value !== null && Number.isFinite(value) && value > 0 ? value : null;
  };
  let weights: GroupWeightMap = {
    [groupKeys[0]!]: storedWeight(groupKeys[0]!),
    [groupKeys[1]!]: storedWeight(groupKeys[1]!),
    [groupKeys[2]!]: storedWeight(groupKeys[2]!),
  };

  function pxOf(value: string): number {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /** Высота заголовка и вертикальных рамок группы — всё, что не тело. */
  function overheadOf(group: HTMLElement): number {
    const header = headerOf(group);
    const headerPx = header !== null ? header.getBoundingClientRect().height : 0;
    let borderPx = 0;
    try {
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(group) : null;
      borderPx = pxOf(style?.borderTopWidth ?? '') + pxOf(style?.borderBottomWidth ?? '');
    } catch {
      borderPx = 0;
    }
    return headerPx + borderPx;
  }

  function snapshotOf(): WeightedGroupSnapshot[] {
    return groups.map((group, index) => {
      const key = groupKeys[index]!;
      const body = bodyOf(group);
      return {
        key,
        expanded: body !== null,
        body,
        weight: weights[key] ?? null,
      };
    });
  }

  function splitterPxOf(): number {
    for (const splitter of splitters) {
      const height = splitter.getBoundingClientRect().height;
      if (height > 0) return height;
    }
    return SPLITTER_FALLBACK_PX;
  }

  function relayout(): void {
    const snapshot = snapshotOf();
    splitters.forEach((splitter, index) => {
      const visible = snapshot[index]?.expanded === true && snapshot[index + 1]?.expanded === true;
      splitter.hidden = !visible;
    });
    const containerPx = root.getBoundingClientRect().height;
    if (!(containerPx > 0)) return;
    const result = distributeGroupHeights({
      containerPx,
      groups: snapshot.map((entry, index) => ({
        id: entry.key,
        expanded: entry.expanded,
        weight: entry.weight,
        overheadPx: overheadOf(groups[index]!),
      })),
      splitterPx: splitterPxOf(),
      minBodyPx: LINKS_MIN_BODY_PX,
    });
    groups.forEach((group, index) => {
      group.style.flexGrow = '0';
      group.style.flexShrink = '0';
      group.style.flexBasis = 'auto';
      const body = bodyOf(group);
      if (body === null) return;
      const height = result.bodies[index];
      if (height === null || height === undefined) return;
      body.style.height = `${height}px`;
      body.style.flexGrow = '0';
      body.style.flexShrink = '0';
      body.style.flexBasis = 'auto';
      body.style.maxHeight = 'none';
    });
  }

  function applyWeights(next: GroupWeightMap): void {
    weights = { ...next };
    relayout();
  }

  function commitWeights(next: GroupWeightMap, moved: boolean): void {
    if (!moved) return;
    weights = { ...next };
    const numeric: Record<string, number> = {};
    for (const key of groupKeys) {
      const value = weights[key];
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        numeric[key] = value;
      }
    }
    saveGroupWeights(numeric);
  }

  const splitters = [
    groupWeightSplitter({
      pair: [0, 1],
      groups: snapshotOf,
      apply: applyWeights,
      commit: commitWeights,
    }),
    groupWeightSplitter({
      pair: [1, 2],
      groups: snapshotOf,
      apply: applyWeights,
      commit: commitWeights,
    }),
  ];
  for (const group of groups) group.addEventListener('etn:toggled', () => relayout());
  relayout();
  // Смена размера окна пересчитывает высоты по тем же весам (не пикселям).
  const resizeObserver =
    typeof ResizeObserver === 'function' ? new ResizeObserver(() => relayout()) : null;
  resizeObserver?.observe(root);
  lifecycle.onDispose(() => {
    resizeObserver?.disconnect();
  });
  root.append(backlinks, splitters[0]!, textMentions, splitters[1]!, publications);
  // Подписка живёт ровно с панелью: снимается на `lifecycle.onDispose` вместе
  // с таймерами волны, а слоты групп очищаются при сворачивании.
  createMentionsRefresher(
    root,
    ctx.ownerId,
    [backlinksSlot, textMentionsSlot, publicationsSlot],
    lifecycle,
  );
  return root;
}

/**
 * Builds the «Мысли» tab of a link (задача 95775cfd): the two thoughts the
 * edited link connects, as full thought clouds — «Источник» (`source_id`) and
 * «Назначение» (`target_id`). Both cards come from one `thoughts.resolve`
 * batch; an endpoint that fails to resolve gets no block at all.
 *
 * Realtime-свежесть (ошибка e77a8aae; 08-ui-spec.md §6.3, элемент 0115096c,
 * решения предполёта 688130a6): подписка `onQueryInvalidated` на слой данных
 * (как у «Упоминаний», прецедент 91b8afbb) слушает волну `thought.updated` /
 * `thought.deleted` по `queryKeys.focus` своих концов в своей сети. Волна
 * схлопывается окном {@link REALTIME_REFETCH_WINDOW_MS} с жёстким сроком
 * {@link REALTIME_REFETCH_MAX_WAIT_MS} в одно перечитывание; скрытая вкладка
 * копит dirty и читает на `lifecycle.onShow`; `lifecycle.onDispose` снимает
 * подписку и таймеры; поколение `reloadSeq` отбрасывает поздний ответ.
 *
 * **На месте.** Корень `.link-thoughts-tab` и неизменённый блок конца
 * сохраняют узлы; облачко пересобирается ВНУТРИ своего `.link-endpoint` только
 * при смене визуальной подписи ({@link thoughtVisualSignature}); заглушка
 * загрузки/ошибки — отдельный узел-плейсхолдер, снимаемый при показе
 * содержимого (не `root.replaceChildren()`). Ошибка фонового перечитывания
 * оставляет прежнее содержимое и повторяет попытку через `onReconnected`/dirty;
 * текст ошибки — только пока содержимого ещё нет. Пометка корзины остаётся на
 * месте (бледность + бейдж, `show_trash` не применяется), удалённый конец
 * убирает свой блок; оба удалены — сообщение о ненайденных концах, редактор
 * связи не закрывается.
 */
function buildLinkThoughtsTab(ctx: EditorContext, lifecycle: TabPaneLifecycle): HTMLElement {
  const networkId = requireNetworkId();
  const root = div('link-thoughts-tab');
  if (ctx.link === null) return root;
  let link = ctx.link;
  /** Retry watch armed while a connection-lost error is on screen (de34b35b). */
  let retryStop: (() => void) | null = null;
  let disposed = false;
  /** Поколение чтения: поздний ответ старого поколения DOM не трогает. */
  let reloadSeq = 0;
  /** Слоты концов по ролям: самопетля даёт два блока одной и той же мысли. */
  const sourceSlot: LinkEndpointSlot = {
    build: (ref) => endpointBlock(t('linksTab.istochnik'), ref),
    block: null,
    cloud: null,
    thoughtId: null,
    signature: null,
  };
  const targetSlot: LinkEndpointSlot = {
    build: (ref) => endpointBlock(t('linksTab.naznachenie'), ref),
    block: null,
    cloud: null,
    thoughtId: null,
    signature: null,
  };
  const slots: readonly LinkEndpointSlot[] = [sourceSlot, targetSlot];
  /** Узел-заглушка вместо блоков: загрузка, ошибка, «концы не найдены». */
  let placeholder: HTMLElement | null = null;
  /** На экране уже есть итог чтения (блоки или «концы не найдены»). */
  let hasContent = false;
  let windowTimer: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;
  let dirty = false;

  const clearTimers = (): void => {
    if (windowTimer !== null) {
      clearTimeout(windowTimer);
      windowTimer = null;
    }
    if (maxWaitTimer !== null) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
  };

  /** Закрытие окна волны: одно перечитывание, если вкладка показана. */
  const flush = (): void => {
    clearTimers();
    pending = false;
    if (!root.isConnected) {
      dirty = true;
      return;
    }
    dirty = false;
    void reload();
  };

  /** Завести/продлить окно волны (жёсткий срок — от первого события). */
  const request = (): void => {
    if (disposed) return;
    if (!root.isConnected) {
      dirty = true;
      return;
    }
    pending = true;
    if (windowTimer !== null) clearTimeout(windowTimer);
    windowTimer = setTimeout(flush, REALTIME_REFETCH_WINDOW_MS);
    if (maxWaitTimer === null) maxWaitTimer = setTimeout(flush, REALTIME_REFETCH_MAX_WAIT_MS);
  };

  const unsubscribe = onQueryInvalidated((prefix, _keys, cause) => {
    const evt = asRealtimeCause(cause);
    if (evt === null) return;
    if (!LINK_THOUGHTS_EVENT_TYPES.has(evt.type)) return;
    if (evt.network_id !== networkId) return;
    if (prefix === queryKeys.focus(link.source_id) || prefix === queryKeys.focus(link.target_id)) {
      request();
    }
  });

  lifecycle.onShow(() => {
    if (pending || dirty) flush();
  });
  lifecycle.onDispose(() => {
    disposed = true;
    clearTimers();
    pending = false;
    dirty = false;
    unsubscribe();
    retryStop?.();
    retryStop = null;
    linkThoughtsRetargets.delete(root);
  });

  /**
   * Перецелить вкладку на новые концы связи (внешний `link.updated` с
   * `source_id`/`target_id` — ошибка 2ad817d8): подписка и чтение начинают
   * смотреть на `link` замыкания, поэтому меняем его и перечитываем концы
   * через `flush` — скрытая вкладка копит dirty (`isConnected` проверит сам
   * `flush`), показанная читает сразу, блоки обновляются на месте.
   */
  function retarget(nextLink: Link): void {
    if (disposed) return;
    const endsChanged =
      nextLink.source_id !== link.source_id || nextLink.target_id !== link.target_id;
    link = nextLink;
    if (!endsChanged) return;
    flush();
  }
  linkThoughtsRetargets.set(root, retarget);
  void reload(true);

  function setPlaceholder(node: HTMLElement): void {
    placeholder?.remove();
    placeholder = node;
    root.append(node);
  }

  function clearPlaceholder(): void {
    placeholder?.remove();
    placeholder = null;
  }

  function dropEndpointSlot(slot: LinkEndpointSlot): void {
    slot.block?.remove();
    slot.block = null;
    slot.cloud = null;
    slot.thoughtId = null;
    slot.signature = null;
  }

  /** Обновить блок конца на месте: без смены мысли/подписи узел облачка не трогаем. */
  function updateSlot(slot: LinkEndpointSlot, ref: ThoughtRef | undefined): void {
    if (ref === undefined) {
      dropEndpointSlot(slot);
      return;
    }
    const signature = thoughtVisualSignature(ref);
    if (slot.block === null) {
      const block = slot.build(ref);
      slot.block = block;
      slot.cloud = block.querySelector<HTMLElement>('.cloud');
      slot.thoughtId = ref.id;
      slot.signature = signature;
      root.append(block);
      return;
    }
    if (slot.cloud !== null && slot.thoughtId === ref.id && slot.signature === signature) return;
    const next = buildThoughtCloud(ref);
    // Фокус внутри пересобираемого облачка (решение предполёта 688130a6:
    // фокус сохраняется; ошибка 907a2150): замена узла уводит фокус в BODY —
    // запоминаем до `replaceChild` и возвращаем на новое облачко.
    const hadFocus =
      slot.cloud !== null &&
      typeof document !== 'undefined' &&
      slot.cloud.contains(document.activeElement);
    if (slot.cloud !== null && slot.cloud.parentNode === slot.block) {
      slot.block.replaceChild(next, slot.cloud);
    } else {
      slot.block.querySelector('.cloud')?.remove();
      slot.block.append(next);
    }
    if (hadFocus) next.focus();
    slot.cloud = next;
    slot.thoughtId = ref.id;
    slot.signature = signature;
  }

  /** Держать порядок блоков «Источник» → «Назначение» (append переносит узел). */
  function orderBlocks(): void {
    const desired = slots
      .map((slot) => slot.block)
      .filter((block): block is HTMLElement => block !== null);
    const current = [...root.children];
    if (current.length === desired.length && desired.every((block, i) => current[i] === block)) {
      return;
    }
    for (const block of desired) root.append(block);
  }

  async function reload(initial = false): Promise<void> {
    const seq = ++reloadSeq;
    if (initial) setPlaceholder(el('span', 'muted', t('common.loading')));
    let refs: ThoughtRef[];
    try {
      refs = await etn.thoughts.resolve(networkId, [link.source_id, link.target_id]);
    } catch (err) {
      if (disposed || seq !== reloadSeq) return;
      if (hasContent) {
        // Фоновое перечитывание сорвалось — на экране остаётся прежнее
        // содержимое; повтор — по возврату связи или следующему сигналу.
        if (isConnectionLostError(err)) {
          retryStop?.();
          retryStop = onReconnected(networkId, () => void reload());
        } else {
          dirty = true;
        }
        return;
      }
      setPlaceholder(operationError(err));
      if (isConnectionLostError(err)) {
        retryStop?.();
        retryStop = onReconnected(networkId, () => void reload());
      }
      return;
    }
    if (disposed || seq !== reloadSeq) return;
    retryStop?.();
    retryStop = null;
    const byId = new Map(refs.map((r) => [r.id, r]));
    const source = byId.get(link.source_id);
    const target = byId.get(link.target_id);
    if (source === undefined && target === undefined) {
      for (const slot of slots) dropEndpointSlot(slot);
      hasContent = true;
      setPlaceholder(el('p', 'muted', t('linksTab.koncyLinkNotFoundPossibleThought')));
      return;
    }
    hasContent = true;
    clearPlaceholder();
    updateSlot(sourceSlot, source);
    updateSlot(targetSlot, target);
    orderBlocks();
  }

  return root;
}

/** One endpoint block of the link «Мысли» tab: role caption + thought cloud. */
function endpointBlock(label: string, ref: ThoughtRef): HTMLElement {
  const block = div('link-endpoint');
  block.append(el('div', 'link-endpoint-label', label), buildThoughtCloud(ref));
  return block;
}

/**
 * A thought cloud in the link «Мысли» tab — the same representation and
 * behaviour as a thought cloud anywhere else in the client (canvas,
 * structures): single click opens the thought in the editor without moving
 * the canvas focus (deferred so a double click cancels it), double click
 * opens it again, puts it in focus and activates the thought map (the factory
 * default for profiles outside the map — элемент 1bd47ca3 v3, задача
 * ef085714), Ctrl/Cmd+click toggles the shared selection, Ctrl+hover previews
 * the permanent comment, right-click opens the thought context menu, Enter
 * acts as a click. No indicator icons (📝/📅/📎) — the comment opens with
 * Ctrl+hover, like a pinned-thought chip.
 */
function buildThoughtCloud(ref: ThoughtRef): HTMLElement {
  const cloud = createThoughtCloud(ref, {
    profile: 'tree',
    // Ширина — по колонке вкладки: имя обрезается многоточием по ней, а не
    // по холстовым 200px (`--cloud-width`); ширину объявляет вызов фабрики,
    // а не контекстный селектор в стилях.
    width: 'container',
    actions: {
      onClick: (id) => openThoughtInEditor(id),
      onCtrlClick: (id) => toggleSelection([id]),
      onContextMenu: (event, id) => {
        event.stopPropagation();
        void showOutOfCanvasThoughtMenu({ event }, { id, title: ref.title, dir: 'siblings' });
      },
    },
  });
  markThoughtCommentPreview(cloud, ref.id, ref.title);
  cloud.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') openThoughtInEditor(ref.id);
  });
  return cloud;
}

/**
 * Действия чипа-мысли в списках упоминаний: клик — открыть упоминающую мысль,
 * правый клик — ОБЩЕЕ меню мысли (тот же фасад, что у эндпоинтов вкладки и
 * холста). Своего списка команд нет — правило «меню одинаково везде»
 * (ошибка f072db61); без обработчика фабрика оставляла ПКМ мёртвым
 * (ошибка ffc173c9).
 */
function mentionCloudActions(open: () => void, title: string): ThoughtCloudActions {
  return {
    onClick: open,
    onContextMenu: (event, id) => {
      event.stopPropagation();
      void showOutOfCanvasThoughtMenu({ event }, { id, title, dir: 'siblings' });
    },
  };
}

/** Запрос группы списка «Упоминаний»: union владельческих строк и строк-записей. */
type HitListLoader = (networkId: string) => Promise<BacklinkHit[]>;

/** Параметры тела группы-списка «Упоминаний». */
interface HitListBodyOptions {
  /** Запрос группы: backlinks либо text-mentions. */
  load: HitListLoader;
  /** Подпись «идёт запрос». */
  loading: string;
  /** Подпись пустой группы. */
  empty: string;
  /** Слот realtime-перечитывания этой группы (ошибка 91b8afbb). */
  slot: MentionsSlot;
}

/**
 * Тело группы списка «Упоминаний» — ОДНА сборка для «Ссылок на мысль» и
 * «Упоминаний в текстах» (0.15.4, задача ae72e47e, требования 012b2dc6 и
 * ce121e09). Группу различает только запрос и подписи, поэтому правила вкладки
 * («что видно», счётчик, подблок записей, клик) не разъезжаются между копиями.
 *
 * Состав тела: владельческие строки постоянных комментариев (прежнее поведение)
 * и ПОДБЛОКОМ после них — строки-записи дневниковых (общая компонента
 * `lib/record-rows-block.ts` над `lib/record-row.ts`, элемент 554e3129).
 * Порядок строк-записей — серверный (`valid_from` по убыванию), без
 * пересортировки; владельческая строка порождается только постоянным
 * комментарием, дублирования владельца нет.
 *
 * Счётчик группы (`etn:set-count`) публикует ОБЕ группы: все найденные строки
 * обоих видов с учётом `show_inactive` — прежний дефект «у «Ссылок на мысль»
 * счётчика нет» (уточнение N8) закрыт здесь же.
 */
function buildHitListBody(
  ctx: EditorContext,
  lifecycle: TabPaneLifecycle,
  options: HitListBodyOptions,
): HTMLElement {
  const networkId = requireNetworkId();
  const box = div('mentions-body');
  // Список — одна остановка Tab (стандарт 6136196f, задача 9ccc567b): roving
  // по строкам-упоминаниям, DOM-фокус следует за кареткой, фокусируемые узлы
  // строки (облачко, действия) выводит из Tab-обхода фасад списка.
  /** Видимые строки-упоминания и их узлы — для общего ядра навигации. */
  let visibleHits: MentionHit[] = [];
  const mentionRowByKey = new Map<string, HTMLElement>();
  const mentionKeyOf = (hit: MentionHit): string => `${hit.owner_type}\u0000${hit.owner_id}`;
  const boxNav = createListNav<MentionHit>(box, {
    entries: () => visibleHits,
    tokenOf: mentionKeyOf,
    elementOf: (hit) => mentionRowByKey.get(mentionKeyOf(hit)) ?? null,
    targetOf: (hit) => mentionRowByKey.get(mentionKeyOf(hit)) ?? null,
    applyHighlight: (hit) => {
      const active =
        hit === null
          ? (visibleHits[0] === undefined ? null : mentionKeyOf(visibleHits[0]))
          : mentionKeyOf(hit);
      for (const [key, row] of mentionRowByKey) row.classList.toggle('is-current', key === active);
    },
    onActivate: (hit) => void open(hit),
    onClick: (target) => {
      const row = target.closest?.('.mention-item') as HTMLElement | null;
      const key = row?.dataset['mentionKey'] ?? '';
      const hit = visibleHits.find((candidate) => mentionKeyOf(candidate) === key);
      if (hit !== undefined) boxNav.setCurrent(hit);
    },
  });
  let retryStop: (() => void) | null = null;
  let disposed = false;
  /**
   * Поколение чтения: ответ, начатый до перечитывания волны, не перерисовывает
   * тело — иначе гонка «медленный первый GET ↔ быстрый второй» вернула бы
   * прежний список (та же граница, что у вкладки «Свойства»).
   */
  let loadSeq = 0;
  /** Смонтированный подблок строк-записей: его обвязка живёт ровно с ним. */
  let recordRows: RecordRowsBlock | null = null;

  /** Снять подблок: перерисовка группы не оставляет наблюдателей на строках. */
  function dropRecordRows(): void {
    recordRows?.destroy();
    recordRows = null;
  }

  lifecycle.onDispose(() => {
    disposed = true;
    retryStop?.();
    retryStop = null;
    dropRecordRows();
    boxNav.destroy();
  });
  // Слот волны: построенное тело перечитывается на месте, свёрнутое (или
  // пересобранное) — очищает слот через `onBeforeHide` группы.
  options.slot.reload = () => void reload();
  void reload();

  async function reload(): Promise<void> {
    const seq = (loadSeq += 1);
    const stale = (): boolean => disposed || seq !== loadSeq;
    dropRecordRows();
    box.replaceChildren(el('span', 'muted', options.loading));
    let hits: BacklinkHit[];
    try {
      hits = await options.load(networkId);
    } catch (err) {
      if (stale()) return;
      box.replaceChildren(operationError(err));
      if (isConnectionLostError(err)) {
        retryStop?.();
        retryStop = onReconnected(networkId, () => void reload());
      }
      return;
    }
    retryStop?.();
    retryStop = null;
    if (stale()) return;
    // Union ответа (ADR db88d819): владельческие строки постоянных комментариев
    // и строки-записи дневниковых. Записи упорядочил сервер.
    const mentions = hits.filter((hit): hit is MentionHit => hit.kind !== 'record');
    const recordHits = hits.filter((hit): hit is RecordHit => hit.kind === 'record');
    // Inactive mentioning thoughts/links follow the `show_inactive` setting;
    // строки-записи — по актуальности ПЕРВИЧНОЙ привязки из `targets`
    // (fallback «привязка не найдена → строка видна», уточнение итерации 8).
    const visible = mentions.filter((hit) => hit.active || store.state.showInactive);
    const mounted =
      recordHits.length > 0
        ? mountRecordRowsBlock({
            networkId,
            hits: recordHits,
            homeId: await homeIdForRows(networkId),
            showInactive: store.state.showInactive,
            showTrash: store.state.showTrash,
            onOpen: (target, model) => {
              void openRecordTarget(target, model.commentId, recordOpenActions(networkId));
            },
          })
        : null;
    if (stale()) {
      mounted?.destroy();
      return;
    }
    recordRows = mounted;
    // `…` → the resolved count in the group header (08-ui-spec.md §6.7): all
    // found rows of BOTH kinds under `show_inactive` (DoD задачи ae72e47e).
    const found = visible.length + (mounted?.visibleCount ?? 0);
    box
      .closest('.group')
      ?.dispatchEvent(new CustomEvent('etn:set-count', { detail: `(${found})` }));
    visibleHits = visible;
    mentionRowByKey.clear();
    box.replaceChildren();
    if (found === 0) {
      box.append(el('p', 'muted', options.empty));
      boxNav.refresh();
      return;
    }
    // The mentions DTO (§13) carries only the owner/title/snippet/active; the
    // thought's icon and visual style (fg/bg/font_* + icon) come from a batched
    // `thoughts.resolve` so the row matches what the user sees elsewhere
    // (history-bar.ts / chronicle.ts «thoughtChip» — the canonical pattern).
    // Links have no per-link visual, so they fall back to the «🔗» glyph.
    const thoughtIds = visible
      .filter((hit) => hit.owner_type === 'thought')
      .map((hit) => hit.owner_id);
    let refs: ThoughtRef[] = [];
    if (thoughtIds.length > 0) {
      try {
        refs = await etn.thoughts.resolve(networkId, thoughtIds.slice(0, RESOLVE_BATCH));
      } catch {
        // Stale rows in the search index — fall back to the default icon.
        refs = [];
      }
    }
    // Пока шёл батч-резолв, тело могло уйти на перечитывание волны: строки
    // устаревшего ответа не должны лечь поверх нового тела.
    if (stale()) return;
    const refById = new Map(refs.map((r) => [r.id, r]));
    // The group body (this box) is the scroll area — items flow directly.
    for (const hit of visible) {
      const item = div('mention-item');
      if (!hit.active) item.classList.add('dim');
      const ref = hit.owner_type === 'thought' ? refById.get(hit.owner_id) : undefined;
      // Same chip pattern as `chronicle.ts`/`history-bar.ts`: the thought's
      // icon, colours and font come from the shared cloud factory. For a
      // deleted thought (ref missing) we still show the hit's title with the
      // default icon, so the row is never blank. Links have no per-link
      // visual — the «🔗» glyph.
      const lead =
        hit.owner_type === 'thought'
          ? createThoughtCloud(
              ref !== undefined
                ? { ...ref, id: hit.owner_id, title: hit.title }
                : { id: hit.owner_id, title: hit.title },
              {
                profile: 'chip',
                // Ширина — по строке списка упоминаний.
                width: 'container',
                actions: mentionCloudActions(() => void open(hit), hit.title),
              },
            )
          : span('🔗');
      const snippet = el('div', 'muted mention-snippet');
      // Сниппет несёт сырой `[[#<id>]]` — подставляем имена мыслей: синхронно
      // из кеша (id не мелькает на экране), затем дорезолвиваем батчем — тем
      // же конвейером, что у прочих строк результатов (ошибка 2a8181f4).
      renderHtml(snippet, paintWikiIdsInSnippet(hit.snippet, networkId));
      void resolveWikiIdsInSnippet(hit.snippet, networkId).then((resolved) => {
        if (snippet.isConnected) renderHtml(snippet, resolved);
      });
      const mentionKey = mentionKeyOf(hit);
      item.dataset['mentionKey'] = mentionKey;
      mentionRowByKey.set(mentionKey, item);
      item.append(lead, snippet);
      // Stage 3: no per-indicator icons on an endpoint row — Ctrl+hover shows
      // the owner's (thought or link) permanent comment.
      if (hit.owner_type === 'thought') markThoughtCommentPreview(item, hit.owner_id, hit.title);
      else markCommentPreview(item, 'link', hit.owner_id, hit.title);
      box.append(item);
    }
    // Строки-записи — ПОДБЛОКОМ после владельческих строк (требование 012b2dc6).
    if (mounted !== null && mounted.visibleCount > 0) box.append(mounted.el);
    boxNav.refresh();
  }

  /** Opens the mentioning entity (thought → focus, link → editor). */
  async function open(hit: MentionHit): Promise<void> {
    if (hit.owner_type === 'thought') {
      focusFromUi(hit.owner_id);
      return;
    }
    try {
      const link = await etn.links.get(networkId, hit.owner_id);
      openLinkInEditor(link);
    } catch {
      // stale link
    }
  }

  return box;
}

/**
 * Действия открытия цели строки-записи для вкладки — тот же вход редактора, что
 * у поиска (`lib/record-open.ts`, требование ce121e09): запись открывается на
 * своей привязке, владелец-связь — редактор связи без записи. Фокус холста
 * переводится только с активного вида «Карта мыслей»: со вкладки редактора клик
 * по записи его не двигает (ревизия 2026-11-11, задача 7c380088).
 * Отказ открытия связи на вкладке тихий: прежние строки вкладки тоже молчали, а
 * stale-цель — не событие (сценарий 20d5a3cf).
 */
function recordOpenActions(networkId: string): RecordOpenActions {
  return {
    networkId,
    getLink: (netId, linkId) => etn.links.get(netId, linkId),
    openLinkInEditor,
    openRecordInEditor,
    // Фокус — только с активного вида «Карта мыслей» (ревизия 2026-11-11,
    // требование ce121e09 v5): со вкладки редактора клик по записи фокус не
    // двигает.
    isMapActive: isMapViewActive,
    focusFromUi,
  };
}

/**
 * HOME сети для чипов строк-записей (требование c81964c7): служебная привязка не
 * показывается. Сбой разрешения группу не рушит — берём уже разрешённый HOME,
 * иначе фильтр HOME отключается (строки и чипы остаются видны).
 */
async function homeIdForRows(networkId: string): Promise<string | null> {
  try {
    return await getHomeId(networkId);
  } catch {
    return cachedHomeId(networkId);
  }
}

/**
 * Builds the «Ссылки на мысль» body — explicit `[[#<id>]]` references плюс
 * строки-записи дневниковых, сославшихся на мысль явной ссылкой.
 */
function buildBacklinksBody(
  ctx: EditorContext,
  lifecycle: TabPaneLifecycle,
  slot: MentionsSlot,
): HTMLElement {
  return buildHitListBody(ctx, lifecycle, {
    load: (networkId) => etn.thoughts.backlinks(networkId, ctx.ownerId),
    loading: t('linksTab.searchSsylokThought'),
    empty: t('linksTab.niktoNotSsylaetsyaEtuThoughtVia'),
    slot,
  });
}

/**
 * Builds the «Упоминания в текстах» body — поиск по имени/синонимам плюс
 * строки-записи дневниковых, упомянувших мысль в теле (счётчик — группа).
 */
function buildMentionsBody(
  ctx: EditorContext,
  lifecycle: TabPaneLifecycle,
  slot: MentionsSlot,
): HTMLElement {
  return buildHitListBody(ctx, lifecycle, {
    load: (networkId) => etn.thoughts.mentions(networkId, ctx.ownerId),
    loading: t('linksTab.searchUpominaniy'),
    empty: t('linksTab.titleNigdeNotUpominaetsya'),
    slot,
  });
}

/**
 * Подпись роли мысли в публикации (элемент интерфейса 928fb3fc): раздел —
 * хлебные крошки имён родительских разделов, текст — название своего раздела,
 * прямая ссылка — имя свойства типа «Публикация».
 */
function publicationRoleLabel(item: PublicationUsageItem): string {
  switch (item.role) {
    case 'section':
      return t('publications.mentions.roleSection', (item.breadcrumbs ?? []).join(' → '));
    case 'text':
      return item.section_title !== undefined && item.section_title !== ''
        ? t('publications.mentions.roleText', item.section_title)
        : t('publications.mentions.roleText', '—');
    case 'direct':
    default:
      return t('publications.mentions.roleDirect', item.property ?? '—');
  }
}

/**
 * Builds the «Публикации» group body (0.11.1, задача 3275fd8d): ленивая
 * загрузка `GET /thoughts/{id}/publications` — список публикаций, в которые
 * входит мысль, с ролью (раздел/текст/прямое свойство). Клик по строке
 * открывает публикацию на странице и якоре, которые посчитал сервер
 * (`usage.page`/`usage.anchor`); у прямой ссылки раздела нет — верх документа.
 *
 * Realtime-свежесть (ошибка b351a692): слот `publications` перечитывает
 * построенное тело на месте по волне `pub-assembly`; при фоновой ошибке
 * прежнее содержимое остаётся (заглушка ошибки — только пока содержимого нет),
 * повтор — по возврату связи, следующему сигналу или показу вкладки.
 */
function buildPublicationsBody(
  ctx: EditorContext,
  lifecycle: TabPaneLifecycle,
  slot: MentionsSlot,
): HTMLElement {
  const networkId = requireNetworkId();
  const box = div('mentions-body');
  // Список — одна остановка Tab (стандарт 6136196f, задача 9ccc567b): roving
  // по строкам-публикациям, DOM-фокус следует за кареткой, облачко и действия
  // строки выведены из Tab-обхода фасадом списка.
  /** Видимые строки-публикации и их узлы — для общего ядра навигации. */
  let visiblePublications: PublicationUsageItem[] = [];
  const publicationRowById = new Map<string, HTMLElement>();
  const publicationNav = createListNav<PublicationUsageItem>(box, {
    entries: () => visiblePublications,
    tokenOf: (item) => item.publication_id,
    elementOf: (item) => publicationRowById.get(item.publication_id) ?? null,
    targetOf: (item) => publicationRowById.get(item.publication_id) ?? null,
    applyHighlight: (item) => {
      const active = item?.publication_id ?? visiblePublications[0]?.publication_id ?? null;
      for (const [id, row] of publicationRowById) row.classList.toggle('is-current', id === active);
    },
    onActivate: (item) => void open(item),
    onClick: (target) => {
      const row = target.closest?.('.mention-item') as HTMLElement | null;
      const id = row?.dataset['publicationId'] ?? '';
      const item = visiblePublications.find((candidate) => candidate.publication_id === id);
      if (item !== undefined) publicationNav.setCurrent(item);
    },
  });
  let retryStop: (() => void) | null = null;
  let disposed = false;
  let loadSeq = 0;
  /** На экране уже есть итог чтения: фоновая ошибка его не заменяет. */
  let hasContent = false;
  lifecycle.onDispose(() => {
    disposed = true;
    retryStop?.();
    retryStop = null;
    publicationNav.destroy();
  });
  // Слот волны: построенное тело перечитывается на месте; свёрнутое —
  // очищает слот через `onBeforeHide` группы (раскрытие прочитает свежее).
  slot.dirty = false;
  slot.reload = () => void reload();
  void reload();

  async function reload(): Promise<void> {
    const seq = (loadSeq += 1);
    const stale = (): boolean => disposed || seq !== loadSeq;
    if (!hasContent) box.replaceChildren(el('span', 'muted', t('publications.mentions.loading')));
    let items: PublicationUsageItem[];
    let total: number;
    let hasMore: boolean;
    try {
      const result = await etn.publications.usage(networkId, ctx.ownerId);
      items = result.items;
      total = result.total;
      hasMore = result.has_more;
    } catch (err) {
      if (stale()) return;
      if (hasContent) {
        // Фоновое перечитывание сорвалось — на экране остаётся прежнее
        // содержимое; повтор — по возврату связи, следующему сигналу/показу.
        if (isConnectionLostError(err)) {
          retryStop?.();
          retryStop = onReconnected(networkId, () => void reload());
        } else {
          slot.dirty = true;
        }
        return;
      }
      box.replaceChildren(operationError(err));
      if (isConnectionLostError(err)) {
        retryStop?.();
        retryStop = onReconnected(networkId, () => void reload());
      }
      return;
    }
    if (stale()) return;
    retryStop?.();
    retryStop = null;
    hasContent = true;
    box
      .closest('.group')
      ?.dispatchEvent(new CustomEvent('etn:set-count', { detail: `(${total})` }));
    visiblePublications = items;
    publicationRowById.clear();
    box.replaceChildren();
    if (items.length === 0) {
      box.append(el('p', 'muted', t('publications.mentions.empty')));
      publicationNav.refresh();
      return;
    }
    for (const item of items) {
      const row = div('mention-item');
      // Клик обрабатывает САМА строка (не облачко): один путь открытия,
      // без повторной загрузки сборки (клик по облачку всплывает сюда же).
      const cloud = createThoughtCloud(
        { id: item.publication_id, title: item.title, icon: '📄', icon_kind: 'emoji' },
        {
          profile: 'chip',
          width: 'container',
        },
      );
      const role = el('div', 'muted mention-snippet', publicationRoleLabel(item));
      row.dataset['publicationId'] = item.publication_id;
      publicationRowById.set(item.publication_id, row);
      row.append(cloud, role);
      row.addEventListener('click', () => void open(item));
      box.append(row);
    }
    publicationNav.refresh();
    if (hasMore) {
      box.append(el('p', 'muted', t('publications.mentions.more', [items.length, total])));
    }
  }

  /** Открыть публикацию на посчитанной сервером странице и якоре вхождения. */
  async function open(item: PublicationUsageItem): Promise<void> {
    await openPublicationInWorkspace(item.publication_id, {
      ...(item.page !== undefined ? { page: item.page } : {}),
      ...(item.anchor !== undefined ? { anchor: item.anchor } : {}),
    });
  }

  return box;
}
