/**
 * Сторож объявленных mute-флагов GUI-сценариев стенда (0.17.2, ошибка
 * 93c9cee2 — остаток класса 5de0d411; круг 2 той же ошибки).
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
 *    опустошение или подмена `stand` краснят с именем сценария; базовая линия
 *    {@link STAND_FLAGS_BASELINE} не сокращается — удаление строки краснит
 *    отдельным тестом. В круге 1 сторож проверял только флаг в прозе, и четыре
 *    мутации проверяющего проходили зелёными.
 * 2. Явное упоминание `--mute-ws-event <значение>` в любом поле сценария
 *    требует ровно этого объявления — исторический путь регресса: команда
 *    запуска в описании обещает mute, а объявления в файле нет.
 *
 * Граница. Зависимость от mute у сценария, которого нет в реестре и который
 * нигде не упоминает флаг, статически не видна — её доказывает красная фаза
 * прогона без mute (ui-probe.md, «Подавление realtime-эха»); поэтому новый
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
 * 93c9cee2). Запись линии из реестра снять нельзя: удаление молча возвращает
 * дыру, а основной прогон остаётся зелёным. Добавление строки линию не
 * требует — проверка на включение, а не на равенство.
 */
const STAND_FLAGS_BASELINE = [
  'ui-probe.27f0780a-lock-phantom-clear.scenario.json',
  'ui-probe.27f0780a-lock-phantom-release.scenario.json',
  'ui-probe.39d78d2a-reminder-badge-foreign-comment.scenario.json',
  'ui-probe.da7bbb53-clear-row.scenario.json',
];

/** Объявленная подстрока сценария; `null` — объявления нет, оно пустое или не строка. */
function declaredMute(file: string): string | null {
  const raw = fs.readFileSync(path.join(SCRIPTS_ROOT, file), 'utf8');
  const stand = (JSON.parse(raw) as { stand?: { muteWsEvent?: unknown } }).stand;
  return typeof stand?.muteWsEvent === 'string' && stand.muteWsEvent !== '' ? stand.muteWsEvent : null;
}

/** Все сценарии стенда (образец `*.example.json` — не сценарий). */
function scenarioFiles(): string[] {
  return fs
    .readdirSync(SCRIPTS_ROOT)
    .filter((name) => name.endsWith('.scenario.json') && !name.endsWith('.example.json'))
    .sort();
}

describe('GUI-сценарии: подавленный кадр объявлен в самом сценарии', () => {
  it('объявление совпадает с реестром, объявлений вне реестра нет', () => {
    const found: string[] = [];
    for (const [file, expected] of Object.entries(STAND_FLAGS_REGISTRY)) {
      if (!fs.existsSync(path.join(SCRIPTS_ROOT, file))) {
        found.push(`${file}: файл из реестра не найден`);
        continue;
      }
      const declared = declaredMute(file);
      if (declared !== expected) {
        found.push(
          `${file}: реестр ожидает stand.muteWsEvent = ${JSON.stringify(expected)}, в файле ${JSON.stringify(declared)}`,
        );
      }
    }
    for (const file of scenarioFiles()) {
      if (file in STAND_FLAGS_REGISTRY) continue;
      const declared = declaredMute(file);
      if (declared !== null) {
        found.push(`${file}: объявление ${JSON.stringify(declared)} вне реестра — добавьте строку в STAND_FLAGS_REGISTRY`);
      }
    }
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
    const missing = STAND_FLAGS_BASELINE.filter((file) => !(file in STAND_FLAGS_REGISTRY));
    assert.deepEqual(missing, [], `из реестра сняты ожидаемые объявления:\n${missing.join('\n')}`);
  });
});
