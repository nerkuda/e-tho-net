/**
 * Сторож: контрактные формулировки в описаниях MCP-инструментов.
 *
 * Аудит 0.14.1 показал систематический дефект: фактическое поведение
 * инструмента уже расширено, а `description` в `tools/list` об этом молчит —
 * агент планирует вызов по неполному контракту и делает ложные выводы
 * (ошибки d47e5ba3, feb520de, 1eaf36df, 6ff9749f, 8a87586d). Класс повторяемый:
 * те же формулировки живут в трёх местах (код, MCP-описание, тема `etn.guide`),
 * и при правке поведения легко забыть про описание.
 *
 * Сторож фиксирует только те фразы, которые несут смысл контракта (параметр,
 * семантика совпадения, исключение из выдачи), а не дословную редакцию:
 * переформулировка допустима, потеря смысла — нет.
 *
 * Проверка идёт по реально рекламируемому каталогу (`tools/list`), а не по
 * исходникам: агент видит именно его. Правило действует вместе со сторожем
 * (AGENTS.md §2 п.5).
 *
 * Самопроверка (стандарт f36a5207). Логика — чистые функции `phraseGaps`,
 * `anchorListProblems`, `listPairViolations`, `caseExecutionViolations`;
 * фикстуры «должно краснить / должно быть чисто» — таблицы `PHRASE_FIXTURES`,
 * `ANCHOR_LIST_FIXTURES`, `PAIR_FIXTURES`, `COUNTER_FIXTURES` с одним
 * `countedAssert` на кейс и проверкой счётчика выполненных проверок; перечень
 * фикстур сверяется двусторонне с `PHRASE_FIXTURE_REGISTRY`. Существующие
 * `it` идут через общие `assertMentions`/`phraseGaps`; для нового правила
 * `etn.comments.update` (8e34b02f) линия `COMMENTS_UPDATE_ANCHORS` проверяется
 * ещё и независимым чтением `server/src/mcp/tools/comments.ts`; тема
 * `comments.delete` (314c427f) держит линию `COMMENTS_DELETE_ANCHORS` и
 * запрет упоминать `attachments`; контракт пустых строк на стыках секций
 * `comments.edit` (d6344da2) держат линии `COMMENTS_EDIT_ANCHORS` и
 * `COMMENTS_EDIT_GUIDE_ANCHORS`. Якорный блок
 * `self-source-anchors` держит тексты всех `it` и скелет файла; пересчёт —
 * `npm run guard:anchors -- server/tests/guard-mcp-description-contracts.test.ts`.
 * Граница: таблицы фикстур не дублируют прежние списки фраз — они
 * удержаны живым `tools/list` и якорями `it`. Снятие кейса `PHRASE_FIXTURES`
 * вместе с его строкой `PHRASE_FIXTURE_REGISTRY` (и пересчётом якорей)
 * неотличимо от исходного файла — граница только для пары «кейс + строка
 * линии»; по отдельности каждая половина краснит (проба M15 верификатора).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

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

/** Карточка инструмента из `tools/list`: описание и имена свойств схемы. */
interface ToolCard {
  description: string;
  inputProperties: string[];
}

/** Инструменты из `tools/list` по имени. */
async function toolCards(): Promise<Map<string, ToolCard>> {
  const ctx = await buildMcpContext();
  try {
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      const { tools } = await handle.client.listTools();
      return new Map(
        tools.map((t) => {
          const schema = t.inputSchema as { properties?: Record<string, unknown> };
          return [
            t.name,
            {
              description: t.description ?? '',
              inputProperties: Object.keys(schema.properties ?? {}),
            },
          ];
        }),
      );
    } finally {
      await handle.close();
    }
  } finally {
    await closeMcpContext(ctx);
  }
}

/** Описания инструментов из `tools/list` по имени. */
async function toolDescriptions(): Promise<Map<string, string>> {
  const cards = await toolCards();
  return new Map([...cards].map(([name, card]) => [name, card.description]));
}

/**
 * Тексты тем справочника `etn.guide` по имени. Тема — второй носитель
 * контракта редких действий: `etn.ops` рекламирует только имя действия, а
 * `when`/`effects`/`errors` агент читает темой гайда.
 */
async function guideTexts(topics: string[]): Promise<Map<string, string>> {
  const ctx = await buildMcpContext();
  try {
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      const out = new Map<string, string>();
      for (const topic of topics) {
        const res = await handle.client.callTool({ name: 'etn.guide', arguments: { topic } });
        assert.equal(res.isError, undefined, `etn.guide { topic: "${topic}" }: ${toolText(res)}`);
        out.set(topic, toolText(res));
      }
      return out;
    } finally {
      await handle.close();
    }
  } finally {
    await closeMcpContext(ctx);
  }
}

/** Описание инструмента; отсутствие инструмента — провал сторожа. */
function descriptionOf(all: Map<string, string>, name: string): string {
  const description = all.get(name);
  assert.ok(description !== undefined, `инструмент ${name} отсутствует в tools/list`);
  return description;
}

/** Описания MCP-шаблонов ресурсов из `resources/templates/list` по имени. */
async function resourceTemplateDescriptions(): Promise<Map<string, string>> {
  const ctx = await buildMcpContext();
  try {
    const handle = await connectMcpClient(ctx, ctx.adminKey);
    try {
      const { resourceTemplates } = await handle.client.listResourceTemplates();
      return new Map(resourceTemplates.map((t) => [t.name, t.description ?? '']));
    } finally {
      await handle.close();
    }
  } finally {
    await closeMcpContext(ctx);
  }
}

// ---------------------------------------------------------------------------
// Самопроверка детектора (стандарт f36a5207)
// ---------------------------------------------------------------------------

/** Якорные фразы `etn.comments.update` (0.17.3, ошибка 8e34b02f). */
const COMMENTS_UPDATE_ANCHORS: readonly string[] = [
  '`changes.targets`',
  'apply to chronological entries only',
  'the full new owner list as thought ids',
  'first is primary',
  '`[]` re-attaches to HOME',
  'Returns { id, version, targets }',
];

