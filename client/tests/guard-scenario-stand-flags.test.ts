/**
 * Сторож объявленных mute-флагов GUI-сценариев стенда (0.17.2, ошибка
 * 93c9cee2 — остаток класса 5de0d411; круги 2–3 той же ошибки).
 *
 * Сценарий, чей гейт держится на подавлении realtime-кадра, обязан объявить
 * подстроку в самом файле — верхний ключ `stand.muteWsEvent`: генеративный
 * прогон «все сценарии» передаёт только `--scenario` и `--server-language`, и
 * без mute гейт ложно краснеет (правило — `ui-probe.md`, «Флаг объявляется
 * самим сценарием»).
 *
 * Держат два правила:
 * 1. Реестр ожидаемых объявлений {@link STAND_FLAGS_REGISTRY} («сценарий →
 *    muteWsEvent», линия включения по данным): объявление в файле обязано
 *    совпасть с реестром, а объявление вне реестра — красный. Снятие,
 *    опустошение или подмена `stand` краснят с именем сценария.
 * 2. Явное упоминание `--mute-ws-event <значение>` в любом поле сценария
 *    требует ровно этого объявления — исторический путь регресса: команда
 *    запуска в описании обещает mute, а объявления в файле нет.
 *
 * Самопроверка. Логика сторожа — чистые функции (извлечение объявления, сверка
 * с реестром, «вне реестра», линия роста, флаг в тексте сценария); фикстурные
 * кейсы {@link SELF_CHECK_CASES} и {@link EXTRACTION_CASES} держат «должно
 * краснить» и «должно быть чисто». Три линии включения —
 * {@link STAND_FLAGS_BASELINE}, `SELF_CHECK_BASELINE`, `EXTRACTION_BASELINE`:
 * пустая линия — красный. У линий кейсов сверка строгая (кейс и линия в одном
 * файле): строка линии без кейса и кейс без строки линии — красный; у линии
 * реестра — включение (новый сценарий с mute-гейтом линию не требует). Пустота
 * и каждая сторона сверки удержаны отдельным фикстурным кейсом «должно
 * краснить»: пустая линия без кейсов, строка линии без кейса, кейс без строки
 * линии. Без самопроверки деградация логики проходила зелёной (круг 2:
 * выключенное сравнение, пустая линия роста, отключённая ветка «вне реестра»).
 *
 * Граница базовой линии. {@link STAND_FLAGS_BASELINE} — снимок реестра на
 * момент доработки круга 2; тест роста краснит, если строка линии исчезла из
 * реестра или линия пуста; снятие строки линии при живой записи реестра и
 * живом `stand` краснит якорь скелета и тексты `it` (удаление только строки
 * линии и строки реестра при живом объявлении ловит проверка «объявление вне
 * реестра»). Согласованное удаление из данных сторожа ловится якорями; правка
 * с пересчётом хешей — открытая граница 2. Линия фиксирует объём доработки, а
 * не вечное обещание; пустую линию ловит самопроверка роста.
 *
 * Граница правила. Зависимость от mute у сценария, которого нет в реестре и
 * который нигде не упоминает флаг, статически не видна — её доказывает красная
 * фаза прогона без mute (ui-probe.md, «Подавление realtime-эха»); поэтому новый
 * сценарий с mute-гейтом добавляется строкой реестра вместе с объявлением.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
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
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const SCRIPTS_ROOT = path.join(path.resolve(import.meta.dirname, '..'), 'scripts');
/** Целевое значение: ASCII-тип события сервера (`edit.released`, `property-value.deleted`). */
const MUTE_FLAG = /--mute-ws-event\s+([a-z][a-z0-9_.:-]*)/g;

/** Реестр ожидаемых объявлений: сценарий → подстрока подавления (только растёт). */
const STAND_FLAGS_REGISTRY: Record<string, string> = {
  'ui-probe.27f0780a-lock-phantom-clear.scenario.json': 'edit.released',
  'ui-probe.27f0780a-lock-phantom-release.scenario.json': 'edit.released',
  'ui-probe.39d78d2a-reminder-badge-foreign-comment.scenario.json': 'reminders.changed',
  'ui-probe.da7bbb53-clear-row.scenario.json': 'property-value.deleted',
};

/**
 * Базовая линия реестра — снимок на момент доработки сторожа (круг 2 ошибки
 * 93c9cee2). Тест роста краснит, если запись линии снята из реестра или линия
 * пуста; снятие строки линии и/или строки реестра в этом файле ловит якорь
 * самопроверки, удаление только этих строк при живом объявлении — проверка
 * «объявление вне реестра»; точный список границ — в шапке файла. Добавление
 * строки линию не требует — проверка на включение, а не на равенство.
 */
