/**
 * Сторож: пользовательские тексты локалей не ссылаются на проектную
 * документацию и иные артефакты проектирования и программирования
 * (правило заказчика 12.12.2026; ошибка 7b37c14b).
 *
 * Правило дословно: «В текстах для пользователей не должно быть никаких
 * указаний на проектную документацию или иные артефакты проектирования
 * и программирования!» Нарушение-образец — «витриной `etn.instructions`
 * (ADR 717f04df)» в описании настройки «Тип инструкций агентам».
 *
 * Сторож обходит ЗНАЧЕНИЯ каталогов всех четырёх локалей (`ru`, `en`, `zh`
 * и тестовая фикстура `test`) — и обычные ключи, и формы плюрализации.
 * Значения читаются из загруженных модулей, поэтому JSDoc-комментарии над
 * ключами (документация исходника, пользователю не показывается) в проверку
 * не попадают по определению.
 *
 * Ловятся три формы утечки:
 * 1. `artifact-reference` — маркер артефакта и hex-идентификатор в одном
 *    значении: «ADR 717f04df», «задача 968b24e4», «task 968b24e4»,
 *    «任务 968b24e4». Маркеры — на языках всех каталогов (кириллица, латиница
 *    с границами слова, иероглифы), чтобы перевод не обходил правило.
 * 2. `hex-identifier` — голый hex-идентификатор (8 и больше hex-цифр) без
 *    маркера: идентификатор проектного артефакта сам по себе — не
 *    пользовательский текст. Легитимных 8-hex значений в каталогах нет
 *    (разведка 12.12.2026); появление такого значения — повод осознанно
 *    решить, что это, а не молча ослабить правило.
 * 3. `doc-link` — ссылка на проектную документацию: `ui-spec`, `AGENTS.md`,
 *    `docs/` (прямой и обратный слеш).
 *
 * Обычные слова «ошибка», «задачи», «task» сами по себе нарушением НЕ
 * считаются: это доменные термины ETN и штатные подписи интерфейса; запрет
 * касается указаний на артефакты проектирования, поэтому работает в связке
 * с идентификатором или ссылкой.
 *
 * Самодоказательство: каждый маркер и каждая форма утечки в синтетическом
 * значении детектируются, а штатные подписи и JSDoc-подобный текст — нет.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES_DIR = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'locales');

/** Маркер проектного артефакта: кириллические словоформы, английские слова, иероглифы. */
const ARTIFACT_MARKER =
  /ADR|задач|ошибк|спек|требовани|тех\.?\s*проект|коммит|ревизи|\btasks?\b|\bissues?\b|\bspecs?\b|\bspecifications?\b|\brequirements?\b|\bcommits?\b|\brevisions?\b|任务|错误|需求|规范|提交|修订/i;

/** Голый hex-идентификатор: канональная 8-значная форма id артефакта. */
const HEX_ID = /\b[0-9a-f]{8}\b/i;

/** Ссылка на проектную документацию в тексте для пользователя. */
const DOC_LINK = /\b(?:ui-spec|AGENTS\.md|docs[/\\])/i;

/** Одно нарушение в значении локали. */
interface Violation {
  /** Код языка (имя файла каталога без `.ts`). */
  locale: string;
  /** Ключ каталога, для формы плюрализации — `ключ[категория]`. */
  key: string;
  /** Имя правила. */
  rule: string;
  /** Само значение. */
  value: string;
}

/** Правила утечки, которым противоречит значение. */
function findViolations(value: string): string[] {
  const violations: string[] = [];
  const hasHex = HEX_ID.test(value);
  if (hasHex && ARTIFACT_MARKER.test(value)) violations.push('artifact-reference');
  else if (hasHex) violations.push('hex-identifier');
  if (DOC_LINK.test(value)) violations.push('doc-link');
  return violations;
}

/** Описание каталога для загрузки: файл, имя экспорта и имя экспорта форм. */
interface LocaleSpec {
  /** Код языка — совпадает с именем файла и именем экспорта каталога. */
  code: string;
  /** Имя экспорта каталога (у тестовой фикстуры — `testLocale`). */
  catalogExport: string;
  /** Имя экспорта форм плюрализации; `null` — форм нет. */
  pluralsExport: string | null;
}

const LOCALES: readonly LocaleSpec[] = [
  { code: 'ru', catalogExport: 'ru', pluralsExport: 'ruPlurals' },
  { code: 'en', catalogExport: 'en', pluralsExport: 'enPlurals' },
  { code: 'zh', catalogExport: 'zh', pluralsExport: 'zhPlurals' },
  { code: 'test', catalogExport: 'testLocale', pluralsExport: 'testPlurals' },
];

