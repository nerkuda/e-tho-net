/**
 * Сторож: костяк модели ETN в описании `etn.guide` и тема `model` справочника
 * (требования `fa4170e0`, `707ddce3`; задача `608d738d`, волна 2.8 техпроекта
 * `8a640ef4`). Один файл на оба требования — решение оркестратора.
 *
 * Удерживается:
 * 1. **Костяк.** `description` инструмента `etn.guide` несёт якорные
 *    формулировки всех 12 смысловых блоков ({@link KOSTYAK_ANCHORS}) и отсылку
 *    `etn.guide { topic: "model" }`. Положительные проверки K1: термины
 *    направления — строчные (`parents (incoming)` / `children (outgoing)`),
 *    закавыченных и заглавных форм нет; формулировка `creates a link` не стоит
 *    в одном предложении с `direction`/`side`.
 * 2. **Заголовок и реестр.** Заголовок инструмента — `MCP reference: ETN model
 *    and tool guide`; заголовок и вступление реестра переименованы под новое
 *    назначение (модель плюс редкие операции); строка темы `model` — первая
 *    строка реестра, до групп действий.
 * 3. **Тема.** `etn.guide { topic: "model" }` резолвится; текст английский;
 *    тело 3 000–50 000 Б; 11 заголовков разделов по канону сущности
 *    `d32aabe0` дословно и в порядке; нет маркеров процедур, имён и правил
 *    сетей, полей пагинации.
 *
 * Денайлисты (блок 4 карточки, ревизия 15.12.2026) — {@link NETWORK_NAME_DENYLIST},
 * {@link NETWORK_ID_RE}, {@link NETWORK_ETN_RE}, {@link NETWORK_RULE_DENYLIST},
 * {@link PAGINATION_FIELD_RE}, {@link PAGINATION_WORD_DENYLIST},
 * {@link PROCEDURE_MARKERS}. Линии-массивы (имена и правила сетей, маркеры
 * процедур, слова пагинации) сверяются по прозе: обрамлённые обратными
 * кавычками код-идентификаторы (`type_roles.instructions`, имена полей)
 * снимаются до сверки — тема обязана называть роль `instructions`, не нарушая
 * запрет. UUID сети и оборот `the ETN network` сверяются по сырому тексту:
 * обрамление не оправдывает конкретный id или явное имя сети. Поле пагинации,
 * наоборот, ловится ИМЕННО в обрамлении: `` `offset` `` или ключ JSON — поле
 * контракта (блок 4, пункт 3). Единственное исключение в прозе —
 * {@link PAGINATION_WORD_PROSE_OK}: слово `total` в обороте «a page with a
 * total» называет итог страницы, а не поле (ревизия 15.12.2026).
 *
 * Самопроверка (стандарт `f36a5207`). Логика — чистые функции ниже. На каждую
 * линию включения по данным — своя проверка «линия пуста — красный»
 * (`assertNonEmpty`: массивы — строками, блоки {@link KOSTYAK_ANCHORS} —
 * пустым блоком и пустым списком якорей). На каждую функцию — таблица фикстур
 * «должно краснить»/«должно быть чисто», все фикстуры литеральные: запись
 * линии, у которой есть фикстура, снятая из массива, краснит её. Живая
 * проверка идёт на реальной MCP-сессии тем же способом, что `tools/list` и
 * вызов `etn.guide`, — костяк, заголовок, реестр и тема читаются из
 * production-регистрации, а не из копии текста в тесте.
 *
 * Граница (записана по требованию стандарта): удаление записи линии вместе с
 * её фикстурой неотличимо от «так и было» — это цена табличного сторожа, а не
 * дыра конкретной проверки. Удаление/замена формулировки в `ops.ts`,
 * `ops-catalog.ts` (костяк, заголовок, реестр, тема) краснит живой прогон;
 * удаление записи из линии при живой фикстуре краснит фикстурную таблицу;
 * замена строки `model` в реестре краснит {@link MODEL_LINE_ANCHORS}. Состав
 * якорей ({@link KOSTYAK_ANCHORS}, {@link THEME_ANCHORS}) не пинится
 * пофразово: снятая из линии запись без своей фикстуры просто сужает
 * проверку — вторая половина той же границы.
 * Не удерживается: содержательная верность текста теме-эталону сверх якорей
 * (сверка утверждений — приёмка сущности `d32aabe0`), `when` остальных тем
 * реестра, форма ответа `etn.ops`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolText,
} from './mcp-helpers.js';

// ---------------------------------------------------------------------------
// Линии включения по данным
// ---------------------------------------------------------------------------

/** Якорные формулировки костяка: 12 блоков требования `fa4170e0`. */
const KOSTYAK_ANCHORS: readonly { block: string; anchors: readonly string[] }[] = [
  {
    block: 'сервер и сети',
    anchors: [
      'ETN is a thought-network server',
      'one installation serves many networks',
      'a network is an isolated knowledge base with its own database, members and settings',
      'every call runs in one network',
    ],
  },
  {
    block: 'слои и сессия',
    anchors: [
      'A layer is a copy-on-write branch',
      'the nearest layer wins',
      "A new layer is created only on the user's instruction or on the network's instruction",
      'otherwise work happens in the session layer',
    ],
  },
  {
    block: 'мысль и состав',
    anchors: [
      'A thought is a unit of knowledge',
      'a permanent comment (its content)',
      'chronological comments, attachments and links',
    ],
  },
  {
    block: 'родители и потомки',
    anchors: [
      'parents (incoming) are thoughts the edge comes from',
      'children (outgoing) are thoughts the edge goes to',
    ],
  },
  {
    block: 'тип',
    anchors: ['A type defines filling rules', 'A type is a hint, not a restriction'],
  },
  {
    block: 'свойство',
    anchors: ['A property is an entry of the network registry'],
  },
  {
    block: 'связь = свойство',
    anchors: ['Link = property: direction and side are not specified on write'],
  },
  {
    block: 'состояния',
    anchors: [
      'States: inactivity',
      'the basket is a selection, not a store',
      'layer tombstone',
    ],
  },
  {
    block: 'комментарии',
    anchors: [
      "one permanent comment is the thought's content",
      'chronological comments are a dated journal',
    ],
  },
  {
    block: 'отборы',
    anchors: ['Views are named conditions'],
  },
  {
    block: 'прочие сущности',
    anchors: [
      'Other entities: attachments, tasks, reminders, publications and shelves, activity log, settings, layers',
    ],
  },
  {
    block: 'чтение и запись и отсылка к теме',
    anchors: [
      'tools are facades of domain operations',
      'writing is one transaction with a budget and a layer echo',
      '`etn.guide { topic: "model" }`',
    ],
  },
];

