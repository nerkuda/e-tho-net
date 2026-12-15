/**
 * Единый сериализатор проекции списочных ответов — общий для обоих фасадов
 * сервера: MCP (`etn.*`) и REST (`GET /networks/:id/...`). Живёт в домене, а не
 * в `server/src/mcp`, потому что доменные сервисы (например,
 * `instructions-service`) применяют его сами, а домен не имеет права зависеть
 * от MCP-фасада (задача 6ee904ad, тех.проект «Оптимизация MCP-интерфейса ETN»;
 * задача 65cf6074 — распространение норм на REST; требование «Компактная
 * проекция ответов view compact и full»).
 *
 * Зачем отдельный модуль. Оба уже исправленных дефекта утечек (2aacd23a —
 * визуальные поля в списках, 29def270 — дубль тела комментария в resolve)
 * имели одну причину: каждый инструмент собирал ответ по-своему, поэтому
 * новое поле приходилось вычищать в каждом месте отдельно. Здесь собрана
 * единственная точка, через которую проходят записи списочных ответов:
 * MCP — `etn.thoughts.search`, `views.run`, `resolve`, `neighbors`, `subgraph`,
 * `instructions`, `types.list`, `find_duplicates`, `trash.list`; REST — перечень
 * `GET /networks/:id/instructions` (через тот же доменный
 * `getNetworkInstructions`). Новый список обязан звать эти функции,
 * а не собирать проекцию руками. Строки разделов `etn.networks.structure` с
 * 0.17.2 (задача 31d66cd6) — `{ id, title, purpose, children_count }`,
 * собираются доменным `network-structure-service.ts` и в этой проекции не
 * нуждаются: превью, свойства и справочники из ответа сняты.
 *
 * Что снимается в compact (по требованию 964aaae2, блок «Актуализация 0.8.3»):
 *   * визуальные поля — `fg_color`, `bg_color`, `font_*`, `icon_kind`,
 *     `icon_attachment_id` (тип {@link CompactVisualFieldKeys} из `@etn/shared`);
 *   * сервисные поля — `version`, `created_by`, `updated_by`,
 *     `marked_for_deletion_at`, `marked_for_deletion_by`, `manual_position`;
 *   * у записей-мыслей дополнительно `is_protected`/`is_root` (они не несут
 *     знания агенту — это признаки HOME/защиты, видны только в полной проекции
 *     точечного `etn.thoughts.get`).
 * `icon` (само значение emoji/ссылки) остаётся — оно семантично.
 *
 * Пустые массивы/объекты (`views`, `synonyms`, `link_types`, `chronological`)
 * не сериализуются вовсе: агент отличает «поля нет» от «поле пусто» по
 * контракту инструмента, а пустой контейнер — только зря жжёт токены.
 *
 * Точечный `etn.thoughts.get` с 0.17.2 — тоже компактная проекция по умолчанию
 * (требование 533ab1d9): поля мысли и строки свойств собирает
 * {@link projectCardThought} по общим наборам ключей
 * ({@link COMPACT_CARD_THOUGHT_KEYS}, {@link COMPACT_PROPERTY_ROW_KEYS}),
 * `view: "full"` возвращает прежнюю форму (сервисные поля, `meta.link_stats`,
 * `meta.parents_count`/`children_count`, описания в строках). Тот же набор
 * ключей обслуживает карточки `etn.thoughts.resolve` — отдельного списка в
 * инструменте нет (предложение 2 аудита проработки, 11.12.2026).
 */

import type {
  CompactVisualFieldKeys,
  PropertyDescriptionMap,
  Thought,
} from '@etn/shared';

// ---------------------------------------------------------------------------
// Наборы ключей
// ---------------------------------------------------------------------------

/**
 * Визуальные поля стиля, выносимые из списочных записей MCP. Тот же список,
 * что и ширина {@link CompactVisualFieldKeys} в `@etn/shared`, — одно
 * определение на две проекции.
 */
