/**
 * Сторож раскладки строки поиска карты (задача 4c1d1fa6, ADR d5430278,
 * сценарии A1–A3: cbfd72cf / 2618fb39 / 7087dec5).
 *
 * Раскладки в клиентских юнит-тестах нет (они идут на DOM-шиме, без геометрии),
 * поэтому правила, нарушение которых видно только на экране, закрепляются
 * структурно — здесь, чтобы возврат к прежней раскладке краснел в обычном
 * прогоне, а не всплывал на живом стенде:
 *
 *  1. строка поиска и панель результатов — ДЕТИ контейнера холста
 *     (`canvasHost.prepend/append` после `mountCanvas`), а не корня рабочей
 *     области; поле — у левого края, воронка — смещена вправо, сразу справа
 *     от неё индикатор масштаба (`search-row-zoom`, задача b56fe330);
 *  2. поле: ширина `max(50ch, 30%)` — не более 30 % ширины холста и не менее
 *     ширины 50 символов, при конфликте приоритет у минимума; носитель ширины —
 *     обёртка крестика очистки (`ui-clearable`, задача 5e4b3ddb) с жёстким
 *     `flex: 0 0 auto`, само поле заполняет её на 100 %; строка `flex-wrap`,
 *     чтобы воронка уходила под поле, а не обрезалась;
 *  3. панель: `left: 0; right: 0` — по ширине холста; прежнего `right: 10%`
 *     нет; `positionPanel` ставит только `top`;
 *  4. цель входа панели `workspace.search` — ПОЛЕ (`firstFocusable`), а не
 *     воронка; прыжок `Ctrl+Shift+F` входит с начала обхода (`tabFirst`) —
 *     иначе запомненная воронка перехватывала бы фокус и панель не
 *     открывалась; декларация экспортирована и используется и рабочим столом,
 *     и тестом реестра действий;
 *  5. воронка — фасад `iconButton`; в полосе отборов её нет (0 штук);
 *     закрывающий клик — `isSearchPanelVisible()` + `hidePanel()` по
 *     `pointerup` с подавлением следующего `click`;
 *  6. клавиатура холста (`canvas/kbd-nav.ts`) не перехватывает `mousedown`,
 *     `focusin` и вход F6 внутри `.search-row`/`.search-panel`;
 *  7. крестик очистки — КНОПОЧНОГО вида (круг 2 задачи 5e4b3ddb: заказчик
 *     после GUI-проверки просил рамку и вертикальное центрирование, прозрачный
 *     «✕» у верхнего края читался как символ): рамка
 *     `1px solid var(--border-strong)` на фоне `var(--surface)`, акцентная
 *     рамка на hover и центрирование `top: 50%` + `transform: translateY(-50%)`.
 *     Вид задан прикладным правилом строки по существующим классам
 *     дизайн-системы; общий вид «✕» фасада `wrapClearable` (`field.css`) для
 *     полей редактора и фильтров не меняется. Микрокруги 3–5: перекрытия вида
 *     запрещены ПО ОБЪЯВЛЕНИЮ (независимо от значения) — в базовом правиле
 *     `border-color`/`border-width`/`border-style`, side-longhand рамки
 *     (цвет/ширина/стиль сторон), side-shorthand (`border-top` …
 *     `border-inline-end`), `background-color` и `inset-*`; в hover —
 *     `border`/`border-width`/`border-style`, side-longhand, side-shorthand и
 *     любые объявления центрирования (`position`/`top`/`transform`/`inset-*`:
 *     в продукте hover задаёт только акцентную рамку); `position` в базовом
 *     правиле допускается только `absolute`, а предпосылка центрирования —
 *     `position: absolute` в базе `field.css` — проверяется отдельно.
 *     Каскадные дубли правил ловятся. Составы КАЖДОГО списка и набора
 *     значений (включая union side-longhand и значения `position`) сверяются
 *     с полными ожидаемыми перечнями — сужение краснеет (блокеры r3 5–8, r4).
 *
 * SAM-проверка: фикстуры с прежним `right: 10%` (одиночным и каскадным дублем),
 * с поломанными width/flex-правилами поля (поле растянуто, longhand-перекрытие
 * `flex-*`, ширина не `max(50ch, 30%)`, поле не заполняет обёртку, правила нет)
 * и с поломанным видом крестика (рамка убрана или не тем токеном, фон
 * прозрачный, верхняя привязка вернулась — в том числе каскадным дублем,
 * центрирование снято, hover без акцента, longhand/shorthand-перекрытия рамки
 * (цвет/ширина/стиль, стороны, side-shorthand) и фона/привязки в базовом и
 * hover-правилах, hover-перекрытия центрирования, `position` не absolute в
 * базовом правиле и `position` не absolute в базе `field.css`) обязаны
 * краснеть — блоки «мутация»; сторож входит в обычный прогон
 * `npm -w @etn/client test`.
 *
 * Круг 2 задачи 62ad518e: общий вид `.ui-zoom` и запрет его переопределения
 * строкой поиска — тоже таблицы фикстур («мутация») с чистыми контролями;
 * реальные `lib/ui/zoom-indicator.css` и `styles/layout.css` входят в эти же
 * таблицы отдельными позитивами (`real: true`), сверяются с `read(...)` по
 * идентичности источника и дополнительно проверяются прямыми вызовами по пути
 * (`assertRealCssClean`) — подмена позитива/аргумента на чистую фикстуру и
 * реальное нарушение в файле краснят.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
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
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

/** Исходник рендерера (путь от `src/renderer`). */
function read(rel: string): string {
  return fs.readFileSync(path.join(RENDERER, rel), 'utf8');
}

/** Схлопывает пробелы и снимает комментарии: сверки CSS не зависят от переносов. */
function norm(value: string): string {
  return value.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Независимая проверка реального CSS-файла по пути: читает файл и требует
 * чистоты. Аргумент — путь, а не содержимое фикстуры: подмена на чистую
 * фикстуру краснит чтением (файла нет), нарушение в реальном файле — проверкой.
 */
function assertRealCssClean(rel: string, check: (css: string) => string[]): void {
  const css = read(rel);
  const violations = check(css);
  assert.deepEqual(violations, [], `${rel}: контракт нарушен (${violations.join('; ')})`);
}

/** Тела ВСЕХ правил CSS по точному селектору — в порядке каскада. */
function ruleBodies(css: string, selector: string): string[] {
  const marker = `${selector} {`;
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const start = css.indexOf(marker, from);
    if (start === -1) break;
    const end = css.indexOf('}', start);
    if (end === -1) break;
    out.push(css.slice(start + marker.length, end));
    from = end + 1;
  }
  return out;
}

/** Тело ПОСЛЕДНЕГО правила по селектору (каскад: побеждает последнее); null — правила нет. */
function ruleBody(css: string, selector: string): string | null {
  const bodies = ruleBodies(css, selector);
  return bodies.length === 0 ? null : bodies[bodies.length - 1]!;
}

/**
 * Последнее объявление свойства в каскаде тел правил: дубль правила ниже по
 * файлу перекрывает прежнее значение, а свойства из разных вхождений
 * складываются (CSS каскад по свойствам, а не по блокам). null — не объявлено.
 */
function lastDeclaration(bodies: readonly string[], property: string): string | null {
  const re = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g');
  let value: string | null = null;
  for (const body of bodies) {
    re.lastIndex = 0;
    for (const match of body.matchAll(re)) value = match[1]!.trim();
  }
  return value;
}

/** Тело функции по сигнатуре до закрывающей скобки в начале строки. */
function fnBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `в исходнике нет сигнатуры «${signature}»`);
  const end = source.indexOf('\n}', start);
  assert.notEqual(end, -1, `у функции «${signature}» не найдено закрытие`);
  return source.slice(start, end);
}

/** Нарушения правила панели «по ширине холста» для текста CSS (по каскаду). */
function panelWidthViolations(css: string): string[] {
  const bodies = ruleBodies(css, '.search-panel').map(norm);
  if (bodies.length === 0) return ['нет правила .search-panel'];
  const out: string[] = [];
  const left = lastDeclaration(bodies, 'left');
  const right = lastDeclaration(bodies, 'right');
  if (left !== '0') out.push('нет left: 0');
  if (right !== '0') out.push('нет right: 0');
  if (right === '10%') out.push('вернулся right: 10%');
  return out;
}