/** Заголовки 11 разделов темы — канон сущности `d32aabe0`, порядок фиксирован. */
const MODEL_HEADINGS: readonly string[] = [
  'Server and networks',
  'Layers and session',
  'Thought and its parts',
  'States',
  'Type as the carrier of filling rules',
  'Properties and links',
  'Views',
  'Ontology and type roles',
  'Comments',
  'Other entities',
  'Reading and writing',
];

/** Смысловые якоря темы (5–7 из `d32aabe0`): устройство, а не перечень слов. */
const THEME_ANCHORS: readonly string[] = [
  'One server installation serves many networks',
  'A new layer is created only on an explicit request from the user or from the network',
  'A thought is a unit of knowledge',
  'A type is a hint, not a restriction',
  'A link is a property: direction and side are not specified on write',
  'Three different mechanisms: inactivity',
  'MCP tools are facades of the same domain operations as REST',
];

/** Имена сетей: явное имя конкретной сети в теме запрещено (без учёта регистра). */
const NETWORK_NAME_DENYLIST: readonly string[] = ['VZ-2', 'test1', 'test-network', 'network-1'];

/** UUID сети: конкретный идентификатор в теме запрещён. */
const NETWORK_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;

/** Явное имя сети ETN запрещено; продуктовое `ETN` (определение, «in ETN») — разрешено. */
const NETWORK_ETN_RE = /\b(?:the ETN network|network ETN)\b/iu;

/** Правила сети: тема описывает устройство, а не порядок работы в конкретной сети. */
const NETWORK_RULE_DENYLIST: readonly string[] = [
  'conventions',
  'network rule',
  "network's rule",
  'network rules',
  'instruction',
  'instructions',
  'network instruction',
  'network instructions',
  'this network requires',
  "this network's",
  'in this network',
  'for this network',
  'follow the network',
  'read the network',
  'read the instructions first',
];

/** Поля контракта пагинации: обратные кавычки или JSON-ключ — нарушение (блок 4). */
const PAGINATION_FIELD_RE =
  /`(?:next_offset|offset|page|total|limit|has_more|cursor|truncated)`|"(?:next_offset|offset|page|total|limit|has_more|cursor|truncated)"\s*:/iu;

/**
 * Слова-денайлисты пагинации краснят и без обвязки. `page` остаётся только в
 * {@link PAGINATION_FIELD_RE}: в прозе это обычное слово.
 */
const PAGINATION_WORD_DENYLIST: readonly string[] = ['next_offset', 'offset', 'total'];

/**
 * Прозаические обороты, где слово линии — не поле контракта (ревизия карточки
 * 15.12.2026): итог страницы описывается обычной речью.
 */
const PAGINATION_WORD_PROSE_OK: readonly RegExp[] = [/\ba page with a total\b/iu];

/** Маркеры процедур: тема — устройство, а не пошаговая инструкция. */
const PROCEDURE_MARKERS: readonly string[] = [
  'read first',
  'start with',
  'step 1',
  'how to',
  'workflow',
  'procedure',
];

/** Заголовок инструмента: новое назначение — модель плюс редкие операции. */
const TOOL_TITLE = 'MCP reference: ETN model and tool guide';

/** Заголовок реестра: модель и редкие операции (ревизия 15.12.2026). */
const REGISTRY_HEADER = '# ETN model and rare operations (etn.ops)';

/** Вступление реестра: модель отдаётся темой, исполнитель — `etn.ops`. */
const REGISTRY_INTRO = 'Model of ETN: `etn.guide { topic: "model" }`';

/** Префикс строки темы модели в реестре. */
const MODEL_REGISTRY_PREFIX = '- **model** — ';

/** Якоря строки `model` в реестре: она называет охват модели. */
const MODEL_LINE_ANCHORS: readonly string[] = ['server and networks', 'reading and writing'];

/** Кириллица: поверхность MCP английская (ADR `daab6ac4`), тема — тоже. */
const CYRILLIC_RE = /[\u0400-\u04FF]/u;

