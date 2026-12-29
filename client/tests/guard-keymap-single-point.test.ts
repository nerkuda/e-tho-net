/**
 * Сторож единственной точки перехвата `keydown` (ADR `b420b08c`, задача
 * e7bf87e3 — диспетчер; задача fd3d84f4 — перевод потребителей).
 *
 * Правило: перехват клавиш клиента принадлежит общеклиентскому диспетчеру
 * контекстов `lib/keymap.ts` (`installKeymap`). Любой другой
 * `addEventListener('keydown')` в `client/src/renderer` — либо нарушение, либо
 * явно объявленное легаси-место из инвентаря ниже с обоснованием.
 *
 * Сторож сканирует ВЕСЬ `client/src/renderer` (не только `app.ts`): новый
 * локальный слушатель в любом файле краснит тест. Инвентарь — белый список
 * «оставшихся легаси-мест», который по мере перевода потребителей на диспетчер
 * (задача fd3d84f4) обязан СОКРАЩАТЬСЯ: сторож сверяет и наличие файла в
 * списке, и точное число слушателей в нём, поэтому переведённый файл нельзя
 * молча оставить в инвентаре, а новый/лишний слушатель — молча спрятать.
 *
 * Категории инвентаря:
 *  - `boundary`   — вне границ задачи fd3d84f4 (каталог `editor/**`).
 *  - `element`    — клавиатурный контракт WAI-ARIA самого виджета: событие
 *                   принадлежит его фокусируемому элементу и обрабатывается на
 *                   нём (кандидат на миграцию в волнах fd3d84f4).
 *  - `mechanism`  — временный capture-слушатель записи сочетания: принимает
 *                   ЛЮБОЕ нажатие (включая `Tab`) и не выражается списком
 *                   привязок диспетчера. Единственное исключение, разрешённое
 *                   задачами 1a12f11f и 103d39f5 (ADR 858243b5, задача
 *                   665c4cca); запись обязана существовать только в режиме
 *                   «нажми сочетание».
 *
 * Прежняя категория `mechanism` («диспетчер физически не выражает событие»)
 * закрыта задачей 103d39f5: capture-фаза, `keyup` и модификатор-онли жесты
 * выражены моделью привязки (`phase`, `event`, `gesture`), а локальные
 * слушатели механик переведены в контексты диспетчера. Новая запись
 * `mechanism` СВЕРХ разрешённой записи записи сочетания — повод расширять
 * модель диспетчера, а не белый список.
 *
 * `keyup` проверяется тем же способом, что и `keydown` (хвост верификации
 * acb882ac): собственный инвентарь и счётчик диспетчера. Диспетчер держит по
 * слушателю на каждую пару «тип × фаза» — 2 `keydown` и 2 `keyup`.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { stripSourceComments, selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const KEYMAP_REL = 'lib/keymap.ts';

/** Легаси-место: путь (posix, от `renderer/`), число слушателей и обоснование. */
interface LegacyKeydownSite {
  file: string;
  count: number;
  /** Категория записи: `mechanism` — только временная запись сочетания. */
  category: 'boundary' | 'element' | 'mechanism';
  reason: string;
}

/** Легаси-место `keyup` вне диспетчера: путь, число слушателей и обоснование. */
interface LegacyKeyupSite {
  file: string;
  count: number;
  reason: string;
}

/**
 * Единственная разрешённая `mechanism`-запись (задача 665c4cca, ADR 858243b5):
 * файл временного capture-слушателя записи сочетания и константа обоснования.
 * Категория `mechanism` в любом другом файле — красный тест: расширять модель
 * диспетчера, а не белый список.
 */
const CAPTURE_LISTENER_FILE = 'lib/shortcut-editor.ts';
const CAPTURE_LISTENER_REASON = 'временный capture-слушатель записи сочетания';

/**
 * Инвентарь легаси-мест на момент постановки задачи fd3d84f4. Белый список —
 * временный: каждое место переводится на диспетчер волнами задачи, после чего
 * удаляется отсюда. `lib/ui/splitter.ts` уже переведён (волна 1).
 */