/** Источник описаний `etn.comments.update` и `etn.comments.edit` — для независимой сверки чтения. */
const COMMENTS_TOOL_SOURCE_URL = new URL('../src/mcp/tools/comments.ts', import.meta.url);

/** Якорные фразы темы `comments.delete` (0.17.3, ошибка 314c427f). */
const COMMENTS_DELETE_ANCHORS: readonly string[] = [
  'with its targets',
  'and its targets',
];

/** Якорные фразы контракта пустых строк `etn.comments.edit` (0.17.3, ошибка d6344da2). */
const COMMENTS_EDIT_ANCHORS: readonly string[] = [
  '`replace_section` makes `text` the whole section body, unchanged EXCEPT for normalizations',
  'empty lines right after the heading',
  'empty line before the next heading',
  'invents no separator',
  'only if `text` carries it',
  '`append`/`prepend` join through one empty line',
  'etn.guide { topic: "comments.edit" }',
];

/** Якорные фразы контракта пустых строк в теме `comments.edit` (0.17.3, ошибка d6344da2). */
const COMMENTS_EDIT_GUIDE_ANCHORS: readonly string[] = [
  'Section separators are NOT invented',
  'exists only if the body itself has it',
  'including empty lines right',
  'after the heading AND the empty line before the next heading',
  'a leading empty line is kept, a trailing empty line is kept',
];

/** Чистый детектор: фразы линии, которых нет в тексте описания. */
function phraseGaps(description: string, phrases: readonly string[]): string[] {
  return phrases.filter((phrase) => !description.includes(phrase));
}

/** Линия включения по данным: пустая линия и пустой якорь — нарушения. */
function anchorListProblems(phrases: readonly string[]): string[] {
  const problems: string[] = [];
  if (phrases.length === 0) problems.push('линия якорей пуста');
  for (const phrase of phrases) {
    if (phrase.trim().length === 0) problems.push('пустой якорь');
  }
  return problems;
}

/** Двусторонняя сверка перечней: расхождение в любую сторону и пустота. */
function listPairViolations(left: readonly string[], right: readonly string[]): string[] {
  const violations: string[] = [];
  if (left.length === 0) violations.push('левая линия пуста');
  if (right.length === 0) violations.push('правая линия пуста');
  for (const name of left) {
    if (!right.includes(name)) violations.push(`только слева: ${name}`);
  }
  for (const name of right) {
    if (!left.includes(name)) violations.push(`только справа: ${name}`);
  }
  return violations;
}

/** Счётчик выполненных проверок: ноль проверок — нарушение. */
function caseExecutionViolations(executed: number): string[] {
  return executed > 0 ? [] : ['кейс не выполнил ни одной проверки'];
}

let selfCheckAssertions = 0;

/** assert с Proxy-счётчиком: каждый вызов увеличивает число проверок. */
const countedAssert: typeof assert = new Proxy(assert, {
  apply(target, thisArg, args) {
    selfCheckAssertions += 1;
    return Reflect.apply(target, thisArg, args);
  },
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver);
    if (typeof value !== 'function') return value;
    return (...args: unknown[]) => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
}) as typeof assert;

interface PhraseFixture {
  name: string;
  description: string;
  phrases: readonly string[];
  expectedMissing: readonly string[];
}

const PHRASE_FIXTURES: readonly PhraseFixture[] = [
  {
    name: 'чисто: все якорные фразы в описании',
    description:
      'Patch any comment by `comment_id` — last-write-wins per field. `valid_from`/`valid_to` apply to chronological entries only. `changes.targets` — chronological only: the full new owner list as thought ids, first is primary, `[]` re-attaches to HOME. Returns { id, version, targets }.',
    phrases: COMMENTS_UPDATE_ANCHORS,
    expectedMissing: [],
  },
  {
    name: 'красный: снята фраза «first is primary» (M3)',
    description:
      'Patch any comment by `comment_id` — last-write-wins per field. `valid_from`/`valid_to` apply to chronological entries only. `changes.targets` — chronological only: the full new owner list as thought ids, `[]` re-attaches to HOME. Returns { id, version, targets }.',
    phrases: COMMENTS_UPDATE_ANCHORS,
    expectedMissing: ['first is primary'],
  },
  {
    // Уникальный якорь: «chronological only» есть и в фразе про changes.targets,
    // поэтому потеря «only» в «entries only» ловится только полной фразой.
    name: 'красный: снято «only» в «entries only» (8e34b02f)',
    description:
      'Patch any comment by `comment_id` — last-write-wins per field. `valid_from`/`valid_to` apply to chronological entries. `changes.targets` — chronological only: the full new owner list as thought ids, first is primary, `[]` re-attaches to HOME. Returns { id, version, targets }.',
    phrases: COMMENTS_UPDATE_ANCHORS,
    expectedMissing: ['apply to chronological entries only'],
  },
  {
    name: 'чисто: якоря comments.delete в теме гайда',
    description:
      '# comments.delete\n\ndelete a comment (permanent or chronological) with its targets\n\n## Effects\ndeletes the comment and its targets, event `comment.deleted`.',
    phrases: COMMENTS_DELETE_ANCHORS,
    expectedMissing: [],
  },
  {
    name: 'красный: снята фраза «with its targets» (314c427f)',
    description:
      '# comments.delete\n\ndelete a comment (permanent or chronological)\n\n## Effects\ndeletes the comment and its targets, event `comment.deleted`.',
    phrases: COMMENTS_DELETE_ANCHORS,
    expectedMissing: ['with its targets'],
  },
  {
    name: 'красный: снята фраза «and its targets» (314c427f)',
    description:
      '# comments.delete\n\ndelete a comment (permanent or chronological) with its targets\n\n## Effects\ndeletes the comment, event `comment.deleted`.',
    phrases: COMMENTS_DELETE_ANCHORS,
    expectedMissing: ['and its targets'],
  },
  {
    name: 'чисто: контракт пустых строк comments.edit в описании инструмента',
    description:
      '`replace_section` makes `text` the whole section body, unchanged EXCEPT for normalizations: empty lines right after the heading and the empty line before the next heading are part of it — the server invents no separator, it exists only if `text` carries it. `append`/`prepend` join through one empty line. Details — `etn.guide { topic: "comments.edit" }`.',
    phrases: COMMENTS_EDIT_ANCHORS,
    expectedMissing: [],
  },
  {
    name: 'красный: снята фраза «invents no separator» (d6344da2)',
    description:
      '`replace_section` makes `text` the whole section body, unchanged EXCEPT for normalizations: empty lines right after the heading and the empty line before the next heading are part of it, it exists only if `text` carries it. `append`/`prepend` join through one empty line. Details — `etn.guide { topic: "comments.edit" }`.',
    phrases: COMMENTS_EDIT_ANCHORS,
    expectedMissing: ['invents no separator'],
  },
  {
    name: 'чисто: контракт пустых строк comments.edit в теме гайда',
    description:
      '# comments.edit — edit a comment by parts\n\nSection separators are NOT invented: an empty line between a body and the next heading exists only if the body itself has it.\n\nIn the source the body is everything after the heading line, including empty lines right after the heading AND the empty line before the next heading (if any). a leading empty line is kept, a trailing empty line is kept.',
    phrases: COMMENTS_EDIT_GUIDE_ANCHORS,
    expectedMissing: [],
  },
  {
    name: 'красный: снята фраза «Section separators are NOT invented» (d6344da2)',
    description:
      '# comments.edit — edit a comment by parts\n\nAn empty line between a body and the next heading exists only if the body itself has it. In the source the body is everything after the heading line, including empty lines right after the heading AND the empty line before the next heading (if any). a leading empty line is kept, a trailing empty line is kept.',
    phrases: COMMENTS_EDIT_GUIDE_ANCHORS,
    expectedMissing: ['Section separators are NOT invented'],
  },
  {
    name: 'красный: пустое описание — отсутствуют все фразы',
    description: '',
    phrases: ['`changes.targets`', 'first is primary'],
    expectedMissing: ['`changes.targets`', 'first is primary'],
  },
];