export const COMPACT_VISUAL_FIELD_KEYS: readonly CompactVisualFieldKeys[] = [
  'fg_color',
  'bg_color',
  'icon_color',
  'font_bold',
  'font_italic',
  'font_underline',
  'font_strike',
  'icon_kind',
  'icon_attachment_id',
];

/** Сервисные поля: ревизия строки, авторство и технические отметки. */
export const COMPACT_SERVICE_FIELD_KEYS: readonly string[] = [
  'version',
  'created_by',
  'updated_by',
  'marked_for_deletion_at',
  'marked_for_deletion_by',
  'manual_position',
];

/**
 * Пустые контейнеры, которые не сериализуются: имя ключа → признак пустоты.
 * `chronological` — объект со списком `entries`; он считается пустым, когда
 * записей нет (`entries: []`).
 */
export const COMPACT_EMPTY_CONTAINER_KEYS: readonly string[] = [
  'views',
  'synonyms',
  'link_types',
  'chronological',
];

/** Стилевые оверрайды ребра — снимаются только у связей (`trash.list`). */
const LINK_STYLE_FIELD_KEYS: readonly string[] = ['color', 'style', 'width'];

const SERVICE = new Set<string>(COMPACT_SERVICE_FIELD_KEYS);
const VISUAL = new Set<string>(COMPACT_VISUAL_FIELD_KEYS);
const EMPTY_CONTAINERS = new Set<string>(COMPACT_EMPTY_CONTAINER_KEYS);

const THOUGHT_DROP = new Set<string>([
  ...VISUAL,
  ...SERVICE,
  // Признаки HOME/защиты — не знание агента, только полная проекция get.
  'is_protected',
  'is_root',
]);
/** Типы и прочие справочные записи сохраняют `is_root` — это признак иерархии L21. */
const TYPE_DROP = new Set<string>([...VISUAL, ...SERVICE]);
const LINK_DROP = new Set<string>([...VISUAL, ...SERVICE, ...LINK_STYLE_FIELD_KEYS]);

// ---------------------------------------------------------------------------
// Ядро
// ---------------------------------------------------------------------------

/**
 * Пустой ли контейнер: массив без элементов или объект без ключей. Значения
 * `null`/`undefined` пустыми контейнерами не считаются — `comment_preview:
 * null`/`permanent: null` несут смысл «комментария нет». `chronological`
 * в `subgraph` — это объект метаданных (`entries`/`total`/`returned`/
 * `truncated`), он не пуст и сохраняется; правило сработает только на
 * буквально пустом `[]`/`{}`.
 */
