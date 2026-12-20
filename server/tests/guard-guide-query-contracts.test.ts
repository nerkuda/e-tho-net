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
 * каждой фразы; позитив «чисто» — в двух формах (однострочной и с переносом
 * внутри фразы), негатив — ровно один кейс на каждую запись реестра с её id в
 * `expected`, поэтому удаление позитив- или негатив-кейса краснит
 * {@link assertContractFixtureLines}, а снятие записи из реестра — фикстуру;
 * {@link NORMALIZE_FIXTURES} — форма нормализации, включая перенос строки
 * внутри фразы. Живая проверка
 * идёт по настоящей теме `GUIDE_TOPICS_BY_NAME` (production-текст
 * `ops-catalog.ts`), а не по копии в тесте.
 *
 * Граница (записана по требованию стандарта): сторож статический и
 * текстовый — он видит наличие фразы, но не смысл. Фраза, оставленная в теме с
 * перевёрнутым смыслом или перенесённая в посторонний раздел, остаётся
 * зелёной; при этом удаление формулировки из темы краснит прогон.
 * Одновременное удаление фикстурного кейса и записи реестра краснит якорь
 * скелета и тексты `it`.
 *
 * Сторож входит в обычный прогон `npm -w @etn/server test` и не требует
 * нативного биндинга: работает по данным реестра тем.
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

import { GUIDE_TOPICS_BY_NAME } from '../src/mcp/tools/ops-catalog.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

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

/**
 * Линии включения фикстур: удаление позитив- или негатив-кейса обязано краснить.
 *
 * Позитив «чисто» нужен в ДВУХ формах — однострочной и с переносом строки
 * внутри фразы: иначе удаление одного из двух кейсов остаётся зелёным, и
 * отсутствие ложных срабатываний держит только оставшийся. Негатив — ровно
 * один кейс на каждую запись реестра, где ожидается ровно её id: отдельный
 * кейс не подменяется «чужим текстом», который краснит всё сразу и скрывает
 * потерю адресного кейса.
 */
function assertContractFixtureLines(
  phrases: readonly { id: string }[],
  fixtures: readonly { name: string; text: string; expected: readonly string[] }[],
): void {
  const clean = fixtures.filter((fixture) => fixture.expected.length === 0);
  assert.ok(
    clean.some((fixture) => !fixture.text.includes('\n')),
    'CONTRACT_FIXTURES: нет однострочного позитив-кейса «чисто»',
  );
  assert.ok(
    clean.some((fixture) => fixture.text.includes('\n')),
    'CONTRACT_FIXTURES: нет позитив-кейса «чисто» с переносом строки',
  );
  for (const entry of phrases) {
    const dedicated = fixtures.filter(
      (fixture) => fixture.expected.length === 1 && fixture.expected[0] === entry.id,
    );
    assert.equal(
      dedicated.length,
      1,
      `CONTRACT_FIXTURES: нет единственного негатив-кейса с ожиданием [${entry.id}]`,
    );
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
    name: 'удалено прямое имя — красный',
    text:
      '`direction: out/in`; the target side is named by `name_reverse`; a symmetric name reads ' +
      'both sides; `resolved_properties` item `{ input, id, name, side, other_name }`',
    expected: ['name-forward'],
  },
  {
    name: 'удалено обратное имя — красный',
    text:
      '`direction: out/in`; the source side is named by `name_forward`; a symmetric name reads ' +
      'both sides; `resolved_properties` item `{ input, id, name, side, other_name }`',
    expected: ['name-reverse'],
  },
  {
    name: 'удалено симметричное имя — красный',
    text:
      '`direction: out/in`; `name_forward` and `name_reverse`; the name pair reads both sides; ' +
      '`resolved_properties` item `{ input, id, name, side, other_name }`',
    expected: ['symmetric-name'],
  },
  {
    name: 'удалено чтение обеих сторон — красный',
    text:
      '`direction: out/in`; `name_forward` and `name_reverse`; a symmetric name, without ' +
      '`direction`; `resolved_properties` item `{ input, id, name, side, other_name }`',
    expected: ['symmetric-both-sides'],
  },
  {
    name: 'удалено эхо resolved_properties — красный',
    text:
      '`direction: out/in`; `name_forward` and `name_reverse`; a symmetric name reads both ' +
      'sides; the echo item `{ input, id, name, side, other_name }`',
    expected: ['echo-list'],
  },
  {
    name: 'удалён состав эха — красный',
    text:
      '`direction: out/in`; `name_forward` and `name_reverse`; a symmetric name reads both ' +
      'sides; the echo carries `resolved_properties[]`',
    expected: ['echo-item'],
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
      () => assertPhraseLine([{ id: ' ', phrase: 'a', why: 'x' }]),
      /пустой id записи/,
    );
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

  it('фикстуры удерживают позитив в двух формах и негатив на каждую запись', () => {
    // Линия включения фикстур на реальном наборе.
    assertContractFixtureLines(QUERY_CONTRACT_PHRASES, CONTRACT_FIXTURES);

    // Прямое доказательство, а не декларация: снятие позитив- или
    // негатив-кейса обязано покраснить линию, а не тихо сузить проверку.
    assert.throws(
      () =>
        assertContractFixtureLines(
          QUERY_CONTRACT_PHRASES,
          CONTRACT_FIXTURES.filter((fixture) => fixture.text.includes('\n')),
        ),
      /однострочного позитив-кейса/,
    );
    assert.throws(
      () =>
        assertContractFixtureLines(
          QUERY_CONTRACT_PHRASES,
          CONTRACT_FIXTURES.filter((fixture) => !fixture.text.includes('\n')),
        ),
      /позитив-кейса «чисто» с переносом/,
    );
    for (const entry of QUERY_CONTRACT_PHRASES) {
      assert.throws(
        () =>
          assertContractFixtureLines(
            QUERY_CONTRACT_PHRASES,
            CONTRACT_FIXTURES.filter(
              (fixture) => !(fixture.expected.length === 1 && fixture.expected[0] === entry.id),
            ),
          ),
        new RegExp(`негатив-кейса с ожиданием \\[${entry.id}\\]`),
        `снятие негатив-кейса ${entry.id} не красит линию фикстур`,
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
const SELF_SOURCE_SKELETON_HASH = 'ca033c29adb09f9f';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линия включения не пуста: пустая запись — красный (стандарт f36a5207)', hash: 'ff733e68078c3794' },
  { name: 'нормализация: переносы строк и отступы не мешают сверке', hash: '5bd938d75966148d' },
  { name: 'сверка фраз: удаление фразы краснит, полный текст — чисто', hash: '8c339b7aab8fd37d' },
  { name: 'фикстуры удерживают позитив в двух формах и негатив на каждую запись', hash: '1ea95e6535fcd0b0' },
  { name: 'тема есть в реестре, текст не пуст и содержит все контрактные фразы', hash: 'b56bf94c236bbfe2' },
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
