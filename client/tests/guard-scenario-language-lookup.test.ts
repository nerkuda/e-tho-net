/**
 * Сторож языка-независимых ожиданий GUI-сценариев стенда (0.15.4, ошибка
 * c73bcb60; продолжение 34077dcb/bfc8e6d6 — там закрыт класс вкладок).
 *
 * Правило 1. В сценариях, прошедших языковую зачистку, UI-подпись нельзя искать
 * литералом: подписи локализованы (ADR `daab6ac4`), сервер стенда по умолчанию
 * `en`, и литерал молча возвращает «нет элемента» (или валит ожидание).
 * Запрещены литералы подписей в конструкциях поиска по подписи:
 *   - селектор по атрибуту-подписи `[title=…]`, `placeholder…`;
 *   - чтение подписи из атрибута/свойства и сравнение с литералом
 *     (`getAttribute('title')?.startsWith('Sort publications')`,
 *     `el.title === 'Sort publications'`, чтение в переменную с последующим
 *     сравнением — реальный пропуск 0.17.2, ошибка `0c5e4522`, шаг 39
 *     сценария публикаций);
 *   - выбор пункта меню `.menu-item` по тексту;
 *   - заголовок группы `.group-header`/`.group-title` по тексту;
 *   - текст тоста `.notice-text`, плейсхолдера `span.muted`, пометки
 *     `.prop-unreadable`;
 *   - подпись кнопки `.ui-btn` и закладки экрана `.view-tab` по тексту.
 * «Литерал — подпись» определяется не алфавитом, а корпусом: кириллица —
 * подпись всегда (в коде и разметке её нет; исключение — чтение `title`,
 * который у узла графа несёт имя мысли, — там вердикт только по корпусу),
 * любой прочий литерал (включая строчные одиночные подписи каталога `manual`,
 * `created`) — если он совпал со значением корпуса (каталоги языков клиента
 * `lib/locales/ru|en|zh.ts` + словари `texts` всех сценариев) целиком или как
 * начало подписи. У многословных подписей начало сверяется по границе слова
 * (подсказка «Sort publications within shelves; …» ищется как «Sort
 * publications»); у письменностей без пробелов (китайская, японская,
 * корейская) границы слова нет — началом считается любой префикс.
 * До сверки с корпусом вычитаются контексты-идентификаторы: значения атрибутов
 * (кроме подписных `title`/`placeholder`), имена атрибутов, аргументы-селекторы
 * (`querySelector*`, `closest`, `matches`, `getElementById`, `classList.*`),
 * операнды сравнения с `dataset.<ключ>` и с чтением не-подписных атрибутов
 * (`aria-label`, `data-*`), операнды сравнения результата `typeof` (JS-тип
 * `string`/`object` — не подпись, даже если строчное значение совпало с
 * каталогом; оператор распознаётся по границе слова — идентификатор
 * `typeofValue` вычет не получает), подстановки `{{text:…}}`.
 * Границы статического сторожа. Правило проверяет окно строки шага вокруг
 * конструкции поиска, а не смысл выражения:
 *   - `.className === …` и `.id === …` внутри окна `.menu-item`/`.ui-btn`
 *     краснят, хотя это кодовые идентификаторы: вычет контекста знает
 *     `dataset.*`, атрибуты и селекторы, но не свойства `className`/`id`;
 *   - `document.title` сам не входит в правило (заголовок документа, а не
 *     элемент интерфейса), но литерал в строке, где раньше встретился
 *     `.menu-item`/`.ui-btn`, проверяется как подпись — `document.title === …`
 *     в такой строке краснит;
 *   - однократное объявление (`const/let/var x = …getAttribute('title')…`)
 *     отслеживается вместе со сравнением переменной, даже если в
 *     инициализаторе обёртка (`normalize(…)`) или конкатенация (`… + '…'`);
 *     граница — значение через две и более переменные, передача через
 *     функцию (`const u = readTitle(el); u === …`) и присваивание без
 *     объявления (`let t; t = el.getAttribute('title'); t === …`);
 *   - чтение свойства в переменную вне `getAttribute` (`const t = el.title;
 *     t === …`), обратное сравнение (`'Sort publications' === t`) и
 *     деструктуризация (`const { title } = el; title === …`) не отслеживаются:
 *     проход по объявлению ищет только `getAttribute('title'|'placeholder')`,
 *     а сверка переменной — с переменной слева от оператора;
 *   - сверка с корпусом регистрозависима, и правило не моделирует
 *     преобразования прочитанного значения: литерал, приведённый к нижнему
 *     регистру (`startsWith('sort publications')`), с подписью каталога
 *     «Sort publications» не совпадает и остаётся зелёным.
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
 * Самопроверка. Кейсы — таблицами с базовыми линиями включения по данным:
 * позитивы (`violationCases`), негативы (`cleanCases`), typeof-негативы
 * (`typeCases`) и записанные границы (`boundaryCases`); у каждой линии проверка
 * «линия пуста — красный», а для линий кейсов ещё и двусторонняя сверка с
 * таблицей — снятие строки кейса и строки линии краснит. Сам помощник линий и
 * линия реестра удержаны таблицей фикстурных кейсов (`FIXTURE_LINE_CASES`,
 * базовая линия `FIXTURE_LINE_BASELINE`): пустота, обе стороны сверки и
 * согласованная пара — каждый кейс со своим именем; снятие строки кейса краснит
 * с именем кейса. Граница линий кейсов: одновременное удаление строки
 * линии и строки кейса неотличимо от «так и было» — обе стороны данные одного
 * файла. Базовая линия реестра зачищенных сценариев держит пустоту и включение
 * (новый зачищенный файл линию не требует); её граница — удаление строки самой
 * линии при живой записи реестра: обе стороны данные одного файла, молчаливое
 * удаление неотличимо от «так и было».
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
  'ui-probe.b48d4737-publication-card.scenario.json',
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
  // Реальный пропуск ошибки 0c5e4522 (шаг 39, коммит 809848d1): сценарий
  // зачищен полностью, новая версия сторожа даёт 0 нарушений.
  'ui-probe.58fa0d00-fd8d194d-publications-keyboard.scenario.json',
  // Задача ab38af1f (0.17.3): дневниковые записи в статистике мыслесети.
  'ui-probe.network-stats-diary.scenario.json',
  // Ошибка e75e66c8 (0.17.3): точечное обновление шапки и строк свойств.
  'ui-probe.e75e66c8-editor-update-inplace.scenario.json',
  // Задача ad682693 (0.17.3): фоновый цвет карты мыслей.
  'ui-probe.ad682693-canvas-background.scenario.json',
  // Задача 62ad518e (0.17.3): строка итогов и кнопка «Вниз» на «Структурах».
  'ui-probe.62ad518e-structures-summary.scenario.json',
  // Ошибка 2faeff9d (0.17.3): перенос date-чипа в строке панели задач.
  'ui-probe.2faeff9d-date-chip-move.scenario.json',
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

/**
 * Литерал — начало подписи корпуса? Многословный литерал сверяется по границе
 * слова (`Sort publications` — начало подсказки «Sort publications within
 * shelves; …»). Для письменностей без пробелов (китайская, японская, корейская)
 * границы слова нет — началом считается любой префикс, поэтому `startsWith`
 * по началу подписи виден без требования пробела.
 */