/** Клауза «связь создаётся свойством» — K1: рядом не должно быть direction/side. */
const LINKING_CUE_RE = /\bcreates a link\b/iu;

/** Технические поля направления связи (K1): рядом с `creates a link` — нарушение. */
const TECHNICAL_FIELD_RE = /\b(?:direction|side)\b/iu;

/** Закавыченные и заглавные формы терминов направления (K1). */
const DIRECTION_TERM_VIOLATION_RE =
  /["'](?:parents|children|Parents|Children)["']|\bParents \(incoming\)|\bChildren \(outgoing\)/gu;

/** Канонические термины направления (K1): строчные, кавычки-лапки запрещены. */
const PARENTS_INCOMING_RE = /\bparents`?\s*\(incoming\)/u;
const CHILDREN_OUTGOING_RE = /\bchildren`?\s*\(outgoing\)/u;

// ---------------------------------------------------------------------------
// Чистые функции
// ---------------------------------------------------------------------------

/** Экранировать строку для регулярного выражения. */
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Все совпадения шаблона (шаблон клонируется — состояние `lastIndex` не течёт). */
function allHits(text: string, pattern: RegExp): string[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  return [...text.matchAll(new RegExp(pattern.source, flags))].map((match) => match[0]);
}

/** Слово или фразу — по границе слова, без учёта регистра (дефис — часть слова). */
function phrasePattern(phrase: string): RegExp {
  return new RegExp(`(?<![\\w-])${escapeRegExp(phrase)}(?![\\w-])`, 'iu');
}

/** Сработавшие записи словесной линии: возвращается сама запись, а не флаг. */
function phraseHits(text: string, phrases: readonly string[]): string[] {
  return phrases.filter((phrase) => allHits(text, phrasePattern(phrase)).length > 0);
}

/**
 * Проза без код-идентификаторов: обрамлённое обратными кавычками снимается.
 * Так `type_roles.instructions` и имена полей не краснят словесные линии
 * (ревизия 15.12.2026), а поле контракта по-прежнему ловит
 * {@link paginationFieldHits} — он смотрит ИМЕННО обрамление.
 */
function stripCodeSpans(text: string): string {
  return text.replace(/`[^`\n]*`/gu, ' ');
}

/** Предложения текста: разделители — точка/точка с запятой с пробелом и переводы строк. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.;])\s+|\n+/u).filter((sentence) => sentence.trim() !== '');
}

/** Пропуски костяка: каких блоков и якорей нет в описании. */
function kostyakGaps(description: string): string[] {
  const gaps: string[] = [];
  for (const block of KOSTYAK_ANCHORS) {
    for (const anchor of block.anchors) {
      if (!description.includes(anchor)) gaps.push(`${block.block}: нет якоря «${anchor}»`);
    }
  }
  return gaps;
}

/** K1: канонические термины направления присутствуют (строчные, без кавычек). */
function directionTermPresenceGaps(text: string): string[] {
  const gaps: string[] = [];
  if (!PARENTS_INCOMING_RE.test(text)) gaps.push('нет строчного термина parents (incoming)');
  if (!CHILDREN_OUTGOING_RE.test(text)) gaps.push('нет строчного термина children (outgoing)');
  return gaps;
}

/** K1: запрещённые формы терминов направления — закавыченные и заглавные. */
function directionTermHits(text: string): string[] {
  return allHits(text, DIRECTION_TERM_VIOLATION_RE);
}

/** K1 целиком: канон присутствует, запрещённых форм нет. */
function directionTermGaps(text: string): string[] {
  return [
    ...directionTermPresenceGaps(text),
    ...directionTermHits(text).map((hit) => `закавыченный или заглавный термин направления: ${hit}`),
  ];
}

/** K1: `creates a link` не стоит в одном предложении с `direction`/`side`. */
function linkingCueGaps(text: string): string[] {
  const gaps: string[] = [];
  for (const sentence of sentences(text)) {
    if (LINKING_CUE_RE.test(sentence) && TECHNICAL_FIELD_RE.test(sentence)) {
      gaps.push(`«creates a link» рядом с direction/side: «${sentence.trim()}»`);
    }
  }
  return gaps;
}

/** Заголовок инструмента: прежнее назначение («rare operations») не годится. */
function toolTitleGaps(title: string | undefined): string[] {
  return title === TOOL_TITLE
    ? []
    : [`заголовок инструмента «${title ?? '(нет)'}» не равен «${TOOL_TITLE}»`];
}

/** Реестр: заголовок, вступление, позиция строки `model` до групп действий. */
function registryGaps(registry: string): string[] {
  const gaps: string[] = [];
  const lines = registry.split('\n');
  const header = lines[0] ?? '';
  if (header !== REGISTRY_HEADER) {
    gaps.push(`заголовок реестра «${header}» не равен «${REGISTRY_HEADER}»`);
  }
  if (!registry.includes(REGISTRY_INTRO)) {
    gaps.push('вступление реестра не называет модель и вызов темы');
  }
  const modelLines = lines.filter((line) => line.startsWith(MODEL_REGISTRY_PREFIX));
  if (modelLines.length !== 1) {
    gaps.push(`строка темы model встречается ${modelLines.length} раз (нужна ровно одна)`);
  }
  const modelLine = modelLines[0];
  if (modelLine !== undefined) {
    for (const anchor of MODEL_LINE_ANCHORS) {
      if (!modelLine.includes(anchor)) gaps.push(`строка model не называет «${anchor}»`);
    }
  }
  const firstBullet = lines.find((line) => line.startsWith('- **')) ?? '';
  if (!firstBullet.startsWith(MODEL_REGISTRY_PREFIX)) {
    gaps.push(`первая строка реестра — «${firstBullet}», а не тема model`);
  }
  const firstGroupIndex = lines.findIndex((line) => line.startsWith('## '));
  const modelIndex = lines.findIndex((line) => line.startsWith(MODEL_REGISTRY_PREFIX));
  if (firstGroupIndex !== -1 && (modelIndex === -1 || modelIndex > firstGroupIndex)) {
    gaps.push('строка темы model идёт после групп действий');
  }
  return gaps;
}

/** Заголовки темы: канон `d32aabe0` — каждый ровно один раз и в порядке канона. */
function headingGaps(body: string): string[] {
  const gaps: string[] = [];
  const headings = body.split('\n').filter((line) => line.startsWith('## '));
  for (const expected of MODEL_HEADINGS) {
    const count = headings.filter((line) => line === `## ${expected}`).length;
    if (count !== 1) gaps.push(`раздел «${expected}» встречается ${count} раз (нужен один)`);
  }
  for (let index = 1; index < MODEL_HEADINGS.length; index += 1) {
    const previous = headings.indexOf(`## ${MODEL_HEADINGS[index - 1] ?? ''}`);
    const current = headings.indexOf(`## ${MODEL_HEADINGS[index] ?? ''}`);
    if (previous !== -1 && current !== -1 && current < previous) {
      gaps.push(`раздел «${MODEL_HEADINGS[index]}» стоит раньше предыдущего`);
    }
  }
  for (const line of headings) {
    if (!MODEL_HEADINGS.some((expected) => line === `## ${expected}`)) {
      gaps.push(`неканонический заголовок раздела: «${line}»`);
    }
  }
  return gaps;
}

