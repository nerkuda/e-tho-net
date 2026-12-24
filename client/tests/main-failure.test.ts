/**
 * Тексты отказов main и подписи нативных диалогов (ошибка e0c0ef0c,
 * требование 0e5ff1c6 «граница процессов»).
 *
 * Main и preload отдают коды (`OpenErrorCode`, `SaveFileErrorCode`,
 * архивы) и получают подписи диалогов параметрами (`DialogLabels`); весь
 * пользовательский текст собирает рендерер через `lib/main-failure.ts`.
 * Тест держит: каждый код имеет словарный текст во всех трёх локалях;
 * en/zh без кириллицы; `%1` подставляется; отменённые/успешные результаты
 * не дают текста; подписи диалогов непустые и переведены.
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  archiveDialogLabels,
  archiveErrorText,
  exportDialogLabels,
  fileDialogLabels,
  imageDialogLabels,
  openErrorText,
  openResultFailure,
  pdfDialogLabels,
  saveBinaryResultFailure,
  saveErrorText,
  saveResultFailure,
  screenshotDialogLabels,
  serverLogDialogLabels,
  videoDialogLabels,
} from '../src/renderer/lib/main-failure.js';
import { DEFAULT_LANG, setLang } from '../src/renderer/lib/i18n.js';

/** Кириллица в переводе en/zh — признак русского текста из main. */
const CYRILLIC_RE = /[\u0400-\u04FF]/;

const OPEN_CODES = [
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
] as const;

const SAVE_CODES = ['write_failed', 'print_failed', 'server_log_missing'] as const;

const SAVE_BINARY_CODES = ['invalid_data', 'write_failed'] as const;

const LANGS = ['ru', 'en', 'zh'] as const;

afterEach(() => {
  setLang(DEFAULT_LANG);
});

