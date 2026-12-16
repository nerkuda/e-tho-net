/**
 * Сторож: текст темы `thoughts.query` справочника `etn.guide` держит
 * контрактные фразы направления чтения и эха (задача `5accdd0f`, замечание
 * приёмки `39325cea`).
 *
 * `etn.guide` — единственная MCP-документация, по которой агент строит
 * запросы: описания инструментов держит `guard-mcp-description-contracts`, а
 * текст тем не держал никто. В волне 1.5 тему `thoughts.query` пришлось
 * дополнять по замечанию проверки после правки контракта: текст темы разошёлся
 * с поведением молча. Сторож закрывает класс «поведение изменили — текст темы
 * отстал» для контракта чтения свойств-связей.
 *
 * Удерживается (линия включения — {@link QUERY_CONTRACT_PHRASES}): плоская
 * форма принимает `direction: out/in`; сторона читается парой имён
 * `name_forward`/`name_reverse`; симметричное имя (`a symmetric name`) без
 * `direction` читает обе стороны (`reads both sides`); эхо — `resolved_properties`
 * с элементом `{ input, id, name, side, other_name }`. Фразы сверяются по
 * нормализованному тексту ({@link normalizeGuideText}): переносы строк,
 * отступы и пробелы вокруг скобок/запятых ложных падений не дают.
 *
 * Самопроверка (стандарт `f36a5207`). Логика — чистые функции
 * {@link normalizeGuideText} и {@link collectMissingPhrases}. У линии включения
 * по данным — проверка «линия пуста — красный» ({@link assertPhraseLine}):
 * пустой реестр, пустое поле записи и повтор id краснят прогон. Фикстурные
 * таблицы записаны литералами в этом файле, а не выведены из реестра:
 * {@link CONTRACT_FIXTURES} — «должно быть чисто» и «должно краснить» для
 * каждой фразы (кейс удаления фразы называет ожидаемый id записи, поэтому
 * снятие записи из реестра краснит фикстуру), {@link NORMALIZE_FIXTURES} —
 * форма нормализации, включая перенос строки внутри фразы. Живая проверка
 * идёт по настоящей теме `GUIDE_TOPICS_BY_NAME` (production-текст
 * `ops-catalog.ts`), а не по копии в тесте.
 *
 * Граница (записана по требованию стандарта): сторож статический и
 * текстовый — он видит наличие фразы, но не смысл. Фраза, оставленная в теме с
 * перевёрнутым смыслом или перенесённая в посторонний раздел, остаётся
 * зелёной; при этом удаление формулировки из темы краснит прогон.
 * Одновременное удаление фикстурного кейса и записи реестра неотличимо от
 * «так и было» — цена табличного сторожа, а не дыра конкретной проверки.
 *
 * Сторож входит в обычный прогон `npm -w @etn/server test` и не требует
 * нативного биндинга: работает по данным реестра тем.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { GUIDE_TOPICS_BY_NAME } from '../src/mcp/tools/ops-catalog.js';

// ---------------------------------------------------------------------------
// Линии включения по данным
// ---------------------------------------------------------------------------

/** Контрактные фразы темы `thoughts.query` (направление чтения и эхо). */
const QUERY_CONTRACT_PHRASES: readonly { id: string; phrase: string; why: string }[] = [
  {
    id: 'direction-out-in',
    phrase: 'direction: out/in',
    why: 'плоская форма условия по свойству-связи принимает технический выбор стороны',
  },
  {
    id: 'name-forward',
    phrase: 'name_forward',
    why: 'сторона source читается прямым именем пары',
  },
  {
    id: 'name-reverse',
    phrase: 'name_reverse',
    why: 'сторона target читается обратным именем пары',
  },
  {
    id: 'symmetric-name',
    phrase: 'a symmetric name',
    why: 'симметричное имя — одно свойство без сторон',
  },
  {
    id: 'symmetric-both-sides',
    phrase: 'reads both sides',
    why: 'без direction симметричное имя читает обе стороны (объединение целей)',
  },
  {
    id: 'echo-list',
    phrase: 'resolved_properties',
    why: 'эхо разрешённых имён в ответе',
  },
  {
    id: 'echo-item',
    phrase: '{ input, id, name, side, other_name }',
    why: 'состав элемента эха: входное имя, id, имя использованной стороны, сторона, второе имя',
  },
];