const PHRASE_FIXTURE_REGISTRY: readonly string[] = [
  'чисто: все якорные фразы в описании',
  'красный: снята фраза «first is primary» (M3)',
  'красный: снято «only» в «entries only» (8e34b02f)',
  'чисто: якоря comments.delete в теме гайда',
  'красный: снята фраза «with its targets» (314c427f)',
  'красный: снята фраза «and its targets» (314c427f)',
  'чисто: контракт пустых строк comments.edit в описании инструмента',
  'красный: снята фраза «invents no separator» (d6344da2)',
  'чисто: контракт пустых строк comments.edit в теме гайда',
  'красный: снята фраза «Section separators are NOT invented» (d6344da2)',
  'красный: пустое описание — отсутствуют все фразы',
];

const ANCHOR_LIST_FIXTURES: readonly {
  name: string;
  phrases: readonly string[];
  expected: readonly string[];
}[] = [
  { name: 'пустая линия — красный', phrases: [], expected: ['линия якорей пуста'] },
  { name: 'пустой якорь — красный', phrases: ['ok', '  '], expected: ['пустой якорь'] },
  { name: 'непустая линия — чисто', phrases: ['ok', '`changes.targets`'], expected: [] },
];

const PAIR_FIXTURES: readonly {
  name: string;
  left: readonly string[];
  right: readonly string[];
  expected: readonly string[];
}[] = [
  { name: 'оба перечня совпадают — чисто', left: ['a', 'b'], right: ['a', 'b'], expected: [] },
  {
    name: 'строка линии без кейса — красный',
    left: ['a'],
    right: ['a', 'b'],
    expected: ['только справа: b'],
  },
  {
    name: 'кейс без строки линии — красный',
    left: ['a', 'b'],
    right: ['a'],
    expected: ['только слева: b'],
  },
  {
    name: 'пустая линия — красный',
    left: [],
    right: ['a'],
    expected: ['левая линия пуста', 'только справа: a'],
  },
  {
    name: 'пустой реестр — красный',
    left: ['a'],
    right: [],
    expected: ['правая линия пуста', 'только слева: a'],
  },
];

const COUNTER_FIXTURES: readonly {
  name: string;
  executed: number;
  expected: readonly string[];
}[] = [
  {
    name: 'нулевое число проверок — красный',
    executed: 0,
    expected: ['кейс не выполнил ни одной проверки'],
  },
  { name: 'одна проверка — чисто', executed: 1, expected: [] },
];

/**
 * Прогон фикстурной таблицы: на кейс — один countedAssert, затем проверка,
 * что кейс действительно выполнил хотя бы одну проверку (снятие ассерта —
 * красный, а не зелёный).
 */
function runFixtureTable<T extends { name: string }>(
  label: string,
  cases: readonly T[],
  actualOf: (fixture: T) => readonly string[],
  expectedOf: (fixture: T) => readonly string[],
): void {
  const failures: string[] = [];
  for (const fixture of cases) {
    const before = selfCheckAssertions;
    const actual = actualOf(fixture);
    const expected = expectedOf(fixture);
    countedAssert.deepEqual(
      actual,
      expected,
      `${label} «${fixture.name}»: ожидали ${JSON.stringify(expected)}, получили ${JSON.stringify(actual)}`,
    );
    const executed = selfCheckAssertions - before;
    const executionProblems = caseExecutionViolations(executed);
    if (executionProblems.length > 0) {
      failures.push(`${label} «${fixture.name}»: ${executionProblems.join('; ')}`);
    }
  }
  selfCheckAssertions += 1;
  assert.deepEqual(failures, [], `${label}: нарушения самопроверки:\n${failures.join('\n')}`);
}

