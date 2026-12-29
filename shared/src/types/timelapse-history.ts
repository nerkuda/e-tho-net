/**
 * Метаданные истории таймлапса — DTO операции
 * `GET /api/v1/networks/{nid}/timelapse-history` (0.18.1, задача 3ebe4827;
 * контракт `31f2bcdc`, ADR `b1a6fe13`).
 *
 * Ответ — один снимок всей истории сети: даты появления мыслей и связей,
 * смена актуальности/корзины и периоды дневниковых записей с их целями.
 * Текстов мыслей, связей и записей в снимке нет. Элементы массивов —
 * компактные кортежи без имён полей; все времена — UTC в миллисекундах;
 * периоды записей — полуоткрытые интервалы `[valid_from_ms, valid_to_ms)`.
 *
 * Проекцию истории (правила «появление по записи», «актуальность вступает в
 * силу со следующей границы периода», «давность по content_changed_at»)
 * выполняет клиент по этим сырым метаданным.
 */

import type { LinkStyle } from '../enums.js';

/**
 * Строка снимка мысли:
 * `[id, created_at_ms, content_changed_at_ms, actuality_changed_at_ms, active, marked_for_deletion]`.
 *
 * `content_changed_at_ms` — дата последней правки содержимого мысли (для
 * давности; добавление дневниковых записей её не сдвигает);
 * `actuality_changed_at_ms` — момент последней смены актуальности (`active`,
 * `marked_for_deletion`).
 */
export type TimelapseThoughtRow = [
  id: string,
  created_at_ms: number,
  content_changed_at_ms: number,
  actuality_changed_at_ms: number,
  active: boolean,
  marked_for_deletion: boolean,
];

/**
 * Строка снимка связи:
 * `[id, source_id, target_id, created_at_ms, actuality_changed_at_ms, active, marked_for_deletion, type_id, color, style, width]`.
 *
 * У связи из полей истории только `actuality_changed_at_ms` — даты давности
 * содержимого у неё нет (ADR `b1a6fe13`).
 *
 * Последние четыре поля — визуальные свойства связи (ревизия 24.12.2026,
 * приёмка заказчика, ошибка `24bd993c`, контракт `31f2bcdc`): `type_id` —
 * тип связи (для резолва стиля по цепочке типов), `color`/`style`/`width` —
 * собственные переопределения связи (`null` — наследовать от типа). Линии
 * таймлапса рисуются этими свойствами так же, как рёбра карты.
 */
export type TimelapseLinkRow = [
  id: string,
  source_id: string,
  target_id: string,
  created_at_ms: number,
  actuality_changed_at_ms: number,
  active: boolean,
  marked_for_deletion: boolean,
  type_id: string | null,
  color: string | null,
  style: LinkStyle | null,
  width: number | null,
];

/**
 * Строка снимка дневниковой записи (цель записи):
 * `[id, owner_thought_id | legacy owner_link_id, valid_from_ms, valid_to_ms]`.
 *
 * Одна строка — на пару (хронологическая запись, её видимая цель): запись с
 * несколькими целями даёт несколько строк с одним `id`. Legacy-цели на связях
 * (`comment_targets.owner_type = 'link'`, миграция 019) включаются: во втором
 * поле у них идентификатор связи. Период — полуоткрытый `[valid_from_ms, valid_to_ms)`.
 */
export type TimelapseDiaryRow = [
  id: string,
  owner_id: string,
  valid_from_ms: number,
  valid_to_ms: number,
];

/** Снимок метаданных истории таймлапса — полезная нагрузка ответа (`data`). */
export interface TimelapseHistory {
  thoughts: TimelapseThoughtRow[];
  links: TimelapseLinkRow[];
  diary: TimelapseDiaryRow[];
}