/**
 * Нарушения ширины поля поиска (задача 5e4b3ddb): ширину `max(50ch, 30%)`
 * держит обёртка крестика очистки (`ui-clearable`) с жёстким
 * `flex: 0 0 auto` — любое другое значение или отсутствие строки растягивает
 * обёртку на всю строку; само поле заполняет её на 100 %. Проверка идёт по
 * каскаду: все вхождения селектора сводятся, побеждает последнее объявление
 * свойства — дубль правила ниже по файлу ловится. Longhand-свойства
 * `flex-grow`/`flex-shrink`/`flex-basis` у обёртки запрещены: они перекрывают
 * shorthand в том же правиле и дублем правила (эффективный grow становится
 * ненулевым), поэтому отклоняется само их объявление. Пустое правило — тоже
 * нарушение: без него проверка на отсутствующий селектор молча проходила бы.
 */
function fieldWidthViolations(css: string): string[] {
  const out: string[] = [];
  const fieldBodies = ruleBodies(css, '.search-row .ui-clearable').map(norm);
  if (fieldBodies.length === 0) out.push('нет правила .search-row .ui-clearable');
  else {
    if (lastDeclaration(fieldBodies, 'width') !== 'max(50ch, 30%)') {
      out.push('ширина поля не max(50ch, 30%)');
    }
    const flex = lastDeclaration(fieldBodies, 'flex');
    if (flex === null) out.push('flex обёртки не 0 0 auto (flex-строки нет)');
    else if (flex !== '0 0 auto') out.push(`flex обёртки не 0 0 auto (найдено «${flex}»)`);
    for (const property of ['flex-grow', 'flex-shrink', 'flex-basis']) {
      const value = lastDeclaration(fieldBodies, property);
      if (value !== null) {
        out.push(`${property} обёртки переопределяет flex: 0 0 auto (найдено «${value}»)`);
      }
    }
  }
  const inputBodies = ruleBodies(css, '.search-row .search-input').map(norm);
  if (inputBodies.length === 0) out.push('нет правила .search-row .search-input');
  else if (lastDeclaration(inputBodies, 'width') !== '100%') {
    out.push('поле не заполняет обёртку (width: 100%)');
  }
  return out;
}

/**
 * Longhand-цвета ОТДЕЛЬНЫХ сторон рамки (физические и логические стороны):
 * объявление любого из них перекрывает рамку на своей стороне. Запрещены
 * объявлением — значение не важно: сторож держит ровно заявленный механизм
 * (микрокруг 3 задачи 5e4b3ddb, находки верификатора 12–15;
 * микрокруг 4 — ширина и стиль стороны, находки r3 5–14).
 */
const BORDER_SIDE_COLOR_LONGHANDS = [
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'border-block-color',
  'border-inline-color',
  'border-block-start-color',
  'border-block-end-color',
  'border-inline-start-color',
  'border-inline-end-color',
] as const;

/** Longhand-ШИРИНЫ сторон рамки: `border-width: 0` на любой стороне гасит
 *  рамку (запрет по объявлению, как у цвета). */
const BORDER_SIDE_WIDTH_LONGHANDS = [
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-block-width',
  'border-inline-width',
  'border-block-start-width',
  'border-block-end-width',
  'border-inline-start-width',
  'border-inline-end-width',
] as const;

/** Longhand-СТИЛИ сторон рамки: `border-style: none` на любой стороне гасит
 *  рамку (запрет по объявлению). */
const BORDER_SIDE_STYLE_LONGHANDS = [
  'border-top-style',
  'border-right-style',
  'border-bottom-style',
  'border-left-style',
  'border-block-style',
  'border-inline-style',
  'border-block-start-style',
  'border-block-end-style',
  'border-inline-start-style',
  'border-inline-end-style',
] as const;

/** Все side-longhand рамки (цвет/ширина/стиль) — единый запрет в базовом и
 *  hover-правилах. */
const BORDER_SIDE_LONGHANDS = [
  ...BORDER_SIDE_COLOR_LONGHANDS,
  ...BORDER_SIDE_WIDTH_LONGHANDS,
  ...BORDER_SIDE_STYLE_LONGHANDS,
] as const;

/**
 * Shorthand ОТДЕЛЬНЫХ сторон рамки (`border-top: none`, `border-block: none`,
 * `border-inline: none` …): ставят цвет/ширину/стиль сразу на своей стороне и
 * гасят рамку мимо полного `border`. Запрещены объявлением, как longhand
 * стороны (микрокруг 5, находки r4 14–16, 20).
 */
const BORDER_SIDE_SHORTHANDS = [
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-block',
  'border-inline',
  'border-block-start',
  'border-block-end',
  'border-inline-start',
  'border-inline-end',
] as const;

/**
 * Longhand/shorthand, перекрывающие базовый вид кнопки: цвет всей рамки
 * (`border-color`), её ширина и стиль (`border-width`/`border-style` поверх
 * shorthand `border`), фон (`background-color` поверх `background`) и
 * вертикальная привязка (`inset-block-start`/`inset-block-end`/`inset-block`/
 * `inset` перекрывают `top`; логические inset-свойства действуют и в
 * horizontal-tb). Запрещены объявлением независимо от значения — как
 * flex-longhand в микрокругах 2–3 (находки r3 5–14).
 */
const LOOK_OVERRIDES = [
  'border-color',
  'background-color',
  'border-width',
  'border-style',
  'inset-block-start',
  'inset-block-end',
  'inset-block',
  'inset',
] as const;

/** Shorthand/longhand рамки, запрещённые В HOVER: полный `border` и его
 *  width/style перекрывают акцентную рамку. `border-color` в hover разрешён —
 *  это и есть механизм акцента. */
const HOVER_LOOK_OVERRIDES = ['border', 'border-width', 'border-style'] as const;

/**
 * Свойства центрирования, запрещённые объявлением В HOVER: продукт задаёт в
 * hover только акцентную рамку, поэтому любое такое объявление (в том числе
 * `position: static`, `top: auto`, `transform: none`, `inset-*`) двигает
 * кнопку при наведении (микрокруг 5, находки r4 17–19).
 */
const HOVER_CENTERING_OVERRIDES = [
  'position',
  'top',
  'transform',
  'inset-block-start',
  'inset-block-end',
  'inset-block',
  'inset',
] as const;

/**
 * Значения `position`, ломающие центрирование: `top: 50%` +
 * `translateY(-50%)` центрируют кнопку только при `absolute` (приходит из
 * `field.css`). Состав закреплён отдельно — сужение цикла молча теряло
 * значения (блокер r4).
 */
const POSITION_OVERRIDE_VALUES = [
  'static',
  'relative',
  'sticky',
  'fixed',
] as const;


/**
 * Объявлено ли свойство хотя бы в одном вхождении правила. Каскад складывает
 * свойства разных блоков, поэтому проверяется каждое вхождение — дубль
 * правила ниже по файлу тоже ловится.
 */
function isDeclared(bodies: readonly string[], property: string): boolean {
  const re = new RegExp(`(?:^|;)\\s*${property}\\s*:`);
  return bodies.some((body) => re.test(body));
}

/** Сообщение о longhand-перекрытии базового вида кнопки. */
function lookOverrideMessage(property: string): string {
  if (property === 'background-color') {
    return `фон перекрыт longhand-свойством «${property}» (запрещено объявлением)`;
  }
  if (property.startsWith('inset')) {
    return `центрирование перекрыто «${property}» (запрещено объявлением)`;
  }
  return `рамка перекрыта longhand-свойством «${property}» (запрещено объявлением)`;
}