const STAND_FLAGS_BASELINE = [
  'ui-probe.27f0780a-lock-phantom-clear.scenario.json',
  'ui-probe.27f0780a-lock-phantom-release.scenario.json',
  'ui-probe.39d78d2a-reminder-badge-foreign-comment.scenario.json',
  'ui-probe.da7bbb53-clear-row.scenario.json',
];

/** Сценарий стенда в чистом виде: файл и объявленная подстрока. */
interface ScenarioStand {
  file: string;
  declared: string | null;
}

/** Извлечь объявленную подстроку из значения ключа `stand`; `null` — нет, пусто или не строка. */
function extractDeclaredMute(stand: unknown): string | null {
  const value = (stand as { muteWsEvent?: unknown } | null | undefined)?.muteWsEvent;
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Сверка: объявление каждого файла реестра обязано совпасть, файл — существовать. */
function standRegistryViolations(
  registry: Record<string, string>,
  scenarios: readonly ScenarioStand[],
): string[] {
  const violations: string[] = [];
  const byFile = new Map(scenarios.map((scenario) => [scenario.file, scenario.declared]));
  for (const [file, expected] of Object.entries(registry)) {
    if (!byFile.has(file)) {
      violations.push(`${file}: файл из реестра не найден`);
      continue;
    }
    const declared = byFile.get(file) ?? null;
    if (declared !== expected) {
      violations.push(
        `${file}: реестр ожидает stand.muteWsEvent = ${JSON.stringify(expected)}, в файле ${JSON.stringify(declared)}`,
      );
    }
  }
  return violations;
}

/** Объявления вне реестра: сценарий с `stand.muteWsEvent` обязан иметь строку реестра. */
function unregisteredStandViolations(
  registry: Record<string, string>,
  scenarios: readonly ScenarioStand[],
): string[] {
  return scenarios
    .filter((scenario) => !(scenario.file in registry) && scenario.declared !== null)
    .map(
      (scenario) =>
        `${scenario.file}: объявление ${JSON.stringify(scenario.declared)} вне реестра — добавьте строку в STAND_FLAGS_REGISTRY`,
    );
}

/**
 * Линия роста: строка базовой линии обязана остаться в реестре, сама линия —
 * не пуста. Снятие самой строки линии при живой записи реестра ловит якорь
 * самопроверки; включение по данным: новый файл строки линии не требует (точный
 * список границ — в шапке файла).
 */
function standGrowthViolations(
  baseline: readonly string[],
  registry: Record<string, string>,
): string[] {
  if (baseline.length === 0) {
    return ['базовая линия STAND_FLAGS_BASELINE пуста — перечень ожидаемых объявлений не сокращается до нуля'];
  }
  return baseline
    .filter((file) => !(file in registry))
    .map((file) => `${file}: строка базовой линии снята из реестра`);
}

/**
 * Явное упоминание `--mute-ws-event <значение>` в тексте сценария требует
 * ровно этого объявления: исторический путь регресса — команда запуска в
 * описании обещает mute, а ключа `stand` в файле нет.
 */
function muteFlagViolations(file: string, raw: string, declared: string | null): string[] {
  const violations: string[] = [];
  for (const match of raw.matchAll(MUTE_FLAG)) {
    if (match[1] !== declared) {
      violations.push(
        `${file} :: --mute-ws-event ${match[1]}; stand.muteWsEvent = ${JSON.stringify(declared)}`,
      );
    }
  }
  return violations;
}

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка строгая (кейс и линия в одном файле): линия — снимок
 * таблицы кейсов, поэтому её строка не сокращается молча, а новый кейс
 * заводится вместе со строкой линии.
 */
function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline.filter((name) => !names.has(name)).map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names].filter((name) => !baseline.includes(name)).map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/** Объявленная подстрока сценария из файла. */
function declaredMute(file: string): string | null {
  const raw = fs.readFileSync(path.join(SCRIPTS_ROOT, file), 'utf8');
  return extractDeclaredMute((JSON.parse(raw) as { stand?: unknown }).stand);
}

/** Все сценарии стенда (образец `*.example.json` — не сценарий) с объявлениями. */
function scenarioStands(): ScenarioStand[] {
  return scenarioFiles().map((file) => ({ file, declared: declaredMute(file) }));
}

/** Все сценарии стенда (образец `*.example.json` — не сценарий). */
function scenarioFiles(): string[] {
  return fs
    .readdirSync(SCRIPTS_ROOT)
    .filter((name) => name.endsWith('.scenario.json') && !name.endsWith('.example.json'))
    .sort();
}

/** Фикстурный кейс логики сторожа: ожидается красный или чистота. */
interface StandSelfCheckCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

/**
 * Самопроверка логики: каждый кейс гоняет чистые функции на фикстуре. Кейсы
 * «red» держат сравнение, «вне реестра», линию роста и флаг в тексте —
 * деградация до «всегда чисто» краснит самопроверку с именем кейса.
 */
