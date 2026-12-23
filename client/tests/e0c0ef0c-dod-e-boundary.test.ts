/**
 * Границы GUI-сценариев DoD (е) ошибки e0c0ef0c, невоспроизводимые на стенде
 * `ui-probe-stand` штатными средствами.
 *
 * - 78450c33 «Сервер обновляется (503) при en и zh» — стенд не переводит
 *   сервер в обслуживание: прокси `--fail-seed-path` подменяет тело ответа
 *   фиксированным `PROBE_INJECTED` без конверта `SERVER_UPDATING`. Здесь:
 *   тексты обслуживания и `SERVER_UPDATING` в ru/en/zh, проброс конверта
 *   `system.importEtnx` (детали `retry_after`/`target_version` не теряются,
 *   русская диагностика `EtnError.message` в en/zh не показывается).
 * - 94b7297a «Несовместимость версий при en и zh (регресс)» — GUI-прогон
 *   `compat-outdated-*` проверяет ветку `client-outdated` на экране
 *   подключения; `server-outdated`, `426` в середине сессии, `check-failed`
 *   и блокирующий диалог требуют другого сервера или смены версии в сессии.
 *   Здесь: причина, строка версий и отказ подключения в ru/en/zh без
 *   кириллицы в en/zh, ключи причины диалога для всех `details.reason`.
 * - 2490684d «Системное хранилище секретов недоступно при en и zh» — новый
 *   профиль прогнан в `safe-storage-*`; ветка сохранённого профиля (сбой
 *   расшифровки при доступном хранилище) штатно не воспроизводится. Общий
 *   путь показа отказа подключения (`describeConnectFailure` → `errText`)
 *   проверен здесь в ru/en/zh.
 * - 9f5b748e «Первый запуск …» — сбой старта до окна остаётся в консоли
 *   main (ОС-диалогов нет; это держит `guard-main-no-user-text`); ошибка main
 *   до серверной резолюции (транспортный отказ) проверена здесь в ru/en/zh.
 * - 8da9146a «Ошибки main вне импорта при en и zh» — отказы записи прогнаны
 *   в `write-fail-*`, коды печати/архива/журнала — в `main-failure`; офлайн
 *   загрузка фоновой картинки (`me.uploadWallpaper`) и её локализованный
 *   текст в ru/en/zh проверены здесь (диагностика main — английская
 *   `NOT_CONNECTED_NETWORK_ERROR_TEXT`, не пользовательский текст).
 *   Фабрики `openErrorText`/`saveErrorText`/`archiveErrorText` проверены по
 *   всем кодам, а не только в `main-failure.test.ts`.
 *
 * Словарь границы проверяется по значениям ключей (`BOUNDARY_MESSAGE_KEYS`):
 * zh-значение обязано содержать CJK и не содержать латинского текста вне
 * явного списка технических токенов (`ZH_ALLOWED_LATIN_TOKENS`, минимальный
 * набор по факту 41 значения; минимальность удерживает самопроверка), en — без
 * CJK и кириллицы; собранная строка с CJK-шаблоном такой фрагмент маскирует
 * (мутация B3 круга 1 — `errors.safeStorageUnavailable` в zh). Одиночная
 * латинская буква в zh и одиночная буква запрещённого письма в en — красный.
 *
 * Состав `BOUNDARY_MESSAGE_KEYS` удерживается строкой-снимком
 * `BOUNDARY_MESSAGE_KEYS_SNAPSHOT` (литерал полного списка, не выведенный из
 * массива): сверка в обе стороны — отсутствующий, лишний или дублированный
 * ключ красный. Сузить границу правкой одного места нельзя: удаление ключа из
 * массива ловит эталон, правку эталона без массива — сверка, снятие проверки —
 * самопроверки (`assertBoundaryCatalogLocalized` с испорченным zh- или
 * en-каталогом, дубль эталона, одиночная латинская буква в zh, минимальность
 * `ZH_ALLOWED_LATIN_TOKENS` — обязаны бросить ошибку). Самопроверки ссылаются
 * на три ключа (`errors.safeStorageUnavailable`,
 * `realtime.maintenance.waiting`, `dialog.unsaved.title`), поэтому для этих
 * трёх ключей согласованная правка массива и эталона тоже краснит, а для
 * остальных 38 ключей согласованная правка массива и эталона — записанная
 * граница (зелёная).
 *
 * Якорь самопроверки всего файла: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations`
 * держат полный текст каждого верхнеуровневого `it(...)`, `SELF_SOURCE_SKELETON_HASH` +
 * `selfSourceSkeletonViolations` — весь остальной код, фикстуры и чтения источников;
 * пара взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` и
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
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { EtnError, NOT_CONNECTED_NETWORK_ERROR_TEXT } from '@etn/shared';

import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

import type { CompatibilityResult } from '../src/main/compatibility.js';
import type {
  IpcCallContext,
  OpenErrorCode,
  SaveFileErrorCode,
} from '../src/main/ipc/contract.js';
import { createHandlers, type HandlerDeps } from '../src/main/ipc/handlers.js';
import { serverUpdatingError } from '../src/main/server-maintenance.js';
import {
  compatibilityFactsText,
  compatibilityReasonKey,
  compatibilityReasonText,
} from '../src/renderer/lib/compatibility-reason.js';
import { describeConnectFailure } from '../src/renderer/lib/connect-failure.js';
import { errText } from '../src/renderer/lib/dom.js';
import { DEFAULT_LANG, setLang, t, type MessageKey } from '../src/renderer/lib/i18n.js';
import { en } from '../src/renderer/lib/locales/en.js';
import { zh } from '../src/renderer/lib/locales/zh.js';
import {
  archiveErrorText,
  openErrorText,
  saveErrorText,
} from '../src/renderer/lib/main-failure.js';
import {
  activeServerMaintenanceText,
  serverMaintenanceText,
} from '../src/renderer/lib/server-maintenance-text.js';
import { wallpaperUploadError } from '../src/renderer/lib/wallpaper-errors.js';

const CTX: IpcCallContext = { signal: new AbortController().signal };
const LANGS = ['ru', 'en', 'zh'] as const;
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/;
const RELEASE_PAGE = 'https://github.com/nerkuda/e-tho-net/releases/tag/v0.17.4';
const SELF_FILE = fileURLToPath(import.meta.url);

/**
 * Технические латинские токены, допустимые в zh-значениях границы. Список
 * минимален по факту реального словаря (все 41 значение `zh` из
 * `BOUNDARY_MESSAGE_KEYS`):
 * - `PDF` — имя формата в `mainFailure.printFailed` («PDF 生成错误»);
 * - `URL` — термин в `mainFailure.invalidFileUrl`/`mainFailure.invalidUrl`;
 * - `API` — термин в `connect.reason.unauthorized` («API 密钥»);
 * - `file://` — схема URL в `mainFailure.invalidFileUrl` («file:// URL 无效»).
 * Подстановки `%1`/`%2`/`%3` — не латиница и снимаются отдельно; любой другой
 * латинский текст, включая одиночное слово, обязан давать RED.
 */
