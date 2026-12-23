/**
 * Модель отбора (AST) и её wire-формат (тех.проект «Ядро AST и операторы», задача
 * 9c156b8c; сущность спецификации «Модель отбора (AST) и её wire-формат»
 * 489c394f). Единая модель условий отбора для всех контуров (UI, REST, MCP),
 * пришедшая на смену плоским критериям `definition v1`.
 *
 * Узел дерева — группа (`and`/`or`/`not`) либо условие-лист
 * `[операнд][оператор][значение]`. Значение — литерал, список, токен
 * (календарный/контекстный) или под-выборка (под-дерево AST). Сортировка —
 * отдельное поле отбора (не узел): многоуровневый список ключей `{ key, order }`.
 *
 * Дерево целиком (корень отбора) несёт признак версии формы — поле `version`.
 * Wire распознаётся по версии; поле расширяемо под будущее (ссылка под-выборки
 * на именованный сохранённый отбор) — задел, не входит в текущий ТП.
 *
 * Только типы и константы — исполнение и валидация формы живут в доменном слое
 * сервера (`server/src/domain/filter-ast.ts`, `query-service.ts`). Клиентская
 * модель состояния редактора — `FilterCriteriaState` (`client/src/renderer/lib/filter-builder.ts`),
 * он же единственный конвертер в эту wire-форму (ADR «условия отбора строит один
 * конструктор с одной моделью состояния»).
 */

import type { StructureKeywordScope } from '../enums.js';

/** Версия формы корня отбора (поле `version` wire-формата). */
export const FILTER_AST_VERSION = 1;

/** Операторы группы. У `not` — ровно один ребёнок; у `and`/`or` — один и более. */
export const FILTER_AST_GROUP_OPS = ['and', 'or', 'not'] as const;
export type FilterAstGroupOp = (typeof FILTER_AST_GROUP_OPS)[number];

/**
 * Коды операторов-листьев. Полный словарь модели (набор зависит от типа левого
 * операнда; семантику по операндам задаёт доменный исполнитель). Введён здесь,
 * чтобы форма листа валидировалась по единому словарю на всех контурах.
 *
 * Соответствие русским названиям спецификации:
 *   * `eq`/`ne` — «равно»/«не равно» (строгое сравнение);
 *   * `contains`/`not_contains` — «содержит»/«не содержит»;
 *   * `in`/`not_in` — «в списке»/«не в списке»;
 *   * `gt`/`gte`/`lt`/`lte` — «больше/больше или равно/меньше/меньше или равно»;
 *   * `between`/`not_between` — «между»/«не между» (границы включительны);
 *   * `any_of`/`all_of`/`none_of` — наборные («хотя бы один»/«все»/«ни один»);
 *   * `is_empty`/`not_empty` — «не заполнено»/«заполнено» (значение отсутствует/есть);
 *   * `matches` — «Найти слова» (области поиска — в операнде `keywords`);
 *   * `in_hierarchy`/`not_in_hierarchy` — «в иерархии»/«не в иерархии» (три режима);
 *   * `has`/`not_has` — «имеет свойство»/«не имеет свойство» (набор свойств).
 *
 * Режим обхода «в иерархии» — параметр листа {@link FilterAstLeaf.mode}
 * (требования aa7a2aea и ad129d4c, ADR df23db45/588be3f3/421dc47d): по
 * структурным связям, по всем связям либо по заданному набору типов связей.
 * Значение по умолчанию — структурный режим.
 */
export const FILTER_AST_OPERATORS = [
  'eq',
  'ne',
  'contains',
  'not_contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'not_between',
  'in',
  'not_in',
  'any_of',
  'all_of',
  'none_of',
  'is_empty',
  'not_empty',
  'matches',
  'in_hierarchy',
  'not_in_hierarchy',
  'has',
  'not_has',
] as const;
export type FilterAstOperator = (typeof FILTER_AST_OPERATORS)[number];

/**
 * Режимы оператора «в иерархии»/«не в иерархии» (требования aa7a2aea,
 * ad129d4c; ADR df23db45/421dc47d): `structural` — обход по живым
 * нетипизированным (структурным) рёбрам; `all_links` — любая живая связь
 * считается родительской; `link_types` — рёбра заданного набора типов связей
 * (параметр листа {@link FilterAstLeaf.link_types}, обязательный в этом
 * режиме). Все режимы ограничены глубиной 20 и дедупликацией посещённых
 * (циклы графа).
 */