/** Поля пагинации: обрамлённое обратными кавычками или ключ JSON — нарушение. */
function paginationFieldHits(text: string): string[] {
  return allHits(text, PAGINATION_FIELD_RE);
}

/** Слова пагинации без обвязки: проверяются по прозе, с явным исключением. */
function paginationWordHits(text: string): string[] {
  let prose = stripCodeSpans(text);
  for (const allowed of PAGINATION_WORD_PROSE_OK) {
    prose = prose.replace(new RegExp(allowed.source, 'giu'), ' ');
  }
  return phraseHits(prose, PAGINATION_WORD_DENYLIST);
}

/** Имена и идентификаторы сетей: явное имя конкретной сети запрещено. */
function networkNameGaps(text: string): string[] {
  const gaps: string[] = [];
  for (const hit of phraseHits(stripCodeSpans(text), NETWORK_NAME_DENYLIST)) {
    gaps.push(`имя сети: «${hit}»`);
  }
  for (const hit of allHits(text, NETWORK_ID_RE)) gaps.push(`UUID сети: ${hit}`);
  for (const hit of allHits(text, NETWORK_ETN_RE)) gaps.push(`явное имя сети ETN: «${hit}»`);
  return gaps;
}

/** Маркеры процедур проверяются по прозе: обрамлённый термин — код, а не совет. */
function procedureHits(text: string): string[] {
  return phraseHits(stripCodeSpans(text), PROCEDURE_MARKERS);
}

/** Объём тела темы: один вызов без пагинации, 3 000–50 000 Б. */
function themeSizeGaps(body: string): string[] {
  const gaps: string[] = [];
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes < 3_000) gaps.push(`тело темы ${bytes} Б — меньше 3 000 Б`);
  if (bytes > 50_000) gaps.push(`тело темы ${bytes} Б — больше 50 000 Б`);
  return gaps;
}

/** Смысловые якоря темы присутствуют. */
function themeAnchorGaps(body: string): string[] {
  return THEME_ANCHORS.filter((anchor) => !body.includes(anchor)).map(
    (anchor) => `нет якоря темы «${anchor}»`,
  );
}

/** Запрещённое в теме: сеть, правила сети, процедуры, поля пагинации, не-английский. */
function themeDenyGaps(body: string): string[] {
  const gaps: string[] = [
    ...networkNameGaps(body),
    ...phraseHits(stripCodeSpans(body), NETWORK_RULE_DENYLIST).map(
      (hit) => `правило сети: «${hit}»`,
    ),
    ...paginationFieldHits(body).map((hit) => `поле пагинации: ${hit}`),
    ...paginationWordHits(body).map((hit) => `слово пагинации: «${hit}»`),
    ...procedureHits(body).map((hit) => `маркер процедуры: «${hit}»`),
  ];
  for (const hit of allHits(body, CYRILLIC_RE)) gaps.push(`не английский текст: ${hit}`);
  return gaps;
}

/** Линия включения по данным: пустая линия — красный (стандарт `f36a5207`). */
function assertNonEmpty(lines: readonly string[], name: string): void {
  assert.ok(lines.length > 0, `${name}: линия включения пуста — проверка ничего не удерживает`);
  for (const line of lines) {
    assert.ok(line.trim() !== '', `${name}: пустая запись линии`);
  }
}

// ---------------------------------------------------------------------------
// Фикстуры: «должно краснить» и «должно быть чисто»
// ---------------------------------------------------------------------------

interface DenyFixture {
  /** Образец текста. */
  text: string;
  /** Ожидаемые сработавшие записи линии — точно, без лишних. */
  hits: readonly string[];
}