const ZH_ALLOWED_LATIN_TOKENS = ['PDF', 'URL', 'API', 'file://'] as const;

/** Остаток zh-значения после снятия подстановок и разрешённых технических токенов. */
function zhLatinOutsideAllowed(value: string): string {
  let rest = value.replace(/%\d+/g, ' ');
  for (const token of ZH_ALLOWED_LATIN_TOKENS) {
    rest = rest.split(token).join(' ');
  }
  return rest;
}

afterEach(() => {
  setLang(DEFAULT_LANG);
});

function assertLocalized(lang: (typeof LANGS)[number], text: string, label: string): void {
  assert.ok(text.trim().length > 0, `${label}: пустой текст`);
  if (lang !== 'ru') {
    assert.equal(
      CYRILLIC_RE.test(text),
      false,
      `${label} (${lang}): кириллица в пользовательском тексте: «${text}»`,
    );
  }
  if (lang === 'en') {
    assert.equal(
      CJK_RE.test(text),
      false,
      `${label} (en): иероглифы CJK в английском тексте: «${text}»`,
    );
  }
  if (lang === 'zh') {
    assert.ok(
      CJK_RE.test(text),
      `${label} (zh): нет иероглифов CJK в китайском тексте (похоже на непереведённый текст): «${text}»`,
    );
  }
}

/**
 * Ключи словаря, из которых собираются тексты границ: шаблоны и подставляемые
 * фрагменты `describeConnectFailure` (`connect.*`), тексты обслуживания и
 * `SERVER_UPDATING`, причины/факты совместимости, `errText`,
 * `wallpaperUploadError` и фабрики `openErrorText`/`saveErrorText`/
 * `archiveErrorText` (`mainFailure.*`). Проверяются ЗНАЧЕНИЯ ключей отдельно:
 * в собранной строке CJK шаблона `无法连接到服务器 %1：%2` маскирует английский
 * фрагмент (мутация B3 круга 1 — `errors.safeStorageUnavailable` в zh).
 * Значения без CJK вроде фильтра `PDF` сюда не входят: их подписи проверяет
 * GUI-сценарий шагом `fileLog` и `main-failure.test.ts`.
 */
