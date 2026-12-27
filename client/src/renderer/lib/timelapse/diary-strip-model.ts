/**
 * Чистая модель полосы дневниковых записей таймлапса (0.18.1, волна 19,
 * задача bf964f1d, требование b7227b2b «Полоса дневниковых записей
 * таймлапса»).
 *
 * Модуль без DOM и сети: из снимка истории таймлапса (`TimelapseHistory`),
 * индекса проекции (`TimelapseIndex`) и подписей записей (`TimelapseDiaryLabel`)
 * выбирает чипы полосы на выбранный период позиции. Правила (требование):
 *
 *  * запись действует в периоде по правилу подсветки `diaryActiveInPeriod`
 *    (запись-момент — в периоде своей даты; интервальная — при пересечении
 *    периода масштаба); одна запись — один чип (несколько строк-целей одной
 *    записи схлопываются);
 *  * цель-мысль участвует, если проходит отбор таймлапса (история уже
 *    пересечена `filterTimelapseHistory`: HOME — всегда проходящая, его
 *    дневниковые строки сохраняются при активном отборе) и видима на схеме на
 *    текущий момент: не в корзине на этот момент; при «Скрывать неактуальные
 *    мысли» — не неактуальная; блёклая при выключенной опции участвует
 *    (`thoughtRowVisibleAt` — то же правило, что у облачков);
 *  * цели-связи (legacy) в показе, меню и переходе не участвуют: строки, чей
 *    owner не мысль индекса, отбрасываются; если у записи не остаётся ни одной
 *    участвующей цели-мысли — запись не показывается;
 *  * порядок чипов — по `valid_from` по возрастанию (старые слева, в такт оси),
 *    при равенстве — по `valid_to`, затем по id;
 *  * имя — `displayTitle` подписи ('' — UI подставит `diary.emptyTitle`),
 *    период — `formatRecordPeriod` (как в ленте «Дневника»).
 *
 * Клик по чипу: после исключения HOME одна цель (включая единственную HOME) —
 * переход сразу; две и более — меню из участвующих целей без HOME
 * (`diaryStripClickPlan`; HOME из меню исключает общий предикат
 * `menuRecordTargets` модуля `lib/record-targets.ts`).
 *
 * Модуль проверяется юнит-таблицей `tests/lib-timelapse-diary-strip-model.test.ts`.
 */

import type { TimelapseDiaryLabel, TimelapseHistory } from '@etn/shared';

import { formatRecordPeriodMs } from '../date-period-dialog.js';
import { menuRecordTargets } from '../record-targets.js';
import {
  diaryActiveInPeriodRange,
  visibleThoughtIdsAt,
  type TimelapseIndex,
} from './projection.js';
import { nextPeriodStart } from './time-strip.js';

/** Участвующая цель-мысль чипа полосы дневниковых записей. */
export interface DiaryStripThoughtTarget {
  /** Идентификатор мысли-цели. */
  id: string;
  /** Цель — HOME сети: в меню не показывается, но в переходе участвует. */
  isHome: boolean;
}

/** Чип полосы дневниковых записей (одна запись — один чип). */
export interface DiaryStripItem {
  /** Идентификатор хронологической записи (`comment_id`). */
  id: string;
  /** Имя записи из подписи ('' — подставить `diary.emptyTitle`). */
  displayTitle: string;
  /**
   * Полное имя для всплывашки и Ctrl-предпросмотра (волна 21): `title`
   * серверной подписи целиком, а если его нет — `displayTitle` (имя из тела,
   * усечённое сервером до 100 символов с «…»); '' — подставить
   * `diary.emptyTitle`.
   */
  fullTitle: string;
  /** Период записи строкой ленты «Дневника» (`formatRecordPeriod`). */
  periodText: string;
  /** Начало периода записи (UTC, мс). */
  validFromMs: number;
  /** Конец периода записи (UTC, мс); равен `validFromMs` у записи-момента. */
  validToMs: number;
  /** «Учитывать время» — от него зависит отображение периода. */
  useTime: boolean;
  /** Участвующие цели-мысли (в порядке первого появления в снимке). */
  targets: DiaryStripThoughtTarget[];
}

/** Вход чистой модели полосы дневниковых записей. */
export interface BuildDiaryStripItemsInput {
  /**
   * История после отбора и фильтра типов связей (`filterTimelapseHistory` с
   * сохранённым HOME + `filterTimelapseHistoryByLinkTypes`).
   */
  history: TimelapseHistory;
  /** Индекс той же истории (масштаб, первый день недели, `hideInactive`). */
  index: TimelapseIndex;
  /** Начало периода выбранной позиции (UTC, мс). */
  positionMs: number;
  /**
   * Позиция — живой конец («сегодня»): правки актуальности применяются сразу
   * (то же значение, что движок передаёт в `frameAt`).
   */
  liveSnapshot?: boolean;
  /** Подписи записей сервера по id (нет подписи — имя пустое, период по снимку). */
  labels?: ReadonlyMap<string, TimelapseDiaryLabel> | null;
  /** HOME сети: всегда проходящая цель. */
  homeId?: string | null;
}

/** План клика по чипу (требование b7227b2b: меню без HOME, одна цель — сразу). */
export type DiaryStripClickPlan =
  | { kind: 'navigate'; target: DiaryStripThoughtTarget }
  | { kind: 'menu'; targets: DiaryStripThoughtTarget[] }
  | { kind: 'none' };