export const FILTER_AST_HIERARCHY_MODES = ['structural', 'all_links', 'link_types'] as const;
export type FilterAstHierarchyMode = (typeof FILTER_AST_HIERARCHY_MODES)[number];

/**
 * Операнды, у которых иерархический обход исполним (требование ad129d4c,
 * ADR 421dc47d п.5/п.10/п.13): «Мысль», «Родители», «Потомки», свойство-связь,
 * «Цели» хроники и «Владельцы» вложений. Единый источник состава операндов:
 * из этого набора выводится и клиентская применимость
 * {@link filterAstHierarchyModeApplies}, и серверный `HIERARCHY_MODE_OPERANDS`
 * (`server/src/domain/filter-ast.ts`), поэтому в wire режим и набор пишутся
 * лишь применимому операнду — иначе сервер отверг бы лист формой (422), когда
 * контрол режима в строке уже скрыт (блокер проверки 2026-12-16 по задаче
 * 98d81a46). Паритет состава стережёт
 * `client/tests/guard-filter-hierarchy-operands-parity.test.ts` (a4a7f137).
 */
export const FILTER_AST_HIERARCHY_OPERANDS = ['id', 'parents', 'children', 'property', 'targets', 'owner'] as const;

/**
 * Применим ли режим «в иерархии» листу по паре «операнд × оператор»: набор
 * {@link FILTER_AST_HIERARCHY_OPERANDS} и только иерархические операторы.
 * Клиентская точка правды для записи wire — редактор и будущая карточка
 * публикации (`dea01588`).
 */
export function filterAstHierarchyModeApplies(
  kind: FilterAstEntityKind,
  operator: FilterAstOperator,
): boolean {
  if (operator !== 'in_hierarchy' && operator !== 'not_in_hierarchy') return false;
  return (FILTER_AST_HIERARCHY_OPERANDS as readonly string[]).includes(kind);
}

/**
 * Набор типов связей режима `link_types` (требование ad129d4c, ADR 421dc47d
 * п.1). Две взаимоисключающие формы:
 *
 *   * `{ "all": true }` — все живые рёбра, включая структурные (эквивалент
 *     режима `all_links`);
 *   * `{ "type_ids": ["…"], "include_untyped": true|false }` — рёбра выбранных
 *     типов связей (на исполнении раскрываются с подтипами) плюс при
 *     `include_untyped` нетипизированные. Пустой набор (нет типов и
 *     `include_untyped: false`) недопустим.
 *
 * Wire-форма принимает редуцированную запись (`type_ids` без
 * `include_untyped`, `include_untyped: true` без `type_ids`); разбор
 * нормализует её до одной из форм выше. `all` несовместим с набором; поле
 * допустимо ТОЛЬКО при `mode: "link_types"`.
 */
export type FilterAstLinkTypes =
  | { all: true }
  | { type_ids: string[]; include_untyped: boolean };

/**
 * Пуст ли набор {@link FilterAstLinkTypes}: не выбран ни один тип связи и не
 * отмечена «Связь без типа». Форма `{ all: true }` пустой не бывает.
 *
 * Проверка нужна ДВУМ потребителям одного словаря: редактору условий
 * (диагностика и запрет применения, требование ad129d4c) и карточке публикации
 * (настройка «Иерархия разделов»). Одно правило на клиенте; серверную форму
 * проверяет `parseHierarchyLinkTypes` — второй реализации на клиенте нет.
 */
export function filterHierarchyLinkTypesEmpty(linkTypes: FilterAstLinkTypes | undefined): boolean {
  if (linkTypes === undefined) return true;
  if ('all' in linkTypes) return false;
  return linkTypes.type_ids.length === 0 && linkTypes.include_untyped !== true;
}

/**
 * Состояния РЕБРА для операндов «Есть входящие связи»/«Есть исходящие связи»
 * (требование 60db9614, сущность 489c394f). Единый словарь клиента, сервера и
 * справки `etn.guide`; паритет стережётся тестом.
 *
 * Состояния образуют две независимые пары, комбинируемые по И:
 * (`active` | `inactive`) И (`trashed` | `not_trashed`). Пустая пара не
 * ограничивает. Отсутствие поля/пустой массив — ВСЕ состояния (wire-дефолт);
 * редактор пишет свой набор ЯВНО.
 */
