/**
 * Сторож языка-независимых ожиданий GUI-сценариев стенда (0.15.4, ошибка
 * c73bcb60; продолжение 34077dcb/bfc8e6d6 — там закрыт класс вкладок).
 *
 * Правило 1. В сценариях, прошедших языковую зачистку, UI-подпись нельзя искать
 * литералом: подписи локализованы (ADR `daab6ac4`), сервер стенда по умолчанию
 * `en`, и литерал молча возвращает «нет элемента» (или валит ожидание).
 * Запрещены литералы подписей в конструкциях поиска по подписи:
 *   - селектор по атрибуту-подписи `[title=…]`, `placeholder…`;
 *   - чтение подписи из атрибута и сравнение с литералом
 *     (`getAttribute('title')?.startsWith('Sort publications')` — реальный
 *     пропуск 0.17.2, ошибка `0c5e4522`, шаг 39 сценария публикаций);
 *   - выбор пункта меню `.menu-item` по тексту;
 *   - заголовок группы `.group-header`/`.group-title` по тексту;
 *   - текст тоста `.notice-text`, плейсхолдера `span.muted`, пометки
 *     `.prop-unreadable`;
 *   - подпись кнопки `.ui-btn` и закладки экрана `.view-tab` по тексту.
 * «Литерал — подпись» определяется не алфавитом, а корпусом: кириллица —
 * подпись всегда (в коде и разметке её нет; исключение — чтение `title`,
 * который у узла графа несёт имя мысли, — там вердикт только по корпусу),
 * латинский литерал — только если
 * он совпал со значением корпуса (каталоги языков клиента
 * `lib/locales/ru|en|zh.ts` + словари `texts` всех сценариев) целиком или как
 * начало подписи по границе слова (подсказка «Sort publications within
 * shelves; …» ищется как «Sort publications»). Кодовые идентификаторы
 * (селекторы, классы, ключи, значения `data-*`) и `aria-label` в корпус не
 * входят и нарушением не считаются.
 * Разрешённые способы: устойчивый признак (`data-group-id`, класс, индекс
 * фиксированного набора) либо подстановка словаря ожиданий `{{text:<ключ>}}`
 * (значения по языкам, выбор по `document.documentElement.lang`).
 *
 * Список {@link LANGUAGE_CLEAN_SCENARIOS} — реестр зачищенных файлов: он только
 * растёт (новый зачищенный файл добавляется в том же изменении) и не должен
 * сокращаться. Остальные сценарии — известный долг: подписей в них ещё много
 * (селекторы `button.view-tab[title=…]`, пункты меню и т.п.), он закрывается
 * отдельными работами, а не этой.
 *
 * `aria-label` в правило НЕ входит: им размечены названия СВОЙСТВ (данные,
 * созданные самим сценарием), а не подписи интерфейса.
 *
 * Правило 2. Словарь `texts` сценария обязан быть двуязычным (ru + en) и не
 * содержать «мёртвых» ключей: ожидание на языке, которого нет в словаре, — это
 * провал прогона на этом языке, а мёртвый ключ копится как долг.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { en } from '../src/renderer/lib/locales/en.js';
import { ru } from '../src/renderer/lib/locales/ru.js';
import { zh } from '../src/renderer/lib/locales/zh.js';

const CLIENT_ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPTS_ROOT = path.join(CLIENT_ROOT, 'scripts');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');

/** Языки, на которых сценарии стенда обязаны быть зелёными (решение заказчика 2026-11-10). */
const REQUIRED_LANGS = ['ru', 'en'];

/**
 * Сценарии, прошедшие языковую зачистку (ошибка c73bcb60): UI-подписи в них
 * адресуются устойчивым признаком или словарём `texts`.
 */