describe('самопроверка: детектор якорей и фикстуры', () => {
  it('самопроверка: фикстуры детектора и линии включения краснят и чистят по таблицам', () => {
    runFixtureTable(
      'PHRASE_FIXTURES',
      PHRASE_FIXTURES,
      (fixture) => phraseGaps(fixture.description, fixture.phrases),
      (fixture) => fixture.expectedMissing,
    );
    runFixtureTable(
      'ANCHOR_LIST_FIXTURES',
      ANCHOR_LIST_FIXTURES,
      (fixture) => anchorListProblems(fixture.phrases),
      (fixture) => fixture.expected,
    );
  });

  it('самопроверка: двусторонняя сверка перечней и счётчик проверок', () => {
    runFixtureTable(
      'PAIR_FIXTURES',
      PAIR_FIXTURES,
      (fixture) => listPairViolations(fixture.left, fixture.right),
      (fixture) => fixture.expected,
    );
    runFixtureTable(
      'COUNTER_FIXTURES',
      COUNTER_FIXTURES,
      (fixture) => caseExecutionViolations(fixture.executed),
      (fixture) => fixture.expected,
    );
  });

  it('самопроверка: перечни фикстур и реестр согласованы, линия якорей не пуста', () => {
    const before = selfCheckAssertions;
    const names = PHRASE_FIXTURES.map((fixture) => fixture.name);
    const pairViolations = listPairViolations(names, PHRASE_FIXTURE_REGISTRY);
    countedAssert.deepEqual(
      pairViolations,
      [],
      `PHRASE_FIXTURES ↔ PHRASE_FIXTURE_REGISTRY: ${pairViolations.join('; ')}`,
    );
    const lineProblems = anchorListProblems(COMMENTS_UPDATE_ANCHORS);
    countedAssert.deepEqual(
      lineProblems,
      [],
      `COMMENTS_UPDATE_ANCHORS: ${lineProblems.join('; ')}`,
    );
    const deleteLineProblems = anchorListProblems(COMMENTS_DELETE_ANCHORS);
    countedAssert.deepEqual(
      deleteLineProblems,
      [],
      `COMMENTS_DELETE_ANCHORS: ${deleteLineProblems.join('; ')}`,
    );
    const editLineProblems = anchorListProblems(COMMENTS_EDIT_ANCHORS);
    countedAssert.deepEqual(
      editLineProblems,
      [],
      `COMMENTS_EDIT_ANCHORS: ${editLineProblems.join('; ')}`,
    );
    const editGuideLineProblems = anchorListProblems(COMMENTS_EDIT_GUIDE_ANCHORS);
    countedAssert.deepEqual(
      editGuideLineProblems,
      [],
      `COMMENTS_EDIT_GUIDE_ANCHORS: ${editGuideLineProblems.join('; ')}`,
    );
    const executed = selfCheckAssertions - before;
    const executionProblems = caseExecutionViolations(executed);
    selfCheckAssertions += 1;
    assert.deepEqual(
      executionProblems,
      [],
      `самопроверка перечней: ${executionProblems.join('; ')}`,
    );
  });
});

/** Каждая фраза обязана присутствовать в описании. */
function assertMentions(description: string, name: string, phrases: readonly string[]): void {
  const lineProblems = anchorListProblems(phrases);
  assert.deepEqual(
    lineProblems,
    [],
    `${name}: линия якорей пуста или содержит пустой якорь: ${lineProblems.join('; ')}`,
  );
  const missing = phraseGaps(description, phrases);
  assert.deepEqual(
    missing,
    [],
    `${name}: описание потеряло контрактные формулировки: ${missing.join(' | ')}\n---\n${description}`,
  );
}