export const FILTER_LINK_EDGE_STATES = ['active', 'inactive', 'trashed', 'not_trashed'] as const;
/** Состояние ребра (элемент {@link FILTER_LINK_EDGE_STATES}). */
export type FilterLinkEdgeState = (typeof FILTER_LINK_EDGE_STATES)[number];

/**
 * Подписи состояний ребра — словарь КЛИЕНТА: редактор условия и фраза-превью.
 * Справка `etn.guide` английская и эти подписи не использует (ADR daab6ac4,
 * задача 720b71e5); по проводу ходят сами состояния, а не их подписи.
 */
export const FILTER_LINK_EDGE_STATE_LABELS: Readonly<Record<FilterLinkEdgeState, string>> = {
  active: 'актуальные',
  inactive: 'не актуальные',
  trashed: 'в корзине',
  not_trashed: 'не в корзине',
};

/**
 * UI-дефолт состояний ребра: отмечены «актуальные», «не актуальные»,
 * «не в корзине» (корзина не учитывается). Редактор записывает этот набор в
 * `states` ЯВНО — wire-дефолт (нет поля) означает ВСЕ состояния.
 */
export const FILTER_LINK_EDGE_STATE_UI_DEFAULT: readonly FilterLinkEdgeState[] = [
  'active',
  'inactive',
  'not_trashed',
];

/** Скалярное значение-литерал. */
export type FilterAstScalar = string | number | boolean;

/** Токен: `{ "token": "$today" }`, `$thought.[Свойство]`, арифметика ±N. */
export interface FilterAstTokenValue {
  token: string;
}

/**
 * Элемент списка значений: литерал или токен. Список с токенами нужен
 * оператору «между» — каждая граница может быть токеном (требование 84b52caa:
 * `[ { "token": "$weekStart-1d" }, { "token": "$today" } ]`).
 */
export type FilterAstListItem = FilterAstScalar | FilterAstTokenValue;

/**
 * Под-выборка как значение: `{ "query": <узел>, "operator": "in" | "not_in" | "all_in" }`.
 * `query` — полноценное под-дерево AST (глубина вложенности не ограничена).
 */
export interface FilterAstSubqueryValue {
  query: FilterAstNode;
  operator: 'in' | 'not_in' | 'all_in';
}

/**
 * Значение условия-листа: литерал | список (литералы и/или токены) | токен |
 * под-выборка. Список с токенами — для «между», где каждая граница может быть
 * токеном (требование 84b52caa).
 */
export type FilterAstValue =
  | FilterAstScalar
  | FilterAstListItem[]
  | FilterAstTokenValue
  | FilterAstSubqueryValue;

/**
 * Снапшоты человекочитаемых подписей сущности и значения на момент сохранения
 * отбора. Нужны для сообщений диагностики (красная строка при удалённой
 * сущности) — сервер не восстанавливает подпись удалённого элемента.
 */
export interface FilterAstLabels {
  /** Подпись левого операнда (имя типа/свойства/…). */
  entity?: string;
  /** Подпись значения (имя мысли/типа или человекочитаемое значение). */
  value?: string;
  /**
   * Карта подписей значений-ссылок по id (`{ [id]: имя }`) — показ имён вместо
   * id при НЕСКОЛЬКИХ выбранных значениях (ошибка 4258e694 п.12б). Одиночное
   * значение дополнительно несёт {@link value} (совместимость с уже
   * сохранёнными отборами и сообщениями диагностики).
   */
  values?: Record<string, string>;
}

/**
 * Полный словарь видов операндов AST (`FilterAstEntity['kind']`). Отдельный
 * const-набор нужен реестру профилей контекста и сторожу паритета: состав
 * операндов профиля задаётся подмножеством этого набора. Держи в синхроне с
 * объединением {@link FilterAstEntity} (проверяется тестом-сторожем).
 */
export const FILTER_AST_ENTITY_KINDS = [
  'id',
  'type',
  'property',
  'link_type',
  'parents',
  'children',
  'incoming_links',
  'outgoing_links',
  'attachments',
  'chronology',
  'comment',
  'tasks',
  'reminders',
  'reminder_at',
  'targets',
  'active',
  'trashed',
  'keywords',
  'author',
  'editor',
  'created_at',
  'updated_at',
  'properties',
  'record_time',
  'record_title',
  'record_body',
  'record_author',
  'record_editor',
  // --- Профиль «Хроника»: наличие задач в записи (уточнение 2026-11-19, п.8) ---
  'record_tasks',
  // --- Профиль «События»: характеристики записи журнала активности (требование 1765e659) ---
  'occurred_at',
  'action',
  'entity_type',
  'entity_title',
  'entity_id',
  'user',
  // --- Профиль «Вложения»: видимые характеристики вложения (требование f67c85c1) ---
  'name',
  'kind',
  'mime_type',
  'owner',
  'size',
] as const;
/** Вид операнда AST (элемент {@link FILTER_AST_ENTITY_KINDS}). */
export type FilterAstEntityKind = (typeof FILTER_AST_ENTITY_KINDS)[number];