const NETWORK_NAME_FIXTURES: readonly DenyFixture[] = [
  { text: 'The VZ-2 network stores personal notes.', hits: ['VZ-2'] },
  { text: 'A probe on test1 showed the same.', hits: ['test1'] },
  { text: 'A row of test-network is isolated.', hits: ['test-network'] },
  { text: 'The network-1 row is separate.', hits: ['network-1'] },
  { text: 'ETN is a thought-network server.', hits: [] },
  { text: 'In ETN every call runs in one network.', hits: [] },
];

const NETWORK_RULE_FIXTURES: readonly DenyFixture[] = [
  { text: 'The conventions of a network describe its work.', hits: ['conventions'] },
  { text: 'A network rule may forbid it.', hits: ['network rule'] },
  { text: "A network's rule may forbid it.", hits: ["network's rule"] },
  { text: 'Network rules differ between networks.', hits: ['network rules'] },
  { text: 'An instruction may be long.', hits: ['instruction'] },
  { text: 'Instructions differ between networks.', hits: ['instructions'] },
  { text: 'A network instruction is separate.', hits: ['network instruction', 'instruction'] },
  {
    text: 'Network instructions are separate.',
    hits: ['network instructions', 'instructions'],
  },
  { text: 'This network requires a separate layer.', hits: ['this network requires'] },
  { text: "This network's layer is separate.", hits: ["this network's"] },
  { text: 'Work in this network is isolated.', hits: ['in this network'] },
  { text: 'A layer for this network exists.', hits: ['for this network'] },
  { text: 'Follow the network order.', hits: ['follow the network'] },
  { text: 'Read the network page first.', hits: ['read the network'] },
  {
    text: 'Read the instructions first.',
    hits: ['read the instructions first', 'instructions'],
  },
  { text: 'The network is isolated.', hits: [] },
  { text: '`type_roles.instructions` names the guidance role.', hits: [] },
  {
    text: 'A new layer is created only on an explicit request from the user or from the network.',
    hits: [],
  },
];

const PAGINATION_WORD_FIXTURES: readonly DenyFixture[] = [
  { text: 'The response carries offset and total.', hits: ['offset', 'total'] },
  { text: 'A bare next_offset is a field name.', hits: ['next_offset'] },
  { text: 'The result is a page with a total and a continuation flag.', hits: [] },
  { text: 'The server returns a page.', hits: [] },
  { text: '`total` in backticks is a field, not prose.', hits: [] },
];

const PAGINATION_FIELD_FIXTURES: readonly DenyFixture[] = [
  { text: 'The answer carries `next_offset`.', hits: ['`next_offset`'] },
  { text: 'The answer carries `offset`.', hits: ['`offset`'] },
  { text: 'The answer carries `page`.', hits: ['`page`'] },
  { text: 'The answer carries `total`.', hits: ['`total`'] },
  { text: 'The answer carries `limit`.', hits: ['`limit`'] },
  { text: 'The answer carries `has_more`.', hits: ['`has_more`'] },
  { text: 'The answer carries `cursor`.', hits: ['`cursor`'] },
  { text: 'The answer carries `truncated`.', hits: ['`truncated`'] },
  { text: 'Example: {"next_offset": "abc"}', hits: ['"next_offset":'] },
  { text: 'The server returns a page.', hits: [] },
  { text: 'The result is a page with a total and a continuation flag.', hits: [] },
];

const PROCEDURE_FIXTURES: readonly DenyFixture[] = [
  { text: 'Read first, then act.', hits: ['read first'] },
  { text: 'Start with the model.', hits: ['start with'] },
  { text: 'Step 1: open the layer.', hits: ['step 1'] },
  { text: 'How to write a thought.', hits: ['how to'] },
  { text: 'This workflow is short.', hits: ['workflow'] },
  { text: 'This procedure is short.', hits: ['procedure'] },
  { text: 'The model describes the device.', hits: [] },
];

const NETWORK_ID_FIXTURES: readonly DenyFixture[] = [
  {
    text: 'Network 253431e2-780d-466b-879e-6373f73fbad5 is named directly.',
    hits: ['253431e2-780d-466b-879e-6373f73fbad5'],
  },
  { text: 'A full UUID is required for this call.', hits: [] },
];

const NETWORK_ETN_FIXTURES: readonly DenyFixture[] = [
  { text: 'The theme belongs to the ETN network.', hits: ['the ETN network'] },
  { text: 'A reader may join network ETN.', hits: ['network ETN'] },
  { text: 'ETN is a thought-network server.', hits: [] },
  { text: 'In ETN every call runs in one network.', hits: [] },
  { text: 'The ETN model is complete.', hits: [] },
];

const DIRECTION_TERM_FIXTURES: readonly DenyFixture[] = [
  {
    text: 'parents (incoming) and children (outgoing) are untyped.',
    hits: [],
  },
  {
    text: '`parents` (incoming) are thoughts the edge comes from, `children` (outgoing) are thoughts it goes to.',
    hits: [],
  },
  { text: '"Parents" is a label of the card.', hits: ['"Parents"'] },
  { text: "'children' is a label of the card.", hits: ["'children'"] },
  { text: 'Parents (incoming) are thoughts.', hits: ['Parents (incoming)'] },
  { text: 'children (outgoing) are thoughts.', hits: [] },
];