const BOUNDARY_MESSAGE_KEYS: readonly MessageKey[] = [
  'realtime.maintenance.waiting',
  'realtime.maintenance.noRetry',
  'errors.serverUpdating',
  'errors.serverUpdatingNoRetry',
  'errors.safeStorageUnavailable',
  'errors.connectionLost',
  'errors.clientLogUnavailable',
  'connect.failed.address',
  'connect.failed.withLabel',
  'connect.reason.refused',
  'connect.reason.timeout',
  'connect.reason.dns',
  'connect.reason.unreachable',
  'connect.reason.reset',
  'connect.reason.other',
  'connect.reason.unauthorized',
  'connect.reason.forbidden',
  'connect.reason.rateLimited',
  'connect.reason.compatibility',
  'compatibility.dialog.title',
  'compatibility.reason.clientOutdated',
  'compatibility.reason.serverOutdated',
  'compatibility.reason.versionMissing',
  'compatibility.reason.versionInvalid',
  'compatibility.reason.versionOutOfRange',
  'compatibility.facts',
  'compatibility.value.unknown',
  'mainFailure.emptyPath',
  'mainFailure.emptyTarget',
  'mainFailure.invalidTarget',
  'mainFailure.invalidFileUrl',
  'mainFailure.invalidUrl',
  'mainFailure.protocolUnsupported',
  'mainFailure.protocolUnsupportedNoScheme',
  'mainFailure.openFailed',
  'mainFailure.writeFailed',
  'mainFailure.printFailed',
  'mainFailure.serverLogMissing',
  'mainFailure.attachmentNotFound',
  'mainFailure.archiveTooLarge',
  'mainFailure.archiveUnreadable',
];

/**
 * Эталон состава `BOUNDARY_MESSAGE_KEYS` — строка-снимок полного списка, НЕ
 * выведенная из самого массива. Сверяется в обе стороны: отсутствующий в
 * массиве ключ, лишний ключ и дубль — RED. Удаление ключа из массива ловит
 * эталон; правка эталона без массива — сверка; снятие самой сверки —
 * самопроверка в `describe` ниже.
 */
const BOUNDARY_MESSAGE_KEYS_SNAPSHOT = `
realtime.maintenance.waiting
realtime.maintenance.noRetry
errors.serverUpdating
errors.serverUpdatingNoRetry
errors.safeStorageUnavailable
errors.connectionLost
errors.clientLogUnavailable
connect.failed.address
connect.failed.withLabel
connect.reason.refused
connect.reason.timeout
connect.reason.dns
connect.reason.unreachable
connect.reason.reset
connect.reason.other
connect.reason.unauthorized
connect.reason.forbidden
connect.reason.rateLimited
connect.reason.compatibility
compatibility.dialog.title
compatibility.reason.clientOutdated
compatibility.reason.serverOutdated
compatibility.reason.versionMissing
compatibility.reason.versionInvalid
compatibility.reason.versionOutOfRange
compatibility.facts
compatibility.value.unknown
mainFailure.emptyPath
mainFailure.emptyTarget
mainFailure.invalidTarget
mainFailure.invalidFileUrl
mainFailure.invalidUrl
mainFailure.protocolUnsupported
mainFailure.protocolUnsupportedNoScheme
mainFailure.openFailed
mainFailure.writeFailed
mainFailure.printFailed
mainFailure.serverLogMissing
mainFailure.attachmentNotFound
mainFailure.archiveTooLarge
mainFailure.archiveUnreadable
`.trim();

/** Сверка состава перечня ключей с эталоном-снимком в обе стороны. */
function assertBoundaryKeyListComplete(
  keys: readonly MessageKey[],
  snapshot: string = BOUNDARY_MESSAGE_KEYS_SNAPSHOT,
): void {
  const expected = snapshot.split(/\s+/).filter((key) => key !== '');
  const expectedSet = new Set(expected);
  assert.equal(
    expectedSet.size,
    expected.length,
    'эталон состава BOUNDARY_MESSAGE_KEYS_SNAPSHOT содержит дубли',
  );
  const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
  assert.deepEqual(
    duplicates,
    [],
    `BOUNDARY_MESSAGE_KEYS: дубли ключей: ${duplicates.join(', ')}`,
  );
  const actualSet = new Set<string>(keys);
  const missing = expected.filter((key) => !actualSet.has(key));
  assert.deepEqual(
    missing,
    [],
    `BOUNDARY_MESSAGE_KEYS: ключи эталона отсутствуют в перечне: ${missing.join(', ')}`,
  );
  const extra = keys.filter((key) => !expectedSet.has(key));
  assert.deepEqual(
    extra,
    [],
    `BOUNDARY_MESSAGE_KEYS: лишние ключи вне эталона: ${extra.join(', ')}`,
  );
}

/**
 * Локализация значения словаря: en — без CJK, zh — CJK без латинского текста
 * вне `ZH_ALLOWED_LATIN_TOKENS`, оба без кириллицы.
 */