/**
 * Левый операнд условия. Дискриминант — `kind`. Состав операндов зависит от
 * профиля контекста точки применения (проектируется профилями контекста);
 * здесь — общий словарь операндов отбора мыслей.
 */
export type FilterAstEntity =
  /**
   * Мысль: явный набор id (операторы `eq`/`ne`/`in`/`not_in`) либо она и её
   * потомки (`in_hierarchy`/`not_in_hierarchy`). Рёбра поддерева задаёт
   * {@link FilterAstLeaf.mode} — как у «Родителей»/«Потомков» (режимы
   * `structural`/`all_links`/`link_types`; требование ad129d4c, ADR 421dc47d
   * п.5 — прежнее «только структурные потомки» снято).
   */
  | { kind: 'id' }
  /** Тип мысли. */
  | { kind: 'type' }
  /**
   * Свойство мысли. Адресация — registry `property_id` (предпочтительно) или
   * именем `property` (прямое/обратное имя свойства-связи разрешает домен).
   * `direction` переопределяет сторону свойства-связи, когда условие адресовано
   * обратным именем.
   *
   * `'both'` — ВНУТРЕННЕЕ значение: так плоский компилятор помечает условие по
   * симметричному имени без `direction` (union обеих сторон). Wire-парсер
   * принимает только `out`/`in`.
   */
  | { kind: 'property'; property_id?: string; property?: string; direction?: 'out' | 'in' | 'both' }
  /** Тип связи (формально; операнд ссылок). */
  | { kind: 'link_type' }
  /** Структурные «Родители». */
  | { kind: 'parents' }
  /** Структурные «Потомки». */
  | { kind: 'children' }
  /**
   * «Есть входящие связи»: у мысли есть хотя бы одно ребро, где она `target`.
   * Учитываются ЛЮБЫЕ рёбра, включая структурные (`type_id IS NULL`).
   * `states` ограничивает состояние самого ребра; отсутствие/пустой массив —
   * все состояния (wire-дефолт). Операторы — `is_empty`/`not_empty`,
   * `value` не требуется (переданный `value` — ошибка валидации).
   */
  | { kind: 'incoming_links'; states?: FilterLinkEdgeState[] }
  /** «Есть исходящие связи»: рёбра, где мысль `source` (см. `incoming_links`). */
  | { kind: 'outgoing_links'; states?: FilterLinkEdgeState[] }
  /** «Вложения» мысли. */
  | { kind: 'attachments' }
  /** «Дневниковые записи» (хронологические комментарии) мысли. */
  | { kind: 'chronology' }
  /**
   * «Задачи мысли» (0.16.1, задача 4cfc6257): у мысли есть/нет НЕЗАКРЫТЫХ
   * субъектных задач — строк `- [ ]` проекции `task_rows`, ссылающихся на мысль
   * через `task_row_subjects`. Видимость строки задачи — по видимости её
   * комментария (как в панели «Задачи»). Операторы — `eq`/`ne`/`is_empty`/
   * `not_empty`; значение не требуется, `eq`/`ne` — boolean.
   */
  | { kind: 'tasks' }
  /**
   * «Напоминания мысли» (0.16.1, задача 4cfc6257): есть/нет АКТИВНЫХ напоминаний
   * ЗАПРОСИВШЕГО пользователя на субъект-мысль (per-user область, таблица
   * `reminders`). Операторы — `eq`/`ne`/`is_empty`/`not_empty`.
   */
  | { kind: 'reminders' }
  /**
   * «Дата напоминания» (0.16.1, задача 4cfc6257): ближайшее `next_at` активных
   * напоминаний запросившего на мысль. Сравнения и период; границы — ISO-8601
   * и календарные токены (`$today`…). Отсутствие даты (нет напоминаний или у них
   * нет вхождений) не проходит ни одно сравнение — «нет значения» выражает
   * отдельный операнд `reminders` («нет напоминания»).
   */
  | { kind: 'reminder_at' }
  /** Постоянный комментарий мысли. */
  | { kind: 'comment' }
  /** «Цели записи» (операнд контекста хроники): список мыслей либо под-выборка. */
  | { kind: 'targets' }
  /** Актуальность мысли (служебный предикат). */
  | { kind: 'active' }
  /** Пометка на удаление (служебный предикат). */
  | { kind: 'trashed' }
  /** «Найти слова»: области поиска — чекбоксы; пустой/отсутствующий `scope` — условие отключено. */
  | { kind: 'keywords'; scope?: StructureKeywordScope[] }
  /** Автор мысли (`created_by`). */
  | { kind: 'author' }
  /** Последний редактор мысли (`updated_by`). */
  | { kind: 'editor' }
  /** Дата создания мысли. */
  | { kind: 'created_at' }
  /** Дата изменения мысли. */
  | { kind: 'updated_at' }
  /** «Имеет свойство»: набор адресуемых свойств (значения — в `value`). */
  | { kind: 'properties' }
  // --- Профиль «Хроника»: характеристики ЗАПИСИ дневника (требование 62475a6e) ---
  /** «Период записи» (`valid_from`/`valid_to`) — пересечение интервала записи. */
  | { kind: 'record_time' }
  /** «Заголовок записи» (`title`). */
  | { kind: 'record_title' }
  /** «Текст записи» (`body_md`) — равно/содержит/«Найти слова» (путь Б ключевых слов). */
  | { kind: 'record_body' }
  /** Автор записи (`created_by`). */
  | { kind: 'record_author' }
  /** Редактор записи (`updated_by`). */
  | { kind: 'record_editor' }
  /**
   * «Есть задачи»: в ЗАПИСИ есть строки-задачи (`task_rows.is_task = 1`).
   * Предикат наличия — операторы `eq`/`ne` (значение-булево), `is_empty`/
   * `not_empty` (0.16.1, уточнение 2026-11-19, пункт 8). Строки чек-листа
   * (`- [ ]` вложенного списка) задачи не образуют — их `is_task = 0`.
   */
  | { kind: 'record_tasks' }
  // --- Профиль «События»: характеристики записи журнала активности (требование 1765e659) ---
  /** «Время события» (`occurred_at_ms`) — сравнение, «между», токены времени. */
  | { kind: 'occurred_at' }
  /** «Тип действия» (`action`) — создано/изменено/удалено/… */
  | { kind: 'action' }
  /** «Вид сущности» (`entity_type`). */
  | { kind: 'entity_type' }
  /**
   * «Заголовок сущности» (`entity_title`) — снимок заголовка сущности на момент
   * события; поиск по слову — `contains`/`not_contains` (LIKE). Возврат поиска по
   * ключевым словам ленты «События» (задача b2aa2444, решение пользователя:
   * вариант 1).
   */
  | { kind: 'entity_title' }
  /** «Сущность» (`entity_id`) — равно или под-выборка по мыслям. */
  | { kind: 'entity_id' }
  /** «Автор события» (`user_id`). */
  | { kind: 'user' }
  // --- Профиль «Вложения»: видимые характеристики вложения (требование f67c85c1) ---
  /**
   * «Имя/заголовок» вложения (`title`) — равно/содержит/в списке/«Найти слова».
   * Семантический id (`name`), колонка — `title` (конвенция реестра профилей).
   */
  | { kind: 'name' }
  /** «Тип» вложения (`kind` = `file`/`url`) — равно/в списке. */
  | { kind: 'kind' }
  /** «MIME-подтип» (`mime_type`) — равно/содержит/в списке. */
  | { kind: 'mime_type' }
  /**
   * «Владельцы» (`attachment_owners`): заполнено/не заполнено; в списке по ТИПУ
   * владельца; под-выборка по мыслям-владельцам (`in`/`not_in`/`all_of`);
   * «в иерархии» по мыслям-владельцам; количество (сравнения).
   */
  | { kind: 'owner' }
  /** «Размер» (`file_size`, байты) — сравнения, «между», заполнено/не заполнено. */
  | { kind: 'size' };