const LANGUAGE_CLEAN_SCENARIOS = [
  'ui-probe.330b6096-layout-palette.scenario.json',
  'ui-probe.21b9d23b-type-change.scenario.json',
  'ui-probe.27b63955-network-tab-cycle.scenario.json',
  'ui-probe.2e87285b-property-order.scenario.json',
  'ui-probe.42a7c0a1-graph-refresh-class.scenario.json',
  'ui-probe.42a7c0a1-mass-links.scenario.json',
  'ui-probe.42a7c0a1-trash-chip.scenario.json',
  'ui-probe.45248206-outside-removal.scenario.json',
  'ui-probe.5db41abf-wallpaper-networks.scenario.json',
  'ui-probe.611d47d1-menu-factory.scenario.json',
  'ui-probe.d0b7f292-structures-panel.scenario.json',
  'ui-probe.d0b7f292-chronicle-panel.scenario.json',
  'ui-probe.d0b7f292-publications-panel.scenario.json',
  'ui-probe.d0b7f292-activity-panel.scenario.json',
  'ui-probe.ceae3f38-panel-jumps.scenario.json',
  'ui-probe.49c66a95-filters-panel.scenario.json',
  'ui-probe.5d756190-shortcut-editor.scenario.json',
  'ui-probe.de6044d4-old-dialog-removed.scenario.json',
  'ui-probe.7d3e3818-search-nav-keys.scenario.json',
  'ui-probe.dadb0706-chronicle-tasks-panel.scenario.json',
  'ui-probe.dadb0706-publication-reader-panel.scenario.json',
  'ui-probe.80324150-wallpaper-tint.scenario.json',
  'ui-probe.626b29bd-properties-add.scenario.json',
  'ui-probe.92172035-property-lifecycle.scenario.json',
  'ui-probe.b0a80a89-user-menu-anchor.scenario.json',
  'ui-probe.b88c22dc-palette-configure.scenario.json',
  'ui-probe.bfe1bc24-reload-window.scenario.json',
  'ui-probe.edfbd8c4-palette-shortcut-not-editable.scenario.json',
  'ui-probe.ff5ce798-screen-open-names.scenario.json',
  'ui-probe.fd7a27f7-palette-memory.scenario.json',
  'ui-probe.fd1ed139-jump-entry.scenario.json',
  'ui-probe.d720265c-properties-read-fail.scenario.json',
  'ui-probe.d9bc6012-bulk-reverse-side.scenario.json',
  'ui-probe.da7bbb53-clear-row.scenario.json',
  'ui-probe.ddaec9b0-late-layout-editor.scenario.json',
  'ui-probe.ddaec9b0-late-layout-palette.scenario.json',
  'ui-probe.f803afb6-definitions-read-fail.scenario.json',
  'ui-probe.f8f8fa49-link-target-type-restriction.scenario.json',
  'ui-probe.ffc173c9-links-sibling.scenario.json',
  'ui-probe.snippet-wiki-links.scenario.json',
];

const CYR = /[А-Яа-яЁё]/;