function isLabelPrefix(text: string): boolean {
  const spaced = text.includes(' ');
  const nonAscii = /[^\x20-\x7e]/.test(text);
  if (!spaced && !nonAscii) return false;
  if (spaced ? text.length < 8 : text.length < 2) return false;
  return LABEL_CORPUS_VALUES.some(
    (label) =>
      label.length > text.length &&
      label.startsWith(text) &&
      (spaced ? /[\s;:,.!?]/.test(label.charAt(text.length)) : true),
  );
}

/**
 * Вердикт по литералу: подпись интерфейса или код. Кириллица в конструкциях
 * с подписным атрибутом — подпись всегда. Любой прочий литерал (включая
 * строчные одиночные подписи каталога — `manual`, `created`) — подпись, если
 * он есть в корпусе: целиком или как начало подписи. Отсекаются не по
 * регистру, а по контексту — см. {@link identifierLiteralStarts}.
 *
 * @param dictionaryOnly признак берётся только из корпуса: там, где `title`
 * может нести и данные (title узла графа — имя мысли), кириллица нарушением
 * не считается.
 */
function labelVerdict(value: string, dictionaryOnly: boolean): string | null {
  const text = normalizeLabel(value);
  if (text === '' || text.startsWith('{{text:')) return null;
  if (!dictionaryOnly && CYR.test(text)) return 'кириллица';
  if (LABEL_CORPUS.has(text)) return 'словарь подписей';
  if (isLabelPrefix(text)) return 'начало подписи словаря';
  return null;
}

