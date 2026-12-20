/**
 * Сторож единого меню с клавиатурой по умолчанию (требование 77319b3a,
 * задача 611d47d1).
 *
 * Правило: меню клиента открывается только фабрикой `lib/menu.ts`, а её
 * клавиатурный профиль включён ВСЕГДА. Поэтому:
 *
 *  - строка `keyboard: true` в месте вызова — устаревшее: профиль и так
 *    умолчание, опция упразднена (задача 611d47d1);
 *  - строка `keyboard: false` допустима только в явно объявленном месте
 *    белого списка с обоснованием («осознанный отказ» по требованию 77319b3a);
 *  - самодельная навигация по пунктам меню (свой `keydown`-слушатель в файле,
 *    который строит/читает строки `.menu-item`) вне `lib/menu.ts` — нарушение:
 *    навигация живёт в единственном capture-слушателе фабрики (ADR 8f0e9412)
 *    и регистрируется в диспетчере (`lib/keymap.ts`), а не в месте вызова.
 *
 * Сам `lib/menu.ts` проверяется структурно: умолчание `keyboard` — именно
 * `options.keyboard === false`, а позиционирование идёт через
 * `@floating-ui/dom` с `flip`/`shift` (решение заказчика по библиотекам).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const MENU_REL = 'lib/menu.ts';

/** Место осознанного отказа от клавиатурного профиля: файл и обоснование. */
interface KeyboardOptOut {
  /** Путь от `renderer/`, posix. */
  file: string;
  /** Почему меню здесь не должно отвечать на клавиши. */
  reason: string;
}

/**
 * Белый список отказов. Пуст на момент сдачи задачи 611d47d1: все меню
 * клиента клавиатурные. Новая запись — только вместе с обоснованием в коде.
 */
const KEYBOARD_OPT_OUTS: readonly KeyboardOptOut[] = [];

/** Все `.ts` файлы рендерера (posix-пути от `renderer/`). */
function rendererFiles(dir = RENDERER_ROOT, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...rendererFiles(path.join(dir, entry.name), rel));
    } else if (entry.name.endsWith('.ts')) {
      out.push(rel);
    }
  }
  return out;
}

/** Строки файла, где встречается подстрока (без комментариев-звёздочек). */
function codeLines(file: string, needle: string): Array<{ line: number; text: string }> {
  const text = fs.readFileSync(path.join(RENDERER_ROOT, file), 'utf8');
  const hits: Array<{ line: number; text: string }> = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) return;
    if (raw.includes(needle)) hits.push({ line: index + 1, text: trimmed });
  });
  return hits;
}

describe('сторож: меню клавиатурное по умолчанию (требование 77319b3a, задача 611d47d1)', () => {
  const files = rendererFiles();

  it('опция `keyboard: true` упразднена — профиль включён по умолчанию', () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const hit of codeLines(file, 'keyboard: true')) {
        offenders.push(`${file}:${hit.line} — ${hit.text}`);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `уберите избыточный keyboard: true (профиль — умолчание фабрики):\n${offenders.join('\n')}`,
    );
  });

  it('`keyboard: false` встречается только в белом списке с обоснованием', () => {
    const allowed = new Set(KEYBOARD_OPT_OUTS.map((entry) => entry.file));
    const offenders: string[] = [];
    for (const file of files) {
      const hits = codeLines(file, 'keyboard: false');
      if (hits.length === 0) continue;
      if (!allowed.has(file)) {
        offenders.push(`${file}:${hits[0]?.line} — ${hits[0]?.text}`);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `осознанный отказ от клавиатуры требует записи в KEYBOARD_OPT_OUTS с обоснованием:\n${offenders.join('\n')}`,
    );
    // Запись белого списка обязана оставаться живой: файл есть и отказ в нём есть.
    for (const entry of KEYBOARD_OPT_OUTS) {
      assert.ok(
        files.includes(entry.file),
        `белый список указывает на удалённый файл: ${entry.file}`,
      );
      assert.ok(
        codeLines(entry.file, 'keyboard: false').length > 0,
        `белый список устарел: в ${entry.file} больше нет keyboard: false`,
      );
      assert.ok(entry.reason.trim().length > 0, `у записи ${entry.file} нет обоснования`);
    }
  });

  it('у пунктов меню нет самодельной клавиатурной навигации вне lib/menu.ts', () => {
    /** Файлы, которым разрешено читать строки меню: сама фабрика и её потребители-обвязки. */
    const allowed = new Set([
      MENU_REL,
      // Тестовые/служебные обвязки строк меню (перетаскивание, предпросмотр)
      // клавиатуру не ведут; у них нет своего keydown-слушателя.
      'screens/history-bar.ts',
      'screens/pinned-bar.ts',
      'canvas/drag-cloud.ts',
    ]);
    const offenders: string[] = [];
    for (const file of files) {
      if (allowed.has(file)) continue;
      const readsMenuRows =
        codeLines(file, 'menu-item').length > 0 || codeLines(file, 'menuitem').length > 0;
      if (!readsMenuRows) continue;
      const ownKeydown = codeLines(file, "addEventListener('keydown'").length > 0;
      if (ownKeydown) offenders.push(file);
    }
    assert.deepEqual(
      offenders,
      [],
      `навигация по пунктам меню живёт в lib/menu.ts (ADR 8f0e9412), не в месте вызова:\n${offenders.join('\n')}`,
    );
  });

  it('фабрика: клавиатура по умолчанию и позиционирование через floating-ui', () => {
    const source = fs.readFileSync(path.join(RENDERER_ROOT, MENU_REL), 'utf8');
    assert.match(
      source,
      /options\.keyboard\s*===\s*false/,
      'профиль включается при любом значении, кроме явного keyboard: false',
    );
    assert.match(source, /from '@floating-ui\/dom'/, 'позиционирование — @floating-ui/dom');
    assert.match(source, /flip\(/, 'flip: меню разворачивается у нижнего края окна');
    assert.match(source, /shift\(/, 'shift: меню сдвигается внутрь окна у боковых краёв');
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'f8074d6d5c61f0a4';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'опция `keyboard: true` упразднена — профиль включён по умолчанию', hash: '20b857aa6973b813' },
  { name: '`keyboard: false` встречается только в белом списке с обоснованием', hash: '21a68ff1108026cd' },
  { name: 'у пунктов меню нет самодельной клавиатурной навигации вне lib/menu.ts', hash: '61a210a2beedbacf' },
  { name: 'фабрика: клавиатура по умолчанию и позиционирование через floating-ui', hash: '83235a7b5649dad4' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-menu-keyboard.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