/**
 * Нарушения кнопочного вида крестика очистки в строке поиска (круг 2,
 * микрокруги 3–4 задачи 5e4b3ddb). Заказчик после GUI-проверки просил рамку в
 * обычном и hover-состоянии и вертикальное центрирование: прозрачный «✕» у
 * верхнего края читался как символ, а не контрол. Вид задан прикладным
 * правилом строки по существующим классам дизайн-системы (готового кнопочного
 * варианта у фасада `wrapClearable` нет, общий вид «✕» полей редактора и
 * фильтров не меняется): рамка `1px solid var(--border-strong)` на фоне
 * `var(--surface)` (роль secondary словаря кнопок), акцентная рамка на hover
 * (как у `.ui-btn--icon:hover`), центрирование `top: 50%` +
 * `transform: translateY(-50%)`.
 *
 * Проверка по каскаду: дубль правила ниже по файлу, вернувший верхнюю привязку
 * или убравший рамку, обязан краснеть. Микрокруг 3: любое объявление
 * longhand-перекрытия (`border-color`, `background-color`, `inset-*`) и
 * longhand-цвета стороны рамки (в базовом и hover-правилах) — нарушение
 * независимо от значения: shorthand-проверки такое перекрытие не видели
 * (находки верификатора 12–15). Микрокруг 4 закрывает ширину/стиль рамки
 * (shorthand и стороны), hover-shorthand `border`/`width`/`style` и
 * `position` по значению. Микрокруг 5 закрывает класс системно: side-shorthand
 * рамки (`border-top` … `border-inline-end`) в базовом и hover-правилах, любые
 * объявления центрирования в hover (`position`/`top`/`transform`/`inset-*` —
 * в продукте hover задаёт только акцентную рамку) и `position` по полному
 * набору значений из константы; предпосылка центрирования (`position:
 * absolute` в базе `field.css`) проверяется отдельной функцией.
 */
function clearButtonLookViolations(css: string): string[] {
  const out: string[] = [];
  const bodies = ruleBodies(css, '.search-row .ui-clearable-btn').map(norm);
  if (bodies.length === 0) out.push('нет правила .search-row .ui-clearable-btn');
  else {
    if (lastDeclaration(bodies, 'border') !== '1px solid var(--border-strong)') {
      out.push('нет рамки кнопки (border: 1px solid var(--border-strong))');
    }
    if (lastDeclaration(bodies, 'background') !== 'var(--surface)') {
      out.push('фон кнопки не var(--surface)');
    }
    if (lastDeclaration(bodies, 'top') !== '50%') {
      out.push('кнопка не центрирована по вертикали (top: 50%)');
    }
    if (lastDeclaration(bodies, 'transform') !== 'translateY(-50%)') {
      out.push('кнопка не центрирована по вертикали (transform: translateY(-50%))');
    }
    for (const property of [...LOOK_OVERRIDES, ...BORDER_SIDE_LONGHANDS]) {
      if (isDeclared(bodies, property)) out.push(lookOverrideMessage(property));
    }
    for (const property of BORDER_SIDE_SHORTHANDS) {
      if (isDeclared(bodies, property)) {
        out.push(`рамка перекрыта shorthand-свойством «${property}» (запрещено объявлением)`);
      }
    }
    const position = lastDeclaration(bodies, 'position');
    if (position !== null && position !== 'absolute') {
      out.push(`центрирование перекрыто: position «${position}» вместо absolute (запрещено объявлением)`);
    }
  }
  const hover = ruleBodies(css, '.search-row .ui-clearable-btn:hover:not(:disabled)').map(norm);
  if (hover.length === 0) out.push('нет hover-правила рамки кнопки');
  else {
    if (lastDeclaration(hover, 'border-color') !== 'var(--accent)') {
      out.push('на hover рамка не акцентная (border-color: var(--accent))');
    }
    for (const property of HOVER_LOOK_OVERRIDES) {
      if (isDeclared(hover, property)) {
        out.push(`на hover рамка перекрыта свойством «${property}» (запрещено объявлением)`);
      }
    }
    for (const property of BORDER_SIDE_LONGHANDS) {
      if (isDeclared(hover, property)) {
        out.push(`на hover рамка перекрыта longhand-свойством «${property}» (запрещено объявлением)`);
      }
    }
    for (const property of BORDER_SIDE_SHORTHANDS) {
      if (isDeclared(hover, property)) {
        out.push(`на hover рамка перекрыта shorthand-свойством «${property}» (запрещено объявлением)`);
      }
    }
    for (const property of HOVER_CENTERING_OVERRIDES) {
      if (isDeclared(hover, property)) {
        out.push(`на hover центрирование перекрыто «${property}» (запрещено объявлением)`);
      }
    }
  }
  return out;
}

/**
 * Предпосылка центрирования в базе дизайн-системы: `.ui-clearable-btn` из
 * `field.css` обязан быть `position: absolute` — только тогда `top: 50%` +
 * `translateY(-50%)` прикладного правила центрируют кнопку по полю. Значение
 * приходит из фасада, а не из правила строки, поэтому проверяется отдельно по
 * базовому CSS (микрокруг 5, находка r4 `field-position.log`).
 */
function clearButtonBaseViolations(css: string): string[] {
  const bodies = ruleBodies(css, '.ui-clearable-btn').map(norm);
  if (bodies.length === 0) return ['нет правила .ui-clearable-btn в field.css'];
  const position = lastDeclaration(bodies, 'position');
  if (position !== 'absolute') {
    return [
      'нет предпосылки центрирования: .ui-clearable-btn в field.css без position: absolute ' +
        `(найдено «${position ?? 'не задано'}»)`,
    ];
  }
  return [];
}

/**
 * Нарушения общего вида индикатора масштаба `.ui-zoom` (задача 62ad518e):
 * значок и проценты, `display: inline-flex`, выравнивание по центру,
 * `text-dim`, кегль xs, без переноса и без сжатия, без числовой ширины. Вид
 * общий для карты и «Структур мыслей»; каскадный дубль правила ниже по файлу
 * ловится (побеждает последнее объявление свойства).
 */
function zoomIndicatorViolations(css: string): string[] {
  const bodies = ruleBodies(css, '.ui-zoom').map(norm);
  if (bodies.length === 0) return ['нет правила .ui-zoom'];
  const out: string[] = [];
  if (lastDeclaration(bodies, 'display') !== 'inline-flex') out.push('общий индикатор не inline-flex');
  if (lastDeclaration(bodies, 'align-items') !== 'center') out.push('общий индикатор не выровнен по центру');
  if (lastDeclaration(bodies, 'flex') !== '0 0 auto') out.push('общий индикатор не сжимается');
  if (lastDeclaration(bodies, 'white-space') !== 'nowrap') out.push('проценты не переносятся внутри индикатора');
  if (lastDeclaration(bodies, 'color') !== 'var(--text-dim)') out.push('общий вид индикатора — text-dim');
  if (lastDeclaration(bodies, 'font-size') !== 'var(--font-size-xs)') out.push('общий вид индикатора — размер xs');
  if (lastDeclaration(bodies, 'width') !== null) out.push('индикатору не задаётся числовая ширина');
  return out;
}

/**
 * Строка поиска карты не дублирует и не перекрывает общий вид `.ui-zoom`:
 * своего правила с `flex`/`white-space`/`width` у `.search-row-zoom` нет
 * (круг 2 задачи 62ad518e: дубли сняты, вид даёт общий `.ui-zoom`).
 */
function zoomRowOverrideViolations(css: string): string[] {
  const bodies = ruleBodies(css, '.search-row .search-row-zoom').map(norm);
  if (bodies.length === 0) return [];
  const out: string[] = [];
  for (const property of ['flex', 'white-space', 'width']) {
    if (isDeclared(bodies, property)) out.push(`строка поиска дублирует ${property} общего .ui-zoom`);
  }
  return out;
}

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка строгая (кейс и линия в одном файле): линия — снимок
 * таблицы кейсов, поэтому её строка не сокращается молча.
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

