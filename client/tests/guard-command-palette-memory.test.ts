/**
 * Сторож памяти последней выполненной команды палитры (задача `fd7a27f7`,
 * сценарий `db46d086`, элемент `659a4261`).
 *
 * **Что охраняет.** Решение заказчика: «Информацию о выбранной команде хранить
 * только в пределах одной сессии на клиенте». Палитра обязана держать id
 * последней исполненной команды в модульной переменной: не в localStorage или
 * другой клиентской базе, не в настройках, не на сервере. Поведенческие тесты
 * (`command-palette.test.ts`) это недоказуемы: они не видят, откуда модуль взял
 * id. Сторож читает исходник модуля — и краснеет, как только состояние пошло
 * мимо памяти сеанса.
 *
 * **Что проверяется.** В коде модуля (комментарии вырезаны — пояснения правилом
 * не считаются):
 *  - нет обращений к `localStorage`/`sessionStorage`/`indexedDB`;
 *  - нет обращений к настройкам (`settings`, `preferences`, `prefs`);
 *  - нет сетевых вызовов (`fetch`, `XMLHttpRequest`, `WebSocket`), а из моста
 *    `etn` используется только `etn.system.appInfo()` (платформа для подписи
 *    сочетаний — не состояние палитры);
 *  - экспорт сброса памяти (`commandPaletteInternals.reset`) на месте — на нём
 *    стоит изоляция тестов.
 *
 * **Красные фикстуры** (проверка «сторож краснеет на умышленном нарушении»):
 * реалистичные формы обхода — сохранение выбора в localStorage, в настройках
 * пользователя, отправка на сервер.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stripSourceComments, selfSourceAnchorSuite } from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PALETTE_SOURCE = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'command-palette.ts');

/** Запрещённые каналы состояния: имя правила → регулярка по коду без комментариев. */
const FORBIDDEN_CHANNELS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'client-storage', pattern: /localStorage|sessionStorage|indexedDB/i },
  { name: 'settings', pattern: /settings|preferences|\bprefs\b/i },
  { name: 'network', pattern: /\bfetch\s*\(|XMLHttpRequest|\bWebSocket\b/ },
];

/** Найденные нарушения в исходнике (имя правила + совпавший текст). */
function channelViolations(source: string): string[] {
  const code = stripSourceComments(source);
  const found: string[] = [];
  for (const { name, pattern } of FORBIDDEN_CHANNELS) {
    const match = pattern.exec(code);
    if (match !== null) found.push(`${name}: ${match[0]}`);
  }
  // Мост `etn` — только платформа для подписи сочетаний; за состоянием палитры
  // (или чем-либо ещё) модуль к серверу не ходит.
  const calls = new Set<string>();
  // `./etn.js` в импорте — имя модуля, а не вызов моста: хвост `.js` отсекаем.
  for (const match of code.matchAll(/\betn\.(?!js\b)\w+(?:\.\w+)?/g)) calls.add(match[0]);
  for (const call of calls) {
    if (call !== 'etn.system.appInfo') found.push(`server: ${call}`);
  }
  return found;
}

describe('guard: память палитры — только в сеансе клиента (задача fd7a27f7)', () => {
  it('исходник палитры не ходит за состоянием в хранилище, настройки или на сервер', () => {
    const source = readFileSync(PALETTE_SOURCE, 'utf8');
    assert.deepEqual(
      channelViolations(source),
      [],
      'память последней команды хранится только в модульной переменной (решение заказчика: ' +
        'в пределах одной сессии на клиенте)',
    );
  });

  it('сброс памяти для тестов экспортируется (модуль импортируется один раз)', () => {
    const code = stripSourceComments(readFileSync(PALETTE_SOURCE, 'utf8'));
    assert.match(code, /export const commandPaletteInternals\s*=/, 'сброс — публичный тестовый слой');
    assert.match(code, /reset\(\):\s*void\s*\{/, 'reset() сбрасывает память сеанса');
  });

  it('правила краснеют на умышленных нарушениях', () => {
    const redFixtures: ReadonlyArray<{ source: string; rule: string }> = [
      {
        source: "localStorage.setItem('commandPalette.lastExecuted', actionId);",
        rule: 'client-storage',
      },
      {
        source: "const saved = window.sessionStorage.getItem('commandPalette.last');",
        rule: 'client-storage',
      },
      {
        source: "const saved = etn.settings.get('commandPalette.lastExecuted');",
        rule: 'settings',
      },
      {
        source: "await etn.userSettings.update({ panel: { lastExecuted: actionId } });",
        rule: 'settings',
      },
      {
        source: "await fetch('/prefs/command-palette', { method: 'POST' });",
        rule: 'network',
      },
      {
        source: "const saved = await etn.paletteState.read('palette.last');",
        rule: 'server',
      },
    ];
    for (const fixture of redFixtures) {
      assert.ok(
        channelViolations(fixture.source).some((violation) => violation.startsWith(fixture.rule)),
        `нарушение «${fixture.source}» ловится правилом ${fixture.rule}`,
      );
    }
    // Чистые формы (модульная переменная, сброс) нарушением не считаются.
    assert.deepEqual(
      channelViolations(
        'let lastExecutedActionId: string | null = null;\n' +
          'lastExecutedActionId = actionId;\n' +
          'const platform = etn.system.appInfo();',
      ),
      [],
      'память сеанса и платформа сочетаний — не нарушение',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '4bbacc37ffe8b75a';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'исходник палитры не ходит за состоянием в хранилище, настройки или на сервер', hash: '54bdcd27d89698eb' },
  { name: 'сброс памяти для тестов экспортируется (модуль импортируется один раз)', hash: '17ad857e97dacb86' },
  { name: 'правила краснеют на умышленных нарушениях', hash: 'e821df80d1a2dd1d' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-command-palette-memory.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