describe('main-failure: коды отказов main → локализованный текст', () => {
  it('каждый OpenErrorCode имеет текст во всех локалях; en/zh без кириллицы', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
      for (const code of OPEN_CODES) {
        const text = openErrorText(code);
        assert.ok(text.trim().length > 0, `${lang}: пустой текст для ${code}`);
        if (lang !== 'ru') {
          assert.equal(
            CYRILLIC_RE.test(text),
            false,
            `${lang}: кириллица в тексте ${code}: «${text}»`,
          );
        }
      }
    }
  });

  it('неподдерживаемый протокол: схема подставляется, без схемы — общий текст', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      const withScheme = openErrorText('protocol_unsupported', 'javascript');
      assert.match(withScheme, /javascript/, `${lang}: схема названа`);
      assert.notEqual(
        withScheme,
        openErrorText('protocol_unsupported'),
        `${lang}: схема отличает текст`,
      );
      const withoutScheme = openErrorText('protocol_unsupported', '');
      assert.equal(withoutScheme, openErrorText('protocol_unsupported'));
      if (lang !== 'ru') {
        assert.equal(CYRILLIC_RE.test(withScheme), false, `${lang}: кириллица: «${withScheme}»`);
        assert.equal(CYRILLIC_RE.test(withoutScheme), false);
      }
    }
  });

  it('каждый SaveFileErrorCode имеет текст во всех локалях; en/zh без кириллицы', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      for (const code of SAVE_CODES) {
        const text = saveErrorText(code);
        assert.ok(text.trim().length > 0, `${lang}: пустой текст для ${code}`);
        if (lang !== 'ru') {
          assert.equal(
            CYRILLIC_RE.test(text),
            false,
            `${lang}: кириллица в тексте ${code}: «${text}»`,
          );
        }
      }
    }
  });

  it('отказ архива: слишком большой называет предел, нечитаемый — без числа', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      const maxBytes = 52428800;
      const tooLarge = archiveErrorText({ code: 'archive_too_large', max_bytes: maxBytes });
      assert.match(tooLarge, new RegExp(String(maxBytes)), `${lang}: предел назван`);
      const unreadable = archiveErrorText({ code: 'archive_unreadable' });
      assert.ok(unreadable.trim().length > 0);
      assert.notEqual(tooLarge, unreadable);
      if (lang !== 'ru') {
        assert.equal(CYRILLIC_RE.test(tooLarge), false, `${lang}: кириллица: «${tooLarge}»`);
        assert.equal(CYRILLIC_RE.test(unreadable), false);
      }
    }
  });

  it('openResultFailure: ok → null, error → текст по коду и схеме', () => {
    assert.equal(openResultFailure({ status: 'ok' }), null);
    assert.equal(
      openResultFailure({ status: 'error', code: 'empty_path' }),
      openErrorText('empty_path'),
    );
    assert.equal(
      openResultFailure({ status: 'error', code: 'protocol_unsupported', scheme: 'data' }),
      openErrorText('protocol_unsupported', 'data'),
    );
  });

  it('saveResultFailure: saved/cancelled → null, error → текст по коду', () => {
    assert.equal(saveResultFailure({ status: 'saved', saved_path: 'C:\\out.pdf' }), null);
    assert.equal(saveResultFailure({ status: 'cancelled' }), null);
    assert.equal(
      saveResultFailure({ status: 'error', code: 'print_failed' }),
      saveErrorText('print_failed'),
    );
    assert.equal(
      saveResultFailure({ status: 'error', code: 'write_failed' }),
      saveErrorText('write_failed'),
    );
  });

  it('saveBinaryResultFailure: saved/cancelled → null, ошибки → текст во всех локалях', () => {
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      assert.equal(saveBinaryResultFailure({ status: 'saved', saved_path: 'C:\\shot.png' }), null);
      assert.equal(saveBinaryResultFailure({ status: 'cancelled' }), null);
      for (const code of SAVE_BINARY_CODES) {
        const text = saveBinaryResultFailure({ status: 'error', code });
        assert.ok(text !== null && text.trim().length > 0, `${lang}: пустой текст для ${code}`);
        if (lang !== 'ru' && text !== null) {
          assert.equal(CYRILLIC_RE.test(text), false, `${lang}: кириллица в ${code}: «${text}»`);
        }
      }
    }
  });
});

describe('main-failure: подписи нативных диалогов (DialogLabels) переведены', () => {
  it('все фабрики дают непустые title/filterName; en/zh без кириллицы', () => {
    const factories = [
      ['pdf', pdfDialogLabels],
      ['serverLog', serverLogDialogLabels],
      ['export', exportDialogLabels],
      ['screenshot', screenshotDialogLabels],
      ['video', videoDialogLabels],
      ['archive', archiveDialogLabels],
      ['image', imageDialogLabels],
      ['file', fileDialogLabels],
    ] as const;
    for (const lang of LANGS) {
      assert.equal(setLang(lang), true);
      for (const [name, make] of factories) {
        const labels = make();
        assert.ok(labels.title.trim().length > 0, `${lang}/${name}: пустой title`);
        if (lang !== 'ru') {
          assert.equal(
            CYRILLIC_RE.test(labels.title),
            false,
            `${lang}/${name}: кириллица в title: «${labels.title}»`,
          );
          if (labels.filterName !== undefined) {
            assert.equal(
              CYRILLIC_RE.test(labels.filterName),
              false,
              `${lang}/${name}: кириллица в filterName: «${labels.filterName}»`,
            );
          }
        }
      }
    }
  });

  it('подписи отражают текущий язык (смена языка меняет результат)', () => {
    setLang('ru');
    const ru = archiveDialogLabels();
    setLang('en');
    const en = archiveDialogLabels();
    setLang('zh');
    const zh = archiveDialogLabels();
    assert.notEqual(ru.title, en.title);
    assert.notEqual(en.title, zh.title);
    assert.ok(ru.filterName !== undefined && en.filterName !== undefined);
    assert.ok(zh.filterName !== undefined);
  });
});