describe('сторожа раскладки строки поиска карты (4c1d1fa6)', () => {
  it('поле — у левого края холста: ширина max(50ch, 30%), строка переносит воронку', () => {
    const layout = read(path.join('styles', 'layout.css'));
    const row = norm(ruleBody(layout, '.search-row') ?? '');
    assert.ok(row.includes('flex-wrap: wrap'), 'строка обязана переносить воронку на узком холсте');
    // Крестик очистки (задача 5e4b3ddb) приходит из фасада поля: flex-ребёнком
    // строки стала обёртка `ui-clearable`, поэтому ширину поля держит она.
    assert.deepEqual(fieldWidthViolations(layout), []);
    // Круг 2 задачи: крестик — кнопочного вида (рамка, фон, вертикальное
    // центрирование), иначе он снова читается как символ/артефакт.
    assert.deepEqual(clearButtonLookViolations(layout), []);
    // Микрокруг 5: предпосылка центрирования — `position: absolute` в базе
    // фасада (`field.css`); правило строки задаёт только top/transform.
    assert.deepEqual(clearButtonBaseViolations(read(path.join('lib', 'ui', 'field.css'))), []);
    const funnel = norm(ruleBody(layout, '.search-row .search-row-filter') ?? '');
    assert.ok(
      funnel.includes('margin-left: auto'),
      'воронка смещена вправо — справа от неё индикатор масштаба',
    );
    // Индикатор масштаба карты (задача b56fe330): общий вид вынесен в помощник
    // `lib/ui/zoom-indicator.ts` (задача 62ad518e) — тот же индикатор теперь и
    // в строке итогов «Структур». Вид (значок, проценты, `text-dim`, кегль xs,
    // без переноса и сжатия) задаёт `.ui-zoom`; дубли в строке поиска сняты
    // (круг 2), строка не переопределяет его `flex`/`white-space`/`width`.
    // Прямые независимые проверки реальных файлов по пути (плюс отдельные
    // кейсы `real: true` в таблицах ниже, сверенные с `read(...)`): подмена
    // аргумента на чистую фикстуру и реальное нарушение в файле краснят.
    assertRealCssClean(path.join('lib', 'ui', 'zoom-indicator.css'), zoomIndicatorViolations);
    assertRealCssClean(path.join('styles', 'layout.css'), zoomRowOverrideViolations);
    assert.ok(!layout.includes('.sb-zoom'), 'класс статус-бара sb-zoom убран');
  });

  it('панель результатов — по ширине холста (left/right 0), прежнего right: 10% нет', () => {
    const searchCss = read(path.join('styles', 'screens', 'search.css'));
    assert.deepEqual(panelWidthViolations(searchCss), []);
    const canvasCss = read(path.join('styles', 'canvas.css'));
    assert.ok(
      !canvasCss.includes('canvas-filter-strip-filter'),
      'в полосе отборов нет стиля кнопки-воронки — она переехала в строку поиска',
    );
  });

  it('positionPanel ставит только top; isSearchPanelVisible экспортирован', () => {
    const searchTs = read(path.join('search', 'search.ts'));
    assert.match(
      searchTs,
      /export function isSearchPanelVisible\(\): boolean/,
      'предикат видимости панели — новый API политики закрывающего клика',
    );
    const pos = fnBody(searchTs, 'function positionPanel(): void {');
    assert.ok(pos.includes('style.top'), 'top считается от низа строки поиска');
    assert.ok(!pos.includes('style.left'), 'left задаёт CSS (панель по ширине холста)');
  });

  it('строка и панель монтируются детьми холста после mountCanvas', () => {
    const ws = read(path.join('screens', 'workspace.ts'));
    assert.match(
      ws,
      /export function declareSearchPanelRow\(root: HTMLElement, input: HTMLInputElement\): void/,
      'декларация панели экспортирована — тест проверяет реальную, а не дабл',
    );
    assert.ok(ws.includes('firstFocusable: () => input'), 'цель входа панели — поле ввода');
    assert.ok(ws.includes('declareSearchPanelRow(searchRow, searchInput);'));
    const app = read('app.ts');
    assert.match(
      app,
      /binding\('panel\.jump\.search', \(\) => \{[\s\S]*?store\.state\.activeView === 'timelapse'[\s\S]*?resetPanelLevel\(\);[\s\S]*?return focusTimelapseSearch\(\);[\s\S]*?return jumpToPanel\('workspace\.search', 'tabFirst'\);/,
      'прыжок Ctrl+Shift+F ветвится по виду: на таймлапсе — фокус строки поиска, на карте — вход с начала обхода (фокус в поле, а не в запомненную воронку; волна 22)',
    );
    const mountAt = ws.indexOf('onWorkspaceTeardown(mountCanvas(canvasHost));');
    const rowAt = ws.indexOf('canvasHost.prepend(searchRow);');
    const panelAt = ws.indexOf('canvasHost.append(searchHost);');
    assert.notEqual(mountAt, -1, 'mountCanvas вызывается в сборке рабочего стола');
    assert.ok(rowAt > mountAt, 'строку монтируют ПОСЛЕ mountCanvas (он очищает хост)');
    assert.ok(panelAt > mountAt, 'панель монтируют после mountCanvas');
    assert.ok(
      !/root\.append\([^;]*searchRow/.test(ws),
      'строка поиска больше не прямой ребёнок корня рабочей области',
    );
    assert.ok(
      !/root\.append\([^;]*searchHost/.test(ws),
      'панель результатов больше не прямой ребёнок корня рабочей области',
    );
  });

  it('воронка — фасад iconButton, в полосе отборов её нет; закрывающий клик — pointerup', () => {
    const strip = read(path.join('canvas', 'focus-filter-strip.ts'));
    assert.ok(!strip.includes('canvas-filter-strip-filter'), 'кнопки отбора типов связей в полосе нет');
    assert.ok(!strip.includes('buildFilterButton'), 'строителя кнопки в полосе нет');
    assert.ok(
      !strip.includes('openCanvasLinkFilterDialog'),
      'полоса отборов диалог фильтра не открывает',
    );

    const dialog = read(path.join('canvas', 'link-filter-dialog.ts'));
    assert.match(dialog, /export function bindSearchRowLinkFilter\(\): HTMLButtonElement/);
    assert.ok(dialog.includes('iconButton({'), 'кнопка собрана фасадом lib/ui');
    assert.ok(dialog.includes("class: 'search-row-filter'"), 'модификатор раскладки строки');
    assert.match(dialog, /isSearchPanelVisible\(\)/, 'видимость панели — через предикат');
    assert.match(dialog, /addEventListener\('pointerup'/, 'закрытие — документная политика pointerup');
    assert.match(dialog, /suppressNextClick = true/, 'клик закрытия не открывает диалог');
    assert.match(dialog, /hideSearchPanel\(\)/, 'панель закрывает сам биндер воронки');
  });

  it('клавиатура холста не перехватывает mousedown/focusin/вход F6 в оснастке поиска', () => {
    const kbd = read(path.join('canvas', 'kbd-nav.ts'));
    assert.match(kbd, /const SEARCH_CHROME_SELECTOR = '\.search-row, \.search-panel'/);
    assert.match(kbd, /function insideSearchChrome\(/);
    const eventGuards = kbd.match(/insideSearchChrome\(event\.target\)/g) ?? [];
    assert.ok(eventGuards.length >= 2, 'guard есть у mousedown и focusin');
    assert.match(kbd, /insideSearchChrome\(active\)/, 'вход F6 в поиск не активирует каретку карты');
  });

  const panelCases: Array<{ name: string; css: string; violations: string[] }> = [
    {
      name: 'чистый контроль: left: 0; right: 0',
      css: '.search-panel { left: 0; right: 0; }',
      violations: [],
    },
    {
      name: 'одиночное правило панели с right: 10%',
      css: '.search-panel { position: absolute; right: 10%; }',
      violations: ['нет left: 0', 'нет right: 0', 'вернулся right: 10%'],
    },
    {
      name: 'каскадный дубль правила панели ниже по файлу — красный',
      css: '.search-panel { left: 0; right: 0; } .search-panel { right: 10%; }',
      violations: ['нет right: 0', 'вернулся right: 10%'],
    },
  ];

  it('мутации правила панели: чистый контроль, right: 10% и каскадный дубль', () => {
    for (const item of panelCases) {
      assert.deepEqual(panelWidthViolations(item.css), item.violations, item.name);
    }
  });

  // Самопроверка width/flex-правил поля (5e4b3ddb, стандарт f36a5207): на каждое
  // правило — красная фикстура и чистый контроль; пустое правило тоже красное,
  // иначе удаление селектора не отличалось бы от «правило не требовалось».
  // Longhand у обёртки — каждое из трёх свойств × оба сценария (override в
  // правиле и дубль правила) плюс запрет по объявлению (`flex-grow: 0`). Каскад:
  // дубль правила ниже по файлу обязан краснить (побеждает последнее
  // объявление), а свойства разных вхождений складываются.
  const widthCases: Array<{ name: string; css: string; violations: string[] }> = [
    {
      name: 'чистый контроль: flex обёртки, ширина поля и поле в обёртке',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; }',
      violations: [],
    },
    {
      name: 'обёртка растянута (flex: 1)',
      css: '.search-row .ui-clearable { flex: 1; width: max(50ch, 30%); } .search-row .search-input { width: 100%; }',
      violations: ['flex обёртки не 0 0 auto (найдено «1»)'],
    },
    {
      name: 'обёртка растянута (flex: 1 1 auto — базовое значение .ui-clearable)',
      css:
        '.search-row .ui-clearable { flex: 1 1 auto; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; }',
      violations: ['flex обёртки не 0 0 auto (найдено «1 1 auto»)'],
    },
    {
      name: 'flex-строка обёртки удалена — красный, а не «вакуумно чисто»',
      css: '.search-row .ui-clearable { width: max(50ch, 30%); } .search-row .search-input { width: 100%; }',
      violations: ['flex обёртки не 0 0 auto (flex-строки нет)'],
    },
    {
      name: 'ширина поля не max(50ch, 30%)',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; width: 20%; } ' +
        '.search-row .search-input { width: 100%; }',
      violations: ['ширина поля не max(50ch, 30%)'],
    },
    {
      name: 'каскадный дубль ширины ниже по файлу — красный',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; } ' +
        '.search-row .ui-clearable { width: 20%; }',
      violations: ['ширина поля не max(50ch, 30%)'],
    },
    {
      name: 'longhand flex-grow перекрывает shorthand в том же правиле',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; flex-grow: 1; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; }',
      violations: ['flex-grow обёртки переопределяет flex: 0 0 auto (найдено «1»)'],
    },
    {
      name: 'longhand flex-grow дублем правила ниже по файлу — красный',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; } ' +
        '.search-row .ui-clearable { flex-grow: 1; }',
      violations: ['flex-grow обёртки переопределяет flex: 0 0 auto (найдено «1»)'],
    },
    {
      name: 'longhand flex-shrink перекрывает shorthand в том же правиле',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; flex-shrink: 1; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; }',
      violations: ['flex-shrink обёртки переопределяет flex: 0 0 auto (найдено «1»)'],
    },
    {
      name: 'longhand flex-shrink дублем правила ниже по файлу — красный',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; } ' +
        '.search-row .ui-clearable { flex-shrink: 1; }',
      violations: ['flex-shrink обёртки переопределяет flex: 0 0 auto (найдено «1»)'],
    },
    {
      name: 'longhand flex-basis перекрывает shorthand в том же правиле',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; flex-basis: 100%; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; }',
      violations: ['flex-basis обёртки переопределяет flex: 0 0 auto (найдено «100%»)'],
    },
    {
      name: 'longhand flex-basis дублем правила ниже по файлу — красный',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; } ' +
        '.search-row .ui-clearable { flex-basis: 100%; }',
      violations: ['flex-basis обёртки переопределяет flex: 0 0 auto (найдено «100%»)'],
    },
    {
      name: 'longhand flex-grow: 0 — запрещён объявлением, а не значением',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; flex-grow: 0; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 100%; }',
      violations: ['flex-grow обёртки переопределяет flex: 0 0 auto (найдено «0»)'],
    },
    {
      name: 'поле не заполняет обёртку',
      css:
        '.search-row .ui-clearable { flex: 0 0 auto; width: max(50ch, 30%); } ' +
        '.search-row .search-input { width: 50%; }',
      violations: ['поле не заполняет обёртку (width: 100%)'],
    },
    {
      name: 'правила обёртки нет — красный',
      css: '.search-row .search-input { width: 100%; }',
      violations: ['нет правила .search-row .ui-clearable'],
    },
    {
      name: 'правила поля нет — красный',
      css: '.search-row .ui-clearable { flex: 0 0 auto; width: max(50ch, 30%); }',
      violations: ['нет правила .search-row .search-input'],
    },
  ];

  it('мутации width-правил поля: каждый кейс краснеет или чист по фикстуре', () => {
    for (const item of widthCases) {
      assert.deepEqual(fieldWidthViolations(item.css), item.violations, item.name);
    }
  });

  // Самопроверка вида крестика (круг 2, 5e4b3ddb): на каждое заявленное
  // правило — красная фикстура и чистый контроль. Основа — полный набор:
  // рамка на фоне surface, центрирование top/transform, hover-акцент; каждая
  // мутация меняет РОВНО одно правило, чтобы нарушение было однозначным.
  const lookCases: Array<{ name: string; css: string; violations: string[] }> = [
    {
      name: 'чистый контроль: рамка на фоне surface, hover-акцент, центрирование',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: [],
    },
    {
      name: 'правила вида нет — остался только hover (прежний вид фасада)',
      css: '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['нет правила .search-row .ui-clearable-btn'],
    },
    {
      name: 'рамка убрана, как у общего «✕» фасада (border: none)',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: none; } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['нет рамки кнопки (border: 1px solid var(--border-strong))'],
    },
    {
      name: 'рамка не токеном дизайн-системы (var(--border))',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['нет рамки кнопки (border: 1px solid var(--border-strong))'],
    },
    {
      name: 'фон кнопки прозрачный',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: transparent; border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['фон кнопки не var(--surface)'],
    },
    {
      name: 'верхняя привязка вернулась (top: var(--space-1))',
      css:
        '.search-row .ui-clearable-btn { top: var(--space-1); transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['кнопка не центрирована по вертикали (top: 50%)'],
    },
    {
      name: 'каскадный дубль правила ниже по файлу вернул верхнюю привязку',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { top: var(--space-1); }',
      violations: ['кнопка не центрирована по вертикали (top: 50%)'],
    },
    {
      name: 'transform вертикального центрирования снят',
      css:
        '.search-row .ui-clearable-btn { top: 50%; ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['кнопка не центрирована по вертикали (transform: translateY(-50%))'],
    },
    {
      name: 'hover-правила рамки нет — в hover рамка не заявлена',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); }',
      violations: ['нет hover-правила рамки кнопки'],
    },
    {
      name: 'на hover рамка не акцентная',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--border-strong); }',
      violations: ['на hover рамка не акцентная (border-color: var(--accent))'],
    },
    {
      name: 'рамка перекрыта longhand border-color — shorthand-значение не спасает',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); ' +
        'border-color: transparent; } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['рамка перекрыта longhand-свойством «border-color» (запрещено объявлением)'],
    },
    {
      name: 'каскадный дубль правила ниже по файлу перекрыл border-color',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { border-color: transparent; }',
      violations: ['рамка перекрыта longhand-свойством «border-color» (запрещено объявлением)'],
    },
    {
      name: 'каскадный дубль правила ниже по файлу перекрыл background-color',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { background-color: transparent; }',
      violations: ['фон перекрыт longhand-свойством «background-color» (запрещено объявлением)'],
    },
    {
      name: 'каскадный дубль правила ниже по файлу перекрыл inset-block-start',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { inset-block-start: var(--space-1); }',
      violations: ['центрирование перекрыто «inset-block-start» (запрещено объявлением)'],
    },
    {
      name: 'hover: цвет рамки перекрыт только с одной физической стороны',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ' +
        'border-left-color: var(--border-strong); }',
      violations: [
        'на hover рамка перекрыта longhand-свойством «border-left-color» (запрещено объявлением)',
      ],
    },
    {
      name: 'hover: каскадный дубль правила перекрыл сторону рамки',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-top-color: var(--border-strong); }',
      violations: [
        'на hover рамка перекрыта longhand-свойством «border-top-color» (запрещено объявлением)',
      ],
    },
    {
      name: 'рамка перекрыта border-width: 0 в том же правиле',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); ' +
        'border-width: 0; } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['рамка перекрыта longhand-свойством «border-width» (запрещено объявлением)'],
    },
    {
      name: 'каскадный дубль правила перекрыл ширину рамки (border-width)',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { border-width: 0; }',
      violations: ['рамка перекрыта longhand-свойством «border-width» (запрещено объявлением)'],
    },
    {
      name: 'каскадный дубль правила перекрыл ширину одной физической стороны',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { border-top-width: 0; }',
      violations: ['рамка перекрыта longhand-свойством «border-top-width» (запрещено объявлением)'],
    },
    {
      name: 'каскадный дубль правила перекрыл ширину логической стороны',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { border-block-start-width: 0; }',
      violations: [
        'рамка перекрыта longhand-свойством «border-block-start-width» (запрещено объявлением)',
      ],
    },
    {
      name: 'каскадный дубль правила перекрыл стиль рамки (border-style: none)',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { border-style: none; }',
      violations: ['рамка перекрыта longhand-свойством «border-style» (запрещено объявлением)'],
    },
    {
      name: 'hover: shorthand border снимает акцентную рамку',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ' +
        'border: 1px solid var(--border-strong); }',
      violations: ['на hover рамка перекрыта свойством «border» (запрещено объявлением)'],
    },
    {
      name: 'hover: border-width: 0 гасит рамку',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ' +
        'border-width: 0; }',
      violations: ['на hover рамка перекрыта свойством «border-width» (запрещено объявлением)'],
    },
    {
      name: 'hover: border-style: none гасит рамку',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ' +
        'border-style: none; }',
      violations: ['на hover рамка перекрыта свойством «border-style» (запрещено объявлением)'],
    },
    {
      name: 'position: static в базовом правиле ломает центрирование',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); ' +
        'position: static; } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['центрирование перекрыто: position «static» вместо absolute (запрещено объявлением)'],
    },
    {
      name: 'side-shorthand border-top: none в базовом правиле гасит рамку',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); ' +
        'border-top: none; } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }',
      violations: ['рамка перекрыта shorthand-свойством «border-top» (запрещено объявлением)'],
    },
    {
      name: 'каскадный дубль базового правила: border-block: none',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn { border-block: none; }',
      violations: ['рамка перекрыта shorthand-свойством «border-block» (запрещено объявлением)'],
    },
    {
      name: 'hover: side-shorthand border-top: none гасит акцентную рамку',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ' +
        'border-top: none; }',
      violations: [
        'на hover рамка перекрыта shorthand-свойством «border-top» (запрещено объявлением)',
      ],
    },
    {
      name: 'каскадный дубль hover-правила: border-inline: none',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-inline: none; }',
      violations: [
        'на hover рамка перекрыта shorthand-свойством «border-inline» (запрещено объявлением)',
      ],
    },
    {
      name: 'hover: position: static двигает кнопку при наведении',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ' +
        'position: static; }',
      violations: ['на hover центрирование перекрыто «position» (запрещено объявлением)'],
    },
    {
      name: 'hover: transform: none двигает кнопку при наведении',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ' +
        'transform: none; }',
      violations: ['на hover центрирование перекрыто «transform» (запрещено объявлением)'],
    },
    {
      name: 'каскадный дубль hover-правила: top: auto',
      css:
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); } ' +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { top: auto; }',
      violations: ['на hover центрирование перекрыто «top» (запрещено объявлением)'],
    },
  ];

  it('мутации вида крестика: рамка, фон, центрирование, hover-акцент и longhand-перекрытия краснеют', () => {
    for (const item of lookCases) {
      assert.deepEqual(clearButtonLookViolations(item.css), item.violations, item.name);
    }
  });

  // Микрокруг 5: база фасада `field.css` — предпосылка центрирования.
  const fieldBaseCases: Array<{ name: string; css: string; violations: string[] }> = [
    {
      name: 'чистый контроль: position: absolute в базе кнопки',
      css: '.ui-clearable-btn { position: absolute; top: var(--space-1); right: var(--space-1); }',
      violations: [],
    },
    {
      name: 'position: static вместо absolute',
      css: '.ui-clearable-btn { position: static; top: var(--space-1); }',
      violations: [
        'нет предпосылки центрирования: .ui-clearable-btn в field.css без position: absolute (найдено «static»)',
      ],
    },
    {
      name: 'position снят — absolute нет',
      css: '.ui-clearable-btn { top: var(--space-1); right: var(--space-1); }',
      violations: [
        'нет предпосылки центрирования: .ui-clearable-btn в field.css без position: absolute (найдено «не задано»)',
      ],
    },
    {
      name: 'каскадный дубль базы вернул static',
      css: '.ui-clearable-btn { position: absolute; } .ui-clearable-btn { position: static; }',
      violations: [
        'нет предпосылки центрирования: .ui-clearable-btn в field.css без position: absolute (найдено «static»)',
      ],
    },
    {
      name: 'правила базы нет — предпосылка не заявлена',
      css: '.ui-clearable-btn:hover:not(:disabled) { background: var(--surface-2); }',
      violations: ['нет правила .ui-clearable-btn в field.css'],
    },
  ];

  it('мутации базы field.css: position: absolute — предпосылка центрирования', () => {
    for (const item of fieldBaseCases) {
      assert.deepEqual(clearButtonBaseViolations(item.css), item.violations, item.name);
    }
  });

  // Микрокруги 4–5 (блокеры r3 5–8 и r4): составы КАЖДОГО списка и набора
  // значений — независимая сверка с полным литеральным ожидаемым перечнем, не
  // выведенным из самих констант. Сужение/переименование любого имени (а также
  // выпадение спреда из union или значения из набора position) обязано
  // краснеть; динамические циклы ниже берут фикстуры из этих же массивов и
  // такой дефект сами не ловят (уроки блокеров: `['flex-grow']`, union без
  // style-спреда, position-цикл только со `static`).
  it('составы списков и наборов значений зафиксированы полно (сужение краснеет)', () => {
    assert.deepEqual(
      [...LOOK_OVERRIDES],
      [
        'border-color',
        'background-color',
        'border-width',
        'border-style',
        'inset-block-start',
        'inset-block-end',
        'inset-block',
        'inset',
      ],
      'состав LOOK_OVERRIDES',
    );
    assert.deepEqual(
      [...BORDER_SIDE_COLOR_LONGHANDS],
      [
        'border-top-color',
        'border-right-color',
        'border-bottom-color',
        'border-left-color',
        'border-block-color',
        'border-inline-color',
        'border-block-start-color',
        'border-block-end-color',
        'border-inline-start-color',
        'border-inline-end-color',
      ],
      'состав BORDER_SIDE_COLOR_LONGHANDS',
    );
    assert.deepEqual(
      [...BORDER_SIDE_WIDTH_LONGHANDS],
      [
        'border-top-width',
        'border-right-width',
        'border-bottom-width',
        'border-left-width',
        'border-block-width',
        'border-inline-width',
        'border-block-start-width',
        'border-block-end-width',
        'border-inline-start-width',
        'border-inline-end-width',
      ],
      'состав BORDER_SIDE_WIDTH_LONGHANDS',
    );
    assert.deepEqual(
      [...BORDER_SIDE_STYLE_LONGHANDS],
      [
        'border-top-style',
        'border-right-style',
        'border-bottom-style',
        'border-left-style',
        'border-block-style',
        'border-inline-style',
        'border-block-start-style',
        'border-block-end-style',
        'border-inline-start-style',
        'border-inline-end-style',
      ],
      'состав BORDER_SIDE_STYLE_LONGHANDS',
    );
    assert.deepEqual(
      [...BORDER_SIDE_LONGHANDS],
      [
        'border-top-color',
        'border-right-color',
        'border-bottom-color',
        'border-left-color',
        'border-block-color',
        'border-inline-color',
        'border-block-start-color',
        'border-block-end-color',
        'border-inline-start-color',
        'border-inline-end-color',
        'border-top-width',
        'border-right-width',
        'border-bottom-width',
        'border-left-width',
        'border-block-width',
        'border-inline-width',
        'border-block-start-width',
        'border-block-end-width',
        'border-inline-start-width',
        'border-inline-end-width',
        'border-top-style',
        'border-right-style',
        'border-bottom-style',
        'border-left-style',
        'border-block-style',
        'border-inline-style',
        'border-block-start-style',
        'border-block-end-style',
        'border-inline-start-style',
        'border-inline-end-style',
      ],
      'состав BORDER_SIDE_LONGHANDS (union трёх категорий, 30 имён)',
    );
    assert.deepEqual(
      [...BORDER_SIDE_SHORTHANDS],
      [
        'border-top',
        'border-right',
        'border-bottom',
        'border-left',
        'border-block',
        'border-inline',
        'border-block-start',
        'border-block-end',
        'border-inline-start',
        'border-inline-end',
      ],
      'состав BORDER_SIDE_SHORTHANDS',
    );
    assert.deepEqual([...HOVER_LOOK_OVERRIDES], ['border', 'border-width', 'border-style'], 'состав HOVER_LOOK_OVERRIDES');
    assert.deepEqual(
      [...HOVER_CENTERING_OVERRIDES],
      [
        'position',
        'top',
        'transform',
        'inset-block-start',
        'inset-block-end',
        'inset-block',
        'inset',
      ],
      'состав HOVER_CENTERING_OVERRIDES',
    );
    assert.deepEqual(
      [...POSITION_OVERRIDE_VALUES],
      ['static', 'relative', 'sticky', 'fixed'],
      'состав POSITION_OVERRIDE_VALUES',
    );
  });

  // Микрокруги 3–5: каждый longhand из запрещённого списка обязан краснеть —
  // значение не важно, запрет по объявлению (микрокруг 4 расширил класс на
  // ширину/стиль рамки, микрокруг 5 — union и side-shorthand).
  it('каждый longhand-переключатель вида краснеет в базовом правиле', () => {
    for (const property of [...LOOK_OVERRIDES, ...BORDER_SIDE_LONGHANDS]) {
      const css =
        `.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ` +
        `background: var(--surface); border: 1px solid var(--border-strong); ${property}: initial; } ` +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }';
      assert.deepEqual(
        clearButtonLookViolations(css),
        [lookOverrideMessage(property)],
        `longhand базового вида: ${property}`,
      );
    }
  });

  it('каждый side-longhand рамки (цвет/ширина/стиль) краснеет в базовом и hover-правилах', () => {
    for (const property of BORDER_SIDE_LONGHANDS) {
      const base =
        `.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ` +
        `background: var(--surface); border: 1px solid var(--border-strong); ${property}: initial; } ` +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }';
      assert.deepEqual(
        clearButtonLookViolations(base),
        [`рамка перекрыта longhand-свойством «${property}» (запрещено объявлением)`],
        `сторона рамки в базе: ${property}`,
      );
      const hover =
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        `.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ${property}: initial; }`;
      assert.deepEqual(
        clearButtonLookViolations(hover),
        [`на hover рамка перекрыта longhand-свойством «${property}» (запрещено объявлением)`],
        `сторона рамки в hover: ${property}`,
      );
    }
  });

  it('каждый shorthand стороны рамки краснеет в базовом и hover-правилах', () => {
    for (const property of BORDER_SIDE_SHORTHANDS) {
      const base =
        `.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ` +
        `background: var(--surface); border: 1px solid var(--border-strong); ${property}: none; } ` +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }';
      assert.deepEqual(
        clearButtonLookViolations(base),
        [`рамка перекрыта shorthand-свойством «${property}» (запрещено объявлением)`],
        `shorthand стороны в базе: ${property}`,
      );
      const hover =
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        `.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ${property}: none; }`;
      assert.deepEqual(
        clearButtonLookViolations(hover),
        [`на hover рамка перекрыта shorthand-свойством «${property}» (запрещено объявлением)`],
        `shorthand стороны в hover: ${property}`,
      );
    }
  });

  it('каждое объявление центрирования в hover краснеет (значение не важно)', () => {
    for (const property of HOVER_CENTERING_OVERRIDES) {
      const css =
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        `.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ${property}: initial; }`;
      assert.deepEqual(
        clearButtonLookViolations(css),
        [`на hover центрирование перекрыто «${property}» (запрещено объявлением)`],
        `hover-центрирование: ${property}`,
      );
    }
  });

  it('каждый hover-shorthand рамки краснеет; position: только absolute разрешён', () => {
    for (const property of HOVER_LOOK_OVERRIDES) {
      const css =
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        'background: var(--surface); border: 1px solid var(--border-strong); } ' +
        `.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); ${property}: initial; }`;
      assert.deepEqual(
        clearButtonLookViolations(css),
        [`на hover рамка перекрыта свойством «${property}» (запрещено объявлением)`],
        `hover-shorthand: ${property}`,
      );
    }
    for (const position of POSITION_OVERRIDE_VALUES) {
      const css =
        '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
        `background: var(--surface); border: 1px solid var(--border-strong); position: ${position}; } ` +
        '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }';
      assert.deepEqual(
        clearButtonLookViolations(css),
        [`центрирование перекрыто: position «${position}» вместо absolute (запрещено объявлением)`],
        `position: ${position}`,
      );
    }
    const absolute =
      '.search-row .ui-clearable-btn { top: 50%; transform: translateY(-50%); ' +
      'background: var(--surface); border: 1px solid var(--border-strong); position: absolute; } ' +
      '.search-row .ui-clearable-btn:hover:not(:disabled) { border-color: var(--accent); }';
    assert.deepEqual(clearButtonLookViolations(absolute), [], 'position: absolute — не ломает центрирование');
  });

  // Самопроверка общего вида индикатора масштаба `.ui-zoom` (задача 62ad518e,
  // круг 2): на каждое правило — красная фикстура и чистый контроль. Снятие
  // любой проверки (color, white-space, …) краснит свой кейс, снятие кейса —
  // линию кейсов ниже.
  const CLEAN_ZOOM_CSS =
    '.ui-zoom { display: inline-flex; align-items: center; flex: 0 0 auto; ' +
    'color: var(--text-dim); font-size: var(--font-size-xs); white-space: nowrap; }';

  const zoomCases: Array<{ name: string; css: string; violations: string[]; real?: boolean }> = [
    { name: 'clean: общий вид индикатора', css: CLEAN_ZOOM_CSS, violations: [] },
    {
      name: 'нет правила .ui-zoom',
      css: '.ui-panel { display: flex; }',
      violations: ['нет правила .ui-zoom'],
    },
    {
      name: 'не inline-flex',
      css: CLEAN_ZOOM_CSS.replace('display: inline-flex', 'display: inline'),
      violations: ['общий индикатор не inline-flex'],
    },
    {
      name: 'не выровнен по центру',
      css: CLEAN_ZOOM_CSS.replace('align-items: center', 'align-items: flex-start'),
      violations: ['общий индикатор не выровнен по центру'],
    },
    {
      name: 'сжимается (flex: 1)',
      css: CLEAN_ZOOM_CSS.replace('flex: 0 0 auto', 'flex: 1'),
      violations: ['общий индикатор не сжимается'],
    },
    {
      name: 'проценты переносятся',
      css: CLEAN_ZOOM_CSS.replace('white-space: nowrap', 'white-space: normal'),
      violations: ['проценты не переносятся внутри индикатора'],
    },
    {
      name: 'цвет не text-dim',
      css: CLEAN_ZOOM_CSS.replace('color: var(--text-dim)', 'color: var(--text)'),
      violations: ['общий вид индикатора — text-dim'],
    },
    {
      name: 'кегль не xs',
      css: CLEAN_ZOOM_CSS.replace('font-size: var(--font-size-xs)', 'font-size: 12px'),
      violations: ['общий вид индикатора — размер xs'],
    },
    {
      name: 'задана числовая ширина',
      css: CLEAN_ZOOM_CSS.replace('white-space: nowrap;', 'white-space: nowrap; width: 60px;'),
      violations: ['индикатору не задаётся числовая ширина'],
    },
    {
      name: 'каскадный дубль ниже перекрыл white-space',
      css: `${CLEAN_ZOOM_CSS} .ui-zoom { white-space: normal; }`,
      violations: ['проценты не переносятся внутри индикатора'],
    },
    {
      name: 'реальный zoom-indicator.css',
      css: read(path.join('lib', 'ui', 'zoom-indicator.css')),
      violations: [],
      real: true,
    },
  ];

  const ZOOM_CASES_BASELINE = [
    'clean: общий вид индикатора',
    'нет правила .ui-zoom',
    'не inline-flex',
    'не выровнен по центру',
    'сжимается (flex: 1)',
    'проценты переносятся',
    'цвет не text-dim',
    'кегль не xs',
    'задана числовая ширина',
    'каскадный дубль ниже перекрыл white-space',
    'реальный zoom-indicator.css',
  ];

  const zoomRowCases: Array<{ name: string; css: string; violations: string[]; real?: boolean }> = [
    {
      name: 'clean: своего правила у индикатора строки нет',
      css: '.search-row { display: flex; }',
      violations: [],
    },
    {
      name: 'clean: правило строки не трогает общие свойства',
      css: '.search-row .search-row-zoom { margin-left: 4px; }',
      violations: [],
    },
    {
      name: 'строка дублирует flex',
      css: '.search-row .search-row-zoom { flex: 0 0 auto; }',
      violations: ['строка поиска дублирует flex общего .ui-zoom'],
    },
    {
      name: 'строка дублирует white-space',
      css: '.search-row .search-row-zoom { white-space: nowrap; }',
      violations: ['строка поиска дублирует white-space общего .ui-zoom'],
    },
    {
      name: 'строка задаёт width',
      css: '.search-row .search-row-zoom { width: 60px; }',
      violations: ['строка поиска дублирует width общего .ui-zoom'],
    },
    {
      name: 'каскадный дубль правила строки перекрыл flex',
      css:
        '.search-row .search-row-zoom { margin-left: 4px; } ' +
        '.search-row .search-row-zoom { flex: 0 0 auto; }',
      violations: ['строка поиска дублирует flex общего .ui-zoom'],
    },
    {
      name: 'реальный layout.css: строка не переопределяет .ui-zoom',
      css: read(path.join('styles', 'layout.css')),
      violations: [],
      real: true,
    },
  ];

  const ZOOM_ROW_CASES_BASELINE = [
    'clean: своего правила у индикатора строки нет',
    'clean: правило строки не трогает общие свойства',
    'строка дублирует flex',
    'строка дублирует white-space',
    'строка задаёт width',
    'каскадный дубль правила строки перекрыл flex',
    'реальный layout.css: строка не переопределяет .ui-zoom',
  ];

  /** Фикстурный кейс самопроверки помощника линий. */
  const lineFixtureCases: Array<{ name: string; expected: 'red' | 'clean'; violations: string[] }> = [
    {
      name: 'линия: пустая линия с кейсами',
      expected: 'red',
      violations: caseLineViolations('fixtureLine', [], [{ name: 'a' }]),
    },
    {
      name: 'линия: линия разошлась с кейсами',
      expected: 'red',
      violations: caseLineViolations('fixtureLine', ['missing'], [{ name: 'a' }]),
    },
    {
      name: 'линия: пустая линия без кейсов',
      expected: 'red',
      violations: caseLineViolations('fixtureLine', [], []),
    },
    {
      name: 'линия: строка линии без кейса',
      expected: 'red',
      violations: caseLineViolations('fixtureLine', ['a', 'b'], [{ name: 'a' }]),
    },
    {
      name: 'линия: кейс без строки линии',
      expected: 'red',
      violations: caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }, { name: 'b' }]),
    },
    {
      name: 'линия: согласована с кейсами',
      expected: 'clean',
      violations: caseLineViolations('fixtureLine', ['a'], [{ name: 'a' }]),
    },
  ];

  const LINE_FIXTURE_BASELINE = [
    'линия: пустая линия с кейсами',
    'линия: линия разошлась с кейсами',
    'линия: пустая линия без кейсов',
    'линия: строка линии без кейса',
    'линия: кейс без строки линии',
    'линия: согласована с кейсами',
  ];

  it('мутации общего вида .ui-zoom: каждое правило и каскадный дубль краснеют', () => {
    for (const item of zoomCases) {
      assert.deepEqual(zoomIndicatorViolations(item.css), item.violations, item.name);
    }
    assert.deepEqual(
      caseLineViolations('ZOOM_CASES_BASELINE', ZOOM_CASES_BASELINE, zoomCases),
      [],
      'линия кейсов .ui-zoom разошлась с таблицей',
    );
    assert.deepEqual(
      caseLineViolations('ZOOM_ROW_CASES_BASELINE', ZOOM_ROW_CASES_BASELINE, zoomRowCases),
      [],
      'линия кейсов переопределения строки разошлась с таблицей',
    );
    for (const item of zoomRowCases) {
      assert.deepEqual(zoomRowOverrideViolations(item.css), item.violations, item.name);
    }
    // Позитивы реальных файлов: ровно по одному, источник сверяется с реальным
    // файлом по идентичности — подмена `css` на чистую фикстуру краснит, а
    // нарушение в реальном файле ловит прогон кейса выше.
    const realZoomCases = zoomCases.filter((item) => item.real === true);
    assert.equal(realZoomCases.length, 1, 'реальный zoom-indicator.css обязан быть ровно одним позитивом');
    assert.equal(
      realZoomCases[0]?.css,
      read(path.join('lib', 'ui', 'zoom-indicator.css')),
      'позитив обязан читать реальный zoom-indicator.css, а не фикстуру',
    );
    assert.deepEqual(realZoomCases[0]?.violations, [], 'позитив реального файла ожидает чистоту');
    const realRowCases = zoomRowCases.filter((item) => item.real === true);
    assert.equal(realRowCases.length, 1, 'реальный layout.css обязан быть ровно одним позитивом');
    assert.equal(
      realRowCases[0]?.css,
      read(path.join('styles', 'layout.css')),
      'позитив обязан читать реальный layout.css, а не фикстуру',
    );
    assert.deepEqual(realRowCases[0]?.violations, [], 'позитив реального файла ожидает чистоту');
  });

  it('самопроверка: помощник линий держит пустоту и обе стороны сверки', () => {
    const failures: string[] = [];
    for (const testCase of lineFixtureCases) {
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
    assert.deepEqual(failures, [], `самопроверка помощника линий разошлась:\n${failures.join('\n')}`);
    assert.deepEqual(
      caseLineViolations('LINE_FIXTURE_BASELINE', LINE_FIXTURE_BASELINE, lineFixtureCases),
      [],
      'линия фикстурных кейсов разошлась с таблицей',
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
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '824bc42e8b7dc19f';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'поле — у левого края холста: ширина max(50ch, 30%), строка переносит воронку', hash: 'cb62d2354d7aeab4' },
  { name: 'панель результатов — по ширине холста (left/right 0), прежнего right: 10% нет', hash: 'e20c8f3b92c6bdd7' },
  { name: 'positionPanel ставит только top; isSearchPanelVisible экспортирован', hash: 'b2e109483fc5141b' },
  { name: 'строка и панель монтируются детьми холста после mountCanvas', hash: '26be7f244c92e32d' },
  { name: 'воронка — фасад iconButton, в полосе отборов её нет; закрывающий клик — pointerup', hash: '842c80f7598aebe7' },
  { name: 'клавиатура холста не перехватывает mousedown/focusin/вход F6 в оснастке поиска', hash: '1d4a25397951794d' },
  { name: 'мутации правила панели: чистый контроль, right: 10% и каскадный дубль', hash: '3471a6809444c4cc' },
  { name: 'мутации width-правил поля: каждый кейс краснеет или чист по фикстуре', hash: '06faee8211920b46' },
  { name: 'мутации вида крестика: рамка, фон, центрирование, hover-акцент и longhand-перекрытия краснеют', hash: '5a149bad69dc0ade' },
  { name: 'мутации базы field.css: position: absolute — предпосылка центрирования', hash: '21c3facc612adad7' },
  { name: 'составы списков и наборов значений зафиксированы полно (сужение краснеет)', hash: '0e1776d019954285' },
  { name: 'каждый longhand-переключатель вида краснеет в базовом правиле', hash: 'f219c9ec97050892' },
  { name: 'каждый side-longhand рамки (цвет/ширина/стиль) краснеет в базовом и hover-правилах', hash: '63366766a7596e04' },
  { name: 'каждый shorthand стороны рамки краснеет в базовом и hover-правилах', hash: '674b9a13af690602' },
  { name: 'каждое объявление центрирования в hover краснеет (значение не важно)', hash: 'bf30ea201e598a30' },
  { name: 'каждый hover-shorthand рамки краснеет; position: только absolute разрешён', hash: 'f9f6b0a2e15d8f97' },
  { name: 'мутации общего вида .ui-zoom: каждое правило и каскадный дубль краснеют', hash: 'cd4f3ae05612e6f0' },
  { name: 'самопроверка: помощник линий держит пустоту и обе стороны сверки', hash: '132adca8942497af' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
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