interface DiaryGroup {
  id: string;
  validFromMs: number;
  validToMs: number;
  targetIds: string[];
}

/**
 * Подготовленные группы строк одной истории: группировка и сортировка по
 * (valid_from, valid_to, id) выполняются один раз на снимок истории (волна 19,
 * Д9 — переключение периода не перебирает и не сортирует заново тысячи строк).
 * Live-события и отбор создают новый объект истории — кэш инвалидируется сам.
 */
interface PreparedDiary {
  records: DiaryGroup[];
}

const preparedByHistory = new WeakMap<TimelapseHistory, PreparedDiary>();

/** Сравнение строк по коду символа (детерминированный порядок id без локали). */
function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Сгруппировать строки-цели в записи (одна запись — один чип) и упорядочить. */
function prepareDiary(history: TimelapseHistory): PreparedDiary {
  const groups = new Map<string, DiaryGroup>();
  for (const row of history.diary) {
    const id = row[0];
    const ownerId = row[1];
    let group = groups.get(id);
    if (group === undefined) {
      group = {
        id,
        validFromMs: row[2],
        validToMs: Math.max(row[3], row[2]),
        targetIds: [],
      };
      groups.set(id, group);
    } else {
      // Строки одной записи несут один период; защитно берём более широкий.
      if (row[2] < group.validFromMs) group.validFromMs = row[2];
      if (row[3] > group.validToMs) group.validToMs = Math.max(row[3], row[2]);
    }
    if (!group.targetIds.includes(ownerId)) group.targetIds.push(ownerId);
  }
  // Порядок чипов: valid_from ↑ (старые слева), затем valid_to ↑, затем id ↑.
  const records = [...groups.values()];
  records.sort(
    (a, b) =>
      a.validFromMs - b.validFromMs ||
      a.validToMs - b.validToMs ||
      compareIds(a.id, b.id),
  );
  return { records };
}

/** Подготовить (или взять из кэша) группы строк истории. */
function preparedDiaryOf(history: TimelapseHistory): PreparedDiary {
  const cached = preparedByHistory.get(history);
  if (cached !== undefined) return cached;
  const prepared = prepareDiary(history);
  preparedByHistory.set(history, prepared);
  return prepared;
}

/**
 * Собрать чипы полосы дневниковых записей на период позиции. Возвращает
 * отсортированный массив: `valid_from` ↑, `valid_to` ↑, `id` ↑.
 *
 * Запись действует в периоде по правилу подсветки (то же `diaryActiveInPeriod`):
 * запись-момент — в периоде своей даты; интервальная — при пересечении периода
 * масштаба. Период записи берётся из снимка истории (он же в подписи сервера);
 * подпись даёт имя, `use_time` и отображение периода.
 */
export function buildDiaryStripItems(input: BuildDiaryStripItemsInput): DiaryStripItem[] {
  const { history, index, positionMs } = input;
  const scale = index.scale;
  const firstDayOfWeek = index.firstDayOfWeek;
  const liveSnapshot = input.liveSnapshot === true;
  const homeId = input.homeId ?? null;
  const labels = input.labels ?? null;

  const { records } = preparedDiaryOf(history);
  const nextPeriodMs = nextPeriodStart(positionMs, scale, firstDayOfWeek);
  const visibleIds = visibleThoughtIdsAt(index, positionMs, { liveSnapshot });

  const items: DiaryStripItem[] = [];
  for (const record of records) {
    if (!diaryActiveInPeriodRange(record, positionMs, nextPeriodMs)) continue;
    const targets: DiaryStripThoughtTarget[] = [];
    for (const targetId of record.targetIds) {
      const isHome = homeId !== null && targetId === homeId;
      const inIndex = index.thoughtIndexById.has(targetId);
      // Цель-связь (legacy) и отфильтрованная мысль не входят в индекс мыслей
      // отобранной истории — не участвуют. HOME — всегда проходящая: при
      // активном отборе его мысль в индекс не попадает, но цель участвует.
      if (!inIndex && !isHome) continue;
      if (inIndex && !visibleIds.has(targetId)) continue;
      targets.push({ id: targetId, isHome });
    }
    if (targets.length === 0) continue;
    const label = labels?.get(record.id) ?? null;
    const useTime = label?.use_time === true;
    const displayTitle = label?.displayTitle ?? '';
    const ownTitle = (label?.title ?? '').trim();
    items.push({
      id: record.id,
      displayTitle,
      fullTitle: ownTitle !== '' ? ownTitle : displayTitle,
      periodText: formatRecordPeriodMs(record.validFromMs, record.validToMs, useTime),
      validFromMs: record.validFromMs,
      validToMs: record.validToMs,
      useTime,
      targets,
    });
  }
  return items;
}

/**
 * План клика по чипу: после исключения HOME одна цель (включая единственную
 * HOME) — переход сразу; две и более — меню из участвующих целей без HOME;
 * целей нет — ничего.
 */
export function diaryStripClickPlan(item: DiaryStripItem): DiaryStripClickPlan {
  const nonHome = menuRecordTargets(item.targets);
  if (nonHome.length >= 2) return { kind: 'menu', targets: nonHome };
  if (nonHome.length === 1) return { kind: 'navigate', target: nonHome[0]! };
  const home = item.targets.find((target) => target.isHome);
  if (home !== undefined) return { kind: 'navigate', target: home };
  return { kind: 'none' };
}