// ---------------------------------------------------------------------------
// Чистые функции
// ---------------------------------------------------------------------------

/**
 * Нормализовать текст темы: пробельные последовательности (включая переносы
 * строк) — один пробел, пробелы вокруг скобок и запятых сняты, регистр
 * приведён к нижнему. Фразы контракта пишутся латиницей в нижнем регистре,
 * поэтому регистр сравниваемой прозы значения не несёт.
 */
function normalizeGuideText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}()[\]])\s*/g, '$1')
    .replace(/\s*,\s*/g, ',')
    .trim()
    .toLowerCase();
}

/** Id записей линии, чьи фразы не найдены в нормализованном тексте. */
function collectMissingPhrases(
  text: string,
  phrases: readonly { id: string; phrase: string }[],
): string[] {
  const haystack = normalizeGuideText(text);
  const missing: string[] = [];
  for (const entry of phrases) {
    if (!haystack.includes(normalizeGuideText(entry.phrase))) {
      missing.push(entry.id);
    }
  }
  return missing;
}

/** «Линия пуста — красный»: реестр и каждая его запись обязаны быть полными. */
function assertPhraseLine(phrases: readonly { id: string; phrase: string; why: string }[]): void {
  assert.ok(phrases.length > 0, 'QUERY_CONTRACT_PHRASES: линия включения пуста');
  const ids = new Set<string>();
  for (const entry of phrases) {
    assert.ok(entry.id.trim() !== '', 'QUERY_CONTRACT_PHRASES: пустой id записи');
    assert.ok(entry.phrase.trim() !== '', `QUERY_CONTRACT_PHRASES[${entry.id}]: пустая фраза`);
    assert.ok(entry.why.trim() !== '', `QUERY_CONTRACT_PHRASES[${entry.id}]: пустое обоснование`);
    assert.ok(!ids.has(entry.id), `QUERY_CONTRACT_PHRASES: повтор id записи ${entry.id}`);
    ids.add(entry.id);
  }
}

// ---------------------------------------------------------------------------
// Фикстуры (литеральные входы, независимые от линии включения)
// ---------------------------------------------------------------------------

/** Форма нормализации: переносы строк и пробелы вокруг скобок/запятых не мешают. */
const NORMALIZE_FIXTURES: readonly { name: string; text: string; expected: string }[] = [
  {
    name: 'перенос строки внутри фразы',
    text: 'a link property also takes `direction:\nout/in`',
    expected: 'a link property also takes `direction: out/in`',
  },
  {
    name: 'отступы и серии пробелов',
    text: '  `name_forward`    —   source  ',
    expected: '`name_forward` — source',
  },
  {
    name: 'пробелы вокруг скобок и запятых',
    text: '{ input , id, name , side , other_name }',
    expected: '{input,id,name,side,other_name}',
  },
  {
    name: 'регистр не важен',
    text: 'READS BOTH SIDES',
    expected: 'reads both sides',
  },
];