/** Клауза K1: `rejected` — `creates a link` стоит рядом с direction/side. */
const LINKING_CUE_FIXTURES: readonly { text: string; rejected: boolean }[] = [
  {
    text: 'Filling the property creates a link, the direction comes from the definition.',
    rejected: true,
  },
  {
    text: 'Filling the property creates the link, the direction comes from the definition.',
    rejected: false,
  },
  { text: 'Filling the property creates a link.', rejected: false },
  {
    text: 'Filling the property creates a link, the side is technical.',
    rejected: true,
  },
];

/** Минимальный реестр в production-форме: чистая фикстура. */
const CLEAN_REGISTRY = [
  REGISTRY_HEADER,
  '',
  REGISTRY_INTRO,
  'Full instruction for an action: `etn.guide { topic: "<action>" }`.',
  '',
  `${MODEL_REGISTRY_PREFIX}the ETN model: server and networks, reading and writing`,
  '',
  '## locks',
  '- **locks.acquire** — take a lock',
  '',
  '## Frequent operations — details',
  '- **thoughts.query** — query',
].join('\n');

/** Тело темы из одних канонических заголовков — чистая фикстура. */
const CLEAN_THEME = MODEL_HEADINGS.map((heading) => `## ${heading}\n\nProse.`).join('\n\n');

const KOSTYAK_CLEAN_FIXTURE = KOSTYAK_ANCHORS.flatMap((block) => block.anchors).join(' ');

/** Сверить срабатывания линии с ожидаемым набором. */
function assertDenyLine(
  line: string,
  actual: readonly string[],
  text: string,
  expected: readonly string[],
): void {
  const expectedSorted = [...expected].sort();
  const actualSorted = [...actual].sort();
  assert.deepEqual(
    actualSorted,
    expectedSorted,
    `${line}: «${text}» — ожидалось ${JSON.stringify(expectedSorted)}, получено ${JSON.stringify(actualSorted)}`,
  );
}

// ---------------------------------------------------------------------------
// Самопроверка чистых функций (без нативной сборки — всегда в обычном прогоне)
// ---------------------------------------------------------------------------