export function isEmptyContainer(_key: string, value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (value !== null && typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

/**
 * Снять с одной записи служебные/визуальные ключи и пустые контейнеры.
 * Проекция неглубокая: вложенные справочники (`properties`, `type`, `meta`)
 * остаются как есть — у них своя форма, а ключи вроде `created_by` внутри
 * записи хронологии семантичны (автор записи) и исчезать не должны.
 */
function strip<T>(row: T, drop: ReadonlySet<string>): T {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return row;
  const out = { ...(row as Record<string, unknown>) };
  for (const key of Object.keys(out)) {
    if (drop.has(key)) {
      delete out[key];
      continue;
    }
    if (EMPTY_CONTAINERS.has(key) && isEmptyContainer(key, out[key])) delete out[key];
  }
  return out as T;
}

/**
 * Проекция записи-мысли (мысль, ссылка на мысль, карточка resolve, хит
 * поиска/дублей, строка корзины): визуальные + сервисные поля + признаки
 * HOME/защиты + пустые контейнеры.
 */
export function projectThoughtRow<T>(row: T): T {
  return strip(row, THOUGHT_DROP);
}

/**
 * Проекция записи-типа/справочной записи (тип мысли/связи, запись каталога):
 * визуальные + сервисные поля + пустые контейнеры. `is_root` сохраняется —
 * это признак иерархии типов.
 */
export function projectTypeRow<T>(row: T): T {
  return strip(row, TYPE_DROP);
}

/**
 * Проекция записи-ребра (`etn.trash.list`): как запись-мысль, плюс стилевые
 * оверрайды `color`/`style`/`width` — агент читает топологию, а не
 * перерисовывает граф.
 */
export function projectLinkRow<T>(row: T): T {
  return strip(row, LINK_DROP);
}

/** {@link projectThoughtRow} для массива записей. */
export function projectThoughtRows<T>(rows: readonly T[]): T[] {
  return rows.map((row) => projectThoughtRow(row));
}

/**
 * Снять пустые контейнеры с произвольного ответа, не трогая поля записей:
 * нужно там, где пустой справочник собирается на уровне конверта
 * (например, `link_types: {}` в `subgraph`/`neighbors` без типизированных
 * рёбер). Обход конверта неглубокий — сами записи уже прошли
 * {@link projectThoughtRow}/{@link projectTypeRow}.
 */
export function omitEmptyContainers<T>(payload: T): T {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const out = { ...(payload as Record<string, unknown>) };
  for (const key of Object.keys(out)) {
    if (EMPTY_CONTAINERS.has(key) && isEmptyContainer(key, out[key])) delete out[key];
  }
  return out as T;
}

// ---------------------------------------------------------------------------
// Компактная карточка мысли `etn.thoughts.get` / `etn.thoughts.resolve`
// ---------------------------------------------------------------------------

/**
 * Поля карточки мысли в компактной проекции (0.17.2, требования 533ab1d9 и
 * 964aaae2): идентичность и жизненный цикл. Сервисные и визуальные поля не
 * входят — они остаются в `view: "full"`. Набор — единственный: его читают
 * точечный `get` и карточки `resolve`, поэтому наборы ключей обеих проекций
 * совпадают (сторож `guard-mcp-list-projection` импортирует его отсюда).
 */
export const COMPACT_CARD_THOUGHT_KEYS: readonly (keyof Thought)[] = [
  'id',
  'title',
  'type_id',
  'icon',
  'active',
  'marked_for_deletion',
  'created_at',
  'updated_at',
  'synonyms',
];

/**
 * Блоки конверта карточки, которые не являются полями мысли: вложенный тип,
 * строки свойств, `meta` и полный постоянный комментарий `resolve`. Переносятся
 * в обеих проекциях как есть — набор ключей конверта одинаков (K1, C2).
 */
export const CARD_ENVELOPE_BLOCK_KEYS: readonly string[] = [
  'type',
  'properties',
  'meta',
  'comment_preview',
];

/**
 * Поля строки свойства в компактной карточке (0.17.2, требование c0f922a7):
 * адрес свойства, имя, вид значения, значение (скаляр) или число рёбер
 * (связь), признак «вне типа», `symmetric` и описание первым предложением.
 * Служебные поля строк (`version`, владелец, направление, авторство и т.п.) —
 * {@link CARD_PROPERTY_ROW_SERVICE_FIELD_KEYS} — в компактную карточку не
 * входят.
 */
export const COMPACT_PROPERTY_ROW_KEYS: readonly string[] = [
  'property_id',
  'property_name',
  'value_type',
  'value',
  'count',
  'outside_type',
  'symmetric',
  'description',
];

/**
 * Служебные поля строки свойства, снимаемые компактной проекцией (0.17.2,
 * требование 533ab1d9): адрес записи значения, владелец, направление и сторона
 * ребра, служебные флаги, отметки времени и тип связи. Направление и сторону
 * агент получает именем свойства; тип связи — витриной значений.
 */
export const CARD_PROPERTY_ROW_SERVICE_FIELD_KEYS: readonly string[] = [
  'id',
  'owner_type',
  'owner_id',
  'direction',
  'side',
  'structural',
  'required',
  'updated_at',
  'created_by',
  'updated_by',
  'created_at_ms',
  'updated_at_ms',
  'link_type_id',
];

const CARD_THOUGHT_KEEP = new Set<string>(COMPACT_CARD_THOUGHT_KEYS);
const CARD_ENVELOPE = new Set<string>(CARD_ENVELOPE_BLOCK_KEYS);

/**
 * Компактная проекция карточки мысли: только поля из
 * {@link COMPACT_CARD_THOUGHT_KEYS} плюс блоки конверта
 * ({@link CARD_ENVELOPE_BLOCK_KEYS}); пустые контейнеры не пишутся. Одна
 * функция на `etn.thoughts.get` и `etn.thoughts.resolve` — наборы ключей
 * обеих карточек гарантированно совпадают (требование 964aaae2, K1).
 */
export function projectCardThought<T extends object>(card: T): T {
  const source = card as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    if (!CARD_THOUGHT_KEEP.has(key) && !CARD_ENVELOPE.has(key)) continue;
    const value = source[key];
    if (EMPTY_CONTAINERS.has(key) && isEmptyContainer(key, value)) continue;
    out[key] = value;
  }
  return out as T;
}

/**
 * Справочник описаний свойств конверта `etn.thoughts.resolve` (0.17.2,
 * требование 17ae1e97): `{[property_id]: "<первое предложение>"}`. Описание
 * берётся только из реестра свойств; нет описания — нет записи (не пустая
 * строка и не `null`).
 */
export function toPropertyDescriptions(
  properties: Iterable<{ id: string; description: string | null }>,
): PropertyDescriptionMap {
  const out: PropertyDescriptionMap = {};
  for (const property of properties) {
    const sentence = firstSentence(property.description);
    if (sentence !== null) out[property.id] = sentence;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Первое предложение перечня (`summary` инструкции, `purpose` раздела)
// ---------------------------------------------------------------------------

/**
 * Предел первого предложения в карточках перечней: `summary` инструкции и
 * `purpose` раздела — ≤ 200 знаков с многоточием (задача dda232e6, N10;
 * `purpose` переиспользует задачу 31d66cd6). Одна норма на оба поля — здесь,
 * рядом с хелпером, чтобы значение не расходилось между читателями.
 */
export const FIRST_SENTENCE_MAX_CHARS = 200;

/** Строка-метка целиком — шаблонный заголовок постоянного комментария. */
const TEMPLATE_LABEL_LINE =
  /^(?:#{1,6}\s*)?(?:\*\*)?\s*(?:когда применять|зачем)\s*[.:]?\s*(?:\*\*)?$/i;

/** Метка в начале абзаца с точкой/двоеточием: `**Когда применять.** Текст`. */
const INLINE_TEMPLATE_LABEL =
  /^(?:#{1,6}\s*)?(?:\*\*)?\s*(?:когда применять|зачем)\s*[.:]\s*(?:\*\*)?\s*/i;

/** Заголовок markdown — структурная метка, не содержательный абзац. */
const HEADING_LINE = /^#{1,6}\s/;

/**
 * Первый содержательный абзац текста (после отбрасывания ведущих заголовков
 * и шаблонных меток). Внутри абзаца переносы строк схлопываются в пробелы —
 * markdown-текст переносится по ширине, а предложение может занимать
 * несколько строк.
 */
function firstContentParagraph(text: string): string | null {
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/);
  for (const block of blocks) {
    const lines = block.split('\n');
    let start = 0;
    while (start < lines.length) {
      const line = (lines[start] ?? '').trim();
      if (line === '' || HEADING_LINE.test(line) || TEMPLATE_LABEL_LINE.test(line)) {
        start += 1;
        continue;
      }
      break;
    }
    if (start >= lines.length) continue;
    const paragraph = lines
      .slice(start)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(INLINE_TEMPLATE_LABEL, '')
      .trim();
    if (paragraph !== '') return paragraph;
  }
  return null;
}

/**
 * Обрезать значение до `maxChars` по границе слова, поставив многоточие «…».
 * Итоговая длина не превышает `maxChars`: под многоточие резервируется один
 * знак (та же норма, что у `truncateTitle`). Слово не рвётся посередине; если
 * пробелов в пределах лимита нет — жёсткая обрезка.
 */
function truncateToWordBoundary(value: string, maxChars: number): string {
  const head = value.slice(0, Math.max(maxChars - 1, 0));
  const lastSpace = head.search(/\s\S*$/);
  const cut = lastSpace === -1 ? head : head.slice(0, lastSpace);
  return `${cut.trimEnd()}…`;
}

/**
 * Первое предложение первого содержательного абзаца текста — общий хелпер
 * карточек перечней (задача dda232e6, N10; переиспользуют `31d66cd6` для
 * `purpose` и `68e7d0ed` для `get` без лимита).
 *
 * Алгоритм (единый для `summary` и `purpose`):
 *   * ведущие заголовки и шаблонные метки первого блока («Когда применять»,
 *     «Зачем» — заголовком или жирным) — не содержание; метка отбрасывается,
 *     в том числе внутри абзаца (`**Когда применять.** Текст`);
 *   * переносы строк внутри абзаца — пробелы;
 *   * предложение кончается на `.`/`!`/`?`, за которым пробел или конец
 *     строки; знак в результат НЕ входит (`3.14` и имя файла предложение не
 *     рвут);
 *   * `maxChars` задан и предложение длиннее — обрезка по границе слова с
 *     многоточием, итог ≤ `maxChars`; `maxChars` не задан — предложение
 *     целиком (режим `get` без лимита).
 *
 * `null` — текста нет, он пуст или после отбрасывания меток не осталось
 * содержания (шаблонный комментарий).
 */
export function firstSentence(
  text: string | null | undefined,
  maxChars?: number,
): string | null {
  if (typeof text !== 'string') return null;
  const paragraph = firstContentParagraph(text);
  if (paragraph === null) return null;
  const terminator = /[.!?](?=\s|$)/.exec(paragraph);
  const sentence = (terminator === null ? paragraph : paragraph.slice(0, terminator.index)).trim();
  if (sentence === '') return null;
  if (maxChars !== undefined && sentence.length > maxChars) {
    return truncateToWordBoundary(sentence, maxChars);
  }
  return sentence;
}

// ---------------------------------------------------------------------------
// Каталог `etn.types.list`
// ---------------------------------------------------------------------------

/**
 * Строка-константа каталога `etn.types.list` о структурных свойствах-связях
 * (0.8.3). Структурные «Родители»/«Потомки» объявлены на корневом типе L21 и
 * наследуются **всеми** типами мыслей: их повтор в `properties[]` каждого типа
 * — это ~30 КБ одинаковых записей на каталог (замер 23.09). Достаточно одного
 * пояснения на ответ, числа структурных связей агент видит в `meta.link_stats`
 * карточки и в `counters` разделов структуры.
 */
export const STRUCTURAL_PROPERTIES_NOTE =
  "The network's structural parent/child properties (their keys are the names visible on the " +
  'thought card — the network\'s own names, not translated field labels) are declared on the root type ' +
  "and are inherited by all thought types — they are not repeated in each type's properties[] " +
  'entries. To link a thought structurally, fill that property with a thought id (several parents — ' +
  'an array); the mirror property fills automatically.';

/**
 * Сервисные поля привязки свойства в записи `properties[]` каталога
 * `etn.types.list` (0.8.3): адресация владельца, место объявления и флаги
 * переопределения. Агенту они не нужны — эффективный набор описывают
 * `inherited`/`config`/`required`/`default_value`, а место объявления видно по
 * самой записи каталога. Тот же список импортирует сторож проекции.
 */
export const PROPERTY_BINDING_SERVICE_FIELDS: readonly string[] = [
  'owner_type',
  'owner_id',
  'defined_on',
  'defined_on_name',
  'overridden_here',
  'description_overridden',
];

/**
 * Снять сервисные поля привязки с одной записи `properties[]`
 * ({@link PROPERTY_BINDING_SERVICE_FIELDS}); прочие поля (`key`, `value_type`,
 * `config`, `required`, `inherited`, `default_value`, `description`, …)
 * сохраняются. Неглубокая — `config` не трогается.
 */
export function stripPropertyBindingServiceFields<T>(prop: T): T {
  if (prop === null || typeof prop !== 'object' || Array.isArray(prop)) return prop;
  const out = { ...(prop as Record<string, unknown>) };
  for (const key of PROPERTY_BINDING_SERVICE_FIELDS) delete out[key];
  return out as T;
}
