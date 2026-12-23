/**
 * Сторож статусов realtime-соединения (ошибка de34b35b).
 *
 * Правило: каждое значение `RtStatus` имеет цвет и видимый текст в статус-баре,
 * а эффективный статус активной сети читается только через `getRtStatus`
 * (прямое чтение `state.rtStatus` в потребителях разъезжается с per-network
 * картой — «зелёный не там»).
 *
 * Дополнительно (задача b56fe330): индикатор масштаба карты живёт в строке
 * поиска карты сразу справа от кнопки фильтра типов связей и отсутствует в
 * статус-баре и его правой event-area. Прежний контракт
 * `statusbar.append(zoomLabel, …)` отменён — проверка переведена на новый.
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

import { listSourceFiles, selfSourceAnchorHash, selfSourceAnchorsViolations, selfSourceSkeletonHash, selfSourceSkeletonViolations } from './guard-helpers.js';
import { RENDERER_ROOT } from './renderer-css.js';
import { statusGlyph } from '../src/renderer/screens/workspace.js';
import type { RtStatus } from '../src/renderer/state.js';

const ALL_STATUSES: RtStatus[] = [
  'idle',
  'connecting',
  'connected',
  'reconnecting',
  'offline',
  'suspect',
];

/**
 * Нарушения размещения индикатора масштаба карты (задача b56fe330).
 *
 * Контракт: индикатор — третий элемент строки поиска карты, сразу справа от
 * кнопки фильтра типов связей (`поле → фильтр → масштаб`); в статус-баре и в
 * правой event-area его нет. До задачи он жил в статус-баре первым слева и был
 * виден на всех экранах.
 *
 * Вызов `searchRow.append` обязан быть РОВНО ОДИН: второй вызов добавил бы
 * строке четвёртого ребёнка и сдвинул контракт, оставаясь вне проверки
 * порядка. Поэтому считаются все вызовы (`matchAll`), а аргументы читаются
 * у единственного — иначе второй append проходил бы зелёным (блокер приёмки
 * 39ad1183).
 */