describe('guard: самопроверка чистых функций костяка и темы model (608d738d)', () => {
  it('линии включения не пусты: пустая линия — красный (стандарт f36a5207)', () => {
    assertNonEmpty(MODEL_HEADINGS, 'MODEL_HEADINGS');
    assertNonEmpty(THEME_ANCHORS, 'THEME_ANCHORS');
    assertNonEmpty(NETWORK_NAME_DENYLIST, 'NETWORK_NAME_DENYLIST');
    assertNonEmpty(NETWORK_RULE_DENYLIST, 'NETWORK_RULE_DENYLIST');
    assertNonEmpty(PAGINATION_WORD_DENYLIST, 'PAGINATION_WORD_DENYLIST');
    assertNonEmpty(PROCEDURE_MARKERS, 'PROCEDURE_MARKERS');
    assertNonEmpty(MODEL_LINE_ANCHORS, 'MODEL_LINE_ANCHORS');

    // Блоки костяка — та же проверка пустоты: блок без якорей ничего не держит.
    assert.ok(KOSTYAK_ANCHORS.length > 0, 'KOSTYAK_ANCHORS: линия включения пуста');
    for (const block of KOSTYAK_ANCHORS) {
      assert.ok(block.block.trim() !== '', 'KOSTYAK_ANCHORS: пустое имя блока');
      assertNonEmpty(block.anchors, `KOSTYAK_ANCHORS[${block.block}]`);
    }

    // «Линия пуста — красный» — прямое доказательство, а не декларация.
    assert.throws(() => assertNonEmpty([], 'probe'), /линия включения пуста/);
    assert.throws(() => assertNonEmpty(['ok', ''], 'probe'), /пустая запись линии/);
  });

  it('костяк: пропуск любого якоря — красный', () => {
    assert.deepEqual(kostyakGaps(KOSTYAK_CLEAN_FIXTURE), []);

    const gaps = kostyakGaps('ETN is a thought-network server: one installation serves many networks.');
    assert.ok(gaps.some((gap) => gap.startsWith('слои и сессия')), `нет пропуска слоёв: ${gaps.join('; ')}`);
    assert.ok(gaps.some((gap) => gap.startsWith('мысль и состав')), 'нет пропуска мысли');

    const withoutIncoming = KOSTYAK_CLEAN_FIXTURE.replace('parents (incoming)', 'parents');
    assert.ok(
      kostyakGaps(withoutIncoming).some((gap) => gap.includes('parents (incoming)')),
      'снятый якорь направления не краснит',
    );
  });

  it('K1: термины направления — строчные без кавычек, `creates a link` не рядом с direction/side', () => {
    for (const fixture of DIRECTION_TERM_FIXTURES) {
      assertDenyLine(
        'directionTermHits',
        directionTermHits(fixture.text),
        fixture.text,
        fixture.hits,
      );
    }
    assert.deepEqual(
      directionTermPresenceGaps('parents (incoming) and children (outgoing)'),
      [],
    );
    assert.deepEqual(
      directionTermPresenceGaps('`parents` (incoming) and `children` (outgoing)'),
      [],
    );
    assert.ok(
      directionTermPresenceGaps('parents (incoming) are thoughts.').length > 0,
      'пропавший термин children (outgoing) не краснит',
    );

    for (const fixture of LINKING_CUE_FIXTURES) {
      const gaps = linkingCueGaps(fixture.text);
      assert.equal(
        gaps.length > 0,
        fixture.rejected,
        `linkingCueGaps: «${fixture.text}» — ожидалось rejected=${fixture.rejected}, получено ${gaps.join('; ')}`,
      );
    }
  });

  it('имена сетей: каждая запись линии краснит, продукты ETN — чисто', () => {
    for (const fixture of NETWORK_NAME_FIXTURES) {
      assertDenyLine(
        'NETWORK_NAME_DENYLIST',
        phraseHits(stripCodeSpans(fixture.text), NETWORK_NAME_DENYLIST),
        fixture.text,
        fixture.hits,
      );
    }
    for (const fixture of NETWORK_ID_FIXTURES) {
      assertDenyLine(
        'NETWORK_ID_RE',
        allHits(fixture.text, NETWORK_ID_RE),
        fixture.text,
        fixture.hits,
      );
    }
    for (const fixture of NETWORK_ETN_FIXTURES) {
      assertDenyLine(
        'NETWORK_ETN_RE',
        allHits(fixture.text, NETWORK_ETN_RE),
        fixture.text,
        fixture.hits,
      );
    }
    assert.deepEqual(networkNameGaps('ETN is a thought-network server.'), []);
  });

  it('правила сети: каждая запись линии краснит, код-идентификатор — чисто', () => {
    for (const fixture of NETWORK_RULE_FIXTURES) {
      assertDenyLine(
        'NETWORK_RULE_DENYLIST',
        phraseHits(stripCodeSpans(fixture.text), NETWORK_RULE_DENYLIST),
        fixture.text,
        fixture.hits,
      );
    }
    // Обрамлённый код-идентификатор снимается до сверки: тема вправе называть роль.
    assert.deepEqual(phraseHits(stripCodeSpans('`instructions` role'), NETWORK_RULE_DENYLIST), []);
  });

  it('поля пагинации: обрамление краснит, проза о странице — чисто', () => {
    for (const fixture of PAGINATION_FIELD_FIXTURES) {
      assertDenyLine(
        'PAGINATION_FIELD_RE',
        paginationFieldHits(fixture.text),
        fixture.text,
        fixture.hits,
      );
    }
    for (const fixture of PAGINATION_WORD_FIXTURES) {
      assertDenyLine(
        'PAGINATION_WORD_DENYLIST',
        paginationWordHits(fixture.text),
        fixture.text,
        fixture.hits,
      );
    }
    // Пустая линия исключений — красный: слово `total` снова станет запретным в прозе.
    assertNonEmpty(
      PAGINATION_WORD_PROSE_OK.map((pattern) => pattern.source),
      'PAGINATION_WORD_PROSE_OK',
    );
  });

  it('маркеры процедур: каждая запись линии краснит, код и проза — чисто', () => {
    for (const fixture of PROCEDURE_FIXTURES) {
      assertDenyLine(
        'PROCEDURE_MARKERS',
        procedureHits(fixture.text),
        fixture.text,
        fixture.hits,
      );
    }
    assert.deepEqual(procedureHits('The model describes the device.'), []);
  });

  it('заголовок инструмента: прежний «Rare operations reference» — красный', () => {
    assert.deepEqual(toolTitleGaps(TOOL_TITLE), []);
    assert.ok(toolTitleGaps('Rare operations reference').length > 0, 'прежний заголовок не краснит');
    assert.ok(toolTitleGaps(undefined).length > 0, 'отсутствующий заголовок не краснит');
  });

  it('реестр: строка model первой, до групп действий; заголовок и вступление — новые', () => {
    assert.deepEqual(registryGaps(CLEAN_REGISTRY), []);

    const movedAfterGroup = CLEAN_REGISTRY.replace(
      `${MODEL_REGISTRY_PREFIX}the ETN model: server and networks, reading and writing\n\n`,
      '',
    ).replace('## Frequent operations', `${MODEL_REGISTRY_PREFIX}model\n\n## Frequent operations`);
    const movedGaps = registryGaps(movedAfterGroup);
    assert.ok(
      movedGaps.includes('строка темы model идёт после групп действий'),
      `позиция после групп не поймана: ${movedGaps.join('; ')}`,
    );

    const withoutModel = CLEAN_REGISTRY.replace(
      `${MODEL_REGISTRY_PREFIX}the ETN model: server and networks, reading and writing\n\n`,
      '',
    );
    assert.ok(
      registryGaps(withoutModel).some((gap) => gap.includes('встречается 0 раз')),
      'пропавшая строка model не поймана',
    );

    const oldHeader = CLEAN_REGISTRY.replace(REGISTRY_HEADER, '# Rare operations reference');
    assert.ok(
      registryGaps(oldHeader).some((gap) => gap.startsWith('заголовок реестра')),
      'прежний заголовок реестра не пойман',
    );

    const withoutIntro = CLEAN_REGISTRY.replace(REGISTRY_INTRO, 'Model of ETN.');
    assert.ok(
      registryGaps(withoutIntro).some((gap) => gap.includes('вступление реестра')),
      'прежнее вступление не поймано',
    );
  });

  it('тема: 11 заголовков канона — дословно, по одному разу, в порядке', () => {
    assert.deepEqual(headingGaps(CLEAN_THEME), []);

    const withoutViews = CLEAN_THEME.replace(`## Views\n\nProse.\n\n`, '');
    assert.ok(
      headingGaps(withoutViews).some((gap) => gap.includes('раздел «Views» встречается 0 раз')),
      'пропавший раздел не пойман',
    );

    const duplicated = `${CLEAN_THEME}\n\n## States\n\nProse.`;
    assert.ok(
      headingGaps(duplicated).some((gap) => gap.includes('раздел «States» встречается 2 раз')),
      'дубль раздела не пойман',
    );

    const swapped = CLEAN_THEME.replace('## Comments', '## Probe').replace(
      '## Other entities',
      '## Comments',
    ).replace('## Probe', '## Other entities');
    assert.ok(
      headingGaps(swapped).some((gap) => gap.includes('стоит раньше предыдущего')),
      'нарушенный порядок не пойман',
    );

    const extra = `${CLEAN_THEME}\n\n## Appendix\n\nProse.`;
    assert.ok(
      headingGaps(extra).some((gap) => gap.includes('неканонический заголовок')),
      'лишний раздел не пойман',
    );
  });

  it('тема: объём 3 000–50 000 Б и смысловые якоря', () => {
    assert.ok(themeSizeGaps('short').length > 0, 'короткое тело не краснит');
    assert.ok(themeSizeGaps('x'.repeat(50_001)).length > 0, 'превышение 50 000 Б не краснит');
    assert.deepEqual(themeSizeGaps('x'.repeat(3_000)), []);
    assert.deepEqual(themeSizeGaps('x'.repeat(50_000)), []);

    assert.ok(themeAnchorGaps('Prose.').length > 0, 'отсутствие якорей темы не краснит');
    const cleanAnchors = THEME_ANCHORS.join(' ');
    assert.deepEqual(themeAnchorGaps(cleanAnchors), []);
  });

  it('тема: денайлисты и английский текст', () => {
    assert.deepEqual(themeDenyGaps(CLEAN_THEME), []);

    const redCases: readonly { text: string; needle: string }[] = [
      { text: `${CLEAN_THEME}\n\nSee VZ-2.`, needle: 'имя сети: «VZ-2»' },
      { text: `${CLEAN_THEME}\n\nRead the instructions first.`, needle: 'правило сети' },
      { text: `${CLEAN_THEME}\n\nThe answer carries \`offset\`.`, needle: 'поле пагинации' },
      { text: `${CLEAN_THEME}\n\nA bare offset is a field.`, needle: 'слово пагинации' },
      { text: `${CLEAN_THEME}\n\nHow to write.`, needle: 'маркер процедуры' },
      { text: `${CLEAN_THEME}\n\nТема модели.`, needle: 'не английский текст' },
      { text: `${CLEAN_THEME}\n\nThe theme belongs to the ETN network.`, needle: 'явное имя сети ETN' },
    ];
    for (const red of redCases) {
      const gaps = themeDenyGaps(red.text);
      assert.ok(
        gaps.some((gap) => gap.includes(red.needle)),
        `нарушение «${red.needle}» не поймано: ${gaps.join('; ')}`,
      );
    }

    // Явное исключение ревизии 15.12.2026: проза об итоге страницы — не поле.
    assert.deepEqual(
      themeDenyGaps('The result is a page with a total and a continuation flag.'),
      [],
    );
  });
});