/** Нормализовать подпись: обрезать и схлопнуть пробельные последовательности. */
function normalizeLabel(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/** Значения каталога языка: тексты и формы плюрализации. */
function catalogValues(catalog: object): string[] {
  const values: string[] = [];
  for (const entry of Object.values(catalog) as unknown[]) {
    if (typeof entry === 'string') values.push(entry);
    else if (entry !== null && typeof entry === 'object') {
      for (const form of Object.values(entry) as unknown[]) {
        if (typeof form === 'string') values.push(form);
      }
    }
  }
  return values;
}

/**
 * Корпус подписей интерфейса: каталоги языков клиента (ru/en/zh) и словари
 * `texts` всех сценариев стенда. Литерал, совпавший с подписью корпуса, —
 * UI-подпись, а не кодовый идентификатор: его место — подстановка
 * `{{text:<ключ>}}`.
 */
function buildLabelCorpus(): Set<string> {
  const corpus = new Set<string>();
  const add = (values: readonly string[]): void => {
    for (const value of values) {
      const normalized = normalizeLabel(value);
      if (normalized !== '') corpus.add(normalized);
    }
  };
  add(catalogValues(ru));
  add(catalogValues(en));
  add(catalogValues(zh));
  for (const file of scenarioFiles()) {
    const scenario = readScenario(file);
    for (const langs of Object.values(scenario.texts ?? {})) add(Object.values(langs));
  }
  return corpus;
}

const LABEL_CORPUS = buildLabelCorpus();
/** Корпус в стабильном порядке: проверка «литерал — начало подписи». */
const LABEL_CORPUS_VALUES: readonly string[] = [...LABEL_CORPUS].sort();

/** Похож ли литерал на текст подписи, а не на кодовый идентификатор. */
function looksLikeLabelText(value: string): boolean {
  // Не-ASCII (кириллица, CJK) — текстовая письменность, идентификатором не бывает.
  if (/[^\x20-\x7e]/.test(value)) return true;
  // Несколько слов или слово с заглавной: sentence case подписи; селекторы,
  // классы, ключи и lowercase-значения `data-*` сюда не попадают.
  return /\s/.test(value) || /^[A-Z]/.test(value);
}

/**
 * Вердикт по литералу: подпись интерфейса или код. Кириллица в конструкциях
 * с подписным атрибутом — подпись всегда. Латинский литерал — подпись, только
 * если он есть в корпусе: целиком или как начало подписи по границе слова
 * (`Sort publications` — начало подсказки «Sort publications within shelves; …»).
 *
 * @param dictionaryOnly признак берётся только из корпуса: там, где `title`
 * может нести и данные (title узла графа — имя мысли), кириллица нарушением
 * не считается.
 */
function labelVerdict(value: string, dictionaryOnly: boolean): string | null {
  const text = normalizeLabel(value);
  if (text === '' || text.startsWith('{{text:')) return null;
  if (!dictionaryOnly && CYR.test(text)) return 'кириллица';
  if (!looksLikeLabelText(text)) return null;
  if (LABEL_CORPUS.has(text)) return 'словарь подписей';
  if (text.length >= 8 && text.includes(' ')) {
    const started = LABEL_CORPUS_VALUES.find(
      (label) => label.startsWith(text) && /[\s;:,.!?]/.test(label.charAt(text.length)),
    );
    if (started !== undefined) return 'начало подписи словаря';
  }
  return null;
}

/**
 * Позиции литералов-идентификаторов: значение атрибута (кроме подписных
 * `title`/`placeholder`) и имя атрибута в `getAttribute(...)`. `aria-label`
 * размечен названиями свойств (данные сценария), поэтому в правило не входит.
 */
function identifierLiteralStarts(text: string): Set<number> {
  const starts = new Set<number>();
  for (const match of text.matchAll(/([a-zA-Z][\w-]*)\s*(?:[\^$*|~]?=)\s*(['"`])/g)) {
    const attribute = match[1] ?? '';
    if (attribute !== 'title' && attribute !== 'placeholder') {
      starts.add(match.index + match[0].length - 1);
    }
  }
  for (const match of text.matchAll(/getAttribute\(\s*(['"`])/g)) {
    starts.add(match.index + match[0].length - 1);
  }
  // Операнд сравнения с `aria-label`: атрибут размечен названиями свойств
  // (данные сценария), поэтому литерал подписи им не является.
  for (const match of text.matchAll(
    /getAttribute\(\s*(['"`])aria-label\1\s*\)[^;]{0,60}?(?:===|!==|==|!=|\.startsWith\(|\.endsWith\(|\.includes\()\s*(['"`])/g,
  )) {
    starts.add(match.index + match[0].length - 1);
  }
  return starts;
}

/** Литерал в строке шага: значение и позиция открывающей кавычки. */
interface StringLiteral {
  value: string;
  start: number;
}

/** Строковые литералы шага (одинарные, двойные, шаблонные). */
function stringLiterals(text: string): StringLiteral[] {
  const literals: StringLiteral[] = [];
  for (const match of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
    literals.push({ value: match[2] ?? '', start: match.index });
  }
  return literals;
}

/** Одно нарушение правила 1. */
interface LabelViolation {
  rule: string;
  step: string;
  text: string;
}

/**
 * Конструкции поиска по локализованной подписи: регулярка задаёт окно, внутри
 * которого начинающиеся литералы проверяются как подписи. `dictionaryOnly` —
 * атрибут может нести и данные, поэтому срабатывает только корпус подписей.
 */
const LABEL_LOOKUPS: Array<{ rule: string; pattern: RegExp; dictionaryOnly?: boolean }> = [
  // Прямое сравнение подписи КНОПКИ/пункта меню с литералом:
  // `x.textContent.trim() === 'Восстановить'`, `b.title === 'Очистить значение'`.
  // Сравнения текста данных (имена мыслей, значения свойств) правилом не
  // ловятся: они заданы сценарием, а не каталогом локализации.
  {
    rule: 'button-label-equality',
    pattern:
      /(?:button|\.ui-btn|\.menu-item)[^;]{0,160}(?:textContent|innerText|title)(?:\s*\.\s*[a-zA-Z]+\(\))?\s*(?:===|!==|==|!=)\s*/g,
  },
  // Чтение подписи из атрибута и сравнение с литералом (ошибка 0c5e4522):
  // `getAttribute('title')?.startsWith('Sort publications')`, `el.placeholder === '…'`.
  // `title` может нести и имя мысли (узел графа), поэтому вердикт — только по
  // корпусу подписей; `.title` по той же причине в правило не входит.
  {
    rule: 'label-attribute-read',
    pattern:
      /(?:getAttribute\(\s*(['"`])(?:title|placeholder)\1\s*\)|\.placeholder\b)[^;]{0,60}?(?:===|!==|==|!=|\.startsWith\(|\.endsWith\(|\.includes\()\s*/g,
    dictionaryOnly: true,
  },
  { rule: 'menu-item-label', pattern: /\.menu-item[^;]{0,160}/g },
  { rule: 'group-title-label', pattern: /\.group-(?:header|title)[^;]{0,160}/g },
  { rule: 'notice-text-label', pattern: /\.notice-text[^;]{0,160}/g },
  { rule: 'loading-placeholder-label', pattern: /span\.muted[^;]{0,160}/g },
  { rule: 'unreadable-mark-label', pattern: /\.prop-unreadable[^;]{0,160}/g },
  { rule: 'button-label', pattern: /\.ui-btn[^;]{0,200}/g },
  { rule: 'view-tab-label', pattern: /\.view-tab[^;]{0,160}/g },
];

/**
 * Литералы в значениях подписных атрибутов `title`/`placeholder` — в любом
 * месте шага, в том числе внутри строки-селектора
 * (`"input[placeholder='Заголовок свойства']"`): селектор — строка верхнего
 * уровня, и подпись в ней не видна сканеру литералов шага. Значения других
 * атрибутов (`data-*`, `aria-label`) — идентификаторы и данные, не подписи.
 */
function attributeLookupViolations(
  text: string,
  stepName: string,
  violations: LabelViolation[],
): void {
  const pattern =
    /(?:^|[\s[])(title|placeholder)\s*[\^$*|~]?=\s*(?:(['"`])((?:\\.|(?!\2)[^\\])*)\2|([^\s'"\][)]+))/g;
  for (const match of text.matchAll(pattern)) {
    const attribute = match[1] ?? '';
    const value = match[3] ?? match[4] ?? '';
    if (labelVerdict(value, false) !== null) {
      violations.push({
        rule: `${attribute}-attribute`,
        step: stepName,
        text: value.slice(0, 200),
      });
    }
  }
}

/** Обойти строки шага и собрать нарушения поиска по подписи. */
function labelLookupViolations(value: unknown, stepName: string): LabelViolation[] {
  const violations: LabelViolation[] = [];
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      collectStringViolations(node, stepName, violations);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const item of Object.values(node)) visit(item);
    }
  };
  visit(value);
  return violations;
}

/** Нарушения в одной строке шага: окна конструкций и литералы, начатые в них. */
function collectStringViolations(
  text: string,
  stepName: string,
  violations: LabelViolation[],
): void {
  const literals = stringLiterals(text);
  const identifiers = identifierLiteralStarts(text);
  const report = (rule: string, literal: string): void => {
    violations.push({ rule, step: stepName, text: literal.slice(0, 200) });
  };
  for (const { rule, pattern, dictionaryOnly } of LABEL_LOOKUPS) {
    for (const match of text.matchAll(pattern)) {
      const windowEnd = match.index + match[0].length;
      for (const literal of literals) {
        if (literal.start < match.index || literal.start > windowEnd) continue;
        if (identifiers.has(literal.start)) continue;
        if (labelVerdict(literal.value, dictionaryOnly === true) !== null) {
          report(rule, literal.value);
        }
      }
    }
  }
  attributeLookupViolations(text, stepName, violations);
}

/** Разобранный сценарий стенда. */
interface ScenarioJson {
  steps: Array<{ name?: string } & Record<string, unknown>>;
  texts?: Record<string, Record<string, string>>;
}

/** Прочитать сценарий (JSON без комментариев — разбор как есть). */
function readScenario(file: string): ScenarioJson {
  return JSON.parse(fs.readFileSync(path.join(SCRIPTS_ROOT, file), 'utf8')) as ScenarioJson;
}

/** Все сценарии стенда (кроме образца `*.example.json`). */
function scenarioFiles(): string[] {
  return fs
    .readdirSync(SCRIPTS_ROOT)
    .filter((file) => file.endsWith('.scenario.json') && !file.endsWith('.example.json'))
    .sort();
}

/** Ключи подстановок `{{text:<ключ>}}` из строк шагов. */
function usedTextKeys(scenario: ScenarioJson): Set<string> {
  const keys = new Set<string>();
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      for (const match of node.matchAll(/\{\{text:([^{}]+)\}\}/g)) keys.add(match[1]!.trim());
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const item of Object.values(node)) visit(item);
    }
  };
  visit(scenario.steps);
  return keys;
}

describe('guard: сценарии стенда не ищут интерфейс по русской подписи (c73bcb60)', () => {
  it('в зачищенных сценариях нет поиска UI-подписи кириллическим литералом', () => {
    const found: string[] = [];
    for (const file of LANGUAGE_CLEAN_SCENARIOS) {
      if (!fs.existsSync(path.join(SCRIPTS_ROOT, file))) {
        found.push(`${file}: файл из реестра не найден`);
        continue;
      }
      const scenario = readScenario(file);
      scenario.steps.forEach((step, index) => {
        for (const violation of labelLookupViolations(step, step.name ?? `#${index + 1}`)) {
          found.push(`${file} :: ${violation.step} :: [${violation.rule}] ${violation.text}`);
        }
      });
    }
    assert.deepEqual(
      found,
      [],
      'Подписи локализованы (ADR daab6ac4): адресуйте элемент устойчивым признаком ' +
        '(data-group-id, класс, индекс фиксированного набора) или подстановкой {{text:<ключ>}}:\n' +
        found.join('\n'),
    );
  });

  it('правило краснеет на умышленном нарушении', () => {
    const step = {
      name: 'menu',
      probe:
        "(() => [...document.querySelectorAll('.menu .menu-item')].find((b)=>b.textContent.includes('Очистить')))()",
      click: 'button[title="Меню пользователя"]',
      waitFor: 'document.querySelector("input[placeholder=\'Заголовок свойства\']") !== null',
      eval: "(() => { const b=[...document.querySelectorAll('.trash-toolbar button')].find((x)=>x.textContent.trim()==='Восстановить'); if(!b) return 'no-btn'; b.click(); return 'ok'; })()",
    };
    const violations = labelLookupViolations(step, 'menu');
    assert.ok(
      violations.some((v) => v.rule === 'menu-item-label'),
      'пункт меню по подписи — нарушение',
    );
    assert.ok(
      violations.some((v) => v.rule === 'title-attribute'),
      'селектор по title — нарушение',
    );
    assert.ok(
      violations.some((v) => v.rule === 'placeholder-attribute'),
      'селектор по placeholder — нарушение',
    );
    assert.ok(
      violations.some((v) => v.rule === 'button-label-equality'),
      'сравнение подписи кнопки с кириллическим литералом — нарушение',
    );
    // Подстановка словаря и устойчивый признак нарушением не считаются.
    assert.deepEqual(
      labelLookupViolations(
        {
          name: 'ok',
          probe:
            "[...document.querySelectorAll('.menu .menu-item')].find((b)=>b.textContent.includes('{{text:clearItem}}'))",
          waitFor:
            'document.querySelector(\'[data-group-id="properties.outside"] > .group-header\') !== null',
        },
        'ok',
      ),
      [],
    );
  });

  it('правило краснеет на умышленном английском литерале подписи (0c5e4522)', () => {
    // Реальный пропуск: шаг 39 сценария публикаций искал подпись кнопки
    // сортировки английским литералом (коммит 809848d1).
    const step = {
      name: 'en',
      probe:
        "(() => { const el = document.activeElement; return el !== null && el.getAttribute('title')?.startsWith('Sort publications'); })()",
      click: 'button[title="Sort publications"]',
      waitFor: 'document.querySelector("input[placeholder=\'Search\']") !== null',
      menu: "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.textContent.trim() === 'Settings')",
      eval: "(() => { const b=[...document.querySelectorAll('.trash-toolbar button')].find((x)=>x.textContent.trim()==='Restore'); return b !== undefined; })()",
    };
    const violations = labelLookupViolations(step, 'en');
    assert.ok(
      violations.some((v) => v.rule === 'label-attribute-read'),
      'чтение title и сравнение с английской подписью — нарушение',
    );
    assert.ok(
      violations.some((v) => v.rule === 'title-attribute'),
      'селектор по английской подписи — нарушение',
    );
    assert.ok(
      violations.some((v) => v.rule === 'placeholder-attribute'),
      'селектор по английскому placeholder — нарушение',
    );
    assert.ok(
      violations.some((v) => v.rule === 'menu-item-label'),
      'пункт меню по английской подписи — нарушение',
    );
    assert.ok(
      violations.some((v) => v.rule === 'button-label-equality'),
      'сравнение подписи кнопки с английским литералом — нарушение',
    );
    // Кодовые идентификаторы и aria-label нарушением не считаются.
    assert.deepEqual(
      labelLookupViolations(
        {
          name: 'code',
          probe:
            "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.dataset.key === 'publications')",
          click: "button[title^='{{text:sortPublications}}'], .ui-btn[data-action='save']",
          waitFor:
            'document.querySelector(\'[data-group-id="properties.outside"] > .group-header\') !== null',
          eval: "document.querySelector('.ui-btn[aria-label=\"Sort publications\"]') !== null",
          ariaRead:
            "document.querySelector('.ui-btn').getAttribute('aria-label') === 'Sort publications'",
        },
        'code',
      ),
      [],
    );
  });

  it('группы редактора несут data-group-id (устойчивый признак для сценариев)', () => {
    const collapsible = fs.readFileSync(
      path.join(RENDERER_ROOT, 'lib', 'ui', 'collapsible.ts'),
      'utf8',
    );
    assert.match(
      collapsible,
      /root\.dataset\.groupId = spec\.id/,
      'корень группы пишет data-group-id',
    );
    const group = fs.readFileSync(path.join(RENDERER_ROOT, 'editor', 'group.ts'), 'utf8');
    assert.match(group, /id: spec\.id/, 'groupSection передаёт id группы компоненту');
  });

  it('словари ожиданий двуязычны и не содержат мёртвых ключей', () => {
    const problems: string[] = [];
    let dictionaries = 0;
    for (const file of scenarioFiles()) {
      const scenario = readScenario(file);
      const used = usedTextKeys(scenario);
      if (scenario.texts === undefined) {
        if (used.size > 0) problems.push(`${file}: {{text:…}} без словаря texts`);
        continue;
      }
      dictionaries += 1;
      for (const [key, langs] of Object.entries(scenario.texts)) {
        for (const lang of REQUIRED_LANGS) {
          if (typeof langs[lang] !== 'string' || langs[lang]!.trim() === '') {
            problems.push(`${file}: texts.${key} — нет текста для языка «${lang}»`);
          }
        }
        if (!used.has(key)) problems.push(`${file}: texts.${key} — ключ нигде не используется`);
      }
      for (const key of used) {
        if (scenario.texts[key] === undefined)
          problems.push(`${file}: {{text:${key}}} — ключа нет в словаре`);
      }
    }
    assert.deepEqual(problems, [], `Словари ожиданий:\n${problems.join('\n')}`);
    // Вакуумный гейт: без словарей правило ничего не проверяет.
    assert.ok(
      dictionaries >= LANGUAGE_CLEAN_SCENARIOS.length - 3,
      `словари ожиданий должны использоваться большинством зачищенных сценариев (их ${dictionaries})`,
    );
  });
});