/** Сверка фраз: «должно быть чисто» и «должно краснить» на литеральных входах. */
const CONTRACT_FIXTURES: readonly { name: string; text: string; expected: string[] }[] = [
  {
    name: 'полный контракт — чисто',
    text:
      'a link property also takes `direction: out/in`. The side is read by the name pair: ' +
      '`name_forward` — the source side, `name_reverse` — the target side; a symmetric name ' +
      'without `direction` reads both sides. The echo carries `resolved_properties[]` with an ' +
      'item `{ input, id, name, side, other_name }`.',
    expected: [],
  },
  {
    name: 'перенос строки внутри фразы — чисто',
    text:
      'the echo — `resolved_properties[]`; each item — `{ input,\nid, name, side, other_name }`; ' +
      'a symmetric name reads\nboth sides; `name_forward` and `name_reverse`; `direction: out/in`',
    expected: [],
  },
  {
    name: 'удалён direction — красный',
    text:
      'the side is read by `name_forward`/`name_reverse`; a symmetric name reads both sides; ' +
      '`resolved_properties` item `{ input, id, name, side, other_name }`',
    expected: ['direction-out-in'],
  },
  {
    name: 'удалена пара имён — красный',
    text:
      '`direction: out/in`; a symmetric name reads both sides; `resolved_properties` item ' +
      '`{ input, id, name, side, other_name }`',
    expected: ['name-forward', 'name-reverse'],
  },
  {
    name: 'удалена симметрия — красный',
    text:
      '`direction: out/in`; `name_forward`/`name_reverse`; `resolved_properties` item ' +
      '`{ input, id, name, side, other_name }`',
    expected: ['symmetric-name', 'symmetric-both-sides'],
  },
  {
    name: 'удалено эхо — красный',
    text:
      '`direction: out/in`; `name_forward`/`name_reverse`; a symmetric name reads both sides',
    expected: ['echo-list', 'echo-item'],
  },
  {
    name: 'чужой текст — всё красное',
    text: 'No property semantics are described here.',
    expected: [
      'direction-out-in',
      'name-forward',
      'name-reverse',
      'symmetric-name',
      'symmetric-both-sides',
      'echo-list',
      'echo-item',
    ],
  },
];

// ---------------------------------------------------------------------------
// Самопроверка чистых функций (без нативного биндинга — всегда в прогоне)
// ---------------------------------------------------------------------------

describe('guard: самопроверка сторожа контракта темы thoughts.query (5accdd0f)', () => {
  it('линия включения не пуста: пустая запись — красный (стандарт f36a5207)', () => {
    assertPhraseLine(QUERY_CONTRACT_PHRASES);

    // Прямое доказательство, а не декларация: пустая линия и пустое поле краснят.
    assert.throws(() => assertPhraseLine([]), /линия включения пуста/);
    assert.throws(
      () => assertPhraseLine([{ id: 'probe', phrase: ' ', why: 'x' }]),
      /пустая фраза/,
    );
    assert.throws(
      () => assertPhraseLine([{ id: 'probe', phrase: 'x', why: ' ' }]),
      /пустое обоснование/,
    );
    assert.throws(
      () =>
        assertPhraseLine([
          { id: 'probe', phrase: 'a', why: 'x' },
          { id: 'probe', phrase: 'b', why: 'y' },
        ]),
      /повтор id/,
    );
  });

  it('нормализация: переносы строк и отступы не мешают сверке', () => {
    for (const fixture of NORMALIZE_FIXTURES) {
      assert.equal(
        normalizeGuideText(fixture.text),
        fixture.expected,
        `normalizeGuideText[${fixture.name}]: «${fixture.text}»`,
      );
    }
  });

  it('сверка фраз: удаление фразы краснит, полный текст — чисто', () => {
    for (const fixture of CONTRACT_FIXTURES) {
      assert.deepEqual(
        collectMissingPhrases(fixture.text, QUERY_CONTRACT_PHRASES),
        fixture.expected,
        `collectMissingPhrases[${fixture.name}]`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Живая проверка: настоящий текст темы реестра
// ---------------------------------------------------------------------------

describe('guard: тема thoughts.query держит контракт направления и эха (5accdd0f)', () => {
  it('тема есть в реестре, текст не пуст и содержит все контрактные фразы', () => {
    const topic = GUIDE_TOPICS_BY_NAME.get('thoughts.query');
    assert.ok(topic !== undefined, 'тема thoughts.query есть в реестре гайда');
    assert.ok(topic.body_md.trim() !== '', 'тема thoughts.query пуста');

    const missing = collectMissingPhrases(topic.body_md, QUERY_CONTRACT_PHRASES);
    assert.deepEqual(
      missing,
      [],
      'тема thoughts.query разошлась с контрактом чтения свойств-связей; ' +
        'нет фраз: ' +
        missing.join(', '),
    );
  });
});
