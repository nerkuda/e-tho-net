/**
 * Сторож привязки `meta` ответа к самому ответу (ошибка 90811979).
 *
 * Правило: `RestClient` не держит метаданные последнего ответа в общем
 * изменяемом поле. `meta` едет вместе с `data` одного ответа (`requestEnvelope`)
 * и читается только оттуда. Причина — гонка разбора: несколько запросов
 * завершаются вперемешку, и общий слот достаётся читателю уже от ЧУЖОГО ответа
 * (полоса отборов получала пустой `meta.effective`, молча теряла отборы типа и
 * оставляла нижнюю зону карты пустой до ручного переключения режима).
 *
 * Проверка статическая: разбор исходника клиента без запуска сети.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const CLIENT_TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REST_CLIENT_TS = path.join(
  path.resolve(CLIENT_TEST_DIR, '..', '..'),
  'client',
  'src',
  'main',
  'net',
  'rest-client.ts',
);

describe('сторож: meta ответа RestClient привязана к своему ответу (90811979)', () => {
  const src = fs.readFileSync(REST_CLIENT_TS, 'utf8');

  it('общего поля с meta последнего ответа больше нет', () => {
    assert.equal(
      src.includes('lastMeta'),
      false,
      'rest-client.ts снова держит meta в общем поле — вернётся гонка разбора (ошибка 90811979)',
    );
  });

  it('конверт ответа (data + meta) несёт сам запрос', () => {
    assert.match(src, /interface ResponseEnvelope<T>/);
    assert.match(src, /requestEnvelope<T>/);
    // `parseResponse` возвращает конверт, а не пишет в состояние класса.
    // Необязательный сигнал вызывающего (ошибка 69790006) — параметр метода,
    // а не общий слот состояния; смысл проверки не меняется. Третий параметр
    // `bodyText` (задача 479e37ed) — уже прочитанное тело 503 для распознавания
    // конверта `SERVER_UPDATING`: тоже параметр вызова, а не поле класса.
    assert.match(
      src,
      /parseResponse<T>\(\s*res: Response,\s*callerSignal\?: AbortSignal,\s*bodyText\?: string,?\s*\): Promise<ResponseEnvelope<T>>/,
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
const SELF_SOURCE_SKELETON_HASH = '05d908efc3fba1df';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'общего поля с meta последнего ответа больше нет', hash: 'b9dc56d12da48499' },
  { name: 'конверт ответа (data + meta) несёт сам запрос', hash: '9c7f29c77f629904' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-rest-response-meta.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