function assertCatalogValueLocalized(
  lang: 'en' | 'zh',
  key: MessageKey,
  value: string,
  label: string,
): void {
  const where = `${label} (${lang}) «${key}»`;
  assert.ok(value.trim().length > 0, `${where}: пустой текст`);
  assert.equal(
    CYRILLIC_RE.test(value),
    false,
    `${where}: кириллица в пользовательском тексте: «${value}»`,
  );
  if (lang === 'en') {
    assert.equal(
      CJK_RE.test(value),
      false,
      `${where}: иероглифы CJK в английском тексте: «${value}»`,
    );
    return;
  }
  assert.ok(
    CJK_RE.test(value),
    `${where}: нет иероглифов CJK в значении словаря (непереведённый текст): «${value}»`,
  );
  const latin = zhLatinOutsideAllowed(value).match(/[A-Za-z]+/g);
  assert.equal(
    latin,
    null,
    `${where}: английский текст в китайском значении вне технических токенов ` +
      `(${ZH_ALLOWED_LATIN_TOKENS.join(', ')}): «${value}»` +
      (latin === null ? '' : ` — найдено: ${latin.join(', ')}`),
  );
}

/** Каталоги словаря границы: полные наборы ключей en и zh. */
type BoundaryCatalogs = Readonly<
  Record<'en' | 'zh', Readonly<Record<MessageKey, string>>>
>;

function assertBoundaryCatalogLocalized(
  keys: readonly MessageKey[] = BOUNDARY_MESSAGE_KEYS,
  catalogs: BoundaryCatalogs = { en, zh },
): void {
  assertBoundaryKeyListComplete(keys);
  for (const lang of ['en', 'zh'] as const) {
    const catalog = catalogs[lang];
    for (const key of keys) {
      const value = catalog[key];
      assert.equal(typeof value, 'string', `${lang}: ключ «${key}» есть в словаре границы`);
      assertCatalogValueLocalized(lang, key, value as string, 'словарь границы');
    }
  }
}

/**
 * Минимальность `ZH_ALLOWED_LATIN_TOKENS`: каждый разрешённый токен обязан
 * встречаться хотя бы в одном из 41 реального zh-значения (иначе белый список
 * расширен без надобности — `'foo'` краснит).
 */
function assertZhAllowedTokensMinimal(
  tokens: readonly string[] = ZH_ALLOWED_LATIN_TOKENS,
  values: readonly string[] = BOUNDARY_MESSAGE_KEYS.map((key) => zh[key]),
): void {
  for (const token of tokens) {
    assert.ok(
      values.some((value) => value.includes(token)),
      `ZH_ALLOWED_LATIN_TOKENS: токен «${token}» не встречается ни в одном значении границы — список не минимален`,
    );
  }
}

describe('самопроверка assertLocalized: язык текста различается', () => {
  it('zh требует CJK и отвергает английский; en отвергает кириллицу и CJK', () => {
    assert.doesNotThrow(() => assertLocalized('zh', '无法打开链接', 'zh-ok'));
    assert.throws(() => assertLocalized('zh', 'Cannot open link', 'zh-en'), /нет иероглифов CJK/);
    assert.throws(() => assertLocalized('zh', 'Нет иероглифов', 'zh-ru'), /кириллица/);
    assert.doesNotThrow(() => assertLocalized('en', 'Cannot open link', 'en-ok'));
    assert.throws(() => assertLocalized('en', 'Нет текста', 'en-ru'), /кириллица/);
    assert.throws(() => assertLocalized('en', '无法打开链接', 'en-zh'), /иероглифы CJK/);
    assert.throws(() => assertLocalized('en', 'Cannot open Н', 'en-ru-letter'), /кириллица/);
    assert.throws(() => assertLocalized('en', 'Cannot open 安', 'en-zh-letter'), /иероглифы CJK/);
    assert.throws(() => assertLocalized('zh', '无法打开 Н', 'zh-ru-letter'), /кириллица/);
  });
});

