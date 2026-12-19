/**
 * Юнит-тесты разбора и валидации JSON-сценария стенда UI-проверок
 * (`client/scripts/ui-probe-scenario.mjs`, задача 5c5b30e2).
 *
 * Модуль чистый (без Electron, сети и CDP), поэтому проверяется без запущенного
 * клиента: основной разбор и все сценарии ошибок — здесь. Сам раннер
 * (`ui-probe.mjs`) требует живого клиента и юнит-тестами не покрывается.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import {
  DEFAULT_STEP_TIMEOUT,
  REGION_CHECK_KINDS,
  ScenarioError,
  fileLogViolations,
  formatFileLogViolations,
  normalizeModifiers,
  parseLogLines,
  parseScenario,
  pickText,
  resolveKey,
  resolveStepTexts,
  sameLogValue,
  stepHasTexts,
  stepKind,
  substituteVarsInString,
  validateScenario,
} from '../scripts/ui-probe-scenario.mjs';

function scenarioFrom(steps: unknown[]): unknown {
  return { name: 'probe', steps };
}

test('parseScenario: сценарий со всеми действиями разбирается и нормализуется', () => {
  const scenario = parseScenario(
    JSON.stringify(
      scenarioFrom([
        { key: 'ArrowDown' },
        { click: '#feed' },
        { click: { selector: '.card', at: [4, 6] } },
        { click: [640, 400] },
        { hover: '#card' },
        { hover: { selector: '.row', at: [2, 3] } },
        { text: 'привет' },
        { waitFor: { expression: 'document.readyState === "complete"', frames: 2 } },
        { probe: { name: 'rows', expression: 'document.querySelectorAll(".row").length' } },
        { shot: { file: '01.png', clip: '.feed' } },
        { eval: 'document.querySelector("#x").focus()' },
      ]),
    ),
  );

  assert.equal(scenario.name, 'probe');
  assert.equal(scenario.timeout, DEFAULT_STEP_TIMEOUT);
  assert.equal(scenario.steps.length, 11);
  assert.deepEqual(
    scenario.steps.map((step) => step.kind),
    ['key', 'click', 'click', 'click', 'hover', 'hover', 'text', 'waitFor', 'probe', 'shot', 'eval'],
  );
  assert.equal(scenario.steps[0]?.key?.code, 'ArrowDown');
  assert.deepEqual(scenario.steps[1]?.click, {
    selector: '#feed',
    at: null,
    x: null,
    y: null,
    count: 1,
    allowMismatch: false,
  });
  assert.deepEqual(scenario.steps[2]?.click, {
    selector: '.card',
    at: [4, 6],
    x: null,
    y: null,
    count: 1,
    allowMismatch: false,
  });
  assert.deepEqual(scenario.steps[3]?.click, {
    selector: null,
    at: null,
    x: 640,
    y: 400,
    count: 1,
    allowMismatch: false,
  });
  assert.deepEqual(scenario.steps[4]?.hover, { selector: '#card', at: null, x: null, y: null });
  assert.deepEqual(scenario.steps[5]?.hover, { selector: '.row', at: [2, 3], x: null, y: null });
  assert.equal(scenario.steps[6]?.text, 'привет');
  assert.deepEqual(scenario.steps[7]?.waitFor, {
    expression: 'document.readyState === "complete"',
    frames: 2,
  });
  assert.deepEqual(scenario.steps[8]?.probe, {
    name: 'rows',
    expression: 'document.querySelectorAll(".row").length',
  });
  assert.deepEqual(scenario.steps[9]?.shot, { file: '01.png', clip: { selector: '.feed' } });
  assert.deepEqual(scenario.steps[10]?.eval, {
    name: 'eval11',
    expression: 'document.querySelector("#x").focus()',
  });
});

test('parseScenario: битый JSON и неверная форма — ScenarioError', () => {
  assert.throws(() => parseScenario('{ не json'), ScenarioError);
  assert.throws(() => parseScenario('[]'), ScenarioError);
  assert.throws(() => validateScenario(null), ScenarioError);
  assert.throws(() => validateScenario({ steps: [] }), ScenarioError);
  assert.throws(() => validateScenario({ steps: 'nope' }), ScenarioError);
});

test('validateScenario: неизвестные поля сценария и шага отвергаются', () => {
  assert.throws(
    () => validateScenario({ name: 'x', steps: [{ key: 'Tab' }], extra: true }),
    ScenarioError,
  );
  assert.throws(
    () => validateScenario({ steps: [{ key: 'Tab', bogus: 1 }] }),
    ScenarioError,
  );
});

test('validateScenario: serverLog — допустимое верхнее поле (проверяет стенд)', () => {
  // Правила лога исполняет стенд (`ui-probe-stand.mjs`), но в файле сценария
  // это законное поле: без него раннер отвергал бы сценарий с гейтом по логу
  // (ошибка 58c55bb9).
  const scenario = validateScenario({
    name: 'log-gate',
    serverLog: { absent: ['"status":422'], present: ['"status":200'] },
    steps: [{ key: 'Tab' }],
  });
  assert.equal(scenario.name, 'log-gate');
  assert.equal(scenario.steps.length, 1);
});

test('stepKind: ровно одно действие на шаг', () => {
  assert.equal(stepKind({ key: 'Enter' }), 'key');
  assert.equal(stepKind({ shot: 'a.png' }), 'shot');
  assert.throws(() => stepKind({ key: 'Enter', click: '#x' }), ScenarioError);
  assert.throws(() => stepKind({ name: 'no-action' }), ScenarioError);
  assert.throws(() => stepKind('not-an-object' as unknown), ScenarioError);
});

test('нормализация шага key: имя → key/code/keyCode', () => {
  const scenario = validateScenario(scenarioFrom([{ key: 'ArrowDown' }, { key: 'a' }]));
  assert.deepEqual(scenario.steps[0]?.key, {
    key: 'ArrowDown',
    code: 'ArrowDown',
    keyCode: 40,
    modifiers: 0,
  });
  assert.deepEqual(scenario.steps[1]?.key, { key: 'a', code: 'KeyA', keyCode: 65, modifiers: 0 });
});

test('шаг key: модификаторы на уровне шага и в объекте', () => {
  const scenario = validateScenario(
    scenarioFrom([
      { key: 'a', modifiers: ['ctrl'] },
      { key: { key: 'ArrowRight', modifiers: ['shift', 'alt'] } },
    ]),
  );
  assert.deepEqual(scenario.steps[0]?.key, { key: 'a', code: 'KeyA', keyCode: 65, modifiers: 2 });
  assert.equal(scenario.steps[1]?.key?.modifiers, 9);
  // Модификаторы либо в объекте, либо рядом — не одновременно.
  assert.throws(
    () => validateScenario(scenarioFrom([{ key: { key: 'a' }, modifiers: ['ctrl'] }])),
    ScenarioError,
  );
});

test('resolveKey: явные code/keyCode для редких клавиш и ошибки на неизвестных', () => {
  assert.deepEqual(resolveKey({ key: 'F13', code: 'F13', keyCode: 124 }), {
    key: 'F13',
    code: 'F13',
    keyCode: 124,
    modifiers: 0,
  });
  assert.throws(() => resolveKey('F13'), ScenarioError);
  assert.throws(() => resolveKey(''), ScenarioError);
  assert.throws(() => resolveKey({ key: 'a', unknown: 1 }), ScenarioError);
});

test('SPECIAL_KEYS: F1–F12 задаются строкой (code = key, keyCode 112…123)', () => {
  // Инвариант на весь диапазон: строка «Fn» — это ровно та же клавиша, что
  // прежняя обходная объектная запись {key, code, keyCode}; сценарии стенда
  // переводятся на строку без изменения CDP-события (задача 9243e6d4).
  for (let n = 1; n <= 12; n += 1) {
    assert.deepEqual(resolveKey(`F${n}`), {
      key: `F${n}`,
      code: `F${n}`,
      keyCode: 111 + n,
      modifiers: 0,
    });
  }
  const scenario = validateScenario(
    scenarioFrom([
      { key: 'F6' },
      { key: 'F6', modifiers: ['shift'] },
      { key: { key: 'F6', code: 'F6', keyCode: 117, modifiers: ['shift'] } },
    ]),
  );
  assert.deepEqual(scenario.steps[0]?.key, { key: 'F6', code: 'F6', keyCode: 117, modifiers: 0 });
  // Строковая запись с модификатором рядом равна объектной — эталон для
  // перевода существующих сценариев.
  assert.deepEqual(scenario.steps[1]?.key, scenario.steps[2]?.key);
  // За пределами карты строковая форма по-прежнему требует объектной записи.
  assert.throws(() => validateScenario(scenarioFrom([{ key: 'F13' }])), ScenarioError);
});

test('resolveKey: неизвестная клавиша с модификатором не проходит молча', () => {
  // Сценарий с опечаткой в клавише не должен давать зелёный отчёт: строка с
  // модификатором на уровне шага разбирается так же строго, как без него
  // (задача b4bfb0b0).
  for (const name of ['f6', 'F06', 'Tpyo', 'F13']) {
    assert.throws(
      () => validateScenario(scenarioFrom([{ key: name, modifiers: ['ctrl'] }])),
      (error: unknown) =>
        error instanceof ScenarioError && /неизвестная клавиша/.test(error.message),
      `${name} с модификатором — явная ошибка разбора`,
    );
  }
  // Объектная форма для клавиш вне карты SPECIAL_KEYS валидна только с явными
  // code и keyCode; без них «клавиша без кода» не собирается.
  assert.throws(() => resolveKey({ key: 'F13' }), ScenarioError);
  assert.throws(() => resolveKey({ key: 'F13', code: 'F13' }), ScenarioError);
  assert.deepEqual(resolveKey({ key: 'F13', code: 'F13', keyCode: 124 }), {
    key: 'F13',
    code: 'F13',
    keyCode: 124,
    modifiers: 0,
  });
});

test('SPECIAL_KEYS: поиск только по собственным ключам карты', () => {
  // Имена прототипа Object не являются клавишами и не должны давать
  // «клавишу без кода» (задача b4bfb0b0, Object.hasOwn).
  for (const name of ['toString', 'constructor', 'hasOwnProperty']) {
    assert.throws(
      () => resolveKey(name),
      (error: unknown) =>
        error instanceof ScenarioError && /неизвестная клавиша/.test(error.message),
      `${name}: не клавиша`,
    );
  }
  assert.throws(
    () => validateScenario(scenarioFrom([{ key: 'toString', modifiers: ['ctrl'] }])),
    ScenarioError,
  );
  // Карта не отравлена: настоящая клавиша по-прежнему разрешается.
  assert.equal(resolveKey('F6').keyCode, 117);
});

test('normalizeModifiers: имена, маска и ошибки', () => {
  assert.equal(normalizeModifiers(undefined), 0);
  assert.equal(normalizeModifiers(['shift', 'ctrl']), 10);
  assert.equal(normalizeModifiers(['Shift']), 8);
  assert.equal(normalizeModifiers(3), 3);
  assert.throws(() => normalizeModifiers(['hyper']), ScenarioError);
  assert.throws(() => normalizeModifiers(['constructor']), ScenarioError);
  assert.throws(() => normalizeModifiers(['__proto__']), ScenarioError);
  assert.throws(() => normalizeModifiers(16), ScenarioError);
  assert.throws(() => normalizeModifiers('shift'), ScenarioError);
});

test('waitFor: формы выражения, кадров и пустого объекта', () => {
  const scenario = validateScenario(
    scenarioFrom([
      { waitFor: 'a === 1' },
      { waitFor: 3 },
      { waitFor: {} },
      { waitFor: { expression: 'b', frames: 1 } },
    ]),
  );
  assert.deepEqual(scenario.steps[0]?.waitFor, { expression: 'a === 1', frames: 0 });
  assert.deepEqual(scenario.steps[1]?.waitFor, { expression: null, frames: 3 });
  assert.deepEqual(scenario.steps[2]?.waitFor, { expression: null, frames: 2 });
  assert.deepEqual(scenario.steps[3]?.waitFor, { expression: 'b', frames: 1 });
  assert.throws(() => validateScenario(scenarioFrom([{ waitFor: { frames: 0 } }])), ScenarioError);
});

test('probe: строка и объект, автоимя', () => {
  const scenario = validateScenario(
    scenarioFrom([{ probe: 'document.title' }, { probe: { name: 'n', expression: '1 + 1' } }]),
  );
  assert.deepEqual(scenario.steps[0]?.probe, { name: 'probe1', expression: 'document.title' });
  assert.deepEqual(scenario.steps[1]?.probe, { name: 'n', expression: '1 + 1' });
});

test('shot: clip-формы и защита от выхода за каталог отчёта', () => {
  const scenario = validateScenario(
    scenarioFrom([
      { shot: '01.png' },
      { shot: { file: 'sub/02.png', clip: [1, 2, 3, 4] } },
      { shot: { file: '03.png', clip: { x: 1, y: 2, width: 3, height: 4 } } },
    ]),
  );
  assert.deepEqual(scenario.steps[0]?.shot, { file: '01.png', clip: null });
  assert.deepEqual(scenario.steps[1]?.shot, {
    file: 'sub/02.png',
    clip: { x: 1, y: 2, width: 3, height: 4 },
  });
  assert.deepEqual(scenario.steps[2]?.shot, {
    file: '03.png',
    clip: { x: 1, y: 2, width: 3, height: 4 },
  });
  assert.throws(() => validateScenario(scenarioFrom([{ shot: '../escape.png' }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ shot: 'C:/abs.png' }])), ScenarioError);
  assert.throws(
    () => validateScenario(scenarioFrom([{ shot: { file: 'a.png', clip: [1, 2, 0, 4] } }])),
    ScenarioError,
  );
});

test('click: селектор и координаты взаимоисключающи, нужен один из них', () => {
  assert.throws(
    () => validateScenario(scenarioFrom([{ click: { selector: '#x', x: 1 } }])),
    ScenarioError,
  );
  assert.throws(() => validateScenario(scenarioFrom([{ click: {} }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ click: [1, 2, 3] }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ click: { selector: '#x', bogus: 1 } }])), ScenarioError);
});

test('click.count: двойной клик; ноль/дробь/нечисло отвергаются; у hover поля нет', () => {
  const scenario = validateScenario(scenarioFrom([{ click: { selector: '.cal-day', count: 2 } }]));
  assert.equal(scenario.steps[0]?.click?.count, 2, 'count=2 — двойной клик');
  assert.throws(
    () => validateScenario(scenarioFrom([{ click: { selector: '#x', count: 0 } }])),
    ScenarioError,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ click: { selector: '#x', count: 1.5 } }])),
    ScenarioError,
  );
  // У наведения `count` — неизвестное поле (наведение не кликает).
  assert.throws(
    () => validateScenario(scenarioFrom([{ hover: { selector: '#x', count: 2 } }])),
    ScenarioError,
  );
});

test('click.allowMismatch: по умолчанию false; true только с selector; у hover и drag поля нет', () => {
  // По умолчанию промах после перемеров ВАЛИТ шаг (блокер af96d388): флаг
  // обязан быть явным, а значение по умолчанию — false.
  const byDefault = validateScenario(scenarioFrom([{ click: { selector: '.canvas', at: [300, 40] } }]));
  assert.equal(byDefault.steps[0]?.click?.allowMismatch, false, 'по умолчанию промах запрещён');

  const allowed = validateScenario(
    scenarioFrom([{ click: { selector: '.canvas', at: [300, 40], allowMismatch: true } }]),
  );
  assert.equal(allowed.steps[0]?.click?.allowMismatch, true, 'явное разрешение сохраняется');

  // Без селектора попадание не проверяется — разрешать нечего.
  assert.throws(
    () => validateScenario(scenarioFrom([{ click: { x: 10, y: 20, allowMismatch: true } }])),
    ScenarioError,
  );
  // Не булево — ошибка валидации, а не «истинно всё, что не false».
  assert.throws(
    () => validateScenario(scenarioFrom([{ click: { selector: '#x', allowMismatch: 'yes' } }])),
    ScenarioError,
  );
  // У наведения флага нет: точка наведения сверяется с целью, и промах всегда
  // валит шаг — «наведение по пустой точке» стенду не нужно (af96d388).
  assert.throws(
    () => validateScenario(scenarioFrom([{ hover: { selector: '#x', allowMismatch: true } }])),
    ScenarioError,
  );
  // У точек drag флага тоже нет: источник и цель обязаны попадать в свой элемент.
  assert.throws(
    () =>
      validateScenario(
        scenarioFrom([
          { drag: { from: { selector: '#handle', allowMismatch: true }, to: '#row', expect: '#row' } },
        ]),
      ),
    ScenarioError,
  );
  assert.throws(
    () =>
      validateScenario(
        scenarioFrom([
          { drag: { from: '#handle', to: { selector: '#row', allowMismatch: true }, expect: '#row' } },
        ]),
      ),
    ScenarioError,
  );
});

test('hover: та же форма точки, что у click; ошибки называют поле «hover»', () => {
  const scenario = validateScenario(scenarioFrom([{ hover: { selector: '.row', at: [1, 2] } }]));
  assert.deepEqual(scenario.steps[0]?.hover, { selector: '.row', at: [1, 2], x: null, y: null });
  assert.throws(
    () => validateScenario(scenarioFrom([{ hover: { selector: '#x', x: 1 } }])),
    ScenarioError,
  );
  assert.throws(() => validateScenario(scenarioFrom([{ hover: {} }])), ScenarioError);
  // Ошибка обязана называть поле `hover`, а не `click` (общий нормализатор точки).
  assert.throws(
    () => validateScenario(scenarioFrom([{ hover: [1, 2, 3] }])),
    (err: unknown) => err instanceof ScenarioError && /\.hover/.test(err.message),
  );
});

test('drag: составной жест нормализуется; expect обязателен', () => {
  const scenario = validateScenario(
    scenarioFrom([
      {
        drag: {
          from: '#handle',
          to: { selector: '.row', at: [10, 2] },
          expect: '.row',
          steps: 6,
          duration: 120,
          modifiers: ['shift'],
          targetTimeout: 3000,
        },
      },
      { drag: { from: [1, 2], to: [30, 40], expect: '.drop' } },
    ]),
  );
  assert.deepEqual(scenario.steps[0]?.drag, {
    from: { selector: '#handle', at: null, x: null, y: null },
    to: { selector: '.row', at: [10, 2], x: null, y: null },
    expect: '.row',
    steps: 6,
    duration: 120,
    modifiers: 8,
    targetTimeout: 3000,
  });
  assert.deepEqual(scenario.steps[1]?.drag, {
    from: { selector: null, at: null, x: 1, y: 2 },
    to: { selector: null, at: null, x: 30, y: 40 },
    expect: '.drop',
    steps: 8,
    duration: 0,
    modifiers: 0,
    targetTimeout: 2000,
  });
  // expect обязателен: без него промах координат молча давал бы «ok».
  assert.throws(() => validateScenario(scenarioFrom([{ drag: { from: '#h', to: '#t' } }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ drag: { to: '#t', expect: '#t' } }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ drag: { from: '#h', expect: '#t' } }])), ScenarioError);
  assert.throws(
    () => validateScenario(scenarioFrom([{ drag: { from: '#h', to: '#t', expect: '#t', steps: 0 } }])),
    ScenarioError,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ drag: { from: '#h', to: '#t', expect: '#t', bogus: 1 } }])),
    ScenarioError,
  );
});

test('text и timeout: пустая строка и нечисловой лимит отвергаются', () => {
  assert.throws(() => validateScenario(scenarioFrom([{ text: '' }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ key: 'Tab', timeout: 0 }])), ScenarioError);
  assert.throws(() => validateScenario({ steps: [{ key: 'Tab' }], timeout: -1 }), ScenarioError);
  const scenario = validateScenario(scenarioFrom([{ key: 'Tab', timeout: 250 }]));
  assert.equal(scenario.steps[0]?.timeout, 250);
});

test('assert: регион и проверки нормализуются с значениями по умолчанию', () => {
  const scenario = validateScenario(
    scenarioFrom([
      {
        assert: {
          name: 'cloud',
          region: '.cloud.halo',
          checks: [
            { kind: 'notBlank' },
            { kind: 'colorAt', at: [3, 4], color: '#ffffff' },
            { kind: 'hasColor', color: '#000000', minPixels: 5 },
            { kind: 'distinct', minColors: 4 },
          ],
        },
      },
      { assert: { region: [10, 20, 30, 40], checks: [{ kind: 'notBlank', minRatio: 0.5 }] } },
    ]),
  );
  assert.ok(REGION_CHECK_KINDS.includes('notBlank'));
  assert.equal(scenario.steps[0]?.kind, 'assert');
  const first = scenario.steps[0]?.assert;
  assert.equal(first?.name, 'cloud');
  assert.deepEqual(first?.region, { selector: '.cloud.halo' });
  assert.equal(first?.checks.length, 4);
  assert.equal(first?.checks[0]?.name, 'notBlank1');
  assert.deepEqual(first?.checks[1], {
    kind: 'colorAt',
    name: 'colorAt2',
    at: [3, 4],
    color: '#ffffff',
    tolerance: 8,
  });
  assert.deepEqual(first?.checks[2], {
    kind: 'hasColor',
    name: 'hasColor3',
    color: '#000000',
    tolerance: 8,
    minPixels: 5,
  });
  assert.deepEqual(first?.checks[3], { kind: 'distinct', name: 'distinct4', minColors: 4 });
  assert.equal(first?.evidence, false);
  const second = scenario.steps[1]?.assert;
  assert.deepEqual(second?.region, { x: 10, y: 20, width: 30, height: 40 });
  assert.equal(second?.name, 'assert2');
});

test('assert: ошибки формы региона и проверок', () => {
  assert.throws(() => validateScenario(scenarioFrom([{ assert: { checks: [{ kind: 'notBlank' }] } }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ assert: { region: '.x', checks: [] } }])), ScenarioError);
  assert.throws(
    () => validateScenario(scenarioFrom([{ assert: { region: '.x', checks: [{ kind: 'blur' }] } }])),
    ScenarioError,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ assert: { region: '.x', checks: [{ kind: 'notBlank', bogus: 1 }] } }])),
    ScenarioError,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ assert: { region: '.x', checks: [{ kind: 'colorAt', at: [1], color: '#fff' }] } }])),
    ScenarioError,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ assert: { region: '.x', checks: [{ kind: 'notBlank' }], evidence: 'да' } }])),
    ScenarioError,
  );
});

test('api: метод/путь/выражение и ожидание как мета-поле', () => {
  const scenario = validateScenario(
    scenarioFrom([
      {
        name: 'db',
        api: {
          name: 'comment-in-db',
          path: '/networks/{{networkId}}/thoughts/{{thoughtId}}/comments',
          expression: "data.find((c) => c.kind === 'permanent').body_md",
        },
        expect: '**текст**',
      },
      { api: { path: '/networks' } },
    ]),
  );
  assert.equal(scenario.steps[0]?.kind, 'api');
  assert.deepEqual(scenario.steps[0]?.api, {
    name: 'comment-in-db',
    method: 'GET',
    path: '/networks/{{networkId}}/thoughts/{{thoughtId}}/comments',
    expression: "data.find((c) => c.kind === 'permanent').body_md",
  });
  assert.equal(scenario.steps[0]?.expect, '**текст**');
  assert.deepEqual(scenario.steps[1]?.api, { name: 'api2', method: 'GET', path: '/networks', expression: null });
});

test('api: необязательное JSON-тело запроса', () => {
  const scenario = validateScenario(
    scenarioFrom([
      {
        name: 'seed',
        api: {
          name: 'seed-record',
          method: 'POST',
          path: '/networks/{{networkId}}/thoughts/{{thoughtId}}/comments',
          body: { kind: 'chronological', body_md: 'текст' },
          expression: 'data.id',
        },
      },
    ]),
  );
  assert.deepEqual(scenario.steps[0]?.api, {
    name: 'seed-record',
    method: 'POST',
    path: '/networks/{{networkId}}/thoughts/{{thoughtId}}/comments',
    expression: 'data.id',
    body: { kind: 'chronological', body_md: 'текст' },
  });
  // Тело не объект — ошибка валидации.
  assert.throws(
    () => validateScenario(scenarioFrom([{ api: { path: '/x', body: 'text' } }])),
    ScenarioError,
  );
});

test('api: ошибки метода/пути и формы', () => {
  assert.throws(() => validateScenario(scenarioFrom([{ api: { path: 'networks' } }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ api: { method: 'TRACE', path: '/x' } }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ api: 'x' }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ api: { path: '/x', bogus: 1 } }])), ScenarioError);
});

test('expect: допустим только у probe и api', () => {
  const ok = validateScenario(scenarioFrom([{ probe: '1 + 1', expect: 2 }]));
  assert.equal(ok.steps[0]?.expect, 2);
  assert.throws(() => validateScenario(scenarioFrom([{ key: 'Tab', expect: 1 }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ shot: 'a.png', expect: 1 }])), ScenarioError);
  // `expect` — СОСЕД действия, а не поле внутри объекта `probe`/`api`:
  // вложенная форма отвергается как неизвестное поле действия.
  assert.throws(
    () => validateScenario(scenarioFrom([{ probe: { expression: '1 + 1', expect: 2 } }])),
    ScenarioError,
    'expect внутри probe — неизвестное поле probe',
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ api: { path: '/x', expect: 1 } }])),
    ScenarioError,
    'expect внутри api — неизвестное поле api',
  );
});

test('expectFrom: ожидание — снимок ранее выполненного шага (делает сценарий самопроверяемым)', () => {
  const scenario = validateScenario(
    scenarioFrom([
      {
        name: 'headings-before',
        api: { name: 'headings-before', path: '/networks/{{networkId}}/publications/{{pubId}}/assembly', expression: 'data.sections.map((s) => s.heading)' },
      },
      { key: 'Tab' },
      {
        name: 'headings-after',
        api: { name: 'headings-after', path: '/networks/{{networkId}}/publications/{{pubId}}/assembly', expression: 'data.sections.map((s) => s.heading)' },
        expectFrom: 'headings-before',
      },
      { probe: { name: 'rows', expression: '[1]' }, expectFrom: 'headings-before' },
    ]),
  );
  assert.equal(scenario.steps[0]?.expectFrom, undefined, 'снимок «до» ожидания не требует');
  assert.equal(scenario.steps[2]?.expectFrom, 'headings-before');
  assert.equal(scenario.steps[2]?.expect, undefined, 'литерал и снимок не смешиваются');
  assert.equal(scenario.steps[3]?.kind, 'probe');
  assert.equal(scenario.steps[3]?.expectFrom, 'headings-before', 'снимок работает и у probe');
  // «expectFrom» допустим только у probe/api (как и «expect»).
  assert.throws(() => validateScenario(scenarioFrom([{ key: 'Tab', expectFrom: 'x' }])), ScenarioError);
  assert.throws(() => validateScenario(scenarioFrom([{ shot: 'a.png', expectFrom: 'x' }])), ScenarioError);
  // Ожидание задаётся либо литералом, либо снимком — не обоими.
  assert.throws(
    () => validateScenario(scenarioFrom([{ api: { path: '/x' }, expect: 1, expectFrom: 'x' }])),
    ScenarioError,
  );
  // Пустое имя шага-снимка отвергается.
  assert.throws(
    () => validateScenario(scenarioFrom([{ api: { path: '/x' }, expectFrom: '' }])),
    ScenarioError,
  );
  // Самоссылка — тавтология: раннер кладёт значение шага в `context.values` под
  // его именем ДО проверки ожидания, поэтому шаг сверялся бы сам с собой и был
  // бы всегда зелёным. Валидация обязана отвергать такую ссылку.
  assert.throws(
    () =>
      validateScenario(
        scenarioFrom([{ name: 'p', probe: { name: 'p', expression: '1' }, expectFrom: 'p' }]),
      ),
    ScenarioError,
  );
  // Автоимя шага — тоже самоссылка (ключ снимка в `context.values` — имя ШАГА,
  // а не вложенное имя пробы).
  assert.throws(
    () => validateScenario(scenarioFrom([{ probe: { expression: '1' }, expectFrom: '1:probe' }])),
    ScenarioError,
  );
});

test('texts: словарь ожиданий разбирается, а подстановки сверяются с ним', () => {
  const scenario = parseScenario(
    JSON.stringify({
      name: 'lang',
      texts: { menuClear: { ru: 'Очистить', en: 'Clear' } },
      steps: [
        {
          name: 'menu',
          probe: "document.querySelector('.menu')?.textContent",
          expect: '{{text:menuClear}}',
        },
      ],
    }),
  );
  assert.deepEqual(scenario.texts, { menuClear: { ru: 'Очистить', en: 'Clear' } });
  assert.equal(
    scenario.steps[0]?.expect,
    '{{text:menuClear}}',
    'подстановка живёт в шаге до прогона',
  );

  // Ключа нет в словаре — опечатка не должна доходить до живого клиента.
  assert.throws(
    () =>
      validateScenario({
        texts: { menuClear: { ru: 'Очистить', en: 'Clear' } },
        steps: [{ probe: '1', expect: '{{text:menuClaer}}' }],
      }),
    /ключа нет в словаре/,
  );
  // Подстановка без словаря — тоже ошибка разбора, а не пустая строка.
  assert.throws(
    () => validateScenario(scenarioFrom([{ probe: '1', expect: '{{text:menuClear}}' }])),
    /словаря ожиданий «texts» нет/,
  );
  // «Мёртвый» ключ словаря — долг, который копится: он запрещён.
  assert.throws(
    () =>
      validateScenario({
        texts: { unused: { ru: 'а', en: 'a' } },
        steps: [{ probe: '1', expect: '1' }],
      }),
    /нигде не используется/,
  );
  // Ключ и языковой тег обязаны быть валидными, текст — непустым.
  assert.throws(
    () => validateScenario({ texts: { 'menu clear': { ru: 'а' } }, steps: [{ probe: '1' }] }),
    ScenarioError,
  );
  assert.throws(
    () => validateScenario({ texts: { key: { 'ru-RU-x': 'а' } }, steps: [{ probe: '1' }] }),
    ScenarioError,
  );
  assert.throws(
    () => validateScenario({ texts: { key: { en: '' } }, steps: [{ probe: '1' }] }),
    ScenarioError,
  );
});

test('pickText/resolveStepTexts: текст выбирается по фактическому языку интерфейса', () => {
  const texts = { clear: { ru: 'Очистить', en: 'Clear' }, menu: { ru: 'Меню', en: 'Menu' } };
  assert.equal(pickText(texts, 'clear', 'ru'), 'Очистить');
  assert.equal(pickText(texts, 'clear', 'en'), 'Clear');
  // Региональный тег откатывается к базовому языку.
  assert.equal(pickText(texts, 'clear', 'en-US'), 'Clear');
  // Языка нет и базового нет — ошибка, а не чужой текст.
  assert.throws(() => pickText(texts, 'clear', 'zh'), /нет текста для языка «zh»/);
  assert.equal(pickText({ clear: { ru: 'Очистить' } }, 'clear', 'ru-RU'), 'Очистить');
  assert.throws(() => pickText(texts, 'clear', ''), /язык интерфейса не определён/);

  const step = {
    index: 0,
    kind: 'probe' as const,
    name: 'menu',
    timeout: 1000,
    expect: '{{text:clear}}',
    probe: { name: 'p', expression: "document.querySelector('.menu-item')?.textContent" },
    waitFor: {
      expression: "document.querySelector('.x')?.textContent === '{{text:menu}}'",
      frames: 0,
    },
  };
  assert.equal(stepHasTexts(step), true);
  const resolved = resolveStepTexts(step, texts, 'en');
  assert.equal(resolved.expect, 'Clear');
  assert.equal(resolved.waitFor?.expression, "document.querySelector('.x')?.textContent === 'Menu'");
  // Исходный шаг не меняется: нормализованный сценарий остаётся неизменным, а в
  // отчёт попадает подставленное ожидание.
  assert.equal(step.expect, '{{text:clear}}');
  assert.equal(step.waitFor.expression, "document.querySelector('.x')?.textContent === '{{text:menu}}'");
  // Шаг без подстановок словарём не считается.
  assert.equal(
    stepHasTexts({ ...step, expect: 'literal', waitFor: { expression: '1', frames: 0 } }),
    false,
  );
});

test('substituteVarsInString: {{имя}} подставляется, {{text:…}} и неизвестное имя — нет', () => {
  const vars: Record<string, string> = { networkId: 'abc-123', probe: 'me' };
  const resolve = (key: string): string | undefined =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : undefined;
  assert.equal(substituteVarsInString('probe-{{networkId}}', resolve), 'probe-abc-123');
  // Пробелы вокруг имени и несколько токенов в одной строке.
  assert.equal(substituteVarsInString('{{ probe }} / {{networkId}}', resolve), 'me / abc-123');
  // Словарь ожиданий {{text:…}} НЕ передаётся в resolveVar: ключ словаря — не
  // переменная прогона, и вызов резолвера для него был бы ошибкой (замечание
  // проверки к 5eea6e62: тест обязан краснеть, если skip снять).
  const strictResolve = (key: string): string | undefined => {
    if (key.startsWith('text:')) {
      throw new Error(`resolveVar не должен вызываться для ключа словаря «${key}»`);
    }
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : undefined;
  };
  assert.equal(substituteVarsInString('{{text:apply}}', strictResolve), '{{text:apply}}');
  assert.equal(substituteVarsInString('{{missing}}', strictResolve), '{{missing}}');
  assert.equal(substituteVarsInString('plain', strictResolve), 'plain');
});

/** Regex-литералы в исходнике JS/TS, содержащие `{{` (в том числе `\{\{`). */
function regexLiteralsWithBraces(src: string): string[] {
  const sf = ts.createSourceFile('script.mjs', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const text = node.getText(sf);
      const normalized = text.replace(/\\\{/g, '{');
      if (normalized.includes('{{')) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

test('substituteVarsInString: единая реализация у раннера и стенда (нет копий regex)', () => {
  // Сторож на расхождение (задача 5eea6e62): оба скрипта импортируют общую
  // подстановку из модуля сценария и не держат ЛЮБОГО regex-литерала с `{{`
  // (ни `/\{\{…/`, ни `/{{…/` — замечание проверки: подстрочная сверка
  // пропускала локальные формы). Разбор — через парсер TypeScript, чтобы
  // строки и комментарии с `{{…}}` не давали ложных срабатываний.
  const scripts = path.resolve(import.meta.dirname, '..', 'scripts');
  for (const file of ['ui-probe.mjs', 'ui-probe-stand.mjs']) {
    const src = readFileSync(path.join(scripts, file), 'utf8');
    assert.match(
      src,
      /import\s*\{[^}]*\bsubstituteVarsInString\b[^}]*\}\s*from\s*'\.\/ui-probe-scenario\.mjs'/,
      `${file}: нет импорта substituteVarsInString`,
    );
    assert.deepEqual(
      regexLiteralsWithBraces(src),
      [],
      `${file}: локальный regex-литерал с {{ — используй substituteVarsInString из ui-probe-scenario.mjs`,
    );
  }
});

test('fileLog: валидация шага — file/expect и filterNames', () => {
  const ok = validateScenario({
    name: 'log',
    steps: [
      {
        name: 'dialog-log',
        fileLog: {
          file: '{{dialogLog}}',
          expect: [
            { kind: 'showOpenDialog', title: 'Select image', filterNames: ['Images'] },
          ],
        },
      },
    ],
  });
  assert.equal(ok.steps[0]?.kind, 'fileLog');
  assert.deepEqual(ok.steps[0]?.fileLog, {
    file: '{{dialogLog}}',
    expect: [{ kind: 'showOpenDialog', title: 'Select image', filterNames: ['Images'] }],
  });
  assert.throws(
    () => validateScenario(scenarioFrom([{ fileLog: 'x' }])),
    /fileLog: ожидается объект/,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ fileLog: { file: '', expect: [{ title: 'a' }] } }])),
    /fileLog\.file/,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ fileLog: { file: 'x', expect: [] } }])),
    /fileLog\.expect/,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ fileLog: { file: 'x', expect: [{}] } }])),
    /пустая запись/,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ fileLog: { file: 'x', expect: [{ filterNames: 'Images' }] } }])),
    /filterNames/,
  );
  assert.throws(
    () => validateScenario(scenarioFrom([{ fileLog: { file: 'x', expect: [{ filterNames: [''] }] } }])),
    /filterNames/,
  );
  assert.throws(
    () =>
      validateScenario(
        scenarioFrom([{ fileLog: { file: 'x', expect: [{ title: 'a' }], extra: 1 } }]),
      ),
    /неизвестное поле/,
  );
  // Верхнеуровневый expect — только у probe/api; у fileLog ожидание внутри.
  assert.throws(
    () =>
      validateScenario(
        scenarioFrom([{ fileLog: { file: 'x', expect: [{ title: 'a' }] }, expect: [] }]),
      ),
    /expect/,
  );
});