/** Условие-лист: `[операнд][оператор][значение]` (+ снапшоты подписей). */
export interface FilterAstLeaf {
  entity: FilterAstEntity;
  operator: FilterAstOperator;
  value?: FilterAstValue;
  labels?: FilterAstLabels;
  /**
   * Режим обхода «в иерархии» (только для `in_hierarchy`/`not_in_hierarchy`);
   * отсутствие — структурный режим (`structural`). Действует у операндов
   * «Мысль», «Родители», «Потомки», свойства-связи, а также «Цели» хроники и
   * «Владельцы» вложений (требование ad129d4c, ADR 421dc47d п.10). Для
   * операндов «Тип» и «Тип связи» режим неприменим (у типов собственная
   * иерархия подтипов) и игнорируется; режим `link_types` там —
   * `VALIDATION_ERROR`.
   */
  mode?: FilterAstHierarchyMode;
  /**
   * Набор типов связей режима `link_types` — обязателен в нём и запрещён при
   * остальных режимах (требование ad129d4c, ADR 421dc47d п.1). Форма —
   * {@link FilterAstLinkTypes}.
   */
  link_types?: FilterAstLinkTypes;
  /**
   * Служебный лист МЕСТА применения: впечён редактором при сохранении, а не
   * набран пользователем (например, дефолт «Помечено на удаление = нет» у
   * отбора типа мысли). Исполнение отбора учитывает его как обычное условие;
   * редактор такого места при переоткрытии снимает помеченный лист с корня и
   * строкой условия его не показывает — иначе служебный дефолт выглядел бы
   * условием пользователя и удовлетворял запрету пустого отбора (ошибка
   * 9ddc488e). Допустимо только значение `true`; лист без метки — условие
   * пользователя.
   */
  service?: true;
}

