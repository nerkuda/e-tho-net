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
 *    прямых и типографских кавычек, а также заглавных форм нет; формулировка
 *    `creates a link` не стоит в одном предложении с `direction`/`side`.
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
 * {@link PROCEDURE_MARKERS}. Имена сетей, UUID и оборот `the ETN network`
 * сверяются по СЫРОМУ тексту: обрамление обратными кавычками не оправдывает
 * `VZ-2`, `test1` или явное имя сети. Линии правил сети, маркеров процедур и
 * слов пагинации сверяются по прозе, из которой сняты ТОЛЬКО код-подобные
 * спаны ({@link isCodeLikeSpan}: `snake_case`, `dot.notation`, `camelCase`,
 * `UPPER_SNAKE`): так тема называет роль `type_roles.instructions`, не нарушая
 * запрет. Поле пагинации, наоборот, ловится ИМЕННО в обрамлении:
 * `` `offset` `` или ключ JSON — поле контракта (блок 4, пункт 3). Исключение
 * в прозе — `total` только в конструкции «page … total» (with a total / whose
 * total / total is; {@link PAGINATION_WORD_PROSE_OK}), а не в любом предложении
 * со словом `page`.
 *
 * Самопроверка (стандарт `f36a5207`). Логика — чистые функции ниже. На каждую
 * линию включения по данным — своя проверка «линия пуста — красный»
 * (`assertNonEmpty`: массивы — строками, блоки {@link KOSTYAK_ANCHORS} —
 * пустым блоком и пустым списком якорей). У каждой ПРОВЕРЯЮЩЕЙ функции есть
 * таблица литеральных фикстур «должно краснить»/«должно быть чисто»: входы
 * таблиц записаны в файле заново, а не выведены из линий включения, поэтому
 * порча линии краснит фикстуру, а не подстраивает её. Таблицы:
 * `KOSTYAK_FIXTURES`, `DIRECTION_TERM_PRESENCE_FIXTURES`,
 * `DIRECTION_TERM_FIXTURES`, `DIRECTION_TERM_GAPS_FIXTURES`,
 * `LINKING_CUE_FIXTURES`, `NETWORK_NAME_FIXTURES`, `NETWORK_ID_FIXTURES`,
 * `NETWORK_ETN_FIXTURES`, `NETWORK_RULE_FIXTURES`, `PAGINATION_FIELD_FIXTURES`,
 * `PAGINATION_WORD_FIXTURES`, `PROCEDURE_FIXTURES`, `CODE_SPAN_FIXTURES`,
 * `TOOL_TITLE_FIXTURES`, `REGISTRY_FIXTURES`, `HEADING_FIXTURES`,
 * `THEME_SIZE_FIXTURES`, `THEME_ANCHOR_FIXTURES`, `THEME_DENY_FIXTURES`.
 * Композиция `directionTermGaps` проверяется своей таблицей, а не только
 * частями; `networkNameGaps` проверяется тремя таблицами (имена, UUID, явное
 * имя ETN), которые цикл конкатенирует. `isCodeLikeSpan` удерживается
 * `CODE_SPAN_FIXTURES`.
 * Вспомогательные функции без фикстурных таблиц — `escapeRegExp`, `allHits`,
 * `phrasePattern`, `phraseHits`, `stripCodeSpans`, `sentences`; хелперы
 * `assertDenyLine`/`assertGapLine` имеют прямой самотест (`assert.throws` на
 * несовпадение и ложное «чисто»), поэтому no-op хелпера краснит прогон. Живая
 * проверка идёт на реальной
 * MCP-сессии тем же способом, что `tools/list` и вызов `etn.guide`, — костяк,
 * заголовок, реестр и тема читаются из production-регистрации, а не из копии
 * текста в тесте.
 *
 * Удаление записи линии вместе с её фикстурой краснит якорь скелета и тексты
 * `it` — табличный сторож держит пару по существу. Удаление/замена
 * формулировки в `ops.ts`, `ops-catalog.ts` (костяк, заголовок, реестр, тема)
 * краснит живой прогон; удаление записи из линии при живой фикстуре краснит
 * фикстурную таблицу; замена строки `model` в реестре краснит
 * {@link MODEL_LINE_ANCHORS}. Состав якорей ({@link KOSTYAK_ANCHORS},
 * {@link THEME_ANCHORS}) не пинится пофразово: снятая пара «запись линии +
 * фикстура» краснит якоря; согласованное сужение с пересчётом хешей — открытая
 * граница 2.
 * Не удерживается: содержательная верность текста теме-эталону сверх якорей
 * (сверка утверждений — приёмка сущности `d32aabe0`), `when` остальных тем
 * реестра, форма ответа `etn.ops`.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';