describe('словарь границы: значения ключей локализованы отдельно от шаблона', () => {
  it('значения en/zh из ключей границы: zh — CJK без латинского текста вне технических токенов, en — без CJK, оба без кириллицы', () => {
    assert.ok(BOUNDARY_MESSAGE_KEYS.length > 0, 'список ключей границы не пуст');
    assertBoundaryCatalogLocalized();
  });

  it('самопроверка assertCatalogValueLocalized: ловит одиночный латинский текст в zh и CJK в en', () => {
    assert.doesNotThrow(() =>
      assertCatalogValueLocalized('zh', 'errors.safeStorageUnavailable', '安全存储不可用', 'zh-ok'),
    );
    assert.throws(
      () =>
        assertCatalogValueLocalized(
          'zh',
          'errors.safeStorageUnavailable',
          'secure storage is unavailable',
          'b3',
        ),
      /нет иероглифов CJK/,
    );
    assert.throws(
      () =>
        assertCatalogValueLocalized(
          'zh',
          'errors.safeStorageUnavailable',
          '安全存储 secure storage',
          'zh-en-phrase',
        ),
      /английский текст/,
    );
    assert.throws(
      () =>
        assertCatalogValueLocalized(
          'zh',
          'errors.connectionLost',
          '未连接到服务器 unavailable',
          'zh-en-word',
        ),
      /английский текст/,
    );
    assert.throws(
      () =>
        assertCatalogValueLocalized(
          'zh',
          'errors.connectionLost',
          '连接 %1 失败 failed',
          'zh-en-word-in-template',
        ),
      /английский текст/,
    );
    assert.throws(
      () =>
        assertCatalogValueLocalized(
          'zh',
          'errors.connectionLost',
          '未连接到服务器 x',
          'zh-en-letter',
        ),
      /английский текст/,
    );
    for (const value of [
      '保存 PDF',
      '链接 URL 无效',
      'file:// URL 无效',
      '服务器拒绝了 API 密钥',
      '连接 %1 失败',
    ]) {
      assert.doesNotThrow(
        () =>
          assertCatalogValueLocalized(
            'zh',
            'errors.connectionLost',
            value,
            'zh-allowed-token-or-placeholder',
          ),
        `технический токен или подстановка %n допустимы: «${value}»`,
      );
    }
    assert.throws(
      () =>
        assertCatalogValueLocalized(
          'zh',
          'mainFailure.printFailed',
          '保存 pdf 错误',
          'zh-en-word-lowercase',
        ),
      /английский текст/,
    );
    assert.throws(
      () => assertCatalogValueLocalized('zh', 'errors.connectionLost', 'Нет иероглифов', 'zh-ru'),
      /кириллица/,
    );
    assert.throws(
      () => assertCatalogValueLocalized('zh', 'errors.connectionLost', '无法打开 Н', 'zh-ru-letter'),
      /кириллица/,
    );
    assert.doesNotThrow(() =>
      assertCatalogValueLocalized(
        'en',
        'mainFailure.openFailed',
        'the system could not open the item',
        'en-ok',
      ),
    );
    assert.throws(
      () =>
        assertCatalogValueLocalized(
          'en',
          'errors.safeStorageUnavailable',
          '安全存储不可用',
          'b5',
        ),
      /иероглифы CJK/,
    );
    assert.throws(
      () => assertCatalogValueLocalized('en', 'mainFailure.openFailed', 'Нет текста', 'en-ru'),
      /кириллица/,
    );
    assert.throws(
      () =>
        assertCatalogValueLocalized('en', 'mainFailure.openFailed', 'Cannot open Н', 'en-ru-letter'),
      /кириллица/,
    );
    assert.throws(
      () =>
        assertCatalogValueLocalized('en', 'mainFailure.openFailed', 'Cannot open 安', 'en-zh-letter'),
      /иероглифы CJK/,
    );
  });

  it('самопроверка состава BOUNDARY_MESSAGE_KEYS: эталон сверяется в обе стороны, снятие проверки красно', () => {
    assert.doesNotThrow(() => assertBoundaryKeyListComplete(BOUNDARY_MESSAGE_KEYS));
    const withoutKey = BOUNDARY_MESSAGE_KEYS.filter(
      (key) => key !== 'errors.safeStorageUnavailable',
    );
    assert.throws(
      () => assertBoundaryKeyListComplete(withoutKey),
      /отсутствуют в перечне: errors\.safeStorageUnavailable/,
    );
    assert.throws(
      () => assertBoundaryCatalogLocalized(withoutKey),
      /отсутствуют в перечне: errors\.safeStorageUnavailable/,
    );
    const extraKey: MessageKey = 'dialog.unsaved.title';
    assert.throws(
      () => assertBoundaryKeyListComplete([...BOUNDARY_MESSAGE_KEYS, extraKey]),
      /лишние ключи вне эталона: dialog\.unsaved\.title/,
    );
    assert.throws(
      () => assertBoundaryCatalogLocalized([...BOUNDARY_MESSAGE_KEYS, extraKey]),
      /лишние ключи вне эталона: dialog\.unsaved\.title/,
    );
    assert.throws(
      () =>
        assertBoundaryKeyListComplete([...BOUNDARY_MESSAGE_KEYS, 'realtime.maintenance.waiting']),
      /дубли ключей/,
    );
    assert.throws(
      () => assertBoundaryKeyListComplete([], BOUNDARY_MESSAGE_KEYS_SNAPSHOT),
      /отсутствуют в перечне/,
    );
    const duplicatedSnapshot = `${BOUNDARY_MESSAGE_KEYS_SNAPSHOT}\nrealtime.maintenance.waiting`;
    assert.throws(
      () => assertBoundaryKeyListComplete(BOUNDARY_MESSAGE_KEYS, duplicatedSnapshot),
      /эталон состава BOUNDARY_MESSAGE_KEYS_SNAPSHOT содержит дубли/,
    );
  });

  it('самопроверка assertBoundaryCatalogLocalized: испорченный zh- или en-каталог красный', () => {
    assert.doesNotThrow(() => assertBoundaryCatalogLocalized(BOUNDARY_MESSAGE_KEYS));
    const brokenZh = { ...zh, 'errors.safeStorageUnavailable': '未连接到服务器 unavailable' };
    assert.throws(
      () => assertBoundaryCatalogLocalized(BOUNDARY_MESSAGE_KEYS, { en, zh: brokenZh }),
      /английский текст/,
    );
    const brokenEn = { ...en, 'errors.safeStorageUnavailable': '安全存储不可用' };
    assert.throws(
      () => assertBoundaryCatalogLocalized(BOUNDARY_MESSAGE_KEYS, { en: brokenEn, zh }),
      /иероглифы CJK/,
    );
  });

  it('самопроверка минимальности ZH_ALLOWED_LATIN_TOKENS: неиспользуемый токен красный', () => {
    assert.doesNotThrow(() => assertZhAllowedTokensMinimal());
    assert.throws(
      () => assertZhAllowedTokensMinimal([...ZH_ALLOWED_LATIN_TOKENS, 'foo']),
      /ZH_ALLOWED_LATIN_TOKENS: токен «foo» не встречается/,
    );
  });
});