// ---------------------------------------------------------------------------
// Живая проверка: production-регистрация MCP (как tools/list и вызов etn.guide)
// ---------------------------------------------------------------------------

describe('guard: костяк и тема model справочника etn.guide (608d738d)', { skip: !nativeAvailable() }, () => {
  it('костяк, заголовок, реестр и тема соответствуют контракту', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { tools } = await handle.client.listTools();
        const guide = tools.find((tool) => tool.name === 'etn.guide');
        assert.ok(guide !== undefined, 'etn.guide отсутствует в tools/list');

        assert.deepEqual(
          toolTitleGaps((guide as { title?: string }).title),
          [],
          'заголовок инструмента не называет новое назначение',
        );
        assert.deepEqual(
          kostyakGaps(guide.description ?? ''),
          [],
          'костяк модели неполон в описании etn.guide',
        );
        assert.deepEqual(
          directionTermGaps(guide.description ?? ''),
          [],
          'K1: термины направления в описании разошлись с каноном',
        );
        assert.deepEqual(
          linkingCueGaps(guide.description ?? ''),
          [],
          'K1: «creates a link» стоит рядом с direction/side',
        );

        const registry = toolText(await handle.client.callTool({ name: 'etn.guide', arguments: {} }));
        assert.deepEqual(registryGaps(registry), [], 'реестр etn.guide разошёлся с контрактом');

        const themeResult = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'model' },
        });
        assert.equal(themeResult.isError, undefined, toolText(themeResult));
        const body = toolText(themeResult);
        assert.deepEqual(headingGaps(body), [], 'заголовки разделов темы разошлись с каноном');
        assert.deepEqual(themeAnchorGaps(body), [], 'смысловые якоря темы пропали');
        assert.deepEqual(themeSizeGaps(body), [], 'объём тела темы вне 3 000–50 000 Б');
        assert.deepEqual(themeDenyGaps(body), [], 'тема учит правилам сети, процедурам или пагинации');
        assert.deepEqual(directionTermGaps(body), [], 'K1: термины направления в теме');
        assert.deepEqual(linkingCueGaps(body), [], 'K1: «creates a link» рядом с direction/side');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});