/** Значения одного каталога: ключ → текст, плюральные формы — `ключ[категория]`. */
function catalogValues(catalog: unknown, label: string): Array<[string, string]> {
  assert.ok(catalog !== null && typeof catalog === 'object', `${label}: ожидался объект каталога`);
  const values: Array<[string, string]> = [];
  for (const [key, text] of Object.entries(catalog as Record<string, unknown>)) {
    assert.equal(typeof text, 'string', `${label}: значение ключа «${key}» — не строка`);
    values.push([key, text as string]);
  }
  return values;
}

/** Загружает каталог и его формы плюрализации из модуля локали. */
async function loadLocale(spec: LocaleSpec): Promise<Array<[string, string]>> {
  const module = (await import(
    pathToFileURL(path.join(LOCALES_DIR, `${spec.code}.ts`)).href
  )) as Record<string, unknown>;
  const label = `lib/locales/${spec.code}.ts`;
  const values = catalogValues(module[spec.catalogExport], `${label}: ${spec.catalogExport}`);
  if (spec.pluralsExport !== null) {
    const plurals = module[spec.pluralsExport];
    assert.ok(
      plurals !== null && typeof plurals === 'object',
      `${label}: ожидался объект ${spec.pluralsExport}`,
    );
    for (const [key, forms] of Object.entries(plurals as Record<string, unknown>)) {
      assert.ok(
        forms !== null && typeof forms === 'object',
        `${label}: формы ключа «${key}» — не объект`,
      );
      for (const [category, text] of Object.entries(forms as Record<string, unknown>)) {
        assert.equal(
          typeof text,
          'string',
          `${label}: форма «${key}[${category}]» — не строка`,
        );
        values.push([`${key}[${category}]`, text as string]);
      }
    }
  }
  return values;
}

/** Обходит все каталоги и собирает нарушения с локацией. */
async function collectViolations(): Promise<Violation[]> {
  const violations: Violation[] = [];
  for (const spec of LOCALES) {
    for (const [key, value] of await loadLocale(spec)) {
      for (const rule of findViolations(value)) {
        violations.push({ locale: spec.code, key, rule, value });
      }
    }
  }
  return violations;
}

/** Человекочитаемый список нарушений для сообщения assert. */
function formatViolations(violations: readonly Violation[]): string {
  return violations
    .map((v) => `${v.locale}:${v.key} [${v.rule}] ${v.value}`)
    .join('\n');
}

describe('сторож: тексты локалей без проектных артефактов', () => {
  it('самодоказательство: маркеры + hex и ссылки на документацию ловятся', () => {
    const cases: Array<[string, string[]]> = [
      ['витриной `etn.instructions` (ADR 717f04df)', ['artifact-reference']],
      ['Создана задача 968b24e4', ['artifact-reference']],
      ['ошибка 9bdf8ce3 закрыта', ['artifact-reference']],
      ['спека 717f04df', ['artifact-reference']],
      ['требование 0e5ff1c6', ['artifact-reference']],
      ['тех.проект 3690fc8f', ['artifact-reference']],
      ['коммит abcdef12', ['artifact-reference']],
      ['ревизия 1234abcd', ['artifact-reference']],
      ['task 968b24e4', ['artifact-reference']],
      ['See issue 9bdf8ce3', ['artifact-reference']],
      ['requirement 0e5ff1c6', ['artifact-reference']],
      ['commit abcdef12', ['artifact-reference']],
      ['任务 968b24e4', ['artifact-reference']],
      ['错误 9bdf8ce3', ['artifact-reference']],
      ['код 717f04df', ['hex-identifier']],
      ['см. ui-spec', ['doc-link']],
      ['правила в AGENTS.md', ['doc-link']],
      ['подробнее в docs/localization', ['doc-link']],
    ];
    for (const [value, expected] of cases) {
      assert.deepEqual(findViolations(value), expected, `не поймано: ${value}`);
    }
  });

  it('самодоказательство: штатные подписи и доменные термины не краснят', () => {
    const negatives = [
      'Ошибка сети',
      'Задачи и напоминания',
      'Строка задачи',
      'Есть задачи',
      'Тип инструкций агентам задаёт, какие мысли отдаются витриной `etn.instructions`.',
      'ADR',
      'коммит',
      'специальный режим',
      'В отборе есть ошибки — исправьте их перед сохранением.',
      '代理指令类型决定 `etn.instructions` 展示哪些想法。',
    ];
    for (const value of negatives) {
      assert.deepEqual(findViolations(value), [], `ложное срабатывание: ${value}`);
    }
  });

  it('значения ru/en/zh/test не содержат проектных артефактов', async () => {
    const violations = await collectViolations();
    assert.deepEqual(
      violations,
      [],
      `в пользовательских текстах локалей найдены проектные артефакты:\n${formatViolations(violations)}`,
    );
  });
});
