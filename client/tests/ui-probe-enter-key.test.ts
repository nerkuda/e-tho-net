/**
 * Enter в стенде идёт с текстом `\r` (грабля задачи 9f500b76).
 *
 * Chromium не выполняет штатное действие Enter на фокусируемой кнопке, если
 * `Input.dispatchKeyEvent` прислал `keyDown` без `text`: `click` с `detail = 0`
 * не появляется, и клавиатурную активацию в живом сценарии не воспроизвести.
 * Puppeteer шлёт Enter так же — с текстом в самом `keyDown`.
 *
 * Проверка структурная: `ui-probe.mjs` — точка входа CDP-сценариев, импорт
 * поднял бы прогон. Достаточно закрепить, что карта текста и передача
 * `text`/`unmodifiedText` на месте.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const SOURCE = readFileSync(resolve(import.meta.dirname, '..', 'scripts', 'ui-probe.mjs'), 'utf8');

test('Enter передаётся в CDP с текстом \\r: иначе кнопка не получает click', () => {
  assert.match(
    SOURCE,
    /const KEY_PRESS_TEXT = \{ Enter: '\\r' \};/,
    'карта текста непечатаемых клавиш',
  );
  assert.match(SOURCE, /text: pressText/, 'текст клавиши в самом keyDown');
  assert.match(SOURCE, /unmodifiedText: pressText/, 'unmodifiedText рядом с text');
});