const LEGACY_KEYDOWN_SITES: readonly LegacyKeydownSite[] = [
  // --- boundary: каталог editor/** вне границ задачи fd3d84f4 ---------------
  {
    file: 'editor/value-editor.ts',
    count: 4,
    category: 'boundary',
    reason:
      'Поля-редакторы значений (CM6/keymap.of, чипы, облачка связей) — задача явно исключает editor/**.',
  },
  {
    file: 'editor/mini-graph.ts',
    count: 1,
    category: 'boundary',
    reason: 'Навигация мини-графа связей — задача исключает editor/**.',
  },
  {
    file: 'editor/links-tab.ts',
    count: 1,
    category: 'boundary',
    reason: 'Навигация облачка связей вкладки — задача исключает editor/**.',
  },
  {
    file: 'editor/properties.ts',
    count: 1,
    category: 'element',
    reason:
      'Shift+F10 на фокусируемой ячейке имени строки свойства открывает контекстное меню строки (требование 53701739): клавиатурный контракт WAI-ARIA самого элемента, событие приходит на ячейку с фокусом.',
  },

  // --- mechanism: единственное разрешённое исключение ----------------------
  {
    file: CAPTURE_LISTENER_FILE,
    count: 1,
    category: 'mechanism',
    reason: `${CAPTURE_LISTENER_REASON} (ADR 858243b5, задача 665c4cca): существует только в режиме «нажми сочетание» и снимается при назначении, отмене и закрытии диалога; запись принимает любое нажатие, включая Tab, и не выражается списком привязок диспетчера.`,
  },

  // --- element: клавиатурный контракт самого виджета ------------------------
  {
    file: 'lib/suggest-dropdown.ts',
    count: 1,
    category: 'element',
    reason:
      'Клавиатура поля ввода выпадашки (↑/↓, Enter, Tab/Shift+Tab, ←/→) — событие принадлежит фокусируемому полю; оконный capture-Escape переведён в контекст диспетчера (задача 103d39f5).',
  },
  {
    file: 'editor/wiki-link.ts',
    count: 1,
    category: 'element',
    reason:
      'Enter/Space на фокусируемой wiki-ссылке и date-чипе в просмотре комментария (требование b0be323e, задача edf978c4): событие принадлежит самому элементу, действие — то же, что клик.',
  },
  {
    file: 'editor/mentions-annotate.ts',
    count: 1,
    category: 'element',
    reason:
      'Enter/Space на фокусируемом авто-упоминании (требование b0be323e, задача edf978c4): событие принадлежит самому элементу, открывает то же меню упоминания, что клик.',
  },
  {
    file: 'lib/filter-tree.ts',
    count: 2,
    category: 'element',
    reason:
      'Клавиатурный контракт выпадающего списка редактора отбора (требование заказчика 2026-10-13: стрелки ↑/↓ и Enter в поле живого поиска/по списку): событие принадлежит корню списка ВНУТРИ поповера (element-scoped, гасится до внешних обработчиков) — у диспетчера нет контекста для списка внутри уже открытого поповера. Вторая точка — Enter/Space на фокусируемой фразе диагностики (требование b0be323e, задача edf978c4): событие на самой фразе, действие = её клик.',
  },
  {
    file: 'lib/ui/collapsible.ts',
    count: 1,
    category: 'element',
    reason:
      'Space/Enter и Ctrl+↑/↓ на заголовке disclosure (WAI-ARIA button, требование 0f4d4571, стандарт b6b2821d): заголовок ПАНЕЛИ (F6) и заголовок ГРУППЫ редактора — фокусируемая кнопка, событие принадлежит ей и обрабатывается на ней; F6/Shift+F6 и Enter/Space/Ctrl+↑↓ панельного уровня — действия реестра, исполняет диспетчер, а не модуль (заголовок панели передаёт Ctrl+↑↓ диспетчеру, у группы — собственные).',
  },
  {
    file: 'lib/thought-cloud.ts',
    count: 1,
    category: 'element',
    reason:
      'Enter/Space и Ctrl+Enter на облачке мысли (требование 0d64d860): клавиатурный жест объявлен в самом компоненте (`wireCloudGestures`), событие принадлежит фокусируемому узлу-кнопке и обрабатывается на нём (element-scoped, гасится до внешних обработчиков); полосы активацию не дублируют — атрибут `data-cloud-keys` в `strip-nav`.',
  },
  {
    file: 'lib/date-field.ts',
    count: 1,
    category: 'element',
    reason:
      'Клавиатурный контракт поля даты с сегментной маской yyyy-MM-dd (волна 27, ошибка 4341a02a): цифры, ←/→, Tab/Shift+Tab, Backspace/Delete — событие принадлежит единственному фокусируемому вводу поля (element-scoped, прочие клавиши и F6 не перехватываются).',
  },
];

