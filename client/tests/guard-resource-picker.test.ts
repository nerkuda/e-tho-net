/**
 * Сторож универсального диалога выбора ресурса (задача d1a56d76, DoD п.3).
 *
 * Правило: диалог выбора ресурса (иконка мысли/типа, обложка публикации,
 * будущие картинки в полях) собирается ТОЛЬКО каркасом
 * `editor/resource-picker.ts` (`createResourcePicker` + источники
 * `emojiSourceTab`/`libraryIconSourceTab`/`thoughtIconSourceTab`/`urlSourceTab`).
 * Вкладка «Вложения» — ТОЛЬКО общий компонент выбора вложения
 * `editor/attachment-picker.ts` (`attachmentPickerSourceTab`, задача 0f6c3e39).
 * Второй самодельный диалог/список под ту же роль — нарушение.
 *
 * Что проверяется грепом:
 *  1. Системный выбор картинки (`etn.system.pickImage`) — только в общем
 *     компоненте выбора вложения: второй такой вызов означает вторую
 *     реализацию выбора.
 *  2. Набор эмодзи (`EMOJI_GROUPS`) подключается только источником «Эмодзи».
 *  3. Фабрики источников зовут только каркас и адаптеры (icon-dialog,
 *     publication-card); новый потребитель обязан быть осознанной правкой
 *     списка.
 *  4. Оба прежних диалога (иконка, обложка) собраны через `createResourcePicker`
 *     и вкладку «Вложения» берут из общего компонента.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { assertGuardClean, selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const PICKER = 'editor/resource-picker.ts';
const ATTACHMENT_PICKER = 'editor/attachment-picker.ts';
/**
 * Единственная обёртка системного выбора изображения (0.16.1, задача
 * 80324150): сам IPC-канал зовётся только отсюда, потребители — общий
 * компонент выбора вложения и «Фоновая картинка карты» в настройках. Это НЕ
 * второй диалог, а общая точка одного канала.
 */
const IMAGE_SOURCE = 'lib/image-source.ts';

/** Файлы, которым разрешено пользоваться фабриками источников ресурса. */
const SOURCE_CONSUMERS = new Set([
  PICKER,
  ATTACHMENT_PICKER,
  'editor/icon-dialog.ts',
  'editor/publication-card.ts',
  // Диалог вставки картинки в текст комментария (0.12.1, задача 87c455db,
  // ADR d85e17b6) — штатный АДАПТЕР того же каркаса, а не второй диалог.
  'editor/insert-image-dialog.ts',
]);

function source(rel: string): string {
  return fs.readFileSync(path.join(RENDERER_ROOT, ...rel.split('/')), 'utf8');
}

describe('сторож: единый диалог выбора ресурса (d1a56d76)', () => {
  it('системный выбор картинки — только в общем компоненте выбора вложения', () => {
    assertGuardClean(RENDERER_ROOT, [
      {
        name: 'single-image-picker',
        description:
          '`etn.system.pickImage` — только в единственной обёртке ' +
          'lib/image-source.ts (общий компонент выбора вложения и фоновая ' +
          'картинка настроек). Второй вызов канала — вторая реализация выбора ' +
          'картинки.',
        pattern: /pickImage/,
        allow: (rel) => rel === IMAGE_SOURCE,
      },
    ]);
  });

  it('набор эмодзи подключает только источник «Эмодзи» компонента', () => {
    assertGuardClean(RENDERER_ROOT, [
      {
        name: 'single-emoji-grid',
        description:
          '`EMOJI_GROUPS` используется только источником «Эмодзи» ' +
          '(editor/resource-picker.ts) и объявляется в lib/emoji-data.ts.',
        pattern: /EMOJI_GROUPS/,
        allow: (rel) => rel === PICKER || rel === 'lib/emoji-data.ts',
      },
    ]);
  });

  it('фабрики источников зовут только каркас и его адаптеры', () => {
    assertGuardClean(RENDERER_ROOT, [
      {
        name: 'single-resource-sources',
        description:
          '`createResourcePicker`/`emojiSourceTab`/`libraryIconSourceTab`/' +
          '`thoughtIconSourceTab`/`urlSourceTab`/`attachmentPickerSourceTab` — ' +
          'API универсального диалога; ' +
          'второй потребитель вне каркаса и адаптеров — второе семейство диалогов.',
        pattern:
          /createResourcePicker|emojiSourceTab|libraryIconSourceTab|thoughtIconSourceTab|urlSourceTab|attachmentPickerSourceTab/,
        allow: (rel) => SOURCE_CONSUMERS.has(rel),
      },
    ]);
  });

  it('оба прежних диалога собраны через универсальный каркас', () => {
    assert.match(source(PICKER), /export function createResourcePicker\(/, 'каркас объявлен');
    assert.match(
      source('editor/icon-dialog.ts'),
      /createResourcePicker\(/,
      'пикер иконки — адаптер универсального компонента',
    );
    assert.match(
      source('editor/publication-card.ts'),
      /createResourcePicker\(/,
      'диалог обложки — адаптер универсального компонента',
    );
  });

  it('вкладка «Вложения» обоих диалогов — из общего компонента', () => {
    assert.match(
      source(ATTACHMENT_PICKER),
      /export function attachmentPickerSourceTab\(/,
      'общий компонент выбора вложения объявлен',
    );
    assert.match(
      source('editor/icon-dialog.ts'),
      /attachmentPickerSourceTab\(/,
      'диалог иконки берёт вкладку «Вложения» из общего компонента',
    );
    assert.match(
      source('editor/publication-card.ts'),
      /attachmentPickerSourceTab\(/,
      'диалог обложки берёт вкладку «Вложения» из общего компонента',
    );
    // Прежняя отдельная реализация вкладки «Вложения» не должна вернуться.
    assert.doesNotMatch(
      source(PICKER),
      /fileImageSourceTab/,
      'дублирующая вкладка «Вложения» удалена из каркаса',
    );
  });

  it('второго `showDialog` под выбор ресурса вне компонента нет', () => {
    // Диалог обложки больше не несёт собственного `showDialog` для выбора
    // обложки — только каркас компонента. Прежний вариант с вкладками
    // attachments/url и `applySelection` не должен вернуться.
    assert.doesNotMatch(
      source('editor/publication-card.ts'),
      /function applySelection\(/,
      'собственная apply-логика диалога обложки должна жить в источнике компонента',
    );
    assert.doesNotMatch(
      source('editor/icon-dialog.ts'),
      /showDialog\(/,
      'пикер иконки не открывает диалог сам — это делает каркас',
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
const SELF_SOURCE_SKELETON_HASH = 'b485491f8776c4bc';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'системный выбор картинки — только в общем компоненте выбора вложения', hash: 'e4d3ea721fd08c4a' },
  { name: 'набор эмодзи подключает только источник «Эмодзи» компонента', hash: 'a4cb4d6f68581f65' },
  { name: 'фабрики источников зовут только каркас и его адаптеры', hash: '7038fe8c77860858' },
  { name: 'оба прежних диалога собраны через универсальный каркас', hash: '4f7ead66c7475b92' },
  { name: 'вкладка «Вложения» обоих диалогов — из общего компонента', hash: 'af27c23b5814c9fd' },
  { name: 'второго `showDialog` под выбор ресурса вне компонента нет', hash: 'e4076550d3479090' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-resource-picker.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