import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolText,
} from './mcp-helpers.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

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
 * Исключение прозы (блок 4, ревизия 15.12.2026): `total` — итог страницы только
 * в конструкции «страница … итог»: `page with a total`, `page whose total`,
 * `page … total is`. Само слово `page` не оправдывает: «The page response
 * returns a total field.» — нарушение. Поле контракта `total` (обрамление или
 * JSON-ключ) ловит {@link PAGINATION_FIELD_RE}.
 */
const PAGINATION_WORD_PROSE_OK =
  /\bpage\b[^.!?;]*\b(?:with (?:a|the) total|whose total|total (?:is|of))\b/iu;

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

/**
 * Закавыченные (прямые и типографские кавычки) и заглавные формы терминов
 * направления (K1). Кавычки вокруг голого термина и вокруг полного оборота
 * `parents (incoming)` одинаково запрещены; типографские — не оправдание.
 */
const DIRECTION_TERM_VIOLATION_RE =
  /["'“”„«»](?:parents|children|Parents|Children)(?:\s*\((?:incoming|outgoing)\))?["'“”„«»]|\bParents \(incoming\)|\bChildren \(outgoing\)/gu;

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
 * Код-подобный спан: идентификатор или поле — `snake_case`, `dot.notation`,
 * `camelCase`, `UPPER_SNAKE`. Только такой спан считается кодом (ревизия
 * 15.12.2026): обрамлённое имя сети (`VZ-2`, `test1`) кодом не является.
 */
const CODE_LIKE_SPAN_RE =
  /^(?:[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z0-9_.]+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*)$/u;

/** Спан — код-идентификатор или поле, а не проза. */
function isCodeLikeSpan(span: string): boolean {
  return CODE_LIKE_SPAN_RE.test(span.trim());
}

/**
 * Проза без код-подобных спанов: снимаются только идентификаторы и поля
 * (см. {@link isCodeLikeSpan}). Так `type_roles.instructions` и имена полей не
 * краснят словесные линии (ревизия 15.12.2026), а обрамлённое имя сети
 * остаётся для сверки — имя сети проверяет только {@link networkNameGaps}, и
 * тот читает сырой текст. Поле контракта по-прежнему ловит
 * {@link paginationFieldHits} — он смотрит ИМЕННО обрамление.
 */
function stripCodeSpans(text: string): string {
  return text.replace(/`([^`\n]*)`/gu, (span: string, content: string) =>
    isCodeLikeSpan(content) ? ' ' : span,
  );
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

/**
 * Слова пагинации: проверяются по прозе. `total` — итог страницы, если в том же
 * предложении говорится о странице ({@link PAGINATION_WORD_PROSE_OK}); поле
 * контракта ловит {@link paginationFieldHits} независимо от прозы.
 */
function paginationWordHits(text: string): string[] {
  const prose = stripCodeSpans(text);
  const hits: string[] = [];
  for (const word of PAGINATION_WORD_DENYLIST) {
    const pattern = phrasePattern(word);
    const offending = sentences(prose).some((sentence) => {
      if (!pattern.test(sentence)) return false;
      const proseTotal = word === 'total' && PAGINATION_WORD_PROSE_OK.test(sentence);
      return !proseTotal;
    });
    if (offending) hits.push(word);
  }
  return hits;
}

/** Имена и идентификаторы сетей: явное имя конкретной сети запрещено. */
function networkNameGaps(text: string): string[] {
  const gaps: string[] = [];
  // Имена сетей читаются по СЫРОМУ тексту: обрамление не оправдывает `VZ-2`.
  for (const hit of phraseHits(text, NETWORK_NAME_DENYLIST)) {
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

/**
 * Фикстура функции, возвращающей пропуски: ожидаемые подстроки.
 * Пустой список — пропусков быть не должно (точное равенство `[]`).
 */
interface GapFixture {
  text: string;
  expected: readonly string[];
}

/**
 * Три таблицы линий `networkNameGaps` — имена, UUID, явное имя ETN; цикл
 * фикстур конкатенирует их. Обрамление обратными кавычками не оправдывает ни
 * одну из них (ревизия 15.12.2026): линия читает сырой текст.
 */
const NETWORK_NAME_FIXTURES: readonly GapFixture[] = [
  { text: 'The VZ-2 network stores personal notes.', expected: ['имя сети: «VZ-2»'] },
  { text: 'A probe on test1 showed the same.', expected: ['имя сети: «test1»'] },
  { text: 'A row of test-network is isolated.', expected: ['имя сети: «test-network»'] },
  { text: 'The network-1 row is separate.', expected: ['имя сети: «network-1»'] },
  // Обрамление обратными кавычками имя сети не оправдывает.
  { text: 'See `VZ-2`.', expected: ['имя сети: «VZ-2»'] },
  { text: 'See `test1`.', expected: ['имя сети: «test1»'] },
  // Код-идентификатор — не имя сети; имена читаются по сырому тексту.
  { text: 'The code span `type_roles.instructions` is not a name.', expected: [] },
  { text: 'ETN is a thought-network server.', expected: [] },
  { text: 'In ETN every call runs in one network.', expected: [] },
];

const NETWORK_ID_FIXTURES: readonly GapFixture[] = [
  {
    text: 'Network 253431e2-780d-466b-879e-6373f73fbad5 is named directly.',
    expected: ['UUID сети: 253431e2-780d-466b-879e-6373f73fbad5'],
  },
  // Обрамление не оправдывает UUID: линия читает сырой текст.
  {
    text: 'See `253431e2-780d-466b-879e-6373f73fbad5`.',
    expected: ['UUID сети: 253431e2-780d-466b-879e-6373f73fbad5'],
  },
  // UUID в верхнем регистре ловится тем же шаблоном `/iu`.
  {
    text: 'Network 253431E2-780D-466B-879E-6373F73FBAD5 is named directly.',
    expected: ['UUID сети: 253431E2-780D-466B-879E-6373F73FBAD5'],
  },
  { text: 'A full UUID is required for this call.', expected: [] },
];

const NETWORK_ETN_FIXTURES: readonly GapFixture[] = [
  {
    text: 'The theme belongs to the ETN network.',
    expected: ['явное имя сети ETN: «the ETN network»'],
  },
  {
    text: 'A reader may join network ETN.',
    expected: ['явное имя сети ETN: «network ETN»'],
  },
  // Обрамление не оправдывает явное имя ETN: линия читается по сырому тексту.
  {
    text: 'The theme belongs to `the ETN network`.',
    expected: ['явное имя сети ETN: «the ETN network»'],
  },
  { text: 'ETN is a thought-network server.', expected: [] },
  { text: 'In ETN every call runs in one network.', expected: [] },
  { text: 'The ETN model is complete.', expected: [] },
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
  // Одиночное слово в кавычках — не код-идентификатор: запрет действует.
  { text: 'A bare `instructions` word is prose.', hits: ['instructions'] },
  {
    text: 'A new layer is created only on an explicit request from the user or from the network.',
    hits: [],
  },
];

const PAGINATION_WORD_FIXTURES: readonly DenyFixture[] = [
  { text: 'The response carries offset and total.', hits: ['offset', 'total'] },
  { text: 'A bare next_offset is a field name.', hits: ['next_offset'] },
  // `total` — итог страницы, если предложение говорит о странице; парафраз допустим.
  { text: 'The result is a page with a total and a continuation flag.', hits: [] },
  { text: 'The reply is a page whose total is the item count.', hits: [] },
  // «Страница» сама по себе не оправдывает: только конструкция «page … total».
  { text: 'The page response returns a total field.', hits: ['total'] },
  { text: 'The total is computed by the server.', hits: ['total'] },
  { text: 'The server returns a page.', hits: [] },
  // Обрамление слово пагинации не оправдывает: линия краснит и без обвязки.
  { text: '`total` in backticks is still a contract field.', hits: ['total'] },
  // Код-идентификатор снимается до сверки слов: поле ловит PAGINATION_FIELD_RE.
  { text: '`next_offset` is code; the field line owns it.', hits: [] },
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
  // Типографские кавычки — тот же запрет, что и прямые.
  { text: 'The “Parents” label is a card label.', hits: ['“Parents”'] },
  { text: 'The «children» label is a card label.', hits: ['«children»'] },
  { text: 'The „Parents“ label is a card label.', hits: ['„Parents“'] },
  // Кавычки вокруг полного оборота — тоже запрещённая форма.
  { text: 'The “parents (incoming)” phrase is canonical.', hits: ['“parents (incoming)”'] },
  { text: 'The «children (outgoing)» phrase is canonical.', hits: ['«children (outgoing)»'] },
  { text: 'Parents (incoming) are thoughts.', hits: ['Parents (incoming)'] },
  { text: 'children (outgoing) are thoughts.', hits: [] },
];

/** K1: канонические термины направления присутствуют (состав, не нарушения). */
const DIRECTION_TERM_PRESENCE_FIXTURES: readonly GapFixture[] = [
  { text: 'parents (incoming) and children (outgoing) are untyped.', expected: [] },
  { text: '`parents` (incoming) and `children` (outgoing) are untyped.', expected: [] },
  { text: 'Only parents (incoming) are named here.', expected: ['children (outgoing)'] },
];

/** Композиция K1: канон присутствует и запрещённых форм нет — обе половины. */
const DIRECTION_TERM_GAPS_FIXTURES: readonly GapFixture[] = [
  { text: 'parents (incoming) and children (outgoing) are untyped.', expected: [] },
  {
    text: 'parents (incoming) and children (outgoing) are untyped. "Parents" is a label.',
    expected: ['закавыченный или заглавный термин направления'],
  },
  { text: 'Only parents (incoming) are named here.', expected: ['children (outgoing)'] },
];

/** Код-подобный спан: только он снимается до сверки словесных линий. */
const CODE_SPAN_FIXTURES: readonly { span: string; code: boolean }[] = [
  { span: 'type_roles.instructions', code: true },
  { span: 'next_offset', code: true },
  { span: 'table_of_contents', code: true },
  { span: 'hasMore', code: true },
  { span: 'ATTACHMENT_FILE_MAX_BYTES', code: true },
  { span: 'VZ-2', code: false },
  { span: 'test1', code: false },
  { span: 'network-1', code: false },
  { span: 'test-network', code: false },
  { span: 'instructions', code: false },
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

/** Минимальный реестр в production-форме: литеральная положительная фикстура. */
const CLEAN_REGISTRY = [
  '# ETN model and rare operations (etn.ops)',
  '',
  'Model of ETN: `etn.guide { topic: "model" }`',
  'Full instruction for an action: `etn.guide { topic: "<action>" }`.',
  '',
  '- **model** — the ETN model: server and networks, reading and writing',
  '',
  '## locks',
  '- **locks.acquire** — take a lock',
  '',
  '## Frequent operations — details',
  '- **thoughts.query** — query',
].join('\n');

/** Фикстуры реестра: литеральные варианты, а не производные от констант. */
const REGISTRY_FIXTURES: readonly GapFixture[] = [
  { text: CLEAN_REGISTRY, expected: [] },
  {
    // Строка model уехала после группы действий.
    text: [
      '# ETN model and rare operations (etn.ops)',
      '',
      'Model of ETN: `etn.guide { topic: "model" }`',
      '',
      '## locks',
      '- **locks.acquire** — take a lock',
      '- **model** — the ETN model: server and networks, reading and writing',
    ].join('\n'),
    expected: ['после групп действий'],
  },
  {
    // Строки model нет вовсе.
    text: [
      '# ETN model and rare operations (etn.ops)',
      '',
      'Model of ETN: `etn.guide { topic: "model" }`',
      '',
      '## locks',
      '- **locks.acquire** — take a lock',
    ].join('\n'),
    expected: ['встречается 0 раз'],
  },
  {
    // Прежний заголовок реестра.
    text: [
      '# Rare operations reference',
      '',
      'Model of ETN: `etn.guide { topic: "model" }`',
      '',
      '- **model** — the ETN model: server and networks, reading and writing',
      '',
      '## locks',
      '- **locks.acquire** — take a lock',
    ].join('\n'),
    expected: ['заголовок реестра'],
  },
  {
    // Вступление не называет модель и вызов темы.
    text: [
      '# ETN model and rare operations (etn.ops)',
      '',
      'Model of ETN.',
      '',
      '- **model** — the ETN model: server and networks, reading and writing',
      '',
      '## locks',
      '- **locks.acquire** — take a lock',
    ].join('\n'),
    expected: ['вступление реестра'],
  },
  {
    // Строка model не называет охват.
    text: [
      '# ETN model and rare operations (etn.ops)',
      '',
      'Model of ETN: `etn.guide { topic: "model" }`',
      '',
      '- **model** — the ETN model',
      '',
      '## locks',
      '- **locks.acquire** — take a lock',
    ].join('\n'),
    expected: ['строка model не называет'],
  },
  {
    // Строка model называет только первую половину охвата: якоря проверяются
    // поэлементно, а не одним флагом «строка есть».
    text: [
      '# ETN model and rare operations (etn.ops)',
      '',
      'Model of ETN: `etn.guide { topic: "model" }`',
      '',
      '- **model** — the ETN model: server and networks',
      '',
      '## locks',
      '- **locks.acquire** — take a lock',
    ].join('\n'),
    expected: ['строка model не называет «reading and writing»'],
  },
  {
    // Другой буллет стоит раньше model, хотя model ещё до групп действий:
    // правило «model — первая строка реестра» проверяется отдельно.
    text: [
      '# ETN model and rare operations (etn.ops)',
      '',
      'Model of ETN: `etn.guide { topic: "model" }`',
      '',
      '- **locks.acquire** — take a lock',
      '- **model** — the ETN model: server and networks, reading and writing',
      '',
      '## locks',
      '- **locks.list** — list locks',
    ].join('\n'),
    expected: ['первая строка реестра'],
  },
  {
    // Дубль строки model.
    text: [
      CLEAN_REGISTRY,
      '- **model** — another model line',
    ].join('\n'),
    expected: ['встречается 2 раз'],
  },
];

/** Тело темы из заголовков: литеральный список задаёт фикстура, не линия. */
function themeBody(headings: readonly string[]): string {
  return headings.map((heading) => `## ${heading}\n\nProse.`).join('\n\n');
}