function makeHandlers(deps: Partial<HandlerDeps>): ReturnType<typeof createHandlers> {
  return createHandlers({
    getRest: () => null,
    getCurrentNetworkId: () => null,
    ...deps,
  } as unknown as HandlerDeps);
}

async function call(
  handlers: ReturnType<typeof createHandlers>,
  method: string,
  args: unknown[],
): Promise<unknown> {
  const handler = handlers.get(method);
  assert.ok(handler !== undefined, `обработчик ${method} зарегистрирован`);
  return await Promise.resolve(handler(args, CTX));
}

function verdict(overrides: Partial<CompatibilityResult>): CompatibilityResult {
  return {
    status: 'client-outdated',
    banner: 'hidden',
    blocking: true,
    reason: 'client-outdated',
    clientVersion: '0.17.3',
    clientCompatibility: '>=0.17.0 <0.18.0',
    serverVersion: '0.17.3',
    serverCompatibility: '>=0.16.0 <0.17.0',
    recommendedClientVersion: null,
    downloadUrl: RELEASE_PAGE,
    roleConfirmed: false,
    is_admin: false,
    serverReason: null,
    ...overrides,
  };
}

describe('граница 78450c33: обслуживание сервера и SERVER_UPDATING в ru/en/zh', () => {
  it('serverMaintenanceText: срок и формулировка без срока переведены, en/zh без кириллицы', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      const waiting = serverMaintenanceText({ active: true, retry_after: 30 });
      assert.ok(waiting !== null, `${lang}: текст со сроком`);
      assert.match(waiting, /30/, `${lang}: число секунд в тексте`);
      assertLocalized(lang, waiting, 'serverMaintenanceText(waiting)');

      const noRetry = activeServerMaintenanceText({ active: true });
      assertLocalized(lang, noRetry, 'activeServerMaintenanceText(noRetry)');
      assert.notEqual(noRetry, waiting, `${lang}: формулировки различаются`);

      assert.equal(serverMaintenanceText({ active: false }), null);
      assert.equal(serverMaintenanceText(null), null);
    }
  });

  it('errText(SERVER_UPDATING): срок из details.retry_after, en/zh без кириллицы', () => {
    const err = serverUpdatingError({ retry_after: 42.4, target_version: '0.18.0' });
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      const text = errText(err);
      assert.match(text, /43/, `${lang}: срок округлён вверх`);
      assert.doesNotMatch(text, /недоступен|unavailable/i, `${lang}: не путает с недоступностью`);
      assertLocalized(lang, text, 'errText(SERVER_UPDATING)');

      const noRetry = errText(new EtnError('SERVER_UPDATING', 'server updating'));
      assertLocalized(lang, noRetry, 'errText(SERVER_UPDATING no retry)');
    }
  });

  it('system.importEtnx: конверт SERVER_UPDATING не переформатируется, диагностика main не видна', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-e0c0-import-'));
    const file = path.join(dir, 'sample.etnx');
    writeFileSync(file, Buffer.from('etnx'));
    const handlers = makeHandlers({
      getRest: () =>
        ({
          importEtnx: async () => {
            throw serverUpdatingError({ retry_after: 42, target_version: '0.18.0' });
          },
        }) as never,
    });
    try {
      await assert.rejects(
        () => call(handlers, 'system.importEtnx', ['net-1', 'parent-1', file]),
        (err: unknown) => {
          assert.ok(err instanceof EtnError, 'EtnError проброшен целым');
          assert.equal(err.code, 'SERVER_UPDATING');
          assert.deepEqual(err.details, { retry_after: 42, target_version: '0.18.0' });
          for (const lang of ['en', 'zh'] as const) {
            assert.equal(setLang(lang), true);
            const text = errText(err);
            assert.match(text, /42/);
            assertLocalized(lang, text, 'errText(importEtnx SERVER_UPDATING)');
          }
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('граница 94b7297a: несовместимость версий вне ветки client-outdated', () => {
  const clientOutdated = verdict({});
  const serverOutdated = verdict({
    status: 'server-outdated',
    reason: 'server-outdated',
    serverVersion: '0.16.0',
  });
  // Чужое значение `serverReason` (наследие/новый сервер) — общая формулировка.
  const refused: CompatibilityResult = {
    ...verdict({}),
    serverReason: 'version-refused' as unknown as CompatibilityResult['serverReason'],
  };
  const reasons = [
    clientOutdated,
    verdict({ serverReason: 'version-missing' }),
    verdict({ serverReason: 'version-invalid' }),
    verdict({ serverReason: 'version-out-of-range' }),
    refused,
    serverOutdated,
  ];

  it('причина и строка версий переведены для всех статусов и reasons; en/zh без кириллицы', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      for (const result of reasons) {
        assertLocalized(lang, compatibilityReasonText(result), `reason(${result.status})`);
        assertLocalized(lang, t(compatibilityReasonKey(result)), `reasonKey(${result.status})`);
        const facts = compatibilityFactsText(result);
        assert.match(facts, /0\.17\.3/, `${lang}: версия клиента`);
        assert.match(
          facts,
          result.status === 'server-outdated' ? /0\.16\.0/ : /0\.17\.3/,
          `${lang}: версия сервера`,
        );
        assert.match(facts, />=/, `${lang}: требуемый диапазон`);
        assertLocalized(lang, facts, `facts(${result.status})`);
      }
      assertLocalized(lang, t('compatibility.dialog.title'), 'dialog.title');
    }
  });

  it('server-outdated: диапазон в строке версий — встроенный диапазон клиента', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      const facts = compatibilityFactsText(serverOutdated);
      assert.match(facts, />=0\.17\.0 <0\.18\.0/, `${lang}: диапазон клиента, не сервера`);
      assert.equal(facts.includes('>=0.16.0 <0.17.0'), false);
      assertLocalized(lang, facts, 'facts(server-outdated)');
    }
  });

  it('describeConnectFailure: отказ совместимости и check-failed в ru/en/zh без сырого текста main', () => {
    const target = { baseUrl: 'http://127.0.0.1:9' };
    const compatibilityError = new EtnError(
      'CLIENT_VERSION_UNSUPPORTED',
      'Клиент не подходит серверу — работа с этим сервером невозможна.',
      { kind: 'client-compatibility', result: serverOutdated },
    );
    const transportError = new EtnError('INTERNAL', 'fetch failed: ECONNREFUSED', {
      kind: 'connect-failed',
      reason: 'refused',
    });
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      const refusal = describeConnectFailure(compatibilityError, target);
      assert.ok(refusal.includes(target.baseUrl), `${lang}: адрес назван`);
      assert.ok(refusal.includes(t('compatibility.reason.serverOutdated')), `${lang}: причина`);
      assert.ok(refusal.includes('0.17.3'), `${lang}: версии`);
      assertLocalized(lang, refusal, 'describeConnectFailure(compatibility)');

      const unreachable = describeConnectFailure(transportError, target);
      assert.ok(unreachable.includes(target.baseUrl), `${lang}: адрес назван`);
      assert.ok(unreachable.includes(t('connect.reason.refused')), `${lang}: причина отказа`);
      assert.doesNotMatch(unreachable, /ECONNREFUSED|fetch failed/, `${lang}: без сырой причины`);
      assertLocalized(lang, unreachable, 'describeConnectFailure(connect-failed)');
    }
  });
});

