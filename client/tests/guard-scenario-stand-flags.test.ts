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
 * с реестром, «вне реестра», линия роста); фикстурные кейсы
 * {@link SELF_CHECK_CASES} и {@link EXTRACTION_CASES} держат «должно краснить»
 * и «должно быть чисто», а их реестры только растут — удаление строки кейса
 * краснит отдельным тестом. Без самопроверки деградация логики проходила
 * зелёной (круг 2: выключенное сравнение, пустая линия роста, отключённая
 * ветка «вне реестра»).
 *
 * Граница базовой линии. {@link STAND_FLAGS_BASELINE} — снимок реестра на
 * момент доработки круга 2; тест роста краснит, если строка линии исчезла из
 * реестра или линия пуста. Чего линия НЕ держит: одновременное удаление строки
 * линии и строки реестра неотличимо от «так и было» — константу-данные из того
 * же файла тестом не удержать. Линия фиксирует объём доработки, а не вечное
 * обещание; пустую линию ловит самопроверка роста.
 *
 * Граница правила. Зависимость от mute у сценария, которого нет в реестре и
 * который нигде не упоминает флаг, статически не видна — её доказывает красная
 * фаза прогона без mute (ui-probe.md, «Подавление realtime-эха»); поэтому новый
 * сценарий с mute-гейтом добавляется строкой реестра вместе с объявлением.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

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
 * пуста; одновременное удаление строки линии и строки реестра неотличимо от
 * «так и было» — см. шапку файла. Добавление строки линию не требует —
 * проверка на включение, а не на равенство.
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

/** Линия роста: строка базовой линии обязана остаться в реестре, сама линия — не пуста. */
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
 * «red» держат сравнение, «вне реестра» и линию роста — деградация до «всегда
 * чисто» краснит самопроверку с именем кейса.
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
];

/** Снимок кейсов самопроверки: перечень только растёт (удаление строки краснит). */
const SELF_CHECK_BASELINE = [
  'сверка: объявление не совпало с реестром',
  'сверка: файл реестра отсутствует',
  'вне реестра: объявление без строки реестра',
  'рост: строка линии снята из реестра',
  'рост: базовая линия пуста',
  'сверка: совпадает с реестром',
  'вне реестра: все объявления в реестре',
  'рост: линия включена полностью',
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
    const found = new Set<string>();
    for (const file of scenarioFiles()) {
      const raw = fs.readFileSync(path.join(SCRIPTS_ROOT, file), 'utf8');
      const declared = declaredMute(file);
      for (const match of raw.matchAll(MUTE_FLAG)) {
        if (match[1] !== declared) {
          found.add(`${file} :: --mute-ws-event ${match[1]}; stand.muteWsEvent = ${JSON.stringify(declared)}`);
        }
      }
    }
    assert.deepEqual(
      [...found],
      [],
      'Сценарий с гейтом на подавленном realtime-кадре объявляет подстроку в файле ' +
        '(ui-probe.md, «Флаг объявляется самим сценарием»); явный CLI-флаг её перекрывает:\n' +
        [...found].join('\n'),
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
    const missing = [
      ...SELF_CHECK_BASELINE.filter((name) => !SELF_CHECK_CASES.some((testCase) => testCase.name === name)),
      ...EXTRACTION_BASELINE.filter((name) => !EXTRACTION_CASES.some((testCase) => testCase.name === name)),
    ];
    assert.deepEqual(missing, [], `из самопроверки сняты кейсы:\n${missing.join('\n')}`);
  });
});