/**
 * Инвентарь `keyup`-слушателей вне диспетчера (хвост верификации acb882ac).
 *
 * `keyup` выражается моделью привязки (`event: 'keyup'` записи действия или
 * привязки), поэтому собственный слушатель отпускания клавиши вне
 * `lib/keymap.ts` — такой же обход диспетчера, как локальный `keydown`. Список
 * пуст: законных мест сейчас нет. Появилось — запись с обоснованием и точным
 * числом; список обязан сокращаться, устаревшая запись краснит сторож.
 */
const LEGACY_KEYUP_SITES: readonly LegacyKeyupSite[] = [];

/** Установка keydown-слушателя: `addEventListener('keydown'` и
 *  `addEventListener?.('keydown'` (optional-chaining у `lib/ui/drag-list`). */
const KEYDOWN_INSTALL_RE = /addEventListener\??\.?\(\s*['"]keydown['"]/g;

/** Установка keyup-слушателя (`installKeymap`, пара «тип × фаза» — задача acb882ac). */
const KEYUP_INSTALL_RE = /addEventListener\??\.?\(\s*['"]keyup['"]/g;

/** Рекурсивно собирает `.ts`-файлы под каталогом (posix-пути от корня). */
function collectTsFiles(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base === '' ? entry.name : `${base}/${entry.name}`;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(abs, rel));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

/** Число установок keydown-слушателя в исходнике. */
function countKeydownListeners(source: string): number {
  return source.match(KEYDOWN_INSTALL_RE)?.length ?? 0;
}

/** Число установок keyup-слушателя в исходнике. */
function countKeyupListeners(source: string): number {
  return source.match(KEYUP_INSTALL_RE)?.length ?? 0;
}

/** Установки слушателя одного типа с capture-флагом (`true` или `{ capture: true }`). */
function countCaptureListeners(source: string, type: 'keydown' | 'keyup'): number {
  const re = new RegExp(
    `addEventListener\\??\\.?\\(\\s*['"]${type}['"][^)]*?,\\s*(?:true|\\{\\s*capture:\\s*true\\s*\\})\\s*\\)`,
    'g',
  );
  return source.match(re)?.length ?? 0;
}

const FILES = collectTsFiles(RENDERER_ROOT);
const SOURCES = new Map(
  FILES.map((rel) => [rel, fs.readFileSync(path.join(RENDERER_ROOT, rel), 'utf8')]),
);

describe('сторож: единственная точка перехвата keydown в клиенте', () => {
  it('диспетчер владеет по одному слушателю на пару «тип × фаза»', () => {
    const keymap = SOURCES.get(KEYMAP_REL);
    assert.ok(keymap !== undefined, `есть ${KEYMAP_REL}`);
    // Расширенный диспетчер (задача acb882ac): capture-фаза и keyup не
    // выражались одним bubble-слушателем. Счётчики проверяются по факту, по
    // каждой паре отдельно: лишний слушатель, потерянная capture-фаза или
    // второй bubble-слушатель в диспетчере так же краснят сторож, как и
    // локальный перехват вне инвентаря.
    const pairs: ReadonlyArray<readonly ['keydown' | 'keyup', number]> = [
      ['keydown', countKeydownListeners(keymap)],
      ['keyup', countKeyupListeners(keymap)],
    ];
    for (const [type, total] of pairs) {
      assert.equal(total, 2, `lib/keymap.ts — ${type}: ровно два слушателя (capture + bubble)`);
      assert.equal(
        countCaptureListeners(keymap, type),
        1,
        `lib/keymap.ts — ${type}: один capture-слушатель`,
      );
      assert.equal(
        total - countCaptureListeners(keymap, type),
        1,
        `lib/keymap.ts — ${type}: один bubble-слушатель`,
      );
    }
    assert.ok(keymap.includes('installKeymap'), 'диспетчер выставляет installKeymap');
  });

  it('счётчик фаз отличает capture-слушатель от bubble-слушателя', () => {
    const probe = [
      "target.addEventListener('keydown', onKeydownCapture, true);",
      "target.addEventListener('keydown', onKeydownBubble);",
      "target.addEventListener('keyup', onKeyupCapture, { capture: true });",
    ].join('\n');
    assert.equal(countCaptureListeners(probe, 'keydown'), 1, 'boolean-флаг capture');
    assert.equal(countCaptureListeners(probe, 'keyup'), 1, 'объект опций capture');
    assert.equal(countKeydownListeners(probe) - countCaptureListeners(probe, 'keydown'), 1);
  });

  it('вне инвентаря нет ни одного локального слушателя keydown', () => {
    const listed = new Map(LEGACY_KEYDOWN_SITES.map((s) => [s.file, s]));
    const offenders: string[] = [];
    for (const [rel, source] of SOURCES) {
      if (rel === KEYMAP_REL) continue;
      const count = countKeydownListeners(source);
      const entry = listed.get(rel);
      if (entry === undefined) {
        if (count > 0) offenders.push(`${rel} (${count} шт.)`);
        continue;
      }
      if (count !== entry.count) {
        offenders.push(
          `${rel}: в инвентаре ${entry.count}, в коде ${count} — обнови инвентарь ` +
            '(переведённый слушатель из списка убирают, новый — не добавляют)',
        );
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `локальный keydown-перехват возможен только через диспетчер; белый список: ${offenders.join('; ')}`,
    );
  });

  it('в инвентаре нет устаревших записей', () => {
    const stale: string[] = [];
    for (const site of LEGACY_KEYDOWN_SITES) {
      const source = SOURCES.get(site.file);
      if (source === undefined) {
        stale.push(`${site.file}: файла нет`);
        continue;
      }
      const count = countKeydownListeners(source);
      if (count === 0) {
        stale.push(`${site.file}: слушателей не осталось — убери из инвентаря`);
      }
    }
    assert.deepEqual(stale, [], `устаревшие записи белого списка: ${stale.join('; ')}`);
  });

  it('каждая запись инвентаря обоснована', () => {
    for (const site of LEGACY_KEYDOWN_SITES) {
      assert.ok(site.reason.trim().length > 0, `${site.file}: обоснование не пустое`);
      // `mechanism` разрешена только как временная запись сочетания
      // (задачи 1a12f11f, 103d39f5); прочие механизмы — вне набора.
      assert.ok(
        (['boundary', 'element', 'mechanism'] as readonly string[]).includes(site.category),
        `${site.file}: категория из набора`,
      );
    }
  });

  it('категория mechanism — только у временного capture-слушателя записи сочетания', () => {
    // Ужесточение по вердикту 665c4cca: прежняя проверка видела лишь вхождение
    // категории в набор, поэтому `boundary` → `mechanism` в чужом файле
    // оставался зелёным. Теперь категория привязана к файлу и константе
    // обоснования (ADR 858243b5, задача 665c4cca).
    const mechanisms = LEGACY_KEYDOWN_SITES.filter((site) => site.category === 'mechanism');
    assert.equal(mechanisms.length, 1, 'ровно одна mechanism-запись — запись сочетания');
    const [capture] = mechanisms as [LegacyKeydownSite];
    assert.equal(
      capture.file,
      CAPTURE_LISTENER_FILE,
      `mechanism разрешена только ${CAPTURE_LISTENER_FILE}`,
    );
    assert.ok(
      capture.reason.startsWith(CAPTURE_LISTENER_REASON),
      `обоснование начинается с константы «${CAPTURE_LISTENER_REASON}»`,
    );
    const source = SOURCES.get(capture.file);
    assert.ok(source !== undefined, `есть ${capture.file}`);
    assert.equal(
      countCaptureListeners(source, 'keydown'),
      capture.count,
      'установок capture-keydown ровно столько, сколько в инвентаре',
    );
    assert.ok(
      source.includes("window.removeEventListener('keydown', onCaptureKey, true)"),
      'слушатель снимается тем же обработчиком',
    );
  });

  it('поля с действиями реестра не держат литеральных жестов (задача cd8aac0d)', () => {
    // Заголовок/синонимы мысли, заголовок публикации и строка задачи переведены
    // на записи реестра (`FIELD_ACTION_DEFS`): сочетание живёт в данных, поле
    // только привязывает обработчик. Литеральная проверка `key` в этих файлах —
    // возврат «невидимой» обработки мимо реестра.
    const FIELD_GESTURE_MODULES: readonly string[] = [
      'editor/editor.ts',
      'editor/publication-card.ts',
      'editor/task-row-editor.ts',
    ];
    const offenders: string[] = [];
    for (const rel of FIELD_GESTURE_MODULES) {
      const source = SOURCES.get(rel);
      if (source === undefined) {
        offenders.push(`${rel}: файла нет — обнови список полей с действиями`);
        continue;
      }
      if (/\.key\s*===\s*['"](?:Enter|Escape)['"]/.test(source)) {
        offenders.push(`${rel}: литеральный жест вместо записи реестра`);
      }
    }
    assert.deepEqual(offenders, [], offenders.join('; '));
  });

  it('app.ts не заводит собственный слушатель keydown', () => {
    const app = SOURCES.get('app.ts');
    assert.ok(app !== undefined, 'есть app.ts');
    assert.equal(
      countKeydownListeners(app),
      0,
      'app.ts регистрирует команды в диспетчере, а не слушает keydown сам',
    );
    assert.ok(app.includes('installKeymap()'), 'initKeyboard ставит lib/keymap-диспетчер');
    assert.ok(app.includes('GLOBAL_CONTEXT_ID'), 'app.ts регистрирует глобальный контекст');
  });

  it('main.ts поднимает клавиатуру через initKeyboard', () => {
    const main = SOURCES.get('main.ts');
    assert.ok(main !== undefined, 'есть main.ts');
    assert.ok(main.includes('initKeyboard()'), 'main.ts вызывает initKeyboard');
  });
});

describe('сторож: keyup — тоже только через диспетчер (хвост верификации acb882ac)', () => {
  it('вне инвентаря нет ни одного локального слушателя keyup', () => {
    const listed = new Map(LEGACY_KEYUP_SITES.map((site) => [site.file, site]));
    const offenders: string[] = [];
    for (const [rel, source] of SOURCES) {
      if (rel === KEYMAP_REL) continue;
      const count = countKeyupListeners(source);
      const entry = listed.get(rel);
      if (entry === undefined) {
        if (count > 0) offenders.push(`${rel} (${count} шт.)`);
        continue;
      }
      if (count !== entry.count) {
        offenders.push(
          `${rel}: в инвентаре ${entry.count}, в коде ${count} — обнови инвентарь ` +
            '(переведённый слушатель из списка убирают, новый — не добавляют)',
        );
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `отпускание клавиши выражается привязкой event: 'keyup'; белый список: ${offenders.join('; ')}`,
    );
  });

  it('в инвентаре keyup нет устаревших записей', () => {
    const stale: string[] = [];
    for (const site of LEGACY_KEYUP_SITES) {
      const source = SOURCES.get(site.file);
      if (source === undefined) {
        stale.push(`${site.file}: файла нет`);
        continue;
      }
      if (countKeyupListeners(source) === 0) {
        stale.push(`${site.file}: слушателей не осталось — убери из инвентаря`);
      }
    }
    assert.deepEqual(stale, [], `устаревшие записи белого списка: ${stale.join('; ')}`);
  });

  it('каждая запись инвентаря keyup обоснована', () => {
    for (const site of LEGACY_KEYUP_SITES) {
      assert.ok(site.reason.trim().length > 0, `${site.file}: обоснование не пустое`);
      assert.ok(site.count > 0, `${site.file}: число слушателей положительное`);
    }
  });

  it('счётчик keyup видит установку слушателя и не считает keydown', () => {
    const probe = [
      "target.addEventListener('keyup', onKeyupBubble);",
      "target.addEventListener?.('keyup', onKeyupCapture, true);",
      "target.addEventListener('keydown', onKeydown);",
    ].join('\n');
    assert.equal(countKeyupListeners(probe), 2, 'два keyup-слушателя, keydown не в счёт');
    assert.equal(countKeydownListeners(probe), 1);
  });
});

/**
 * Модули всплывающих слоёв, которые закрываются `Escape`. Открываясь, каждый
 * обязан зарегистрировать слой в общем реестре диспетчера (`pushKeyOverlay`):
 * иначе `Escape` забирает открытый раньше диалог, а приоритет между слоями
 * (поповер над меню, диалог поверх меню) не разрешается (ошибка 9ff6b606).
 * Диалог — такой же слой: он входит в реестр при показе и снимается при
 * закрытии, поэтому порядок открытия однозначен. Новый всплывающий слой
 * добавляется сюда и в реестр — второго механизма приоритетов ADR `b420b08c`
 * не допускает.
 *
 * Ограничение: законная привязка `Escape` в контексте диспетчера
 * (`defineKeyContext`/`pushKeyContext` — диалоговое поле, сплиттер) не
 * считается всплывающим слоем, и сторож не отличает её от «слоя, забывшего
 * регистрацию»: контекст — это команда в фокусе, а не стек открытых панелей.
 * Для новых панелей/поповеров/меню действует правило выше.
 */
const ESCAPE_OVERLAY_MODULES: readonly string[] = [
  'lib/dialog.ts',
  'lib/menu.ts',
  'lib/ui/popover.ts',
  'lib/suggest-dropdown.ts',
  'lib/image-zoom.ts',
  'lib/month-calendar.ts',
  'editor/comment-search.ts',
  'editor/markdown-field.ts',
  // Слои экранов (требование a5ebf4f1, задача e320c0ad): пикер сети и меню
  // переполнения вкладок ▾N закрываются тем же реестром, что меню и диалоги.
  'screens/tabs/picker.ts',
  // Активный жест перетаскивания облачка — тоже верхний слой: пока он идёт,
  // `Escape` принадлежит ему, а меню/диалог, открытые ДО начала жеста, тем же
  // нажатием не закрываются (элемент спеки 93644512, ошибка 43eb86a2). Слой
  // живёт ровно один жест; вместе с ним остаётся контекст-совместимость.
  'canvas/drag-cloud.ts',
];

describe('сторож: слои Escape — в общем диспетчере (ADR b420b08c)', () => {
  it('каждый всплывающий слой регистрирует Escape через keymap.pushKeyOverlay', () => {
    const offenders: string[] = [];
    for (const rel of ESCAPE_OVERLAY_MODULES) {
      const source = SOURCES.get(rel);
      if (source === undefined) {
        offenders.push(`${rel}: файла нет — обнови список слоёв`);
        continue;
      }
      if (!/pushKeyOverlay\s*\(/.test(source)) {
        offenders.push(`${rel}: слой Escape не зарегистрирован через pushKeyOverlay`);
      }
    }
    assert.deepEqual(offenders, [], offenders.join('; '));
  });

  it('диалог — слой реестра: закрывается через handleEscape, а не решает приоритет сам', () => {
    const dialog = SOURCES.get('lib/dialog.ts');
    assert.ok(dialog !== undefined, 'есть lib/dialog.ts');
    assert.ok(
      dialog.includes("id: 'dialog'") && dialog.includes('handleEscape'),
      'диалог регистрируется в реестре и спрашивает, его ли нажатие',
    );
    assert.ok(
      !/keyOverlaySnapshot|hasKeyOverlayAbove/.test(dialog),
      'снимок реестра в диалоге не используется — семантика одна (строгий LIFO)',
    );
  });

  it('модули не назначают onkeydown в обход диспетчера', () => {
    const offenders: string[] = [];
    for (const [rel, source] of SOURCES) {
      if (/(?:document|window)\s*\.\s*onkeydown\s*=/.test(source)) offenders.push(rel);
    }
    assert.deepEqual(
      offenders,
      [],
      `keydown ставится через диспетчер или объявленный инвентарь: ${offenders.join('; ')}`,
    );
  });

  it('второго реестра слоёв/приоритетов Escape в клиенте нет', () => {
    const offenders: string[] = [];
    for (const [rel, source] of SOURCES) {
      if (rel === KEYMAP_REL) continue;
      if (
        /pushEscapeLayer|escapeLayerSnapshot|hasEscapeLayerAbove|escape-layers|keyOverlaySnapshot|hasKeyOverlayAbove/.test(
          source,
        )
      ) {
        offenders.push(rel);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      'приоритет Escape разрешает только lib/keymap.ts (ADR b420b08c)',
    );
  });
});

/* ------------------------------------------------------------------ *
 * Ctrl+Tab и Alt+цифры — только записи реестра (задача f7a733e6).
 *
 * Правила, которых не было в этом стороже:
 *  • литерал готового сочетания `Ctrl+Tab`/`Ctrl+Shift+Tab`/`Alt+<цифра>`
 *    встречается только в записях реестра (`app.ts`, `lib/action-registry.ts`):
 *    сравнение `event.key === 'Ctrl+Tab'` в экране — перехват мимо реестра;
 *  • идентификаторы действий `tabs.container.*`/`tabs.switch.*` объявлены и
 *    привязаны только в реестре `app.ts` и контексте `lib/tab-containers.ts`.
 *
 * Сам перехват мимо реестра невозможен без локального `keydown`-слушателя —
 * это держит основная проверка инвентаря выше (белый список закрыт). Здесь
 * закрывается вторая лазейка: обработчик, который ловит сочетание по строке
 * клавиши на уже разрешённом слушателе.
 * ------------------------------------------------------------------ */

/** Готовое сочетание как литерал: `'Ctrl+Tab'`, `'Alt+3'`, `'Ctrl+Shift+Tab'`. */
const TAB_CHORD_LITERAL = /['"`](?:Ctrl\+Shift\+Tab|Ctrl\+Tab|Alt\+[1-9])['"`]/;

/** Файлы записей реестра: здесь литерал сочетания — объявление, не перехват. */
const TAB_CHORD_REGISTRY_FILES = new Set(['app.ts', 'lib/action-registry.ts']);

/** Нарушения правила «литерал Ctrl+Tab/Alt+цифры — только запись реестра». */
function tabChordLiteralProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, source] of sources) {
    if (TAB_CHORD_REGISTRY_FILES.has(rel)) continue;
    if (TAB_CHORD_LITERAL.test(stripSourceComments(source))) {
      problems.push(`${rel}: литерал Ctrl+Tab/Alt+цифры вне записи реестра`);
    }
  }
  return problems;
}

/** Действия навигации по вкладкам: id в объявлении реестра или привязке контекста. */
const TAB_ACTION_ID =
  /(?:id\s*:\s*|binding\(\s*)[`'"](tabs\.(?:container|switch)\.[A-Za-z0-9.${} +]+)[`'"]/g;

/** Файлы, где живут записи и привязки вкладок: реестр и контекст. */
const TAB_ACTION_FILES = new Set(['app.ts', 'lib/tab-containers.ts']);

/** Нарушения правила «действия вкладок — только реестр и контекст». */
function tabActionOwnerProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, source] of sources) {
    if (TAB_ACTION_FILES.has(rel)) continue;
    for (const match of stripSourceComments(source).matchAll(TAB_ACTION_ID)) {
      problems.push(
        `${rel}: действие ${match[1]!} — только реестр app.ts и контекст tab-containers`,
      );
    }
  }
  return problems;
}

describe('сторож: Ctrl+Tab и Alt+цифры — только записи реестра', () => {
  it('литерал сочетания живёт только в записях реестра', () => {
    const problems = tabChordLiteralProblems(SOURCES);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('действия вкладок объявлены и привязаны в реестре и контексте', () => {
    const problems = tabActionOwnerProblems(SOURCES);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('детекторы краснеют на ручном перехвате сочетания и на втором объявлении действия', () => {
    assert.deepEqual(
      tabChordLiteralProblems(
        new Map([
          ['app.ts', "defaultChords: ['Ctrl+Tab'],"],
          ['lib/action-registry.ts', "['tabs.switch.next', 'Ctrl+Shift+Tab'],"],
        ]),
      ),
      [],
    );
    assert.deepEqual(
      tabChordLiteralProblems(
        new Map([['screens/evil.ts', "if (event.key === 'Ctrl+Tab') cycle();"]]),
      ),
      ['screens/evil.ts: литерал Ctrl+Tab/Alt+цифры вне записи реестра'],
    );
    assert.deepEqual(
      tabChordLiteralProblems(new Map([['screens/evil.ts', "if (e.key === 'Alt+3') pick(3);"]])),
      ['screens/evil.ts: литерал Ctrl+Tab/Alt+цифры вне записи реестра'],
    );

    assert.deepEqual(
      tabActionOwnerProblems(
        new Map([
          ['app.ts', 'id: `tabs.container.${slot + 1}`,'],
          ['lib/tab-containers.ts', 'binding(`tabs.container.${slot + 1}`, run),'],
        ]),
      ),
      [],
    );
    assert.deepEqual(
      tabActionOwnerProblems(new Map([['screens/evil.ts', "binding('tabs.switch.next', run),"]])),
      [
        'screens/evil.ts: действие tabs.switch.next — только реестр app.ts и контекст tab-containers',
      ],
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
const SELF_SOURCE_SKELETON_HASH = 'fcb287a27be472e5';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'диспетчер владеет по одному слушателю на пару «тип × фаза»', hash: '0ef244381433b85c' },
  { name: 'счётчик фаз отличает capture-слушатель от bubble-слушателя', hash: '9b8c1134851ca1d2' },
  { name: 'вне инвентаря нет ни одного локального слушателя keydown', hash: '8e04ed7b8e0480f5' },
  { name: 'в инвентаре нет устаревших записей', hash: 'ab1453609b7e804c' },
  { name: 'каждая запись инвентаря обоснована', hash: '70526c1b6690393a' },
  { name: 'категория mechanism — только у временного capture-слушателя записи сочетания', hash: 'a2f25565f8dfbdb5' },
  { name: 'поля с действиями реестра не держат литеральных жестов (задача cd8aac0d)', hash: '6f87835569d14d23' },
  { name: 'app.ts не заводит собственный слушатель keydown', hash: '1fb99f299bdb5c58' },
  { name: 'main.ts поднимает клавиатуру через initKeyboard', hash: '7128d09e9305a8af' },
  { name: 'вне инвентаря нет ни одного локального слушателя keyup', hash: 'f36e465ecc9cadf7' },
  { name: 'в инвентаре keyup нет устаревших записей', hash: 'd209a6f43f34de9c' },
  { name: 'каждая запись инвентаря keyup обоснована', hash: '36c68b59a47aa14a' },
  { name: 'счётчик keyup видит установку слушателя и не считает keydown', hash: '9d67ee2da5b4f256' },
  { name: 'каждый всплывающий слой регистрирует Escape через keymap.pushKeyOverlay', hash: '5299a9550ef1efbe' },
  { name: 'диалог — слой реестра: закрывается через handleEscape, а не решает приоритет сам', hash: '321ad87901b51e71' },
  { name: 'модули не назначают onkeydown в обход диспетчера', hash: '6047cc2dbd33e3df' },
  { name: 'второго реестра слоёв/приоритетов Escape в клиенте нет', hash: '71e2dfa30dc54149' },
  { name: 'литерал сочетания живёт только в записях реестра', hash: '7525aaaa0131acf8' },
  { name: 'действия вкладок объявлены и привязаны в реестре и контексте', hash: '4a355144a85e1c82' },
  { name: 'детекторы краснеют на ручном перехвате сочетания и на втором объявлении действия', hash: '6247accc316dbff1' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-keymap-single-point.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