/** Канон заголовков — литеральная копия для фикстур, независимая от линии. */
const CANON_HEADINGS_FIXTURE: readonly string[] = [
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

const CLEAN_THEME = themeBody(CANON_HEADINGS_FIXTURE);

/** Порядок нарушен: Comments после Other entities. */
const SWAPPED_HEADINGS_FIXTURE: readonly string[] = [
  'Server and networks',
  'Layers and session',
  'Thought and its parts',
  'States',
  'Type as the carrier of filling rules',
  'Properties and links',
  'Views',
  'Ontology and type roles',
  'Other entities',
  'Comments',
  'Reading and writing',
];

const HEADING_FIXTURES: readonly GapFixture[] = [
  { text: CLEAN_THEME, expected: [] },
  {
    text: themeBody(CANON_HEADINGS_FIXTURE.filter((heading) => heading !== 'Views')),
    expected: ['раздел «Views» встречается 0 раз'],
  },
  {
    text: `${CLEAN_THEME}\n\n## States\n\nProse.`,
    expected: ['раздел «States» встречается 2 раз'],
  },
  { text: themeBody(SWAPPED_HEADINGS_FIXTURE), expected: ['стоит раньше предыдущего'] },
  {
    text: `${CLEAN_THEME}\n\n## Appendix\n\nProse.`,
    expected: ['неканонический заголовок'],
  },
];

/** Литеральный текст со всеми якорями костяка — положительная фикстура. */
const KOSTYAK_CLEAN_TEXT = [
  'ETN is a thought-network server: one installation serves many networks; a network is an isolated knowledge base with its own database, members and settings; every call runs in one network.',
  "A layer is a copy-on-write branch; the nearest layer wins. A new layer is created only on the user's instruction or on the network's instruction; otherwise work happens in the session layer.",
  'A thought is a unit of knowledge: a permanent comment (its content), chronological comments, attachments and links.',
  'Every edge is untyped: parents (incoming) are thoughts the edge comes from, children (outgoing) are thoughts the edge goes to.',
  'A type defines filling rules. A type is a hint, not a restriction.',
  'A property is an entry of the network registry.',
  'Link = property: direction and side are not specified on write.',
  'States: inactivity, deletion marks and layer tombstones; the basket is a selection, not a store; layer tombstone.',
  "one permanent comment is the thought's content; chronological comments are a dated journal.",
  'Other entities: attachments, tasks, reminders, publications and shelves, activity log, settings, layers.',
  'Views are named conditions with a criterion tree; a result page carries a total.',
  'Writing mechanics: tools are facades of domain operations; writing is one transaction with a budget and a layer echo; a reader opens `etn.guide { topic: "model" }`.',
].join('\n');

const KOSTYAK_FIXTURES: readonly GapFixture[] = [
  { text: KOSTYAK_CLEAN_TEXT, expected: [] },
  {
    text: 'ETN is a thought-network server: one installation serves many networks.',
    expected: ['слои и сессия', 'мысль и состав'],
  },
  {
    text: 'A thought is a unit of knowledge; children (outgoing) are thoughts the edge goes to.',
    expected: ['parents (incoming)'],
  },
];

const TOOL_TITLE_FIXTURES: readonly { title: string | undefined; expected: readonly string[] }[] = [
  { title: 'MCP reference: ETN model and tool guide', expected: [] },
  { title: 'Rare operations reference', expected: ['не равен'] },
  { title: undefined, expected: ['(нет)'] },
];

const THEME_SIZE_FIXTURES: readonly GapFixture[] = [
  { text: 'short', expected: ['меньше 3 000 Б'] },
  { text: 'x'.repeat(2_999), expected: ['меньше 3 000 Б'] },
  { text: 'x'.repeat(3_000), expected: [] },
  { text: 'x'.repeat(50_000), expected: [] },
  { text: 'x'.repeat(50_001), expected: ['больше 50 000 Б'] },
];

const THEME_ANCHOR_FIXTURES: readonly GapFixture[] = [
  {
    text: 'One server installation serves many networks. A new layer is created only on an explicit request from the user or from the network. A thought is a unit of knowledge. A type is a hint, not a restriction. A link is a property: direction and side are not specified on write. Three different mechanisms: inactivity. MCP tools are facades of the same domain operations as REST.',
    expected: [],
  },
  {
    text: 'Prose.',
    expected: [
      'One server installation serves many networks',
      'A new layer is created only on an explicit request',
      'A thought is a unit of knowledge',
      'A type is a hint, not a restriction',
      'A link is a property: direction and side are not specified on write',
      'Three different mechanisms: inactivity',
      'MCP tools are facades of the same domain operations as REST',
    ],
  },
];

/** Нарушения в теме: добавка к чистому телу и игла диагностики. */
const THEME_DENY_FIXTURES: readonly { text: string; needle: string }[] = [
  { text: `${CLEAN_THEME}\n\nSee VZ-2.`, needle: 'имя сети: «VZ-2»' },
  { text: `${CLEAN_THEME}\n\nSee \`VZ-2\`.`, needle: 'имя сети: «VZ-2»' },
  { text: `${CLEAN_THEME}\n\nRead the instructions first.`, needle: 'правило сети' },
  { text: `${CLEAN_THEME}\n\nThe answer carries \`offset\`.`, needle: 'поле пагинации' },
  { text: `${CLEAN_THEME}\n\nA bare offset is a field.`, needle: 'слово пагинации' },
  { text: `${CLEAN_THEME}\n\nHow to write.`, needle: 'маркер процедуры' },
  { text: `${CLEAN_THEME}\n\nТема модели.`, needle: 'не английский текст' },
  {
    text: `${CLEAN_THEME}\n\nThe theme belongs to the ETN network.`,
    needle: 'явное имя сети ETN',
  },
  // Обрамление не оправдывает ни явное имя ETN, ни UUID сети.
  {
    text: `${CLEAN_THEME}\n\nSee \`the ETN network\`.`,
    needle: 'явное имя сети ETN',
  },
  {
    text: `${CLEAN_THEME}\n\nNetwork 253431e2-780d-466b-879e-6373f73fbad5.`,
    needle: 'UUID сети',
  },
];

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

/**
 * Сверить пропуски функции с фикстурой: пустой `expected` — пропусков нет
 * (точное `[]`); иначе каждая подстрока обязана быть среди пропусков.
 */
function assertGapLine(
  name: string,
  actual: readonly string[],
  text: string,
  expected: readonly string[],
): void {
  const label = text.length > 120 ? `${text.slice(0, 117)}…` : text;
  if (expected.length === 0) {
    assert.deepEqual(actual, [], `${name}: «${label}» — ожидалось чисто: ${actual.join('; ')}`);
    return;
  }
  for (const needle of expected) {
    assert.ok(
      actual.some((gap) => gap.includes(needle)),
      `${name}: «${label}» — нет пропуска «${needle}»: ${actual.join('; ')}`,
    );
  }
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

  it('хелперы сверки: несовпадение и ложное «чисто» краснят', () => {
    // assertDenyLine: и лишнее срабатывание, и пропущенное обязаны краснить.
    assert.throws(() => assertDenyLine('probe', ['x'], 't', ['y']), /probe/);
    assert.throws(() => assertDenyLine('probe', [], 't', ['y']), /probe/);
    // assertGapLine: непустые пропуски при ожидании «чисто» и отсутствие нужного.
    assert.throws(() => assertGapLine('probe', ['пропуск'], 't', []), /probe/);
    assert.throws(() => assertGapLine('probe', [], 't', ['нет такого']), /probe/);
    // Совпавшие наборы — не красный.
    assert.doesNotThrow(() => assertDenyLine('probe', ['a', 'b'], 't', ['b', 'a']));
    assert.doesNotThrow(() => assertGapLine('probe', [], 't', []));
  });

  it('костяк: пропуск любого якоря — красный', () => {
    for (const fixture of KOSTYAK_FIXTURES) {
      assertGapLine('kostyakGaps', kostyakGaps(fixture.text), fixture.text, fixture.expected);
    }
  });

  it('K1: термины направления — строчные без кавычек, `creates a link` не рядом с direction/side', () => {
    for (const fixture of DIRECTION_TERM_PRESENCE_FIXTURES) {
      assertGapLine(
        'directionTermPresenceGaps',
        directionTermPresenceGaps(fixture.text),
        fixture.text,
        fixture.expected,
      );
    }
    for (const fixture of DIRECTION_TERM_FIXTURES) {
      assertDenyLine(
        'directionTermHits',
        directionTermHits(fixture.text),
        fixture.text,
        fixture.hits,
      );
    }
    // Композиция: обе половины K1 держатся вместе — усечение не остаётся зелёным.
    for (const fixture of DIRECTION_TERM_GAPS_FIXTURES) {
      assertGapLine('directionTermGaps', directionTermGaps(fixture.text), fixture.text, fixture.expected);
    }

    for (const fixture of LINKING_CUE_FIXTURES) {
      const gaps = linkingCueGaps(fixture.text);
      assert.equal(
        gaps.length > 0,
        fixture.rejected,
        `linkingCueGaps: «${fixture.text}» — ожидалось rejected=${fixture.rejected}, получено ${gaps.join('; ')}`,
      );
    }
  });

  it('имена сетей: одна функция networkNameGaps держит имена, UUID и явное имя ETN', () => {
    // Все три линии проверяются через композицию, а не частями: удаление
    // UUID-ветки или ветки ETN внутри networkNameGaps красит фикстуру.
    for (const fixture of [
      ...NETWORK_NAME_FIXTURES,
      ...NETWORK_ID_FIXTURES,
      ...NETWORK_ETN_FIXTURES,
    ]) {
      assertGapLine('networkNameGaps', networkNameGaps(fixture.text), fixture.text, fixture.expected);
    }
    assert.deepEqual(networkNameGaps('ETN is a thought-network server.'), []);
    // Обрамлённые имя сети и явное имя ETN краснят полную проверку.
    assert.ok(
      networkNameGaps('See `VZ-2`.').some((gap) => gap.includes('VZ-2')),
      'обрамлённое имя сети не поймано networkNameGaps',
    );
    assert.ok(
      networkNameGaps('See `the ETN network`.').some((gap) => gap.includes('явное имя сети ETN')),
      'обрамлённое явное имя ETN не поймано networkNameGaps',
    );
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
  });

  it('код-подобные спаны: снимаются только идентификаторы и поля (ревизия 15.12.2026)', () => {
    for (const fixture of CODE_SPAN_FIXTURES) {
      assert.equal(
        isCodeLikeSpan(fixture.span),
        fixture.code,
        `isCodeLikeSpan: «${fixture.span}» — ожидалось ${fixture.code}`,
      );
    }
    // Имя сети в обрамлении не код: сторож обязан его видеть (правка круга 1).
    assert.deepEqual(phraseHits(stripCodeSpans('See `VZ-2`.'), NETWORK_NAME_DENYLIST), ['VZ-2']);
    assert.deepEqual(phraseHits(stripCodeSpans('See `test1`.'), NETWORK_NAME_DENYLIST), ['test1']);
    // Код-идентификатор снимается: роль инструкций не краснит правило сети.
    assert.deepEqual(
      phraseHits(stripCodeSpans('`type_roles.instructions` role'), NETWORK_RULE_DENYLIST),
      [],
    );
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
    assertNonEmpty([PAGINATION_WORD_PROSE_OK.source], 'PAGINATION_WORD_PROSE_OK');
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
    for (const fixture of TOOL_TITLE_FIXTURES) {
      assertGapLine(
        'toolTitleGaps',
        toolTitleGaps(fixture.title),
        fixture.title ?? '',
        fixture.expected,
      );
    }
  });

  it('реестр: строка model первой, до групп действий; заголовок и вступление — новые', () => {
    for (const fixture of REGISTRY_FIXTURES) {
      assertGapLine('registryGaps', registryGaps(fixture.text), fixture.text, fixture.expected);
    }
  });

  it('тема: 11 заголовков канона — дословно, по одному разу, в порядке', () => {
    for (const fixture of HEADING_FIXTURES) {
      assertGapLine('headingGaps', headingGaps(fixture.text), fixture.text, fixture.expected);
    }
  });

  it('тема: объём 3 000–50 000 Б и смысловые якоря', () => {
    for (const fixture of THEME_SIZE_FIXTURES) {
      assertGapLine('themeSizeGaps', themeSizeGaps(fixture.text), fixture.text, fixture.expected);
    }
    for (const fixture of THEME_ANCHOR_FIXTURES) {
      assertGapLine(
        'themeAnchorGaps',
        themeAnchorGaps(fixture.text),
        fixture.text,
        fixture.expected,
      );
    }
  });

  it('тема: денайлисты и английский текст', () => {
    assert.deepEqual(themeDenyGaps(CLEAN_THEME), []);

    for (const fixture of THEME_DENY_FIXTURES) {
      const gaps = themeDenyGaps(fixture.text);
      assert.ok(
        gaps.some((gap) => gap.includes(fixture.needle)),
        `нарушение «${fixture.needle}» не поймано: ${gaps.join('; ')}`,
      );
    }

    // Исключение блока 4: `total` в предложении о странице — не поле.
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
        assert.deepEqual(
          networkNameGaps(guide.description ?? ''),
          [],
          'описание etn.guide называет сеть, UUID или явное имя ETN',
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
        assert.deepEqual(
          networkNameGaps(body),
          [],
          'тема называет сеть, UUID или явное имя ETN',
        );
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

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '02b2ede972916319';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения не пусты: пустая линия — красный (стандарт f36a5207)', hash: '8157efd5bacab948' },
  { name: 'хелперы сверки: несовпадение и ложное «чисто» краснят', hash: '66ccf34173dc9ac7' },
  { name: 'костяк: пропуск любого якоря — красный', hash: 'cde5a8b746c195ed' },
  { name: 'K1: термины направления — строчные без кавычек, `creates a link` не рядом с direction/side', hash: '79997f15529608de' },
  { name: 'имена сетей: одна функция networkNameGaps держит имена, UUID и явное имя ETN', hash: '5391617b4c2dffc2' },
  { name: 'правила сети: каждая запись линии краснит, код-идентификатор — чисто', hash: '48e45da6aba9019c' },
  { name: 'код-подобные спаны: снимаются только идентификаторы и поля (ревизия 15.12.2026)', hash: '9893e9ba06e14ce5' },
  { name: 'поля пагинации: обрамление краснит, проза о странице — чисто', hash: 'f93b2e68e4e4cb13' },
  { name: 'маркеры процедур: каждая запись линии краснит, код и проза — чисто', hash: '02962fad38af781e' },
  { name: 'заголовок инструмента: прежний «Rare operations reference» — красный', hash: '400e1971fa291e47' },
  { name: 'реестр: строка model первой, до групп действий; заголовок и вступление — новые', hash: 'b30084a715251eb3' },
  { name: 'тема: 11 заголовков канона — дословно, по одному разу, в порядке', hash: '10f55a48cd0f47ff' },
  { name: 'тема: объём 3 000–50 000 Б и смысловые якоря', hash: '2bf8a924930dc26d' },
  { name: 'тема: денайлисты и английский текст', hash: '6d3dcf86073e1bd5' },
  { name: 'костяк, заголовок, реестр и тема соответствуют контракту', hash: '94f94980f4431780' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
