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
 * publications») и порог длины — от 8 символов; у письменностей без пробелов
 * (китайская, японская, корейская) границы слова нет — началом считается
 * любой префикс от 2 символов (односимвольный литерал чист).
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
 *     элемент интерфейса), но окно `.menu-item`/`.ui-btn` — выражение до `;`
 *     (не длиннее 160/200 символов): литерал в том же выражении до `;` после
 *     селектора проверяется как подпись — `document.title === …` в одном
 *     выражении с `.menu-item` краснит, а `document.querySelector('.menu-item');
 *     document.title === 'Publications'` (через `;`) — чист;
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
 * Самопроверка (стандарт `f36a5207`, ревизия 0.17.3). Логика сторожа —
 * извлечённые чистые функции; именованные кейсы `SELF_CHECK_CASES` держат
 * «должно краснить» и «должно быть чисто» на каждое правило и каждую ветку
 * детектора (s1–s33), каждый кейс — ровно одна проверка. Ожидания — точные
 * перечни нарушений (`deepEqual` по полным сообщениям `rule`/`step`/`text`):
 * снятие любой ветки меняет перечень и краснит кейс, а не маскируется
 * перекрывающимся правилом. Имена кейсов сверяются с линией
 * `SELF_CHECK_BASELINE` двусторонне (`caseLineViolations`): снятый кейс, кейс
 * вне линии и пустая линия — красный. Пустой `run()` (снятый ассерт при живом
 * имени) ловит счётчик проверок `assertionCountViolations` (обёртка `assert`
 * через Proxy): его правило удержано фикстурными кейсами «нулевое число
 * проверок — красный» и «тело кейса — no-op — красный», а сам счётчик, цикл
 * самопроверки, `it` реестра, `it` реальной проверки словарей и вакуумного
 * гейта, линия имён, главный ассерт, `it` линии имён и положительных
 * проверок — позитивами-мета `GUARD_POSITIVE_CHECKS` по собственному тексту
 * файла (`positiveCheckViolations`) с взаимным якорем в первом и последнем
 * `it`. Помощник линий (`caseLineViolations`) и линия реестра
 * (`registryLineViolations`) удержаны фикстурными кейсами: пустота,
 * изолированные стороны сверки и согласованная пара — каждый кейс со своим
 * именем. Линии `SELF_CHECK_BASELINE` и `REGISTRY_BASELINE` держат пустоту и
 * обе стороны сверки; базовая линия реестра зачищенных сценариев — включение
 * (новый зачищенный файл линию не требует). Одновременное удаление строки
 * линии и строки данных (кейса или записи реестра) краснит якорь скелета и
 * тексты `it`. Словари ожиданий проверяет чистая `dictionaryProblemsFor` с
 * инъекцией источников: ветки s29–s32 покрыты синтетическими фикстурами, а
 * реальные сценарии читает независимое `independentScenarioSources` — отпечаток
 * этого чтения сверяется с отпечатком общего чтения `SCENARIO_SOURCES` в `it`
 * «словари ожиданий сценариев двуязычны и без мёртвых ключей».
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` и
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
 */

import nodeAssert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
let selfCheckAssertions = 0;
const assert: typeof nodeAssert = new Proxy(nodeAssert, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
});

import { en } from '../src/renderer/lib/locales/en.js';
import { ru } from '../src/renderer/lib/locales/ru.js';
import { zh } from '../src/renderer/lib/locales/zh.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPTS_ROOT = path.join(CLIENT_ROOT, 'scripts');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(import.meta.dirname, 'guard-scenario-language-lookup.test.ts');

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
  // Задача 17938f0d (волна 13): флажок «Скрывать неактуальные мысли» в
  // настройках таймлапса — устойчивые классы и data-*, без подписей.
  'ui-probe.17938f0d-timelapse-hide-inactive.scenario.json',
  // Задача 17938f0d (волна 15): диалог настроек таймлапса по схеме заказчика —
  // устойчивые классы, data-* и словарь ожиданий texts для подписей.
  'ui-probe.17938f0d-timelapse-settings-layout.scenario.json',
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
function buildLabelCorpus(sources: readonly ScenarioSource[]): Set<string> {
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
  for (const { scenario } of sources) {
    for (const langs of Object.values(scenario.texts ?? {})) add(Object.values(langs));
  }
  return corpus;
}

/**
 * Общее чтение сценариев стенда: основа корпуса подписей и реальной проверки
 * словарей; прямая проверка читает сценарии независимо и сверяет равенство.
 */
const SCENARIO_SOURCES: readonly ScenarioSource[] = scenarioSources();

const LABEL_CORPUS = buildLabelCorpus(SCENARIO_SOURCES);
/** Корпус в стабильном порядке: проверка «литерал — начало подписи». */
const LABEL_CORPUS_VALUES: readonly string[] = [...LABEL_CORPUS].sort();

/**
 * Литерал — начало подписи корпуса? Многословный литерал сверяется по границе
 * слова (`Sort publications` — начало подсказки «Sort publications within
 * shelves; …») и порогу длины 8 символов. Для письменностей без пробелов
 * (китайская, японская, корейская) границы слова нет — началом считается любой
 * префикс от 2 символов (`text.length < 2` отсекает одиночный литерал), поэтому
 * `startsWith` по началу подписи виден без требования пробела.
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

/** Источник сценария: имя файла и разобранное содержимое — вход чистой функции словаря. */
interface ScenarioSource {
  file: string;
  scenario: ScenarioJson;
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

/** Общее чтение всех сценариев стенда: точки вызова инъектируют его в чистые функции. */
function scenarioSources(): ScenarioSource[] {
  return scenarioFiles().map((file) => ({ file, scenario: readScenario(file) }));
}

/** Независимое чтение всех сценариев стенда: прямая проверка сверяет его с `SCENARIO_SOURCES`. */
function independentScenarioSources(): ScenarioSource[] {
  return fs
    .readdirSync(SCRIPTS_ROOT)
    .filter((file) => file.endsWith('.scenario.json') && !file.endsWith('.example.json'))
    .sort()
    .map((file) => ({
      file,
      scenario: JSON.parse(fs.readFileSync(path.join(SCRIPTS_ROOT, file), 'utf8')) as ScenarioJson,
    }));
}

/**
 * Отпечаток чтения сценариев (имена файлов и содержимое): равенство
 * независимого и общего чтения сверяется по отпечатку — дифф массивов из
 * сотен сценариев на падении не строится, а подмена файла или источника
 * видна сразу.
 */
function scenarioSourcesFingerprint(sources: readonly ScenarioSource[]): string {
  const hash = createHash('sha256');
  for (const { file, scenario } of sources) {
    hash.update(file);
    hash.update('\u0000');
    hash.update(JSON.stringify(scenario));
    hash.update('\u0000');
  }
  return hash.digest('hex');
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
 * Снятие строки самой линии при живой записи реестра краснит якорь скелета и
 * тексты `it`.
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

/** Фикстурный кейс самопроверки: один именованный кейс с одной проверкой. */
interface SelfCheckCase {
  name: string;
  run: () => void;
}

/** Позитив-мета: шаблон по собственному тексту файла сторожа. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

/** Проверка позитива-мета на фикстуре. */
const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

/**
 * Точный перечень нарушений шага: `deepEqual` по полным сообщениям с адресом
 * шага (`rule`, `step`, `text`). Снятие любой ветки детектора меняет перечень
 * и краснит кейс — маскировка перекрывающимся правилом невозможна.
 */
function expectViolations(
  step: unknown,
  stepName: string,
  expected: readonly LabelViolation[],
): void {
  assert.deepEqual(
    labelLookupViolations(step, stepName),
    expected,
    `нарушения шага «${stepName}» разошлись с ожидаемым перечнем`,
  );
}

/** Шаг без нарушений: негатив обязан остаться чистым. */
function expectClean(step: unknown, stepName: string): void {
  assert.deepEqual(
    labelLookupViolations(step, stepName),
    [],
    `негатив «${stepName}» должен остаться чистым`,
  );
}

/** Шаг с кириллическими подписями — позитивы правила краснеют. */
const CYRILLIC_STEP = {
  name: 'menu',
  probe:
    "(() => [...document.querySelectorAll('.menu .menu-item')].find((b)=>b.textContent.includes('Очистить')))()",
  click: 'button[title="Меню пользователя"]',
  waitFor: 'document.querySelector("input[placeholder=\'Заголовок свойства\']") !== null',
  eval:
    "(() => { const b=[...document.querySelectorAll('.trash-toolbar button')].find((x)=>x.textContent.trim()==='Восстановить'); if(!b) return 'no-btn'; b.click(); return 'ok'; })()",
};

/** Шаг с английскими подписями — реальный пропуск 0c5e4522 (коммит 809848d1). */
const ENGLISH_STEP = {
  name: 'en',
  probe:
    "(() => { const el = document.activeElement; return el !== null && el.getAttribute('title')?.startsWith('Sort publications'); })()",
  click: 'button[title="Sort publications"]',
  waitFor: 'document.querySelector("input[placeholder=\'Search\']") !== null',
  menu:
    "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.textContent.trim() === 'Settings')",
  eval:
    "(() => { const b=[...document.querySelectorAll('.trash-toolbar button')].find((x)=>x.textContent.trim()==='Restore'); return b !== undefined; })()",
};

/** Точные перечни нарушений CYRILLIC_STEP (прогон детектора на чистом коде). */
const CYRILLIC_VIOLATIONS: readonly LabelViolation[] = [
  { rule: 'button-label-equality', step: 'menu', text: 'Очистить' },
  { rule: 'menu-item-label', step: 'menu', text: 'Очистить' },
  { rule: 'title-attribute', step: 'menu', text: 'Меню пользователя' },
  { rule: 'placeholder-attribute', step: 'menu', text: 'Заголовок свойства' },
  { rule: 'button-label-equality', step: 'menu', text: 'Восстановить' },
];

/** Точные перечни нарушений ENGLISH_STEP (прогон детектора на чистом коде). */
const ENGLISH_VIOLATIONS: readonly LabelViolation[] = [
  { rule: 'label-attribute-read', step: 'en', text: 'Sort publications' },
  { rule: 'title-attribute', step: 'en', text: 'Sort publications' },
  { rule: 'placeholder-attribute', step: 'en', text: 'Search' },
  { rule: 'button-label-equality', step: 'en', text: 'Settings' },
  { rule: 'menu-item-label', step: 'en', text: 'Settings' },
  { rule: 'button-label-equality', step: 'en', text: 'Restore' },
];

/**
 * Строки с подписями-литералами: каждая — отдельный кейс «должно краснить»
 * с точным перечнем нарушений (`rule`/`text`, адрес шага — имя фикстуры).
 */
const VIOLATION_FIXTURES: ReadonlyArray<{
  name: string;
  step: string;
  expected: ReadonlyArray<{ rule: string; text: string }>;
}> = [
  {
    name: 'lowercaseMenu',
    step: "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.textContent === 'manual')",
    expected: [
      { rule: 'button-label-equality', text: 'manual' },
      { rule: 'menu-item-label', text: 'manual' },
    ],
  },
  {
    name: 'zhPrefixTitle',
    step: "document.activeElement?.getAttribute('title')?.startsWith('对书架内的出版物排序')",
    expected: [{ rule: 'label-attribute-read', text: '对书架内的出版物排序' }],
  },
  {
    name: 'zhPrefixMenu',
    step: "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.textContent.startsWith('对书架内的出版物排序'))",
    expected: [
      { rule: 'button-label-equality', text: '对书架内的出版物排序' },
      { rule: 'menu-item-label', text: '对书架内的出版物排序' },
    ],
  },
  {
    // Граница порога длины для письменностей без пробелов: префикс от 2
    // символов — красный (`text.length < 2` в `isLabelPrefix`); односимвольный
    // литерал (`short-cjk-literal`) — чист.
    name: 'zhTwoCharPrefix',
    step: "document.querySelector('.menu-item').textContent.trim() === '对书'",
    expected: [
      { rule: 'button-label-equality', text: '对书' },
      { rule: 'menu-item-label', text: '对书' },
    ],
  },
  {
    name: 'assignedTitle',
    step: "(() => { const t = el.getAttribute('title'); return t?.startsWith('Sort publications'); })()",
    expected: [{ rule: 'label-attribute-read', text: 'Sort publications' }],
  },
  {
    name: 'titleProperty',
    step: "el.title === 'Sort publications'",
    expected: [{ rule: 'label-attribute-read', text: 'Sort publications' }],
  },
  {
    name: 'textContentStarts',
    step: "[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Sort publications'))",
    expected: [{ rule: 'button-label-equality', text: 'Sort publications' }],
  },
  {
    name: 'typeofValueTitle',
    step: "typeofValue && el.title === 'Sort publications'",
    expected: [{ rule: 'label-attribute-read', text: 'Sort publications' }],
  },
  {
    // s15: идентификатор на `typeof` не открывает вычет — оператор `typeof`
    // распознаётся по границе слова с обеих сторон (lookbehind сохраняет `s15`).
    name: 'typeofSuffixIdentifier',
    step: "itemtypeof && el.title === 'Sort publications'",
    expected: [{ rule: 'label-attribute-read', text: 'Sort publications' }],
  },
  {
    // s2: кириллица — подпись всегда, даже если её нет в корпусе подписей.
    name: 'cyrillicNotInCorpus',
    step: "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.textContent === 'Несуществующая подпись')",
    expected: [
      { rule: 'button-label-equality', text: 'Несуществующая подпись' },
      { rule: 'menu-item-label', text: 'Несуществующая подпись' },
    ],
  },
  {
    name: 'groupTitleLabel',
    step: "document.querySelector('.group-header').textContent.trim() === 'Publications'",
    expected: [{ rule: 'group-title-label', text: 'Publications' }],
  },
  {
    name: 'noticeTextLabel',
    step: "document.querySelector('.notice-text').textContent.trim() === 'Publications'",
    expected: [{ rule: 'notice-text-label', text: 'Publications' }],
  },
  {
    name: 'loadingPlaceholderLabel',
    step: "document.querySelector('span.muted').textContent.trim() === 'Publications'",
    expected: [{ rule: 'loading-placeholder-label', text: 'Publications' }],
  },
  {
    name: 'unreadableMarkLabel',
    step: "document.querySelector('.prop-unreadable').title === 'Publications'",
    expected: [
      { rule: 'label-attribute-read', text: 'Publications' },
      { rule: 'unreadable-mark-label', text: 'Publications' },
    ],
  },
  {
    name: 'buttonLabelText',
    step: "document.querySelector('.ui-btn').textContent.trim() === 'Publications'",
    expected: [
      { rule: 'button-label-equality', text: 'Publications' },
      { rule: 'button-label', text: 'Publications' },
    ],
  },
  {
    name: 'viewTabLabel',
    step: "document.querySelector('.view-tab').textContent.trim() === 'Publications'",
    expected: [{ rule: 'view-tab-label', text: 'Publications' }],
  },
  {
    // s33: кириллица в `title`-атрибуте — подпись всегда (вердикт не только по корпусу).
    name: 'cyrillicTitleAttribute',
    step: "document.querySelector('button[title=\"Несуществующая подпись\"]') !== null",
    expected: [{ rule: 'title-attribute', text: 'Несуществующая подпись' }],
  },
];

/** Шаги-негативы: идентификаторы и данные нарушением не считаются. */
const CLEAN_FIXTURES: ReadonlyArray<{ name: string; step: string }> = [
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
  {
    // s1: подстановка словаря не проверяется, даже если в ключе кириллица.
    name: 'dictionary-substitution',
    step: "[...document.querySelectorAll('.menu .menu-item')].find((b) => b.textContent === '{{text:Очистить}}')",
  },
  {
    // s6: порог длины префикса — одиночный иероглиф (письменность без пробелов) чист.
    name: 'short-cjk-literal',
    step: "document.querySelector('.menu-item').textContent.trim() === '中'",
  },
  {
    // s8: начало многословной подписи сверяется по границе слова: `Sort public`
    // — не начало `Sort publications…`, литерал чист.
    name: 'prefix-no-word-boundary',
    step: "document.querySelector('.menu-item').textContent.trim() === 'Sort public'",
  },
  {
    // s9: значение не-подписного атрибута (`data-kind='manual'`) — идентификатор.
    name: 'attribute-value-selector',
    step: ".menu-item[data-kind='manual']",
  },
  {
    // s5: ASCII-литерал без пробелов не считается началом подписи (`public` —
    // начало `publication`, но одиночное слово-идентификатор, не подпись).
    name: 'ascii-word-prefix',
    step: "document.querySelector('.menu-item').textContent.trim() === 'public'",
  },
];

/** typeof-негативы обеих форм записи — `typeof x` и `typeof(x)`. */
const TYPE_FIXTURES: ReadonlyArray<{ name: string; step: string }> = [
  { name: 'typeof-title', step: "typeof el.title === 'string'" },
  { name: 'typeof-placeholder', step: "typeof el.placeholder === 'string'" },
  { name: 'typeof-attribute', step: "typeof el.getAttribute('title') === 'string'" },
  { name: 'typeof-title-paren', step: "typeof(el.title) === 'string'" },
  { name: 'typeof-attribute-paren', step: "typeof(el.getAttribute('title')) === 'string'" },
];

/** Записанные границы правила: обходы, которые статический сторож не ловит. */
const BOUNDARY_FIXTURES: ReadonlyArray<{ name: string; step: string }> = [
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

/**
 * Проблемы словарей ожиданий и число словарей переданных сценариев. Чистая
 * функция: источники инъектируются (реальное чтение — в точке вызова
 * `SCENARIO_SOURCES` и прямой проверке независимого чтения), поэтому каждая
 * ветка покрывается синтетической фикстурой без файлов на диске.
 */
function dictionaryProblemsFor(
  sources: readonly ScenarioSource[],
): { problems: string[]; dictionaries: number } {
  const problems: string[] = [];
  let dictionaries = 0;
  for (const { file, scenario } of sources) {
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
  return { problems, dictionaries };
}

/** Фикстурный кейс словаря: синтетические источники → точный результат. */
interface DictionaryFixture {
  name: string;
  sources: readonly ScenarioSource[];
  expected: { problems: readonly string[]; dictionaries: number };
}

/**
 * Адресные фикстуры словаря: каждая ветка `dictionaryProblemsFor` (s29–s32)
 * и чистое поведение проверяются точным `deepEqual` без чтения реальных
 * файлов сценариев. Имена кейсов — `словари ожиданий: <name>`.
 */
const DICTIONARY_FIXTURES: readonly DictionaryFixture[] = [
  {
    name: 'чисто — двуязычный словарь без мёртвых ключей',
    sources: [
      {
        file: 'fixture-clean.scenario.json',
        scenario: {
          steps: [{ name: 'probe', probe: "text === '{{text:hello}}'" }],
          texts: { hello: { ru: 'Привет', en: 'Hello' } },
        },
      },
    ],
    expected: { problems: [], dictionaries: 1 },
  },
  {
    // s29: подстановка есть, словаря texts нет.
    name: '{{text:…}} без словаря texts',
    sources: [
      {
        file: 'fixture-no-texts.scenario.json',
        scenario: { steps: [{ name: 'probe', probe: "text === '{{text:hello}}'" }] },
      },
    ],
    expected: {
      problems: ['fixture-no-texts.scenario.json: {{text:…}} без словаря texts'],
      dictionaries: 0,
    },
  },
  {
    // s30: нет текста языка (ключ без en и пустая строка en — оба подусловия).
    name: 'texts.<key> — нет текста для языка',
    sources: [
      {
        file: 'fixture-missing-lang.scenario.json',
        scenario: {
          steps: [{ name: 'probe', probe: "a === '{{text:hello}}' && b === '{{text:bye}}'" }],
          texts: {
            hello: { ru: 'Привет' },
            bye: { ru: 'Пока', en: '   ' },
          },
        },
      },
    ],
    expected: {
      problems: [
        'fixture-missing-lang.scenario.json: texts.hello — нет текста для языка «en»',
        'fixture-missing-lang.scenario.json: texts.bye — нет текста для языка «en»',
      ],
      dictionaries: 1,
    },
  },
  {
    // s31: ключ словаря не используется ни в одном шаге.
    name: 'texts.<key> — ключ нигде не используется',
    sources: [
      {
        file: 'fixture-unused-key.scenario.json',
        scenario: {
          steps: [{ name: 'probe', probe: "a === '{{text:used}}'" }],
          texts: {
            used: { ru: 'Используется', en: 'Used' },
            dead: { ru: 'Лишний', en: 'Dead' },
          },
        },
      },
    ],
    expected: {
      problems: ['fixture-unused-key.scenario.json: texts.dead — ключ нигде не используется'],
      dictionaries: 1,
    },
  },
  {
    // s32: подстановка ссылается на ключ, которого нет в словаре.
    name: '{{text:<key>}} — ключа нет в словаре',
    sources: [
      {
        file: 'fixture-missing-key.scenario.json',
        scenario: {
          steps: [{ name: 'probe', probe: "a === '{{text:known}}' && b === '{{text:missing}}'" }],
          texts: { known: { ru: 'Известный', en: 'Known' } },
        },
      },
    ],
    expected: {
      problems: ['fixture-missing-key.scenario.json: {{text:missing}} — ключа нет в словаре'],
      dictionaries: 1,
    },
  },
  {
    // Ветка `texts === undefined` без подстановок: сценарий чист, словарь не считается.
    name: 'сценарий без texts и без {{text:…}} — чист',
    sources: [
      {
        file: 'fixture-no-dictionary.scenario.json',
        scenario: { steps: [{ name: 'probe', click: '.ui-btn' }] },
      },
    ],
    expected: { problems: [], dictionaries: 0 },
  },
];

/**
 * Именованные кейсы самопроверки: каждый кейс — ровно одна проверка; пустой
 * `run()` (снятый ассерт) ловит счётчик `assertionCountViolations`. Таблица
 * сверяется с линией `SELF_CHECK_BASELINE` двусторонне.
 */
const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'помощник линий: пустая линия с кейсами',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], [{ name: 'a' }]), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'помощник линий: линия разошлась с кейсами',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', ['missing'], [{ name: 'a' }]), [
        'missing: кейс линии fixtureLine снят',
        'a: кейса нет в линии fixtureLine',
      ]),
  },
  {
    name: 'помощник линий: пустая линия без кейсов',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], []), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'помощник линий: строка линии без кейса',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', ['a', 'b'], [{ name: 'a' }]), [
        'b: кейс линии fixtureLine снят',
      ]),
  },
  {
    name: 'помощник линий: кейс без строки линии',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }, { name: 'b' }]),
        ['b: кейса нет в линии fixtureLine'],
      ),
  },
  {
    name: 'помощник линий: согласована с кейсами',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }]), []),
  },
  {
    name: 'линия реестра: пустая линия',
    run: () =>
      assert.deepEqual(registryLineViolations([], LANGUAGE_CLEAN_SCENARIOS), [
        'линия реестра зачищенных сценариев пуста — базовая линия не сокращается до нуля',
      ]),
  },
  {
    name: 'линия реестра: снятая запись реестра',
    run: () =>
      assert.deepEqual(
        registryLineViolations(['ui-probe.fixture.scenario.json'], LANGUAGE_CLEAN_SCENARIOS),
        ['из реестра снят зачищенный сценарий: ui-probe.fixture.scenario.json'],
      ),
  },
  {
    name: 'линия реестра: согласована с реестром',
    run: () =>
      assert.deepEqual(
        registryLineViolations(LANGUAGE_CLEAN_SCENARIOS, LANGUAGE_CLEAN_SCENARIOS),
        [],
      ),
  },
  {
    name: 'счётчик проверок: проверка выполнена — чисто',
    run: () => assert.deepEqual(assertionCountViolations('fixture', 0, 1), []),
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('fixture', 0, 0), [
        'кейс самопроверки «fixture» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'счётчик проверок: тело кейса — no-op — красный',
    run: () => {
      const noopCase = { name: 'fixture-noop', run: (): void => {} };
      const before = selfCheckAssertions;
      noopCase.run();
      assert.deepEqual(assertionCountViolations(noopCase.name, before, selfCheckAssertions), [
        'кейс самопроверки «fixture-noop» не выполнил ни одной проверки',
      ]);
    },
  },
  {
    name: 'позитив-мета: шаблон найден — чисто',
    run: () => assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'needle'), []),
  },
  {
    name: 'позитив-мета: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'other'), [
        'fixture: шаблон не найден',
      ]),
  },
  {
    name: 'кириллический шаг: точный перечень нарушений',
    run: () => expectViolations(CYRILLIC_STEP, 'menu', CYRILLIC_VIOLATIONS),
  },
  {
    name: 'правило чисто: подстановка словаря и data-group-id',
    run: () =>
      expectClean(
        {
          name: 'ok',
          probe:
            "[...document.querySelectorAll('.menu .menu-item')].find((b)=>b.textContent.includes('{{text:clearItem}}'))",
          waitFor:
            'document.querySelector(\'[data-group-id="properties.outside"] > .group-header\') !== null',
        },
        'ok',
      ),
  },
  {
    name: 'английский шаг: точный перечень нарушений',
    run: () => expectViolations(ENGLISH_STEP, 'en', ENGLISH_VIOLATIONS),
  },
  {
    name: 'английское правило: кодовые идентификаторы и aria-label чисты',
    run: () =>
      expectClean(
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
  },
  ...VIOLATION_FIXTURES.map((fixture) => ({
    name: `литерал подписи: ${fixture.name}`,
    run: () =>
      expectViolations(
        fixture.step,
        fixture.name,
        fixture.expected.map((violation) => ({
          rule: violation.rule,
          step: fixture.name,
          text: violation.text,
        })),
      ),
  })),
  ...CLEAN_FIXTURES.map((fixture) => ({
    name: `негатив подписи: ${fixture.name}`,
    run: () => expectClean(fixture.step, fixture.name),
  })),
  {
    name: 'typeof: реальный сценарий календаря чист',
    run: () => {
      const scenario = readScenario('ui-probe.fd6aa128-calendar-table.scenario.json');
      const found: string[] = [];
      for (const step of scenario.steps) {
        if (step.name !== 'single-tab-stop' && step.name !== 'focus-lands-on-day') continue;
        for (const violation of labelLookupViolations(step, step.name)) {
          found.push(`${violation.step} :: [${violation.rule}] ${violation.text}`);
        }
      }
      assert.deepEqual(found, [], `JS-тип — не подпись:\n${found.join('\n')}`);
    },
  },
  ...TYPE_FIXTURES.map((fixture) => ({
    name: `typeof: ${fixture.name}`,
    run: () => expectClean(fixture.step, fixture.name),
  })),
  {
    name: 'typeof: свойство — позитив остаётся',
    run: () =>
      expectViolations({ name: 'property', titleValue: "el.title === 'string'" }, 'property', [
        { rule: 'label-attribute-read', step: 'property', text: 'string' },
      ]),
  },
  ...BOUNDARY_FIXTURES.map((fixture) => ({
    name: `граница правила: ${fixture.name}`,
    run: () => expectClean(fixture.step, fixture.name),
  })),
  {
    name: 'группы редактора: collapsible пишет data-group-id',
    run: () =>
      assert.match(
        fs.readFileSync(path.join(RENDERER_ROOT, 'lib', 'ui', 'collapsible.ts'), 'utf8'),
        /root\.dataset\.groupId = spec\.id/,
        'корень группы пишет data-group-id',
      ),
  },
  {
    name: 'группы редактора: group передаёт id группы',
    run: () =>
      assert.match(
        fs.readFileSync(path.join(RENDERER_ROOT, 'editor', 'group.ts'), 'utf8'),
        /id: spec\.id/,
        'groupSection передаёт id группы компоненту',
      ),
  },
  ...DICTIONARY_FIXTURES.map((fixture) => ({
    name: `словари ожиданий: ${fixture.name}`,
    run: () => assert.deepEqual(dictionaryProblemsFor(fixture.sources), fixture.expected),
  })),
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорь скелета и
 * тексты `it` (точный список границ — в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'помощник линий: пустая линия с кейсами',
  'помощник линий: линия разошлась с кейсами',
  'помощник линий: пустая линия без кейсов',
  'помощник линий: строка линии без кейса',
  'помощник линий: кейс без строки линии',
  'помощник линий: согласована с кейсами',
  'линия реестра: пустая линия',
  'линия реестра: снятая запись реестра',
  'линия реестра: согласована с реестром',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса — no-op — красный',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
  'кириллический шаг: точный перечень нарушений',
  'правило чисто: подстановка словаря и data-group-id',
  'английский шаг: точный перечень нарушений',
  'английское правило: кодовые идентификаторы и aria-label чисты',
  'литерал подписи: lowercaseMenu',
  'литерал подписи: zhPrefixTitle',
  'литерал подписи: zhPrefixMenu',
  'литерал подписи: zhTwoCharPrefix',
  'литерал подписи: assignedTitle',
  'литерал подписи: titleProperty',
  'литерал подписи: textContentStarts',
  'литерал подписи: typeofValueTitle',
  'литерал подписи: typeofSuffixIdentifier',
  'литерал подписи: cyrillicNotInCorpus',
  'литерал подписи: groupTitleLabel',
  'литерал подписи: noticeTextLabel',
  'литерал подписи: loadingPlaceholderLabel',
  'литерал подписи: unreadableMarkLabel',
  'литерал подписи: buttonLabelText',
  'литерал подписи: viewTabLabel',
  'литерал подписи: cyrillicTitleAttribute',
  'негатив подписи: dataset-key',
  'негатив подписи: data-kind',
  'негатив подписи: aria-label-read',
  'негатив подписи: class-and-id',
  'негатив подписи: graph-title',
  'негатив подписи: document-title',
  'негатив подписи: dictionary-substitution',
  'негатив подписи: short-cjk-literal',
  'негатив подписи: prefix-no-word-boundary',
  'негатив подписи: attribute-value-selector',
  'негатив подписи: ascii-word-prefix',
  'typeof: реальный сценарий календаря чист',
  'typeof: typeof-title',
  'typeof: typeof-placeholder',
  'typeof: typeof-attribute',
  'typeof: typeof-title-paren',
  'typeof: typeof-attribute-paren',
  'typeof: свойство — позитив остаётся',
  'граница правила: property-in-variable',
  'граница правила: reverse-comparison',
  'граница правила: destructuring',
  'группы редактора: collapsible пишет data-group-id',
  'группы редактора: group передаёт id группы',
  'словари ожиданий: чисто — двуязычный словарь без мёртвых ключей',
  'словари ожиданий: {{text:…}} без словаря texts',
  'словари ожиданий: texts.<key> — нет текста для языка',
  'словари ожиданий: texts.<key> — ключ нигде не используется',
  'словари ожиданий: {{text:<key>}} — ключа нет в словаре',
  'словари ожиданий: сценарий без texts и без {{text:…}} — чист',
];

/**
 * Базовая линия реестра зачищенных сценариев: снимок реестра на момент
 * доработки сторожа (ошибка 0c5e4522, 42 сценария) + записи задач 62ad518e и
 * 2faeff9d (0.17.3: снятие новой записи из реестра обязано краснить тест).
 * Запись линии из реестра снять нельзя: удаление молча возвращает известный
 * долг, а основной прогон остаётся зелёным. Добавление нового зачищенного
 * сценария линию не требует — проверка на включение, а не на равенство.
 * Снятие строки самой линии при живой записи реестра краснит якорь скелета и
 * тексты `it`.
 */
const REGISTRY_BASELINE: readonly string[] = [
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

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки, `it`
 * реестра, линии имён, главного ассерта или положительных проверок краснит
 * прогон (взаимный якорь в первом и последнем `it`).
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: объявлен',
    pattern: /let selfCheckAssertions\s*=\s*0;/,
    reason: 'счётчик проверок снят',
  },
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert,\s*\{/,
    reason: 'Proxy-счётчик проверок заменён обычным assert',
  },
  {
    name: 'счётчик проверок: инкремент на каждом вызове',
    pattern: /selfCheckAssertions \+= 1;/,
    reason: 'счётчик проверок не увеличивается',
  },
  {
    name: 'проверка счётчика: before до run в цикле',
    pattern:
      /for \(const testCase of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*testCase\.run\(\);/,
    reason: 'снимок счётчика до run() в цикле самопроверки снят',
  },
  {
    name: 'проверка счётчика: вызов и проверка в цикле',
    pattern:
      /const assertionViolations = assertionCountViolations\(\s*testCase\.name,\s*before,\s*selfCheckAssertions,?\s*\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'проверка числа проверок в цикле самопроверки снята или изменена',
  },
  {
    name: 'самопроверка: ошибка кейса не глотается',
    pattern: /catch \(error\) \{\s*assert\.fail\(/,
    reason: 'ошибка кейса самопроверки не превращается в красный через assert.fail',
  },
  {
    name: 'самопроверка логики: it удерживается',
    pattern:
      /it\(\s*'самопроверка логики сторожа',\s*\(\)\s*=>\s*\{\s*for \(const testCase of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*testCase\.run\(\);\s*\} catch \(error\) \{\s*assert\.fail\([^;]*;\s*\}\s*const assertionViolations = assertionCountViolations\(\s*testCase\.name,\s*before,\s*selfCheckAssertions,?\s*\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);\s*\}\s*\}\);/,
    reason: 'it самопроверки логики сторожа снят или его цикл изменён',
  },
  {
    name: 'реестр: it удерживается',
    pattern:
      /it\(\s*'реестр зачищенных сценариев только растёт \(0c5e4522\)',\s*\(\)\s*=>\s*\{\s*const problems = registryLineViolations\(REGISTRY_BASELINE, LANGUAGE_CLEAN_SCENARIOS\);\s*assert\.deepEqual\(\s*problems,\s*\[\],\s*`из реестра сняты зачищенные сценарии:\\n\$\{problems\.join\('\\n'\)\}`,\s*\);\s*\}\);/,
    reason: 'it реестра зачищенных сценариев снят или его ассерт изменён',
  },
  {
    name: 'реестр: якорь в первом it на месте',
    pattern:
      /assert\.deepEqual\(\s*registryLineViolations\(REGISTRY_BASELINE, LANGUAGE_CLEAN_SCENARIOS\),\s*\[\],\s*'якорь: реестр зачищенных сценариев разошёлся с базовой линией',\s*\);/,
    reason: 'якорная сверка реестра в первом it снята или изменена',
  },
  {
    name: 'словари ожиданий: независимое чтение и ассерт удерживаются',
    pattern:
      /it\(\s*'словари ожиданий сценариев двуязычны и без мёртвых ключей',\s*\(\)\s*=>\s*\{\s*const sources = independentScenarioSources\(\);\s*assert\.equal\(\s*scenarioSourcesFingerprint\(sources\),\s*scenarioSourcesFingerprint\(SCENARIO_SOURCES\),\s*'независимое чтение сценариев совпадает с общим',?\s*\);\s*const \{ problems \} = dictionaryProblemsFor\(sources\);\s*assert\.deepEqual\(\s*problems,\s*\[\],\s*`Словари ожиданий:\\n\$\{problems\.join\('\\n'\)\}`\s*,?\s*\);\s*\}\);/,
    reason: 'it реальной проверки словарей сценариев снят или его проверки изменены',
  },
  {
    name: 'словари ожиданий: вакуумный гейт удерживается',
    pattern:
      /it\(\s*'словари ожиданий сценариев: вакуумный гейт',\s*\(\)\s*=>\s*\{\s*const \{ dictionaries \} = dictionaryProblemsFor\(independentScenarioSources\(\)\);\s*assert\.ok\(\s*dictionaries >= LANGUAGE_CLEAN_SCENARIOS\.length - 3,\s*`словари ожиданий должны использоваться большинством зачищенных сценариев \(их \$\{dictionaries\}\)`,\s*\);\s*\}\);/,
    reason: 'it вакуумного гейта словарей сценариев снят или изменён',
  },
  {
    name: 'линия имён кейсов: it удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*SELF_CHECK_BASELINE\.length,\s*SELF_CHECK_CASES\.length,[^;]*\);\s*const found = caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\);\s*assert\.deepEqual\(found, \[\], `линия кейсов самопроверки нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерт изменён',
  },
  {
    name: 'линия имён кейсов: якорь в первом it на месте',
    pattern:
      /assert\.equal\(\s*caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\)\.length,\s*0,\s*'якорь: линия кейсов самопроверки разошлась с таблицей',\s*\);/,
    reason: 'якорная сверка линии имён кейсов в первом it снята или изменена',
  },
  {
    name: 'главное правило: ассерт удерживается',
    pattern: /assert\.deepEqual\(\s*found,\s*\[\],\s*'Подписи локализованы/,
    reason: 'главный ассерт проверки сценариев снят или изменён',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.deepEqual\(\s*caseLineViolations\('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\),?\s*\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',?\s*\);\s*\}\);/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /assert\.deepEqual\(\s*caseLineViolations\('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\),?\s*\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',?\s*\);/,
    reason: 'якорная сверка позитивов-мета в первом it снята или изменена',
  },
  {
    name: 'якорь: пустота линий проверяется вызовом',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'самопроверка логики: it удерживается',
  'реестр: it удерживается',
  'реестр: якорь в первом it на месте',
  'словари ожиданий: независимое чтение и ассерт удерживаются',
  'словари ожиданий: вакуумный гейт удерживается',
  'линия имён кейсов: it удерживается',
  'линия имён кейсов: якорь в первом it на месте',
  'главное правило: ассерт удерживается',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'якорь: пустота линий проверяется вызовом',
];

/** Линии включения по данным и таблицы самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(LANGUAGE_CLEAN_SCENARIOS.length > 0, 'линия LANGUAGE_CLEAN_SCENARIOS пуста');
  assert.ok(REGISTRY_BASELINE.length > 0, 'линия REGISTRY_BASELINE пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
}

describe('guard: сценарии стенда не ищут интерфейс по русской подписи (c73bcb60)', () => {
  it('линии включения по данным, позитивы и самопроверка не пусты', () => {
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'якорь: линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'якорь: позитив сторожа не исполняется в его файле',
    );
    assert.deepEqual(
      registryLineViolations(REGISTRY_BASELINE, LANGUAGE_CLEAN_SCENARIOS),
      [],
      'якорь: реестр зачищенных сценариев разошёлся с базовой линией',
    );
    assert.equal(
      caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES).length,
      0,
      'якорь: линия кейсов самопроверки разошлась с таблицей',
    );
    assertNonEmptyLines();
  });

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
    const problems = registryLineViolations(REGISTRY_BASELINE, LANGUAGE_CLEAN_SCENARIOS);
    assert.deepEqual(
      problems,
      [],
      `из реестра сняты зачищенные сценарии:\n${problems.join('\n')}`,
    );
  });

  it('словари ожиданий сценариев двуязычны и без мёртвых ключей', () => {
    const sources = independentScenarioSources();
    assert.equal(
      scenarioSourcesFingerprint(sources),
      scenarioSourcesFingerprint(SCENARIO_SOURCES),
      'независимое чтение сценариев совпадает с общим',
    );
    const { problems } = dictionaryProblemsFor(sources);
    assert.deepEqual(problems, [], `Словари ожиданий:\n${problems.join('\n')}`);
  });

  it('словари ожиданий сценариев: вакуумный гейт', () => {
    const { dictionaries } = dictionaryProblemsFor(independentScenarioSources());
    assert.ok(
      dictionaries >= LANGUAGE_CLEAN_SCENARIOS.length - 3,
      `словари ожиданий должны использоваться большинством зачищенных сценариев (их ${dictionaries})`,
    );
  });

  it('самопроверка логики сторожа', () => {
    for (const testCase of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        testCase.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${testCase.name}»: ${(error as Error).message}`);
      }
      const assertionViolations = assertionCountViolations(
        testCase.name,
        before,
        selfCheckAssertions,
      );
      assert.deepEqual(assertionViolations, [], assertionViolations.join('\n'));
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.equal(
      SELF_CHECK_BASELINE.length,
      SELF_CHECK_CASES.length,
      'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',
    );
    const found = caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES);
    assert.deepEqual(found, [], `линия кейсов самопроверки нарушена:\n${found.join('\n')}`);
  });

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'позитив сторожа не исполняется в его файле',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–3 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '2bdd6e48339f69ce';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным, позитивы и самопроверка не пусты', hash: '01b7fbcd8ec241ba' },
  { name: 'в зачищенных сценариях нет поиска UI-подписи кириллическим литералом', hash: '454e39c9d5fa0496' },
  { name: 'реестр зачищенных сценариев только растёт (0c5e4522)', hash: '4c2dd6ee54cd0f14' },
  { name: 'словари ожиданий сценариев двуязычны и без мёртвых ключей', hash: 'f541336ad24b983b' },
  { name: 'словари ожиданий сценариев: вакуумный гейт', hash: '5b4fb2c043fa30cf' },
  { name: 'самопроверка логики сторожа', hash: 'c9217e9359c750bd' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '1a86b2fbee27c9ac' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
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
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