/**
 * Позиции литералов-идентификаторов: их контекст — код, а не подпись. Сначала
 * вычитаются все известные контексты-идентификаторы, и только потом литерал
 * сверяется с корпусом без фильтра регистра (строчные подписи каталога
 * `manual`, `created` видны): значение атрибута, кроме подписных
 * `title`/`placeholder`; имя атрибута в `getAttribute`/`setAttribute` и т.п.;
 * аргумент-селектор (`querySelector*`, `closest`, `matches`, `getElementById`,
 * `classList.*`); операнд сравнения с `dataset.<ключ>` и с чтением
 * не-подписного атрибута (`aria-label`, `data-*`) — там литерал обозначает
 * идентификатор или данные сценария.
 */
function identifierLiteralStarts(text: string): Set<number> {
  const starts = new Set<number>();
  // Значение атрибута, кроме подписных title/placeholder.
  for (const match of text.matchAll(/([a-zA-Z][\w-]*)\s*(?:[\^$*|~]?=)\s*(['"`])/g)) {
    const attribute = match[1] ?? '';
    if (attribute !== 'title' && attribute !== 'placeholder') {
      starts.add(match.index + match[0].length - 1);
    }
  }
  // Имя атрибута в вызовах.
  for (const match of text.matchAll(/(?:get|set|has|remove)Attribute\(\s*(['"`])/g)) {
    starts.add(match.index + match[0].length - 1);
  }
  // Аргумент-селектор: классы, id, структура.
  for (const match of text.matchAll(
    /(?:querySelectorAll|querySelector|closest|matches|getElementById)\(\s*(['"`])|classList\.(?:contains|add|remove|toggle)\(\s*(['"`])/g,
  )) {
    starts.add(match.index + match[0].length - 1);
  }
  // Операнд сравнения с `dataset.<ключ>`.
  for (const match of text.matchAll(
    /\.dataset(?:\.\w+|\[\s*(['"`])\w+\1\s*\])\s*(?:===|!==|==|!=|\.startsWith\(|\.endsWith\(|\.includes\()\s*(['"`])/g,
  )) {
    starts.add(match.index + match[0].length - 1);
  }
  // Операнд сравнения с чтением не-подписного атрибута (`aria-label`, `data-*`).
  for (const match of text.matchAll(
    /(?:get|has)Attribute\(\s*(['"`])([^'"`]+)\1\s*\)[^;]{0,60}?(?:===|!==|==|!=|\.startsWith\(|\.endsWith\(|\.includes\()\s*(['"`])/g,
  )) {
    const attribute = match[2] ?? '';
    if (attribute !== 'title' && attribute !== 'placeholder') {
      starts.add(match.index + match[0].length - 1);
    }
  }
  return starts;
}

/**
 * Операнды сравнения результата `typeof` — JS-тип (`'string'`, `'object'`, …),
 * а не подпись, даже если строчное значение совпало с каталогом (реальный
 * сценарий календаря проверяет наличие подписи через
 * `typeof el.title === 'string'`; `string` есть в каталоге как
 * `filterValue.string.line`). Поддерживаются обе формы записи — `typeof x`
 * и `typeof(x)`. Сравнение типа с подписью — ошибка логики шага, а не поиск
 * элемента по локализованной подписи.
 */
function typeComparisonLiteralStarts(text: string): Set<number> {
  const starts = new Set<number>();
  // Оператор `typeof` — по границе слова: идентификатор `typeofValue` вычет не
  // получает, иначе он открывает обход для сравнения подписи в той же строке.
  for (const match of text.matchAll(/(?<![\w$])typeof\b\s*\(?[^;]{0,60}?(?:===|!==|==|!=)\s*(['"`])/g)) {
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
      /(?:button|\.ui-btn|\.menu-item)[^;]{0,160}(?:textContent|innerText|title)(?:\s*\.\s*[a-zA-Z]+\(\))?\s*(?:===|!==|==|!=|\.startsWith\(|\.endsWith\(|\.includes\()\s*/g,
  },
  // Чтение подписи из атрибута/свойства и сравнение с литералом (ошибка
  // 0c5e4522): `getAttribute('title')?.startsWith('Sort publications')`,
  // `el.title === 'Sort publications'`, `el.placeholder === '…'`. `title`
  // может нести и имя мысли (узел графа), поэтому вердикт — только по корпусу;
  // `document.title` — не элемент интерфейса, а заголовок документа.
  {
    rule: 'label-attribute-read',
    pattern:
      /(?:getAttribute\(\s*(['"`])(?:title|placeholder)\1\s*\)|(?<!document)\.(?:title|placeholder)\b)[^;]{0,60}?(?:===|!==|==|!=|\.startsWith\(|\.endsWith\(|\.includes\()\s*/g,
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

/**
 * Чтение подписи в переменную и сравнение этой переменной с литералом:
 * `const t = el.getAttribute('title'); t?.startsWith('Sort publications')` —
 * окно «чтение → сравнение» разорвано точкой с запятой, поэтому шаг ловится
 * отдельным проходом по объявлению переменной. Вердикт — по корпусу (title
 * может нести данные).
 */
function assignedLabelReadViolations(
  text: string,
  stepName: string,
  violations: LabelViolation[],
): void {
  const declarations =
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;]*?(?:get|set)Attribute\(\s*(['"`])(?:title|placeholder)\2\s*\)[^;]*;/g;
  for (const declaration of text.matchAll(declarations)) {
    const variable = declaration[1] ?? '';
    const comparison = new RegExp(
      `\\b${variable}\\b[^;]{0,40}?(?:===|!==|==|!=|\\.startsWith\\(|\\.endsWith\\(|\\.includes\\()\\s*(['"\`])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`,
      'g',
    );
    for (const match of text.matchAll(comparison)) {
      const value = match[2] ?? '';
      if (labelVerdict(value, true) !== null) {
        violations.push({
          rule: 'label-attribute-read',
          step: stepName,
          text: value.slice(0, 200),
        });
      }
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
  const typeComparisons = typeComparisonLiteralStarts(text);
  const report = (rule: string, literal: string): void => {
    violations.push({ rule, step: stepName, text: literal.slice(0, 200) });
  };
  for (const { rule, pattern, dictionaryOnly } of LABEL_LOOKUPS) {
    for (const match of text.matchAll(pattern)) {
      const windowEnd = match.index + match[0].length;
      for (const literal of literals) {
        if (literal.start < match.index || literal.start > windowEnd) continue;
        if (identifiers.has(literal.start) || typeComparisons.has(literal.start)) continue;
        if (labelVerdict(literal.value, dictionaryOnly === true) !== null) {
          report(rule, literal.value);
        }
      }
    }
  }
  attributeLookupViolations(text, stepName, violations);
  assignedLabelReadViolations(text, stepName, violations);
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

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии — красный.
 * Проверка двусторонняя: линия — снимок таблицы кейсов, поэтому её строка не
 * сокращается молча, а новый кейс заводится вместе со строкой линии.
 */
function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline.filter((name) => !names.has(name)).map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names].filter((name) => !baseline.includes(name)).map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/**
 * Линия реестра зачищенных сценариев: пустая линия и снятая запись реестра —
 * красный; новый зачищенный файл строки линии не требует (включение по данным).
 * Граница: удаление строки самой линии при живой записи реестра неотличимо от
 * «так и было» — обе стороны данные одного файла.
 */
function registryLineViolations(
  baseline: readonly string[],
  registry: readonly string[],
): string[] {
  if (baseline.length === 0) {
    return ['линия реестра зачищенных сценариев пуста — базовая линия не сокращается до нуля'];
  }
  return baseline
    .filter((file) => !registry.includes(file))
    .map((file) => `из реестра снят зачищенный сценарий: ${file}`);
}

/** Фикстурный кейс самопроверки помощника линий и линии реестра. */
interface FixtureLineCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

/**
 * Фикстурные кейсы помощника линий (`caseLineViolations`) и линии реестра
 * (`registryLineViolations`): каждый кейс — строка таблицы со своим именем.
 * Пустота и каждая сторона сверки различимы только отдельным кейсом: в паре с
 * непустой таблицей обе стороны отчитываются одновременно и маскируют друг
 * друга (шестой круг 0c5e4522).
 */
const FIXTURE_LINE_CASES: FixtureLineCase[] = [
  { name: 'помощник линий: пустая линия с кейсами', expected: 'red', violations: caseLineViolations('fixtureLine', [], [{ name: 'a' }]) },
  { name: 'помощник линий: линия разошлась с кейсами', expected: 'red', violations: caseLineViolations('fixtureLine', ['missing'], [{ name: 'a' }]) },
  { name: 'помощник линий: пустая линия без кейсов', expected: 'red', violations: caseLineViolations('fixtureLine', [], []) },
  { name: 'помощник линий: строка линии без кейса', expected: 'red', violations: caseLineViolations('fixtureLine', ['a', 'b'], [{ name: 'a' }]) },
  { name: 'помощник линий: кейс без строки линии', expected: 'red', violations: caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }, { name: 'b' }]) },
  { name: 'помощник линий: согласована с кейсами', expected: 'clean', violations: caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }]) },
  { name: 'линия реестра: пустая линия', expected: 'red', violations: registryLineViolations([], LANGUAGE_CLEAN_SCENARIOS) },
  { name: 'линия реестра: снятая запись реестра', expected: 'red', violations: registryLineViolations(['ui-probe.fixture.scenario.json'], LANGUAGE_CLEAN_SCENARIOS) },
  { name: 'линия реестра: согласована с реестром', expected: 'clean', violations: registryLineViolations(LANGUAGE_CLEAN_SCENARIOS, LANGUAGE_CLEAN_SCENARIOS) },
];

/** Снимок фикстурных кейсов: перечень только растёт (снятие строки краснит). */
const FIXTURE_LINE_BASELINE = [
  'помощник линий: пустая линия с кейсами',
  'помощник линий: линия разошлась с кейсами',
  'помощник линий: пустая линия без кейсов',
  'помощник линий: строка линии без кейса',
  'помощник линий: кейс без строки линии',
  'помощник линий: согласована с кейсами',
  'линия реестра: пустая линия',
  'линия реестра: снятая запись реестра',
  'линия реестра: согласована с реестром',
];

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

  it('реестр зачищенных сценариев только растёт (0c5e4522)', () => {
    // Базовая линия — снимок реестра на момент доработки сторожа (ошибка
    // 0c5e4522, 42 сценария) + запись задачи 62ad518e (0.17.3, круг 2:
    // снятие новой записи из реестра обязано краснить этот тест). Запись
    // линии из реестра снять нельзя: удаление молча возвращает известный
    // долг, а основной прогон остаётся зелёным. Добавление нового зачищенного
    // сценария линию не требует — проверка на включение, а не на равенство.
    // Граница — удаление строки самой линии при живой записи реестра: обе
    // стороны данные одного файла, неотличимо от «так и было».
    const baseline = [
      'ui-probe.330b6096-layout-palette.scenario.json',
      'ui-probe.b48d4737-publication-card.scenario.json',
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
      'ui-probe.58fa0d00-fd8d194d-publications-keyboard.scenario.json',
      // Задача 62ad518e (0.17.3, круг 2): запись удерживается линией.
      'ui-probe.62ad518e-structures-summary.scenario.json',
      // Ошибка 2faeff9d (0.17.3, круг 1): запись удерживается линией.
      'ui-probe.2faeff9d-date-chip-move.scenario.json',
    ];
    const problems = registryLineViolations(baseline, LANGUAGE_CLEAN_SCENARIOS);
    assert.deepEqual(
      problems,
      [],
      `из реестра сняты зачищенные сценарии:\n${problems.join('\n')}`,
    );
  });

  it('самопроверка: фикстурные кейсы помощника линий и линии реестра (0c5e4522)', () => {
    // Каждый кейс — строка таблицы с именем; снятие любого кейса краснит
    // базовую линию ниже с именем кейса.
    const failures: string[] = [];
    for (const testCase of FIXTURE_LINE_CASES) {
      const red = testCase.violations.length > 0;
      if (testCase.expected === 'red' && !red) {
        failures.push(`кейс «${testCase.name}»: ожидался красный, нарушений нет`);
      }
      if (testCase.expected === 'clean' && red) {
        failures.push(
          `кейс «${testCase.name}»: ожидалась чистота, получено ${JSON.stringify(testCase.violations)}`,
        );
      }
    }
    assert.deepEqual(failures, [], `самопроверка фикстуры разошлась с логикой:\n${failures.join('\n')}`);
    assert.deepEqual(
      caseLineViolations('FIXTURE_LINE_BASELINE', FIXTURE_LINE_BASELINE, FIXTURE_LINE_CASES),
      [],
      'линия фикстурных кейсов разошлась с таблицей',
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

  it('строчные, китайские и обходные литералы подписей краснят (доработка 0c5e4522)', () => {
    // Каждый позитив — строка таблицы с базовой линией включения по данным:
    // удаление строки (или правила, которое её питает) краснит самопроверку.
    const violationCases: Array<{ name: string; step: string; rule: string; text: string }> = [
      // Строчная одиночная подпись каталога (`contextMenu.ruchnoy` = manual):
      // фильтр регистра не скрывает её от сверки с корпусом.
      {
        name: 'lowercaseMenu',
        step: "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.textContent === 'manual')",
        rule: 'menu-item-label',
        text: 'manual',
      },
      // Китайское начало подписи (`publications.sort.hint` zh): у письменности
      // без пробелов префикс виден без границы слова.
      {
        name: 'zhPrefixTitle',
        step: "document.activeElement?.getAttribute('title')?.startsWith('对书架内的出版物排序')",
        rule: 'label-attribute-read',
        text: '对书架内的出版物排序',
      },
      {
        name: 'zhPrefixMenu',
        step: "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.textContent.startsWith('对书架内的出版物排序'))",
        rule: 'menu-item-label',
        text: '对书架内的出版物排序',
      },
      // Обход через переменную: сверку видит отдельный проход по объявлению.
      {
        name: 'assignedTitle',
        step: "(() => { const t = el.getAttribute('title'); return t?.startsWith('Sort publications'); })()",
        rule: 'label-attribute-read',
        text: 'Sort publications',
      },
      // Обход через свойство элемента (`el.title === …`).
      {
        name: 'titleProperty',
        step: "el.title === 'Sort publications'",
        rule: 'label-attribute-read',
        text: 'Sort publications',
      },
      // Обход через `textContent.startsWith` у кнопки.
      {
        name: 'textContentStarts',
        step: "[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Sort publications'))",
        rule: 'button-label-equality',
        text: 'Sort publications',
      },
      // Идентификатор, начинающийся с `typeof`, не открывает вычет: `typeofValue`
      // — не оператор, подпись в сравнении остаётся нарушением (замечание круга
      // 3: граница слова в вычете `typeof`).
      {
        name: 'typeofValueTitle',
        step: "typeofValue && el.title === 'Sort publications'",
        rule: 'label-attribute-read',
        text: 'Sort publications',
      },
    ];
    for (const { name, step, rule, text } of violationCases) {
      const violations = labelLookupViolations(step, name);
      assert.ok(
        violations.some((v) => v.rule === rule && v.text === text),
        `${name}: ожидалось [${rule}] «${text}», получено ${JSON.stringify(violations)}`,
      );
    }
    // Позитивы только растут: линия пуста или строки нет — красный.
    const violationBaseline = [
      'lowercaseMenu',
      'zhPrefixTitle',
      'zhPrefixMenu',
      'assignedTitle',
      'titleProperty',
      'textContentStarts',
      'typeofValueTitle',
    ];
    assert.deepEqual(
      caseLineViolations('violationBaseline', violationBaseline, violationCases),
      [],
      'линия позитивов разошлась с таблицей кейсов',
    );
    // Помощник линий удержан таблицей фикстурных кейсов — отдельный тест
    // «самопроверка: фикстурные кейсы помощника линий и линии реестра (0c5e4522)».
    // Идентификаторы и данные нарушением не считаются: контекст вычитается
    // до сверки с корпусом, каждый негатив — отдельный пустой список.
    const cleanCases: Array<{ name: string; step: string }> = [
      {
        name: 'dataset-key',
        step: "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.dataset.key === 'publications')",
      },
      {
        name: 'data-kind',
        step: "document.querySelector('.ui-btn').getAttribute('data-kind') === 'manual'",
      },
      {
        name: 'aria-label-read',
        step: "document.querySelector('.ui-btn').getAttribute('aria-label') === 'manual'",
      },
      {
        name: 'class-and-id',
        step: "document.querySelector('.menu-item.manual') !== null && document.getElementById('manual') !== null",
      },
      {
        name: 'graph-title',
        step: "[...document.querySelectorAll('.mini-node')].find((x) => x.title === 'Класс-сосед')",
      },
      { name: 'document-title', step: "document.title === 'Publications'" },
    ];
    for (const { name, step } of cleanCases) {
      assert.deepEqual(
        labelLookupViolations(step, name),
        [],
        `негатив «${name}» должен остаться чистым`,
      );
    }
    // Сторож негативов по образцу реестра: перечень только растёт, удаление
    // любой строки краснит самопроверку (третий круг 0c5e4522).
    const cleanBaseline = [
      'dataset-key',
      'data-kind',
      'aria-label-read',
      'class-and-id',
      'graph-title',
      'document-title',
    ];
    assert.deepEqual(
      caseLineViolations('cleanBaseline', cleanBaseline, cleanCases),
      [],
      'линия негативов разошлась с таблицей кейсов',
    );
  });

  it('typeof-проверка типа не считается чтением подписи (0c5e4522)', () => {
    // Реальный сценарий календаря проверяет наличие подписи через typeof:
    // `typeof stops[0]?.title === 'string'` (шаг single-tab-stop) и
    // `typeof active?.title === 'string'` (шаг focus-lands-on-day). `string`
    // есть в каталоге (`filterValue.string.line`), но это JS-тип, а не подпись:
    // до вычета контекста правило давало здесь [label-attribute-read] "string".
    const scenario = readScenario('ui-probe.fd6aa128-calendar-table.scenario.json');
    const found: string[] = [];
    for (const step of scenario.steps) {
      if (step.name !== 'single-tab-stop' && step.name !== 'focus-lands-on-day') continue;
      for (const violation of labelLookupViolations(step, step.name)) {
        found.push(`${violation.step} :: [${violation.rule}] ${violation.text}`);
      }
    }
    assert.deepEqual(found, [], `JS-тип — не подпись:\n${found.join('\n')}`);
    // Прямые негативы обеих форм записи — `typeof x` и `typeof(x)` — для
    // свойства и чтения атрибута. Перечень не сокращается: удаление любой
    // строки краснит самопроверку.
    const typeCases: Array<{ name: string; step: string }> = [
      { name: 'typeof-title', step: "typeof el.title === 'string'" },
      { name: 'typeof-placeholder', step: "typeof el.placeholder === 'string'" },
      { name: 'typeof-attribute', step: "typeof el.getAttribute('title') === 'string'" },
      { name: 'typeof-title-paren', step: "typeof(el.title) === 'string'" },
      { name: 'typeof-attribute-paren', step: "typeof(el.getAttribute('title')) === 'string'" },
    ];
    for (const { name, step } of typeCases) {
      assert.deepEqual(
        labelLookupViolations(step, name),
        [],
        `негатив «${name}» должен остаться чистым`,
      );
    }
    const typeBaseline = [
      'typeof-title',
      'typeof-placeholder',
      'typeof-attribute',
      'typeof-title-paren',
      'typeof-attribute-paren',
    ];
    assert.deepEqual(
      caseLineViolations('typeBaseline', typeBaseline, typeCases),
      [],
      'линия typeof-негативов разошлась с таблицей кейсов',
    );
    // Позитив рядом: обычное сравнение свойства с литералом по-прежнему
    // краснит — вычет не расширен на сами значения `string`.
    const propertyViolations = labelLookupViolations(
      { name: 'property', titleValue: "el.title === 'string'" },
      'property',
    );
    assert.ok(
      propertyViolations.some((v) => v.rule === 'label-attribute-read' && v.text === 'string'),
      'обычное сравнение названия свойства с литералом остаётся нарушением',
    );
  });

  it('границы правила записаны и остаются чистыми (0c5e4522)', () => {
    // Границы из шапки файла и карточки компонента: правило читает окно
    // строки и однократное объявление через `getAttribute('title'|'placeholder')`,
    // поэтому перечисленные обходы не ловятся. Кейсы держат точность текста:
    // расширение правила краснит их и требует перенести строку в violationCases.
    const boundaryCases: Array<{ name: string; step: string }> = [
      {
        name: 'property-in-variable',
        step: "const t = el.title; return t === 'Sort publications'",
      },
      {
        name: 'reverse-comparison',
        step: "const t = el.getAttribute('title'); return 'Sort publications' === t",
      },
      {
        name: 'destructuring',
        step: "const { title } = el; return title === 'Sort publications'",
      },
    ];
    for (const { name, step } of boundaryCases) {
      assert.deepEqual(
        labelLookupViolations(step, name),
        [],
        `граница «${name}» должна остаться чистой — иначе обновите шапку и карточку`,
      );
    }
    const boundaryBaseline = ['property-in-variable', 'reverse-comparison', 'destructuring'];
    assert.deepEqual(
      caseLineViolations('boundaryBaseline', boundaryBaseline, boundaryCases),
      [],
      'линия границ разошлась с таблицей кейсов',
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