function zoomPlacementViolations(source: string): string[] {
  const out: string[] = [];
  if (!/const zoomLabel = zoomIndicator\(store\.state\.canvasZoom, 'search-row-zoom'\);/.test(source)) {
    out.push('индикатор масштаба не создан в строке поиска (класс search-row-zoom)');
  }
  const rows = [...source.matchAll(/searchRow\.append\(([^;]*)\);/g)];
  if (rows.length === 0) {
    out.push('нет вызова searchRow.append(...)');
  } else if (rows.length > 1) {
    out.push(`вызовов searchRow.append(...) ${rows.length} вместо одного`);
  } else {
    const args = rows[0]![1]!
      .split(',')
      .map((arg) => arg.trim())
      .filter((arg) => arg.length > 0);
    if (args.length !== 3) {
      out.push(`в строке поиска ${args.length} элемента(ов) вместо трёх`);
    }
    if (args[0] !== 'searchInput') out.push('первым в строке поиска идёт не поле поиска');
    if (args[1] === 'zoomLabel') out.push('индикатор масштаба стоит перед кнопкой фильтра');
    else if (!(args[1] ?? '').includes('bindSearchRowLinkFilter')) {
      out.push('второй в строке поиска — не кнопка фильтра типов связей');
    }
    if (args[2] !== 'zoomLabel') {
      out.push('индикатор масштаба не стоит сразу после кнопки фильтра');
    }
  }
  if (/statusbar\.append\([^;]*zoomLabel/.test(source)) {
    out.push('индикатор масштаба вернулся в статус-бар');
  }
  if (/eventArea\.append\([^;]*zoomLabel/.test(source)) {
    out.push('индикатор масштаба попал в event-area');
  }
  return out;
}

describe('guard: статусы realtime-соединения', () => {
  it('каждому RtStatus соответствует цвет, непустая подпись и тултип', () => {
    for (const status of ALL_STATUSES) {
      const glyph = statusGlyph(status, null);
      assert.ok(
        ['ok', 'warn', 'bad', ''].includes(glyph.cls),
        `${status}: неизвестный класс «${glyph.cls}»`,
      );
      assert.ok(glyph.text.trim().length > 0, `${status}: пустая подпись`);
      assert.ok(glyph.title.trim().length > 0, `${status}: пустой тултип`);
    }
    // `idle` — нейтральный, не красный (нет открытой сети — не авария).
    assert.equal(statusGlyph('idle', null).cls, '');
    // Красный только у настоящей потери связи.
    assert.equal(statusGlyph('offline', null).cls, 'bad');
  });

  it('подписи и тултипы совпадают с таблицей заказчика', () => {
    const server = 'ETN Local';
    assert.deepEqual(statusGlyph('connected', null, server), {
      cls: 'ok',
      text: 'Сервер: ОК',
      title: `Подключено к ${server}`,
    });
    assert.deepEqual(statusGlyph('connecting', null, server), {
      cls: 'warn',
      text: 'Сервер: ???',
      title: `Подключение к ${server}…`,
    });
    const recovering = `Попытка восстановить соединение с ${server}…`;
    for (const [status, detail] of [
      ['suspect', null],
      ['reconnecting', null],
      ['reconnecting', 'server-restart'],
    ] as const) {
      assert.deepEqual(statusGlyph(status, detail, server), {
        cls: 'warn',
        text: 'Сервер: ???',
        title: recovering,
      });
    }
    assert.deepEqual(statusGlyph('offline', null, server), {
      cls: 'bad',
      text: 'Нет соединения',
      title: 'Соединения с сервером нет. Данные доступны только для просмотра',
    });
    assert.deepEqual(statusGlyph('idle', null, server), {
      cls: '',
      text: 'Сервер: —',
      title: 'Сеть не открыта',
    });
    // Обслуживание сервера (задача 479e37ed) сильнее статуса сокета: даже при
    // `offline` пользователь видит «Сервер: обновление», а НЕ «Нет соединения».
    assert.deepEqual(statusGlyph('offline', 'server-maintenance', server, { active: true, retry_after: 30 }), {
      cls: 'warn',
      text: 'Сервер: обновление',
      title: 'Сервер обновляется, вернётся примерно через 30 с',
    });
    assert.deepEqual(statusGlyph('connected', null, server, { active: true, target_version: null }), {
      cls: 'warn',
      text: 'Сервер: обновление',
      title: 'Сервер обновляется, ожидаем восстановления',
    });
    // Неактивное состояние ничего не меняет — обычная таблица.
    assert.equal(statusGlyph('offline', null, server, { active: false }).cls, 'bad');
    // Имя сервера неизвестно — общие формулировки без подстановки.
    assert.equal(statusGlyph('connected', null, null).title, 'Подключено к серверу');
    assert.equal(statusGlyph('connecting', null, null).title, 'Подключение к серверу…');
    assert.equal(
      statusGlyph('suspect', null, null).title,
      'Попытка восстановить соединение с сервером…',
    );
  });

  it('индикатор живёт в правой event-area, бейджа «Только чтение» нет', () => {
    // Замечание заказчика: точка и подпись — один блок, первый элемент
    // правой области после сплиттера; отдельного read-only бейджа нет.
    const workspace = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'workspace.ts'),
      'utf8',
    );
    assert.match(workspace, /const sbStatus = div\('sb-status'\)/);
    assert.match(workspace, /sbStatus\.append\(statusLeft, statusText\)/);
    // Зона сообщений статус-бара (задача 28d22b8a) стоит СРАЗУ справа от
    // индикатора соединения и монтируется вместе со статус-баром; тостовая
    // зона — отдельный стек, не статус-бар.
    assert.match(workspace, /const sbMessage = span\('', 'sb-item sb-message'\)/);
    assert.match(workspace, /eventArea\.append\(sbStatus, sbMessage, countsLabel, eventLabel\)/);
    assert.match(workspace, /mountStatusMessage\(sbMessage\)/);
    assert.match(workspace, /onWorkspaceTeardown\(unmountStatusMessage\)/);
    // Индикатор масштаба карты в статус-баре больше не живёт (задача
    // b56fe330): строка начинается с истории посещений. Его новый адрес —
    // строка поиска карты; контракт места проверяет отдельный кейс ниже.
    assert.match(
      workspace,
      /statusbar\.append\(historyHost, eventAreaResizer, eventArea, conflictHost\)/,
    );
    assert.doesNotMatch(workspace, /statusbar\.append\([^;]*zoomLabel/);
    assert.doesNotMatch(workspace, /sb-readonly/);
    assert.doesNotMatch(workspace, /isReadOnlyStatus/);
    const layout = fs.readFileSync(
      path.join(RENDERER_ROOT, 'styles', 'layout.css'),
      'utf8',
    );
    assert.doesNotMatch(layout, /\.sb-readonly/);
    const dictionary = fs.readFileSync(
      path.join(RENDERER_ROOT, 'lib', 'locales', 'ru.ts'),
      'utf8',
    );
    assert.doesNotMatch(dictionary, /'realtime\.readOnly'/);
  });

  it('индикатор масштаба — в строке поиска после воронки, не в статус-баре (b56fe330)', () => {
    const workspace = fs.readFileSync(
      path.join(RENDERER_ROOT, 'screens', 'workspace.ts'),
      'utf8',
    );
    assert.deepEqual(
      zoomPlacementViolations(workspace),
      [],
      'новый контракт строки поиска нарушен',
    );

    // Самопроверка сторожа (стандарт мутаций): каждый возврат к прежнему
    // размещению обязан краснеть, чтобы кейс не был «вакуумно зелёным».
    const clean = [
      "const zoomLabel = zoomIndicator(store.state.canvasZoom, 'search-row-zoom');",
      'const searchRow = div(\'search-row\');',
      'searchRow.append(searchInput, bindSearchRowLinkFilter(), zoomLabel);',
    ].join('\n');
    const cases: Array<{ name: string; source: string; violations: string[] }> = [
      { name: 'чистый контроль', source: clean, violations: [] },
      {
        name: 'индикатор вернулся в статус-бар',
        source: `${clean}\nstatusbar.append(zoomLabel, historyHost, eventAreaResizer, eventArea, conflictHost);`,
        violations: ['индикатор масштаба вернулся в статус-бар'],
      },
      {
        name: 'индикатор переставлен перед кнопкой фильтра',
        source: [
          "const zoomLabel = zoomIndicator(store.state.canvasZoom, 'search-row-zoom');",
          "const searchRow = div('search-row');",
          'searchRow.append(searchInput, zoomLabel, bindSearchRowLinkFilter());',
        ].join('\n'),
        violations: [
          'индикатор масштаба стоит перед кнопкой фильтра',
          'индикатор масштаба не стоит сразу после кнопки фильтра',
        ],
      },
      {
        name: 'индикатор выпал из строки поиска',
        source: [
          "const zoomLabel = zoomIndicator(store.state.canvasZoom, 'search-row-zoom');",
          "const searchRow = div('search-row');",
          'searchRow.append(searchInput, bindSearchRowLinkFilter());',
        ].join('\n'),
        violations: [
          'в строке поиска 2 элемента(ов) вместо трёх',
          'индикатор масштаба не стоит сразу после кнопки фильтра',
        ],
      },
      {
        name: 'индикатор попал в правую event-area',
        source: `${clean}\neventArea.append(sbStatus, zoomLabel, countsLabel, eventLabel);`,
        violations: ['индикатор масштаба попал в event-area'],
      },
      {
        name: 'индикатор остался со старым классом статус-бара',
        source: clean.replace('search-row-zoom', 'sb-item sb-zoom'),
        violations: ['индикатор масштаба не создан в строке поиска (класс search-row-zoom)'],
      },
      {
        // Блокер приёмки 39ad1183: прежний `source.match` видел только первый
        // append, и второй вызов добавлял строке четвёртого ребёнка зелёным.
        name: 'второй searchRow.append добавляет четвёртого ребёнка',
        source: `${clean}\nsearchRow.append(span('', 'search-row-extra'));`,
        violations: ['вызовов searchRow.append(...) 2 вместо одного'],
      },
      {
        name: 'вызова searchRow.append нет вовсе',
        source: [
          "const zoomLabel = zoomIndicator(store.state.canvasZoom, 'search-row-zoom');",
          "const searchRow = div('search-row');",
        ].join('\n'),
        violations: ['нет вызова searchRow.append(...)'],
      },
      {
        name: 'первым в строке поиска идёт не поле поиска',
        source: [
          "const zoomLabel = zoomIndicator(store.state.canvasZoom, 'search-row-zoom');",
          "const searchRow = div('search-row');",
          'searchRow.append(searchField, bindSearchRowLinkFilter(), zoomLabel);',
        ].join('\n'),
        violations: ['первым в строке поиска идёт не поле поиска'],
      },
      {
        name: 'второй аргумент — не кнопка фильтра типов связей',
        source: [
          "const zoomLabel = zoomIndicator(store.state.canvasZoom, 'search-row-zoom');",
          "const searchRow = div('search-row');",
          'searchRow.append(searchInput, someButton, zoomLabel);',
        ].join('\n'),
        violations: ['второй в строке поиска — не кнопка фильтра типов связей'],
      },
    ];
    for (const item of cases) {
      assert.deepEqual(zoomPlacementViolations(item.source), item.violations, item.name);
    }
  });

  it('эффективный статус читается только через getRtStatus', () => {
    // state.ts — владелец поля, realtime.ts — точка его пересчёта. Любой
    // другой потребитель обязан звать getRtStatus (per-network карта).
    const allowed = new Set(['state.ts', 'realtime.ts']);
    const violations: string[] = [];
    for (const abs of listSourceFiles(RENDERER_ROOT, { extensions: ['.ts'] })) {
      const rel = path.relative(RENDERER_ROOT, abs).split(path.sep).join('/');
      if (rel.startsWith('main/')) continue;
      if (allowed.has(path.basename(rel))) continue;
      const lines = fs.readFileSync(abs, 'utf8').split('\n');
      lines.forEach((line, i) => {
        // Прямое чтение именно плоского поля (не ByNetwork/DetailByNetwork).
        if (/\.rtStatus(?!ByNetwork|DetailByNetwork)\b/.test(line)) {
          violations.push(`  • ${rel}:${i + 1} — ${line.trim()}`);
          return;
        }
        // Деструктуризация обходит точечную проверку: `const { rtStatus } = state`.
        if (/\{[^}]*\brtStatus\b[^}]*\}\s*=\s*[^;]*\bstate\b/.test(line)) {
          violations.push(`  • ${rel}:${i + 1} — ${line.trim()}`);
        }
      });
    }
    assert.equal(
      violations.length,
      0,
      `Прямое чтение rtStatus вне getRtStatus:\n${violations.join('\n')}`,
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
const SELF_SOURCE_SKELETON_HASH = '8fcd18d5311e430d';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'каждому RtStatus соответствует цвет, непустая подпись и тултип', hash: '1f6e163c97e7bee3' },
  { name: 'подписи и тултипы совпадают с таблицей заказчика', hash: 'b4fa01dc244e4876' },
  { name: 'индикатор живёт в правой event-area, бейджа «Только чтение» нет', hash: '6467d9875557591c' },
  { name: 'индикатор масштаба — в строке поиска после воронки, не в статус-баре (b56fe330)', hash: 'bb20743afda8576b' },
  { name: 'эффективный статус читается только через getRtStatus', hash: 'eb27194119a35326' },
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