const SELF_CHECK_CASES: StandSelfCheckCase[] = [
  {
    name: 'сверка: объявление не совпало с реестром',
    expected: 'red',
    violations: standRegistryViolations({ 'fixture-release.scenario.json': 'edit.released' }, [
      { file: 'fixture-release.scenario.json', declared: null },
    ]),
  },
  {
    name: 'сверка: файл реестра отсутствует',
    expected: 'red',
    violations: standRegistryViolations({ 'fixture-ghost.scenario.json': 'edit.released' }, []),
  },
  {
    name: 'вне реестра: объявление без строки реестра',
    expected: 'red',
    violations: unregisteredStandViolations({}, [
      { file: 'fixture-outside.scenario.json', declared: 'property-value.deleted' },
    ]),
  },
  {
    name: 'рост: строка линии снята из реестра',
    expected: 'red',
    violations: standGrowthViolations(
      ['fixture-a.scenario.json', 'fixture-b.scenario.json'],
      { 'fixture-a.scenario.json': 'edit.released' },
    ),
  },
  {
    name: 'рост: базовая линия пуста',
    expected: 'red',
    violations: standGrowthViolations([], { 'fixture-a.scenario.json': 'edit.released' }),
  },
  {
    name: 'флаг: явный CLI-флаг без объявления',
    expected: 'red',
    violations: muteFlagViolations(
      'fixture-description.scenario.json',
      '{"description": "npm run ui-probe --mute-ws-event edit.released"}',
      null,
    ),
  },
  {
    name: 'флаг: другое событие, чем в объявлении',
    expected: 'red',
    violations: muteFlagViolations(
      'fixture-description.scenario.json',
      '{"description": "--mute-ws-event edit.released"}',
      'reminders.changed',
    ),
  },
  {
    name: 'линия: пустая линия',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', [], [{ name: 'fixture-a' }]),
  },
  {
    name: 'линия: расхождение линии и кейсов',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-b' }]),
  },
  // Пустота и каждая сторона сверки различимы только отдельным кейсом: в паре
  // с непустой таблицей обе стороны отчитываются одновременно и маскируют
  // друг друга, а пустую линию с кейсами закрывает сторона «кейса нет в линии».
  {
    name: 'линия: пустая линия без кейсов',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', [], []),
  },
  {
    name: 'линия: строка линии без кейса',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['fixture-a', 'fixture-b'], [{ name: 'fixture-a' }]),
  },
  {
    name: 'линия: кейс без строки линии',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['fixture-a'], [
      { name: 'fixture-a' },
      { name: 'fixture-b' },
    ]),
  },
  {
    name: 'сверка: совпадает с реестром',
    expected: 'clean',
    violations: standRegistryViolations({ 'fixture-release.scenario.json': 'edit.released' }, [
      { file: 'fixture-release.scenario.json', declared: 'edit.released' },
    ]),
  },
  {
    name: 'вне реестра: все объявления в реестре',
    expected: 'clean',
    violations: unregisteredStandViolations(
      { 'fixture-release.scenario.json': 'edit.released' },
      [{ file: 'fixture-release.scenario.json', declared: 'edit.released' }],
    ),
  },
  {
    name: 'рост: линия включена полностью',
    expected: 'clean',
    violations: standGrowthViolations(['fixture-a.scenario.json'], {
      'fixture-a.scenario.json': 'edit.released',
    }),
  },
  {
    name: 'флаг: совпадает с объявлением',
    expected: 'clean',
    violations: muteFlagViolations(
      'fixture-description.scenario.json',
      '{"description": "--mute-ws-event edit.released"}',
      'edit.released',
    ),
  },
  {
    name: 'линия: согласована с кейсами',
    expected: 'clean',
    violations: caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]),
  },
];

/** Снимок кейсов самопроверки: перечень только растёт (удаление строки краснит). */
const SELF_CHECK_BASELINE = [
  'сверка: объявление не совпало с реестром',
  'сверка: файл реестра отсутствует',
  'вне реестра: объявление без строки реестра',
  'рост: строка линии снята из реестра',
  'рост: базовая линия пуста',
  'флаг: явный CLI-флаг без объявления',
  'флаг: другое событие, чем в объявлении',
  'линия: пустая линия',
  'линия: расхождение линии и кейсов',
  'линия: пустая линия без кейсов',
  'линия: строка линии без кейса',
  'линия: кейс без строки линии',
  'сверка: совпадает с реестром',
  'вне реестра: все объявления в реестре',
  'рост: линия включена полностью',
  'флаг: совпадает с объявлением',
  'линия: согласована с кейсами',
];

/** Фикстурный кейс извлечения объявления из значения ключа `stand`. */
interface StandExtractionCase {
  name: string;
  stand: unknown;
  expected: string | null;
}