describe('guard: MCP — описания несут контрактные формулировки', { skip: !nativeAvailable() }, () => {
  it('etn.chronicle.query документирует keywords/keyword_scope и *-синонимы (d47e5ba3)', async () => {
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.chronicle.query');
    assertMentions(description, 'etn.chronicle.query', [
      '`keywords`',
      '`keyword_scope`',
      '§6.10',
      '`*`-synonym',
    ]);
  });

  it('etn.instructions: ROOT only — нет ДРУГОЙ инструкции среди родителей (feb520de)', async () => {
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.instructions');
    assertMentions(description, 'etn.instructions', [
      'INSTRUCTION among structural parents',
      'sections/catalogues',
      // 0.14.1 (задача 54573522): keywords-режим корневой фильтр не применяет —
      // под-инструкции находятся keywords или scope:"all" (instructions-service.ts).
      'of ALL instructions incl. sub-instructions',
    ]);
    assert.ok(
      !description.includes('no untyped parent link'),
      `etn.instructions: вернулась вводящая в заблуждение формулировка «no untyped parent link»\n---\n${description}`,
    );
  });

  it('etn.thoughts.find_duplicates перечисляет четвёртый тир — stored *-синоним (1eaf36df)', async () => {
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.thoughts.find_duplicates');
    assertMentions(description, 'etn.thoughts.find_duplicates', [
      'stored `*`-synonym',
      'WHOLE term',
      'word boundaries',
      '`matched_on: "synonym"`',
      '`matched_synonym`',
    ]);
  });

  it('etn.thoughts.query: direction стороны и эхо имени со стороной (39e75e8f)', async () => {
    // 0.17.2 (требование 39e75e8f): агент подбирает сторону свойства-связи по
    // описанию. Потеря описанием `direction`/эха вернёт класс «поведение
    // расширено — описание молчит» (ловушка имени, ошибка d651d0a4).
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.thoughts.query');
    assertMentions(description, 'etn.thoughts.query', [
      '`direction: out|in`',
      'forward — source, reverse — target',
      'symmetric name reads both sides',
      '`{input, id, name, side, other_name}`',
    ]);
  });

  it('etn.thoughts.query: NOT_FOUND для плоских имён, только id в ast-листьях, unresolved — только ast-токены (6ff9749f, 54573522)', async () => {
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.thoughts.query');
    assertMentions(description, 'etn.thoughts.query', [
      'an unknown name in flat fields — `NOT_FOUND`',
      '`ast` leaf values — ids only',
      'are not resolved and silently do not match',
      '`ast` token → an empty page and `unresolved`',
    ]);
    // «Пустая страница и `unresolved`» — корректная семантика ТОЛЬКО для
    // ast-токенов (проба: `$thought.id` → hits: [], unresolved: […]): для
    // плоских имён ответ — `NOT_FOUND`, поля `unresolved` нет. Сторож запрещает
    // вернуть формулировку БЕЗ привязки к ast-токенам, но не блокирует
    // корректную клаузу (задача 54573522); семантика `views.run` — свой сторож
    // ниже, её проверка не расширяется.
    const phrase = 'an empty page and `unresolved`';
    const scopedPhrase = '`ast` token → an empty page and `unresolved`';
    const occurrences = description.split(phrase).length - 1;
    const scopedOccurrences = description.split(scopedPhrase).length - 1;
    assert.equal(
      occurrences,
      scopedOccurrences,
      `etn.thoughts.query: «${phrase}» допустимо только с привязкой к ast-токенам ` +
        `(плоские имена дают NOT_FOUND) — найдено ${occurrences} упоминаний, ` +
        `из них в корректной форме ${scopedOccurrences}\n---\n${description}`,
    );
  });

  it('etn.thoughts.query: спуск in_subtree_of — ВСЕ активные связи, структурный — link_filter (953e60e1)', async () => {
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.thoughts.query');
    // Ошибка 953e60e1: агент по умолчанию получил 129 компонентов вместо
    // пустого структурного поддерева — формулировка «directed descendants»
    // молчала о том, что спуск идёт по всем активным связям. Описание обязано
    // называть и умолчание, и структурную опцию: правка текста не должна
    // потеряться в будущих сжатиях прозы.
    assertMentions(description, 'etn.thoughts.query', [
      'ALL active links by default',
      '`link_filter { include_structural: true }`',
    ]);
  });

  it('etn.thoughts.get/resolve: компактная карточка и словарь описаний свойств (68e7d0ed)', async () => {
    const all = await toolDescriptions();
    // 0.17.2: описание — единственный носитель контракта карточки для агента,
    // поэтому сжатие прозы не должно потерять ни одной новой опоры.
    assertMentions(descriptionOf(all, 'etn.thoughts.get'), 'etn.thoughts.get', [
      'one row per link-property name',
      '`meta.incoming_count`/`outgoing_count`',
      'first sentence of the registry description',
      '`view: "full"` — legacy shape',
    ]);
    assertMentions(descriptionOf(all, 'etn.thoughts.resolve'), 'etn.thoughts.resolve', [
      'one row per link-property name',
      '`property_descriptions` — property descriptions once per response',
      '`view: "full"` restores the legacy shape',
    ]);
  });

  it('etn.views.run: якорная мысль исключается из выдачи и total (8a87586d)', async () => {
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.views.run');
    assertMentions(description, 'etn.views.run', [
      '`thought_id` is excluded from the result and `total`',
      '`etn.thoughts.get`',
      // 0.14.1 (задача 54573522): `total` корректируется только когда якорь
      // попал на страницу (REST-спека c989a4e2) — оговорка обязательна.
      '`total` decreases only if the anchor fell on the page',
    ]);
  });

  it('etn.thoughts.write: `ref` новой мысли — на уровне элемента thoughts[], не внутри thought (f87ca85d)', async () => {
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.thoughts.write');
    assertMentions(description, 'etn.thoughts.write', [
      'at the `thoughts[]` item level',
      '`{ "ref": "a", "thought": { "title": "…" } }`',
    ]);
    // Прежняя формулировка «блок `thought` … он ОБЯЗАН нести локальный `ref`»
    // читалась как «ref лежит внутри блока» и разошлась со схемой: два живых
    // вызова упали на VALIDATION_ERROR (f87ca85d). Сторож не пускает её назад.
    assert.ok(
      !description.includes('the `thought` block MUST carry a local `ref`'),
      `etn.thoughts.write: вернулась формулировка «ref внутри блока thought»\n---\n${description}`,
    );
  });

  it('etn.thoughts.write: ADD по умолчанию, эхо added[]/removed[] и target-in-basket (cd67777c)', async () => {
    // Ревизия 12.12.2026 (ADR cebe580f): `properties` для свойства-связи —
    // ADD, снятие/замена — только явными блоками; ответ обязан называть
    // `added[]`/`removed[]`, а replace по корзинному ребру — `target-in-basket`.
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.thoughts.write');
    assertMentions(description, 'etn.thoughts.write', [
      'For a link property `properties` is ADD',
      '`properties_remove`',
      '`properties_replace`',
      '`added[]`',
      '`removed[]`',
      // Ревизия 15.12.2026 (замечание верификатора): сжатие прозы съело
      // «is rejected with» и оставило голое «— `reason: target-in-basket`» —
      // предложение перестало говорить, что replace ОТКЛОНЯЕТСЯ. Якорь
      // держит именно эту формулировку, а не слово рядом с `VALIDATION_ERROR`.
      'in the basket is rejected with',
      '`reason: target-in-basket`',
      '`restored: true`',
    ]);
  });

  it('etn.properties.add: ответ created/restored, живое ребро — no-op, side — адрес коллизии, комментарий — через links.comment (74e94948, 35f01958)', async () => {
    // Ревизия 14.12.2026 (требования ce82641f/f9155d35, ADR cebe580f): у
    // инструмента нет параметра `comment` и нет `warnings`; ответ — ровно
    // `{ link_id, created, restored }`, повтор по живому ребру ничего не
    // меняет; `side` — технический адрес коллизии display-имён РАЗНЫХ
    // свойств, а не выбор направления. Потеря формулировок вернёт класс
    // «поведение расширено — описание молчит».
    // Задача 35f01958: комментарий ребра пишет отдельное действие
    // `etn.ops links.comment` — описание обязано его называть, а возврат
    // параметра `comment` в схему по-прежнему красный.
    const cards = await toolCards();
    const card = cards.get('etn.properties.add');
    assert.ok(card !== undefined, 'инструмент etn.properties.add отсутствует в tools/list');
    assertMentions(card.description, 'etn.properties.add', [
      '`{ link_id, created, restored }`',
      '`created: true`',
      'restored from the basket',
      'was already live, nothing was changed',
      'The edge comment is not written by this tool',
      '`etn.ops { action: "links.comment" }`',
      '`etn.comments.get { comment_id }`',
      'technical address',
      'a display-name collision of DIFFERENT properties',
      'with an unambiguous name it is rejected',
    ]);
    assert.ok(
      !card.description.includes('warnings'),
      `etn.properties.add: описание снова обещает warnings — инструмент их не возвращает\n---\n${card.description}`,
    );
    assert.ok(
      !card.description.includes('a separate step will appear later'),
      `etn.properties.add: описание обещает «отдельный шаг потом» — шаг уже есть ` +
        `(etn.ops links.comment, задача 35f01958)\n---\n${card.description}`,
    );
    assert.ok(
      !card.inputProperties.includes('comment'),
      `etn.properties.add: в inputSchema вернулся параметр comment — комментарий ребра ` +
        `пишет отдельное действие links.comment (задача 35f01958)\n---\n${card.inputProperties.join(', ')}`,
    );
    for (const required of ['network_id', 'owner_type', 'owner_id', 'key', 'value', 'side']) {
      assert.ok(
        card.inputProperties.includes(required),
        `etn.properties.add: в inputSchema нет параметра ${required}\n---\n${card.inputProperties.join(', ')}`,
      );
    }
  });

  it('etn.thoughts.neighbors/subgraph: направления данных и comment_id ребра (d1e9627a, efaa94f4)', async () => {
    // 0.17.2: агент читает направления по данным (`parents` — входящие,
    // `children` — исходящие) и адрес постоянного комментария ребра.
    // Пропажа формулировки из описания возвращает класс «поведение
    // расширено — описание молчит» (сценарий 248c526b).
    const all = await toolDescriptions();
    assertMentions(descriptionOf(all, 'etn.thoughts.neighbors'), 'etn.thoughts.neighbors', [
      '`parents` — INCOMING edges',
      'OUTGOING',
      '`comment_id`',
      'PERMANENT comment only',
      '`comment_targets`',
    ]);
    assertMentions(descriptionOf(all, 'etn.thoughts.subgraph'), 'etn.thoughts.subgraph', [
      '`comment_id`',
      'PERMANENT comment only',
      '`comment_targets`',
      // N15b (задача 112c311e): неактивные узлы, включая seed, не возвращаются;
      // рёбра к скрытому узлу отсекаются. Пропажа фраз вернёт класс «поведение
      // расширено — описание молчит» (верификация 112c311e, круг 1).
      'INACTIVE thoughts are never returned, INCLUDING seeds',
      '`nodes: []`',
      'an edge incident to a hidden node is dropped',
    ]);
    const resources = await resourceTemplateDescriptions();
    const resourceDescription = resources.get('etn.thought.neighbors');
    assert.ok(resourceDescription !== undefined, 'ресурс etn.thought.neighbors отсутствует');
    assertMentions(resourceDescription, 'etn.thought.neighbors', [
      'incoming edges',
      'outgoing edges',
      '`comment_id`',
      'PERMANENT',
    ]);
  });

  it('etn.thoughts.usage: витрина значений по property, умолчания рёбер и comment_id показанного ребра (efb6feea)', async () => {
    // 0.17.2 (задача efb6feea, требование e12bc8ee): прежнее «использование»
    // заменено страницей значений ОДНОГО свойства-связи. Агент обязан из
    // описания знать форму конверта и строки, отборы по РЕБРУ с умолчаниями,
    // порядок и адрес постоянного комментария показанного ребра — потеря
    // формулировки вернёт класс «поведение расширено — описание молчит».
    const all = await toolDescriptions();
    assertMentions(descriptionOf(all, 'etn.thoughts.usage'), 'etn.thoughts.usage', [
      // Envelope: values[] by ONE link property, paged.
      '{ values: [',
      'Values of ONE link property',
      // `property` — any side name of the pair or `property_id`.
      '`property` — any side name of the link property pair or `property_id`',
      '`value_ids`',
      // `active`/`trashed` filter the EDGE, not the target; defaults.
      '`active`/`trashed` over the EDGE',
      'defaults "true"/"false"',
      // Page order.
      'Order: title case-insensitive, thought_id, link_id',
      // comment_id — permanent comment of the SHOWN edge only.
      '`comment_id` — permanent comment of the shown edge only',
    ]);
  });

  it('etn.comments.get: проекция только body_md, HTML-дубля нет (c1bc3522, требование 24183478)', async () => {
    // 0.17.2: MCP-ответ сужен белым списком — `body_html` в нём не отдаётся.
    // Описание обязано говорить это прямо: иначе агент планирует чтение по
    // полю, которого нет (класс «поведение расширено — описание молчит»).
    const all = await toolDescriptions();
    assertMentions(descriptionOf(all, 'etn.comments.get'), 'etn.comments.get', [
      '`body_md` only',
      'no `body_html`',
    ]);
  });

  it('etn.comments.update: changes.targets заменяет набор владельцев, ответ несёт targets (8e34b02f)', async () => {
    // 0.17.3 (ошибка 8e34b02f): `changes.targets` — chronological only,
    // полный новый набор id мыслей (первый — первичный), `[]` возвращает в
    // HOME; ответ обязан называть итоговый `targets`. Потеря формулировок
    // вернёт класс «поведение расширено — описание молчит».
    const all = await toolDescriptions();
    assertMentions(
      descriptionOf(all, 'etn.comments.update'),
      'etn.comments.update',
      COMMENTS_UPDATE_ANCHORS,
    );
    // Независимое чтение реального источника: подмена `tools/list` фикстурой
    // не спрячет потерю фразы в исходнике, и наоборот.
    const source = fs.readFileSync(COMMENTS_TOOL_SOURCE_URL, 'utf8');
    assert.deepEqual(
      phraseGaps(source, COMMENTS_UPDATE_ANCHORS),
      [],
      'server/src/mcp/tools/comments.ts: описание потеряло якорные фразы',
    );
  });

  it('etn.comments.edit: пустые строки на стыках секций — контракт в описании и теме (d6344da2)', async () => {
    // 0.17.3 (ошибка d6344da2): `replace_section` пишет `text` дословно — тело
    // секции это весь `text`, включая пустые строки после заголовка и перед
    // следующим заголовком; разделитель перед следующим заголовком сервер не
    // изобретает. Без контракта в описании агент передаёт `text` без пустых
    // строк на стыках и молча ломает форматирование.
    const all = await toolDescriptions();
    assertMentions(
      descriptionOf(all, 'etn.comments.edit'),
      'etn.comments.edit',
      COMMENTS_EDIT_ANCHORS,
    );
    // Независимое чтение реального источника: подмена `tools/list` фикстурой
    // не спрячет потерю фразы в исходнике.
    const source = fs.readFileSync(COMMENTS_TOOL_SOURCE_URL, 'utf8');
    assert.deepEqual(
      phraseGaps(source, COMMENTS_EDIT_ANCHORS),
      [],
      'server/src/mcp/tools/comments.ts: описание потеряло якорные фразы контракта пустых строк',
    );
    const topics = await guideTexts(['comments.edit']);
    const text = topics.get('comments.edit') ?? '';
    assert.ok(text.length > 0, 'etn.guide { topic: "comments.edit" } пуст');
    assertMentions(text, 'etn.guide comments.edit', COMMENTS_EDIT_GUIDE_ANCHORS);
  });

  it('etn.guide comments.delete: удаляет комментарий вместе с целями, без вложений (314c427f)', async () => {
    // 0.17.3 (ошибка 314c427f): описание действия обещало удалять вложения,
    // которых у комментария нет. Тема обязана называть цели и не упоминать
    // attachments; потеря любой из двух фраз — красный логический кейс.
    const topics = await guideTexts(['comments.delete']);
    const text = topics.get('comments.delete') ?? '';
    assert.ok(text.length > 0, 'etn.guide { topic: "comments.delete" } пуст');
    assertMentions(text, 'etn.guide comments.delete', COMMENTS_DELETE_ANCHORS);
    assert.ok(
      !text.includes('attachments'),
      `etn.guide comments.delete: тема снова упоминает вложения, которых у комментария нет\n---\n${text}`,
    );
  });

  it('etn.thoughts.write: chronicle[] добавляет записи и не заменяет журнал (append-only)', async () => {
    // 0.17.2: `chronicle[]` — append к журналу мысли, а не замена набора
    // записей (в отличие от `synonyms`, которые REPLACE). Агент, читающий
    // описание как SET, боится потерять историю или, наоборот, ждёт замены.
    const all = await toolDescriptions();
    assertMentions(descriptionOf(all, 'etn.thoughts.write'), 'etn.thoughts.write', [
      '`chronicle[]` appends entries',
      'never replaces the journal',
    ]);
  });

  it('etn.thoughts.get: meta.permanent — полный постоянный комментарий, не превью (3ea09a54)', async () => {
    // 0.17.2 (M1 итерации 2 аудита): точечная карточка отдаёт постоянный
    // комментарий ПОЛНЫМ текстом; превью с `truncated` — у списков и
    // subgraph. Описание не должно звать `meta.permanent` превью.
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.thoughts.get');
    assertMentions(description, 'etn.thoughts.get', ['`meta.permanent` — full permanent comment']);
    assert.ok(
      !description.includes('`meta.permanent` — preview'),
      `etn.thoughts.get: meta.permanent снова назван превью\n---\n${description}`,
    );
  });

  it('etn.types.list/get: витрина свойств — scope properties, обе стороны пары, описание (1b8c9b7e)', async () => {
    // 0.17.2 (задача 1b8c9b7e, требования 8e9a7114/077ae79e): агент подбирает
    // свойство по витрине ДО записи. Потеря описанием режима `properties`,
    // пары имён или ошибки совпадения имени вернёт класс «поведение расширено —
    // описание молчит» (ошибки d47e5ba3 и др.).
    const all = await toolDescriptions();
    assertMentions(descriptionOf(all, 'etn.types.list'), 'etn.types.list', [
      '`scope: "properties"`',
      '`{id, name, value_type}`',
      '`name_forward`',
      '`name_reverse`',
      '`symmetric`',
      '`compact: false`',
      'rejected',
    ]);
    assertMentions(descriptionOf(all, 'etn.types.get'), 'etn.types.get', [
      '`scope: "properties"`',
      'either side',
      '`NOT_FOUND`',
      '`details.candidates`',
    ]);
  });

  it('etn.ops usage_clear/thoughts.delete: темы гайда держат фактическую семантику (4c9e50a5, d5db0806)', async () => {
    // Первый круг аудита 0.17.2: описания двух действий в каталоге `etn.ops`
    // расходились с поведением. Сторож держит смысл, а не редакцию: потеря
    // «только блокирующие» или возврат `FORBIDDEN (HOME)` — красный.
    const topics = await guideTexts(['usage_clear', 'thoughts.delete']);

    const usageClear = topics.get('usage_clear') ?? '';
    assertMentions(usageClear, 'etn.guide usage_clear', [
      '`blocks_target_deletion`',
      'BLOCKING link properties',
      'non-blocking references stay',
    ]);
    // Прежняя формулировка обещала снять ВСЕ рёбра свойств: неблокирующая
    // связь не очищается (спека e7ceabd7, ошибка c0a2a2e6).
    assert.ok(
      !usageClear.includes('mark all property edges referencing the thought for deletion'),
      `etn.guide usage_clear: вернулось обещание снимать ВСЕ рёбра свойств\n---\n${usageClear}`,
    );

    const thoughtsDelete = topics.get('thoughts.delete') ?? '';
    assertMentions(thoughtsDelete, 'etn.guide thoughts.delete', [
      '`PROTECTED_ENTITY`',
      'HOME',
      '`is_protected`',
    ]);
    // Удаление HOME домен отклоняет PROTECTED_ENTITY (422), не FORBIDDEN
    // (спека 7a4b919f, каталог кодов ошибок).
    assert.ok(
      !thoughtsDelete.includes('`FORBIDDEN` (HOME)'),
      `etn.guide thoughts.delete: вернулся FORBIDDEN для HOME\n---\n${thoughtsDelete}`,
    );
  });

  it('etn.guide export.subgraph: условная read-only и граница записи (7fe66e8e, круг 1)', async () => {
    // Вариант B (решение оркестратора): вызов без `destination` — read-only,
    // с `destination` — изменяющий (пишет `.etnx` на ФС и блокируется при
    // обслуживании). Тема гайда не должна возвращать безусловное «Read-only:
    // yes.» и обязана называть границу, настройку и код отказа.
    const topics = await guideTexts(['export.subgraph']);
    const text = topics.get('export.subgraph') ?? '';
    assert.ok(text.length > 0, 'etn.guide { topic: "export.subgraph" } пуст');
    assert.doesNotMatch(
      text,
      /^Read-only: yes\.$/m,
      `export.subgraph: безусловное «Read-only: yes.» противоречит записи файла с destination\n---\n${text}`,
    );
    assertMentions(text, 'etn.guide export.subgraph', [
      'Read-only: yes without mutating arguments',
      '`destination` present is mutating',
      'blocked during server maintenance (SERVER_UPDATING)',
      '<dataDir>/exports',
      'ETN_ALLOW_EXTERNAL_EXPORT_PATHS',
      'FORBIDDEN',
      'outside_export_dir',
    ]);
  });

  it('etn.ops: перечень деструктивных действий полон и не теряет usage_clear', async () => {
    // Замечание верификатора к эпосу 0.17.2: список деструктивных примеров в
    // описании `etn.ops` — проза, и удаление `usage_clear` из него не краснит
    // ни один тест. Агент по этому перечню решает, где обязателен
    // `confirm: true`: потеря имени = неполный контракт деструктивных
    // действий. Якорь — сам список в скобках после «destructive ones», а не
    // любое упоминание слова в прозе.
    const all = await toolDescriptions();
    const description = descriptionOf(all, 'etn.ops');
    const list = /destructive ones \(([^)]*)\)/.exec(description)?.[1];
    assert.ok(
      list !== undefined,
      `etn.ops: описание не перечисляет деструктивные действия\n---\n${description}`,
    );
    const actions = list.split('/').map((name) => name.trim());
    for (const action of [
      'delete',
      'purge',
      'truncate',
      'import',
      'layers.delete',
      'merge',
      'usage_clear',
    ]) {
      assert.ok(
        actions.includes(action),
        `etn.ops: в перечне деструктивных нет \`${action}\` — ${actions.join(' | ')}\n---\n${description}`,
      );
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
 * чтения; пересчёт — `npm run guard:anchors -- server/tests/guard-mcp-description-contracts.test.ts`,
 * свежесть якорей стережёт `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '242240acfd577e8b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'самопроверка: фикстуры детектора и линии включения краснят и чистят по таблицам', hash: '23f45c66d91b1311' },
  { name: 'самопроверка: двусторонняя сверка перечней и счётчик проверок', hash: 'f25f469b933dee1e' },
  { name: 'самопроверка: перечни фикстур и реестр согласованы, линия якорей не пуста', hash: '8553ba555a557eba' },
  { name: 'etn.chronicle.query документирует keywords/keyword_scope и *-синонимы (d47e5ba3)', hash: 'aeab8a570ac0e17c' },
  { name: 'etn.instructions: ROOT only — нет ДРУГОЙ инструкции среди родителей (feb520de)', hash: 'b8ef357bc1b28220' },
  { name: 'etn.thoughts.find_duplicates перечисляет четвёртый тир — stored *-синоним (1eaf36df)', hash: '83312846cca3bccd' },
  { name: 'etn.thoughts.query: direction стороны и эхо имени со стороной (39e75e8f)', hash: 'b8861e25da9f80d8' },
  { name: 'etn.thoughts.query: NOT_FOUND для плоских имён, только id в ast-листьях, unresolved — только ast-токены (6ff9749f, 54573522)', hash: '86e808838e802acd' },
  { name: 'etn.thoughts.query: спуск in_subtree_of — ВСЕ активные связи, структурный — link_filter (953e60e1)', hash: '7959964d8cc7187d' },
  { name: 'etn.thoughts.get/resolve: компактная карточка и словарь описаний свойств (68e7d0ed)', hash: '278800fe3670922d' },
  { name: 'etn.views.run: якорная мысль исключается из выдачи и total (8a87586d)', hash: 'edeee69e5d6ea262' },
  { name: 'etn.thoughts.write: `ref` новой мысли — на уровне элемента thoughts[], не внутри thought (f87ca85d)', hash: 'b2f90967239c078a' },
  { name: 'etn.thoughts.write: ADD по умолчанию, эхо added[]/removed[] и target-in-basket (cd67777c)', hash: '81fea13dba1ef944' },
  { name: 'etn.properties.add: ответ created/restored, живое ребро — no-op, side — адрес коллизии, комментарий — через links.comment (74e94948, 35f01958)', hash: 'da0a681b742783a4' },
  { name: 'etn.thoughts.neighbors/subgraph: направления данных и comment_id ребра (d1e9627a, efaa94f4)', hash: 'f56525da993996a4' },
  { name: 'etn.thoughts.usage: витрина значений по property, умолчания рёбер и comment_id показанного ребра (efb6feea)', hash: '5d001531ccf10363' },
  { name: 'etn.comments.get: проекция только body_md, HTML-дубля нет (c1bc3522, требование 24183478)', hash: '65aa9e63929f1130' },
  { name: 'etn.comments.update: changes.targets заменяет набор владельцев, ответ несёт targets (8e34b02f)', hash: 'f302488ac7d2af97' },
  { name: 'etn.comments.edit: пустые строки на стыках секций — контракт в описании и теме (d6344da2)', hash: '7efdec4d5d3c133a' },
  { name: 'etn.guide comments.delete: удаляет комментарий вместе с целями, без вложений (314c427f)', hash: '40ebc188a6605f39' },
  { name: 'etn.thoughts.write: chronicle[] добавляет записи и не заменяет журнал (append-only)', hash: '5dc58539ea903719' },
  { name: 'etn.thoughts.get: meta.permanent — полный постоянный комментарий, не превью (3ea09a54)', hash: '9cd807a4aafc6de0' },
  { name: 'etn.types.list/get: витрина свойств — scope properties, обе стороны пары, описание (1b8c9b7e)', hash: '5c62502d86c16a16' },
  { name: 'etn.ops usage_clear/thoughts.delete: темы гайда держат фактическую семантику (4c9e50a5, d5db0806)', hash: 'be568f12cfb02c48' },
  { name: 'etn.guide export.subgraph: условная read-only и граница записи (7fe66e8e, круг 1)', hash: '9bb3dec43ab32af7' },
  { name: 'etn.ops: перечень деструктивных действий полон и не теряет usage_clear', hash: 'f6b9dee39833126b' },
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
