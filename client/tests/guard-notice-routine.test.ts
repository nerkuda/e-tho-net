/**
 * Сторож каналов рутинных сообщений (задача 28d22b8a, сквозной аудит).
 *
 * Рутина — копирование в буфер, подсказки и клиентские валидации — живёт
 * в зоне сообщений статус-бара (`notice` без вида). Реальный сбой и отказ
 * сервера — тостом (`'error'`). Сторож фиксирует границу, которую проверка
 * задачи нашла нарушенной трижды: «не удалось скопировать» уезжало тостом,
 * а отказ 409 по обложке — наоборот, в статусбар.
 *
 * Дублирование записи дневника (`copyRecord`) — не буфер, а серверная
 * операция `comments.get` + `createMulti`: её сбой идёт error-тостом, хотя
 * по тексту похож на рутинное копирование.
 *
 * Мутации, которые краснят: вернуть `'error'` любому из семи рутинных
 * вызовов; убрать `'error'` у отказа `ATTACHMENT_OWNER_IS_ICON` в карточке
 * публикации; вернуть `'warning'` отклонению несовместимого drop фильтра;
 * убрать `'error'` у сбоя дублирования записи в хронике; снять тост
 * предупреждения о неперенесённых свойствах при вставке
 * (`canvas/clipboard.ts`, ошибка 24d1293a).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'renderer',
);

function read(rel: string): string {
  return readFileSync(path.join(RENDERER_ROOT, rel), 'utf8');
}

describe('сторож: рутина — в статусбар, сбой и отказ сервера — тостом', () => {
  it('копирование в буфер в карточке публикации — без вида (два места)', () => {
    const source = read('editor/publication-card.ts');
    const routine = source.match(/notice\(t\('publication\.copy\.failed'\)\);/g) ?? [];
    assert.equal(routine.length, 2, 'оба отказа копирования — в статусбар');
    assert.doesNotMatch(
      source,
      /notice\(t\('publication\.copy\.failed'\), 'error'\)/,
      'рутинное копирование не должно идти error-тостом',
    );
  });

  it('отказ сервера 409 по обложке публикации — error-тост', () => {
    assert.match(
      read('editor/publication-card.ts'),
      /notice\(t\('publication\.cover\.removeOwnerBlocked'\), 'error'\);/,
      'операция не выполнена — важное сообщение',
    );
  });

  it('дублирование записи в хронике — error-тост (серверная операция)', () => {
    assert.match(
      read('screens/chronicle/chronicle.ts'),
      /notice\(t\('diary\.duplicateFailed', \[errText\(err\)\]\), 'error'\);/,
      'сбой создания дубля записи (comments.get + createMulti) — важное сообщение',
    );
  });

  it('копирование блока в буфер трансклюзии — без вида', () => {
    const transclusion = read('editor/transclusion.ts');
    assert.match(
      transclusion,
      /notice\(t\('comment\.transclusion\.menu\.copyError'\)\);/,
      'отказ копирования трансклюзии — в статусбар',
    );
    assert.doesNotMatch(
      transclusion,
      /notice\(t\('comment\.transclusion\.menu\.copyError'\), 'error'\)/,
      'рутинное копирование не должно идти error-тостом',
    );
  });

  it('подсказки etnimg-ссылки — в статусбар, сбой открытия — error-тостом', () => {
    const source = read('lib/etnimg-link.ts');
    assert.doesNotMatch(
      source,
      /etnimg\.notSucceededOpenFileLinkRefVne[\s\S]{0,80}?'error'/,
      'нет контекста — подсказка, не сбой',
    );
    assert.doesNotMatch(
      source,
      /etnimg\.notSucceededRazobratPathVlozhenii[\s\S]{0,80}?'error'/,
      'битый путь — подсказка, не сбой',
    );
    assert.match(
      source,
      /etnimg\.notSucceededOpenFileAttachments[\s\S]{0,80}?'error'/,
      'сбой чтения списка вложений остаётся error-тостом',
    );
  });

  it('отклонение несовместимого drop фильтра — в статусбар (два места)', () => {
    const source = read('lib/filter-value.ts');
    const routine = source.match(/notice\(filterValueDropRejectionText\(payload\)\);/g) ?? [];
    assert.equal(routine.length, 2, 'оба отклонения drop — в статусбар');
    assert.doesNotMatch(
      source,
      /notice\(filterValueDropRejectionText\(payload\), 'warning'\)/,
      'рутинная валидация не должна идти предупреждающим тостом',
    );
  });

  it('неперенесённые свойства при вставке — warning-тост', () => {
    const source = read('canvas/clipboard.ts');
    // Пробелы/переносы строк внутри связки не меняют семантику: шаблон
    // сверяет существо связки (сбор ключей → непустой список → notice с
    // уровнем 'warning'), а не форматирование.
    assert.match(
      source,
      /const\s+notCopied\s*=\s*copyWarningPropertyKeys\(\s*result\.warnings\s*\)\s*;[\s\S]*?if\s*\(\s*notCopied\.length\s*>\s*0\s*\)\s*\{[^}]*?notice\(\s*t\(\s*'clipboard\.propertiesNotCopied'\s*,\s*\[\s*notCopied\.join\(\s*', '\s*\)\s*\]\s*\)\s*,\s*'warning'\s*,?\s*\)/,
      'потеря значений свойств не должна быть молчаливой — тост с перечнем свойств',
    );
  });

  it('неперенесённые части мысли/связи при вставке — warning-тост (e1b5daa0)', () => {
    const source = read('canvas/clipboard.ts');
    assert.match(
      source,
      /const\s+notCopiedParts\s*=\s*copyWarningPartKeys\(\s*result\.warnings\s*\)\s*;[\s\S]*?if\s*\(\s*notCopiedParts\.length\s*>\s*0\s*\)\s*\{[^}]*?notice\([\s\S]*?'clipboard\.partsNotCopied'[\s\S]*?'warning'\s*,?\s*\)/,
      'потеря комментария/вложения/связи не должна быть молчаливой — warning-тост',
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
const SELF_SOURCE_SKELETON_HASH = '9d069ad058349ecf';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'копирование в буфер в карточке публикации — без вида (два места)', hash: 'dcd7150277c27231' },
  { name: 'отказ сервера 409 по обложке публикации — error-тост', hash: '6f97bdab092b7136' },
  { name: 'дублирование записи в хронике — error-тост (серверная операция)', hash: '5b3a2be4ec2306e2' },
  { name: 'копирование блока в буфер трансклюзии — без вида', hash: '27e928331ae4d9d3' },
  { name: 'подсказки etnimg-ссылки — в статусбар, сбой открытия — error-тостом', hash: 'e70db6469a78c0e8' },
  { name: 'отклонение несовместимого drop фильтра — в статусбар (два места)', hash: '4d3724904ca867e7' },
  { name: 'неперенесённые свойства при вставке — warning-тост', hash: '6e30b5142cd5ac26' },
  { name: 'неперенесённые части мысли/связи при вставке — warning-тост (e1b5daa0)', hash: 'bea589548076795f' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-notice-routine.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