test('parseLogLines: JSONL, пустые строки, ошибки с номером строки', () => {
  assert.deepEqual(parseLogLines('{"a":1}\n\n{"b":2}\r\n'), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(parseLogLines(''), []);
  assert.throws(() => parseLogLines('{"a":1}\n{oops}', 'журнал'), /строка 2 — не JSON/);
  assert.throws(() => parseLogLines('[1,2]'), /строка 1 — ожидается JSON-объект/);
});

test('fileLogViolations: порядок, title, filterNames, число записей', () => {
  const expected = [
    {
      kind: 'showOpenDialog',
      title: 'Select image',
      filterNames: ['Images'],
      properties: ['openFile'],
    },
    { kind: 'showSaveDialog', title: 'Save export' },
  ];
  const log = [
    '{"kind":"showOpenDialog","title":"Select image","filters":[{"name":"Images","extensions":["png"]}],"properties":["openFile"]}',
    '{"kind":"showSaveDialog","title":"Save export"}',
  ].join('\n');
  assert.deepEqual(fileLogViolations(log, expected), []);

  // Подменённый заголовок: видно запись, поле и пару факт/ожидание.
  const vTitle = fileLogViolations(log.replace('Select image', 'Выбор изображения'), expected);
  assert.equal(vTitle.length, 1);
  assert.equal(vTitle[0]?.field, 'title');
  assert.match(
    vTitle[0]?.message ?? '',
    /запись 1: title — факт "Выбор изображения", ожидание "Select image"/,
  );

  // Подменённое имя фильтра.
  const vFilter = fileLogViolations(log.replace('"name":"Images"', '"name":"图片"'), expected);
  assert.equal(vFilter.length, 1);
  assert.equal(vFilter[0]?.field, 'filterNames');
  assert.match(vFilter[0]?.message ?? '', /filterNames/);

  // Нарушен порядок записей: первая запись не совпала по kind/title.
  const vOrder = fileLogViolations(log.split('\n').reverse().join('\n'), expected);
  assert.ok(vOrder.length >= 1);
  assert.ok(vOrder.some((v) => v.index === 0 && v.field === 'kind'));

  // Число записей: не хватает и лишняя.
  const vFewer = fileLogViolations(log.split('\n')[0]!, expected);
  assert.ok(
    vFewer.some(
      (v) => v.field === 'records' && v.message === 'записей в журнале 1, ожидалось 2',
    ),
  );
  const vExtra = fileLogViolations(`${log}\n{"kind":"showSaveDialog","title":"Extra"}`, expected);
  assert.ok(
    vExtra.some((v) => v.field === 'records' && /записей в журнале 3, ожидалось 2/.test(v.message)),
  );

  // У фактической записи нет filters, а ожидается имя фильтра — это нарушение.
  const noFilters = [
    '{"kind":"showOpenDialog","title":"Select image"}',
    '{"kind":"showSaveDialog","title":"Save export"}',
  ].join('\n');
  const vNoFilters = fileLogViolations(noFilters, expected);
  assert.ok(vNoFilters.some((v) => v.field === 'filterNames' && /отсутствует/.test(v.message)));

  // Глубокое равенство: порядок ключей не важен, undefined ≠ отсутствие ключа.
  assert.equal(sameLogValue({ b: 1, a: [2, { y: 1, x: 2 }] }, { a: [2, { x: 2, y: 1 }], b: 1 }), true);
  assert.equal(sameLogValue({ a: undefined }, {}), false);

  // Текстовое описание нарушений ограничено первыми пятью.
  assert.match(formatFileLogViolations(vTitle), /запись 1: title/);
  assert.equal(formatFileLogViolations([]), '');
  const many = Array.from({ length: 7 }, (_, i) => ({
    index: i,
    field: 'title',
    message: `m${i}`,
  }));
  assert.match(formatFileLogViolations(many), /…ещё 2/);
});