const EXTRACTION_CASES: StandExtractionCase[] = [
  { name: 'извлечение: ключа stand нет', stand: undefined, expected: null },
  { name: 'извлечение: пустая строка не объявление', stand: { muteWsEvent: '' }, expected: null },
  { name: 'извлечение: не строка не объявление', stand: { muteWsEvent: 42 }, expected: null },
  {
    name: 'извлечение: значение объявлено',
    stand: { muteWsEvent: 'edit.released' },
    expected: 'edit.released',
  },
];

/** Снимок кейсов извлечения: перечень только растёт. */
const EXTRACTION_BASELINE = [
  'извлечение: ключа stand нет',
  'извлечение: пустая строка не объявление',
  'извлечение: не строка не объявление',
  'извлечение: значение объявлено',
];

describe('GUI-сценарии: подавленный кадр объявлен в самом сценарии', () => {
  it('объявление совпадает с реестром, объявлений вне реестра нет', () => {
    const scenarios = scenarioStands();
    const found = [
      ...standRegistryViolations(STAND_FLAGS_REGISTRY, scenarios),
      ...unregisteredStandViolations(STAND_FLAGS_REGISTRY, scenarios),
    ];
    assert.deepEqual(found, [], `реестр ожидаемых объявлений и файлы сценариев разошлись:\n${found.join('\n')}`);
  });

  it('флаг с целевым значением в файле объявлен в stand.muteWsEvent', () => {
    const found = [
      ...new Set(
        scenarioFiles().flatMap((file) => {
          const raw = fs.readFileSync(path.join(SCRIPTS_ROOT, file), 'utf8');
          return muteFlagViolations(file, raw, declaredMute(file));
        }),
      ),
    ];
    assert.deepEqual(
      found,
      [],
      'Сценарий с гейтом на подавленном realtime-кадре объявляет подстроку в файле ' +
        '(ui-probe.md, «Флаг объявляется самим сценарием»); явный CLI-флаг её перекрывает:\n' +
        found.join('\n'),
    );
  });

  it('реестр ожидаемых объявлений только растёт (93c9cee2)', () => {
    const found = standGrowthViolations(STAND_FLAGS_BASELINE, STAND_FLAGS_REGISTRY);
    assert.deepEqual(found, [], `базовая линия реестра нарушена:\n${found.join('\n')}`);
  });

  it('самопроверка: фикстурные кейсы краснят и остаются чистыми (93c9cee2)', () => {
    const failures: string[] = [];
    for (const testCase of SELF_CHECK_CASES) {
      const red = testCase.violations.length > 0;
      if (testCase.expected === 'red' && !red) {
        failures.push(`кейс «${testCase.name}»: ожидался красный, нарушений нет`);
      }
      if (testCase.expected === 'clean' && red) {
        failures.push(`кейс «${testCase.name}»: ожидалась чистота, получено ${JSON.stringify(testCase.violations)}`);
      }
    }
    assert.deepEqual(failures, [], `самопроверка сторожа разошлась с его логикой:\n${failures.join('\n')}`);
  });

  it('самопроверка: извлечение объявления из stand (93c9cee2)', () => {
    const failures: string[] = [];
    for (const testCase of EXTRACTION_CASES) {
      const actual = extractDeclaredMute(testCase.stand);
      if (actual !== testCase.expected) {
        failures.push(
          `кейс «${testCase.name}»: ожидалось ${JSON.stringify(testCase.expected)}, получено ${JSON.stringify(actual)}`,
        );
      }
    }
    assert.deepEqual(failures, [], `извлечение объявления разошлось с фикстурами:\n${failures.join('\n')}`);
  });

  it('реестры кейсов самопроверки только растут (93c9cee2)', () => {
    const found = [
      ...caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES),
      ...caseLineViolations('EXTRACTION_BASELINE', EXTRACTION_BASELINE, EXTRACTION_CASES),
    ];
    assert.deepEqual(found, [], `линии кейсов самопроверки нарушены:\n${found.join('\n')}`);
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
const SELF_SOURCE_SKELETON_HASH = '2c3b651481a8d653';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'объявление совпадает с реестром, объявлений вне реестра нет', hash: 'e2073871fac2e8a8' },
  { name: 'флаг с целевым значением в файле объявлен в stand.muteWsEvent', hash: '780cb5b2cf78b8f3' },
  { name: 'реестр ожидаемых объявлений только растёт (93c9cee2)', hash: '00fee3c48f46e878' },
  { name: 'самопроверка: фикстурные кейсы краснят и остаются чистыми (93c9cee2)', hash: '61ceddc3f424d79e' },
  { name: 'самопроверка: извлечение объявления из stand (93c9cee2)', hash: '9012f690c66e8ac1' },
  { name: 'реестры кейсов самопроверки только растут (93c9cee2)', hash: 'e8bb411e3b78900c' },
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