/** Группа: `and`/`or` — один и более детей; `not` — ровно один. Глубина не ограничена. */
export interface FilterAstGroup {
  op: FilterAstGroupOp;
  children: FilterAstNode[];
}

/** Узел дерева отбора: группа или условие-лист. */
export type FilterAstNode = FilterAstGroup | FilterAstLeaf;

/**
 * Ключ сортировки: код ключа и направление. Сортировка — отдельное поле отбора,
 * порядок дополняется уникальным `id` (совместимо с keyset-пагинацией).
 */
export interface FilterAstSortKey {
  /** Код ключа сортировки (`title`/`created_at`/`updated_at`, позже — свойства). */
  key: string;
  order: 'asc' | 'desc';
}

/**
 * Корень wire-формата отбора: версия формы + дерево условий + необязательная
 * сортировка. Именно эту форму хранят `thought_type_views.definition` и
 * `saved_filters.definition` после одноразовой миграции `definition v1 → AST`.
 */
export interface FilterAst {
  version: number;
  filter: FilterAstNode;
  sort?: FilterAstSortKey[];
}

/**
 * Уровень серьёзности диагностики отбора (требования 44d61c8a «красная»,
 * 325efc13 «жёлтая»). `error` — красное: применение отбора запрещено;
 * `warning` — жёлтое: отбор исполняется, предупреждение не блокирует.
 */
export type FilterDiagnosticSeverity = 'error' | 'warning';

/**
 * Машиночитаемый код диагностики отбора:
 *
 *   * `entity_deleted` — сущность условия удалена из сети (свойство реестра,
 *     тип/тип связи, значение-мысль): красная диагностика, запрет применения;
 *   * `property_detached` — свойство существует, но больше не входит в
 *     эффективный набор свойств типа отбора: жёлтая диагностика, исполнение по
 *     фактическим значениям вне типа (требование 325efc13).
 */
export type FilterDiagnosticCode = 'entity_deleted' | 'property_detached';

/**
 * Диагностика узла отбора (требования 44d61c8a/325efc13). Возвращается
 * сервером как данные для UI: `path` находит проблемную строку редактора,
 * `label` — снапшот человекочитаемого имени из `labels` AST (сущности уже
 * нет — имя взять больше негде), `deleted_at` — дата удаления, если известна.
 */
export interface FilterDiagnostic {
  severity: FilterDiagnosticSeverity;
  code: FilterDiagnosticCode;
  /** Путь к узлу AST, напр. `filter.children[0]` (для перехода «исправить»). */
  path: string;
  /** Снапшот имени сущности из `labels` AST; `null`, если снапшота нет. */
  label: string | null;
  /** Снапшот значения из `labels` AST (для значения-мысли); иначе — `null`. */
  value_label?: string | null;
  /**
   * ISO-8601 дата, когда сущность была удалена/отвязана; `null`/отсутствует,
   * когда сеть такую метку не хранит.
   */
  deleted_at?: string | null;
  /** Человекочитаемая причина (для сообщения пользователю/агенту). */
  message: string;
}