describe('граница 2490684d: отказ подключения сохранённого профиля (safeStorage)', () => {
  it('describeConnectFailure по конверту safe-storage-unavailable — локализован, без имени safeStorage', () => {
    const envelope = {
      code: 'INTERNAL',
      message: 'secure storage (safeStorage) is unavailable',
      details: { kind: 'safe-storage-unavailable' },
    };
    const target = { baseUrl: 'http://127.0.0.1:9' };
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      const text = describeConnectFailure(envelope, target);
      assert.ok(text.includes(target.baseUrl), `${lang}: адрес назван`);
      assert.ok(text.includes(t('errors.safeStorageUnavailable')), `${lang}: причина локализована`);
      assert.doesNotMatch(text, /safeStorage/, `${lang}: без технического имени safeStorage`);
      assertLocalized(lang, text, 'describeConnectFailure(safe-storage)');
    }
  });
});

describe('граница 8da9146a: фабрики текстов ошибок main (openErrorText/saveErrorText/archiveErrorText)', () => {
  const OPEN_CODES: readonly OpenErrorCode[] = [
    'empty_path',
    'empty_target',
    'invalid_target',
    'invalid_file_url',
    'invalid_url',
    'protocol_unsupported',
    'open_failed',
    'write_failed',
    'server_log_missing',
    'attachment_not_found',
    'client_log_unavailable',
  ];
  const SAVE_CODES: readonly SaveFileErrorCode[] = [
    'write_failed',
    'print_failed',
    'server_log_missing',
  ];

  it('все коды открытия, сохранения и архива дают локализованный текст в ru/en/zh', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      for (const code of OPEN_CODES) {
        assertLocalized(lang, openErrorText(code), `openErrorText(${code})`);
        assertLocalized(
          lang,
          openErrorText(code, 'javascript'),
          `openErrorText(${code}, scheme)`,
        );
      }
      for (const code of SAVE_CODES) {
        assertLocalized(lang, saveErrorText(code), `saveErrorText(${code})`);
      }
      for (const maxBytes of [1, 1024]) {
        assertLocalized(
          lang,
          archiveErrorText({ code: 'archive_too_large', max_bytes: maxBytes }),
          'archiveErrorText(archive_too_large)',
        );
      }
      assertLocalized(
        lang,
        archiveErrorText({ code: 'archive_unreadable' }),
        'archiveErrorText(archive_unreadable)',
      );
    }
  });
});

describe('граница 8da9146a: офлайн-загрузка фоновой картинки', () => {
  it('me.uploadWallpaper без профиля/сети отказывает, текст в ru/en/zh локализован', async () => {
    const handlers = makeHandlers({
      getRest: () => null,
      getProfile: () => null,
      localDb: { getActiveProfile: () => null } as never,
    });
    let caught: unknown = null;
    try {
      await call(handlers, 'me.uploadWallpaper', [{ networkId: 'net-1' }]);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof Error, 'отказ без сети — ошибка');
    assert.equal(caught.message, NOT_CONNECTED_NETWORK_ERROR_TEXT);
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      const text = wallpaperUploadError(caught);
      assert.equal(text, t('errors.connectionLost'), `${lang}: словарный текст обрыва связи`);
      assertLocalized(lang, text, 'wallpaperUploadError(offline)');
    }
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
const SELF_SOURCE_SKELETON_HASH = 'c7bddb3f0ca7725b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'zh требует CJK и отвергает английский; en отвергает кириллицу и CJK', hash: 'b5115bb7815d706a' },
  { name: 'значения en/zh из ключей границы: zh — CJK без латинского текста вне технических токенов, en — без CJK, оба без кириллицы', hash: '0406c15729836825' },
  { name: 'самопроверка assertCatalogValueLocalized: ловит одиночный латинский текст в zh и CJK в en', hash: '666d6242e43de725' },
  { name: 'самопроверка состава BOUNDARY_MESSAGE_KEYS: эталон сверяется в обе стороны, снятие проверки красно', hash: 'ab89a88d0c846f4e' },
  { name: 'самопроверка assertBoundaryCatalogLocalized: испорченный zh- или en-каталог красный', hash: '1b15e0c262b9d762' },
  { name: 'самопроверка минимальности ZH_ALLOWED_LATIN_TOKENS: неиспользуемый токен красный', hash: '9d4e4d3c07432912' },
  { name: 'serverMaintenanceText: срок и формулировка без срока переведены, en/zh без кириллицы', hash: '70453b722d0502f8' },
  { name: 'errText(SERVER_UPDATING): срок из details.retry_after, en/zh без кириллицы', hash: 'dc281ed1e275bae4' },
  { name: 'system.importEtnx: конверт SERVER_UPDATING не переформатируется, диагностика main не видна', hash: '61a31ec43f209743' },
  { name: 'причина и строка версий переведены для всех статусов и reasons; en/zh без кириллицы', hash: '36d161e421fc2e43' },
  { name: 'server-outdated: диапазон в строке версий — встроенный диапазон клиента', hash: 'd3a55649e907a542' },
  { name: 'describeConnectFailure: отказ совместимости и check-failed в ru/en/zh без сырого текста main', hash: 'e07e54efa8071088' },
  { name: 'describeConnectFailure по конверту safe-storage-unavailable — локализован, без имени safeStorage', hash: '63eb9db165e9da1d' },
  { name: 'все коды открытия, сохранения и архива дают локализованный текст в ru/en/zh', hash: '457c6ed19b287d7b' },
  { name: 'me.uploadWallpaper без профиля/сети отказывает, текст в ru/en/zh локализован', hash: 'f1400b7d7a5766df' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'f1ce8427586027b3' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '92b3cce21172f61a' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение теста не совпадает с реальным размером файла',
    );
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл теста',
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
      'чтение теста не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
