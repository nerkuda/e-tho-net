/**
 * Редактор сочетаний клавиш — библиотечный модуль клиента (ТП «Редактор
 * сочетаний клавиш» `1efb393c`, ADR `2f920753`, элемент `2b84929e`, задача
 * `5d756190`, версия 0.17.1).
 *
 * **Роль.** Самостоятельный диалог настройки сочетаний ТОЛЬКО переназначаемых
 * действий реестра (`lib/action-registry.ts`): 38 действий в 7 предметных
 * группах. Своего перечня команд модуль не ведёт — единственный источник данных
 * реестр (ADR `be74c7f2`); таблица {@link EDITOR_GROUP_DEFS} задаёт ПОЛИТИКУ
 * показа (какие действия переназначаемы и в какой группе), а не команды:
 * id берутся из реестра, отсутствующая в реестре запись просто не показывается.
 * Значения сочетаний — слой настроек (`getKeymapOverrides`) через диспетчер
 * `lib/keymap.ts`.
 *
 * **Состав (решение заказчика 2026-11-28, второй визуальный срез).** Показаны
 * только переназначаемые действия: «Навигация по панелям», «Масштаб карты»,
 * три группы комментария (оформление; заголовки и блоки; строки и разделы),
 * «Вкладки активной области» и «Документ публикации». Стандартные сочетания
 * (буфер, F6 и панельный уровень, Ctrl+W/Tab сетей, конвенции полей, каркасы
 * диалогов/меню/полос/подсказок) и жесты (`gesture`: лупа, предпросмотр) в
 * диалог не выводятся — класса «стандартное» в модели нет, состав задаёт
 * таблица групп.
 *
 * **Строка.** Название действия и ОСНОВНАЯ комбинация; остальные варианты
 * набора — подстрока «также: …» (без повтора основной). Платформенный
 * модификатор — `Ctrl` на Windows/Linux, `Meta` на macOS (платформа приходит из
 * `etn.system.appInfo().platform`, renderer своего API платформы не имеет);
 * парная форма другого модификатора в «также» не дублируется. Цифровой блок и
 * знаки показываются человекочитаемо: `Ctrl+Num +`, `Ctrl+Num −`, `Ctrl++`,
 * `Ctrl+−`.
 *
 * **Замена — частичная.** Переопределение адресует ОСНОВНУЮ комбинацию (первую
 * в `defaultChords`); остальные варианты набора продолжают работать
 * (`keymap.chordsForAction`). Сброс строки удаляет запись и возвращает основную
 * к умолчанию (сам редактор `null` не пишет); `null` в существующей карте
 * читается как «основная снята, остальные работают» — решение третьего среза
 * 2026-11-28.
 *
 * **Поиск — по двум осям (требование `e3bfd7a2`, правка 2026-11-28).**
 * Подстрочный, без учёта регистра: слова запроса ищутся и в названии действия,
 * и в тексте действующих комбинаций — только тех, что видны в строке (основная
 * и «также» по {@link platformChords}; `Ctrl`/`Meta`/`Cmd` — один токен, форма
 * другой ОС тоже находится; порядок модификаторов в запросе не важен —
 * `Shift+Ctrl+P` ≡ `Ctrl+Shift+P`). Парные формы другой ОС и снятые двойники не
 * индексируются: после замены основной запрос прежним текстом даёт пусто. Все
 * слова обязательны, но каждое может найтись на любой оси. Это ТЕКСТОВЫЙ поиск,
 * а не режим записи сочетания.
 *
 * **Группы.** Заголовки групп крупнее строк примерно на 50%, с собственным
 * фоном; тело группы сдвинуто вправо — визуальная вложенность (CSS
 * `.shortcut-editor-group*`). Группы сворачиваемые; строятся общим компонентом
 * `lib/ui/collapsible.ts` (`collapsibleSection`): клик, Enter и Space на
 * заголовке (WAI-ARIA disclosure, требование `0f4d4571`), Ctrl+↑ на текущей
 * строке — свёртка её группы (стандарт `b6b2821d`). При непустом поиске группы
 * раскрываются, иначе совпадение было бы спрятано; после очистки запроса
 * прежняя свёрнутость возвращается.
 *
 * **Клавиатура.** Собственных обработчиков `keydown` нет (сторож
 * `guard-keymap-single-point`): полный набор списка (↑/↓, Home/End, PgUp/PgDn,
 * Enter) из поля поиска передаёт мост `lib/ui/search-nav.ts`, правила движения
 * и активации — ядро `lib/ui/nav-core.ts` через компонент `lib/ui/list.ts`
 * (требование `54334971`, сторож `guard-list-nav`). После клика по строке фокус
 * возвращается в поле поиска (кроме клика по заголовку группы: раскрывашка
 * владеет фокусом, иначе повторный Enter не переключил бы группу); навигационная
 * клавиша при фокусе вне поля тоже переводит фокус в поиск — маршрут набора
 * запроса не обрывается после `Tab`/клика по кнопке строки. Кнопка строки сама
 * владеет Enter/Space (общее правило вложенных контролов списка). После сброса
 * строки фокус возвращается в поиск — выключенная кнопка сброса иначе уронила бы
 * его в `body`.
 *
 * **A11y.** Поле поиска — `combobox` (`aria-expanded`, `aria-controls` на
 * список, `aria-autocomplete`), строки — `option` в `listbox`. Строка содержит
 * кнопки назначения и сброса — они достижимы `Tab`; заголовки групп —
 * фокусируемые раскрывашки (`aria-expanded`).
 *
 * **Локализация.** Названия действий — по i18n-ключам записи реестра
 * (`titleKey`), групп и служебных строк — из словаря (требования `9fbc6041`,
 * `238aa693`). Исключение — вкладки: терминология РАЗДЕЛЕНА по потребителю
 * (решение третьего среза 2026-11-28): реестр и палитра команд говорят
 * «контейнер», редактор — «активная область» (`EditorGroupDef.titles`).
 * Литеральных названий в модуле нет.
 *
 * **Ранний визуальный срез.** Компонента новая, члена коллекции «Эталонные
 * компоненты GUI» нет: до визуальной приёмки заказчиком решение не
 * размножается. Временная точка входа для среза — `app.ts`
 * (`?shortcut-editor=1`, глобальная `__openShortcutEditor`), удаляется
 * задачей `23dc28a6`.
 */

import { allActions, type RegisteredAction } from './action-registry.js';
import { showDialog } from './dialog.js';
import { div, span } from './dom.js';
import { etn } from './etn.js';
import { t, type MessageKey } from './i18n.js';
import { chordsForAction, getKeymapOverrides, type KeymapOverrides } from './keymap.js';
import { uiButton, iconButton } from './ui/button.js';
import { collapsibleSection, type CollapsibleSection } from './ui/collapsible.js';
import { emptyState } from './ui/empty-state.js';
import { fieldInput } from './ui/field.js';
import { renderIcon } from './ui/icon.js';
import { reconcileKeyed } from './ui/keyed-list.js';
import { createListNav, type ListNavAdapter, type ListNavHandle } from './ui/list.js';
import { footerErrorLine } from './ui/messages.js';
import { bindSearchNav } from './ui/search-nav.js';

/** Черновик карты переопределений: ключ — id действия, значение — сочетание. */
type DraftOverrides = Record<string, string | null>;

/** Платформа клиента — `process.platform` из main (`'darwin'`, `'win32'`, …). */
export type ClientPlatform = string;

/** Публичные опции публичного входа редактора. */
export interface ShortcutEditorOptions {
  /**
   * Запрос назначения сочетания для действия (кнопка строки или Enter на
   * текущей строке). Поведение записи подключает задача `665c4cca`.
   */
  onRequestCapture?: (actionId: string) => void;
  /**
   * Сохранение черновика. Поведение записи карты подключает задача
   * `665c4cca`; не задано — диалог просто закрывается (каркас).
   */
  onSave?: (draft: KeymapOverrides, close: () => void) => void;
}

/**
 * Группа показа редактора: политика состава (решение заказчика 2026-11-28).
 * `id` — ключ группы в `data-key` (`group:<id>`) и суффикс i18n-ключа названия;
 * `actions` — id записей реестра в порядке показа; `titles` — собственные
 * подписи строк, если терминология редактора отличается от терминологии
 * реестра (решение третьего среза 2026-11-28: вкладки — «активная область»,
 * а палитра команд и старый диалог остаются на «контейнере»).
 */
interface EditorGroupDef {
  readonly id: string;
  readonly titleKey: MessageKey;
  readonly actions: readonly string[];
  readonly titles?: Readonly<Record<string, MessageKey>>;
}

/**
 * Переназначаемые действия по группам — ИТОГОВЫЙ состав из решения заказчика
 * (2026-11-28): 38 действий, 7 групп. Порядок групп и строк — порядок показа.
 * Стандартные сочетания и жесты сюда не входят и в диалоге не появляются;
 * действие, отсутствующее в реестре (ранний экран, тестовая фикстура), строки
 * не даёт.
 */
export const EDITOR_GROUP_DEFS: readonly EditorGroupDef[] = Object.freeze([
  Object.freeze({
    id: 'panel-jumps',
    titleKey: 'shortcutEditor.group.panelJumps',
    actions: Object.freeze([
      'panel.jump.editor',
      'panel.jump.plex',
      'panel.jump.feed',
      'panel.jump.search',
      'panel.jump.filters',
    ]),
  }),
  Object.freeze({
    id: 'canvas-zoom',
    titleKey: 'shortcutEditor.group.canvasZoom',
    actions: Object.freeze(['canvas.zoomIn', 'canvas.zoomOut', 'canvas.zoomReset']),
  }),
  Object.freeze({
    id: 'comment-format',
    titleKey: 'shortcutEditor.group.commentFormat',
    actions: Object.freeze([
      'comment.bold',
      'comment.italic',
      'comment.underline',
      'comment.strike',
      'comment.inlineCode',
      'comment.highlight',
    ]),
  }),
  Object.freeze({
    id: 'comment-blocks',
    titleKey: 'shortcutEditor.group.commentBlocks',
    actions: Object.freeze([
      'comment.h1',
      'comment.h2',
      'comment.h3',
      'comment.bulletList',
      'comment.orderedList',
      'comment.taskList',
      'comment.blockquote',
      'comment.codeBlock',
    ]),
  }),
  Object.freeze({
    id: 'comment-lines',
    titleKey: 'shortcutEditor.group.commentLines',
    actions: Object.freeze([
      'comment.moveLineUp',
      'comment.moveLineDown',
      'comment.fold',
      'comment.unfold',
    ]),
  }),
  Object.freeze({
    id: 'tabs',
    titleKey: 'shortcutEditor.group.tabs',
    actions: Object.freeze([
      'tabs.container.1',
      'tabs.container.2',
      'tabs.container.3',
      'tabs.container.4',
      'tabs.container.5',
      'tabs.container.6',
      'tabs.container.7',
      'tabs.container.8',
      'tabs.container.9',
    ]),
    // Терминология РАЗДЕЛЕНА по потребителю (решение третьего среза
    // 2026-11-28): реестр и палитра команд говорят «контейнер», редактор —
    // «активная область». Поэтому подписи строк заданы здесь, а не в реестре.
    titles: Object.freeze({
      'tabs.container.1': 'shortcutEditor.tab.1',
      'tabs.container.2': 'shortcutEditor.tab.2',
      'tabs.container.3': 'shortcutEditor.tab.3',
      'tabs.container.4': 'shortcutEditor.tab.4',
      'tabs.container.5': 'shortcutEditor.tab.5',
      'tabs.container.6': 'shortcutEditor.tab.6',
      'tabs.container.7': 'shortcutEditor.tab.7',
      'tabs.container.8': 'shortcutEditor.tab.8',
      'tabs.container.9': 'shortcutEditor.tab.last',
    }),
  }),
  Object.freeze({
    id: 'publication-document',
    titleKey: 'shortcutEditor.group.publicationDocument',
    actions: Object.freeze([
      'publicationDocument.moveBlockUp',
      'publicationDocument.moveBlockDown',
      'publicationDocument.back',
    ]),
  }),
]);

/** Модель строки списка: действие реестра в текущем состоянии черновика. */
interface RowModel {
  readonly kind: 'row';
  /** Ключ keyed-сверки и DOM-адрес строки. */
  readonly key: string;
  readonly id: string;
  readonly title: string;
  /**
   * Готовый текст поиска: название и формы действующих комбинаций
   * (нормализованные, без учёта регистра). Поиск идёт по обеим осям
   * (требование `e3bfd7a2`, правка 2026-11-28).
   */
  readonly searchText: string;
  /** Основная действующая комбинация для показа; пустая строка — «не назначено». */
  readonly main: string;
  /** Остальные варианты набора («также») для показа — без основной. */
  readonly also: readonly string[];
  /** У действия есть пользовательское переопределение в черновике. */
  readonly custom: boolean;
  /** Группа строки — цель Ctrl+↑. */
  readonly groupKey: string;
}

/** Группа действий (в редакторе все группы одного уровня). */
interface GroupModel {
  readonly kind: 'group';
  readonly key: string;
  readonly title: string;
  readonly rows: readonly RowModel[];
}

/** Идентификатор списка в DOM — на него ссылается `aria-controls` поля. */
const LIST_ID = 'shortcut-editor-list';

/** Счётчик открытий: DOM-id строк уникальны между одновременно открытыми окнами. */
let editorSeq = 0;

/**
 * Последняя известная платформа клиента. Нужна для первого кадра: `appInfo` —
 * IPC, ответ приходит после открытия диалога; до ответа вид считается
 * «не-macOS» (Ctrl), после — диалог перерисовывается. Своего API платформы у
 * renderer нет (ошибка b0a80a89, решение 2026-11-28).
 */
let knownPlatform: ClientPlatform | null = null;

/**
 * Запросить платформу у main; отказ не ломает диалог (остаётся прежний вид).
 * Мост может быть ещё не поднят (ранний экран, тестовая среда без preload):
 * синхронный отказ прокси `window.etn` тоже уводит в «платформы нет».
 */
function loadPlatform(): Promise<ClientPlatform> {
  let pending: Promise<{ platform?: string }>;
  try {
    pending = etn.system.appInfo();
  } catch {
    return Promise.resolve(knownPlatform ?? '');
  }
  return pending
    .then((info) => {
      knownPlatform = info.platform ?? '';
      return knownPlatform;
    })
    .catch(() => knownPlatform ?? '');
}

/* ------------------------------------------------------------------ *
 * Показ сочетаний: платформенный модификатор, человекочитаемые клавиши.
 * ------------------------------------------------------------------ */

/** Порядок модификаторов в подписи: платформенный первым, Shift — у клавиши. */
const DISPLAY_MODIFIER_ORDER = ['Ctrl', 'Meta', 'Alt', 'Shift'] as const;

/** Человекочитаемые имена клавиш (остальные — как в каноническом виде). */
const KEY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  '=': '+',
  '-': '−',
  Add: 'Num +',
  Subtract: 'Num −',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
});

/** Разобрать каноническое сочетание на модификаторы и клавишу. */
function splitChord(chord: string): { mods: string[]; key: string } {
  const parts = chord.split('+');
  let key = parts.pop() ?? '';
  // Клавиша «+» даёт пустой последний токен (`Ctrl++`) — восстанавливаем её.
  if (key === '' && parts.length > 0) key = '+';
  return { mods: parts.filter((part) => part !== ''), key };
}

/** Ключ сравнения парных форм: `Ctrl` и `Meta` считаются одним модификатором. */
function neutralChord(chord: string): string {
  const { mods, key } = splitChord(chord);
  const neutral = mods
    .map((modifier) => (modifier === 'Ctrl' || modifier === 'Meta' ? 'MOD' : modifier))
    .sort()
    .join('+');
  return `${neutral}|${key}`;
}

/**
 * Парная форма другого модификатора: на Windows/Linux двойник `Ctrl` для
 * `Meta`-сочетания (и наоборот на macOS). Такие записи описывают ОДНО нажатие
 * на разных ОС — в подписи остаётся платформенная, вторая не дублируется.
 */
function hasOtherPlatformTwin(
  chord: string,
  chords: readonly string[],
  platform: ClientPlatform,
): boolean {
  const platformModifier = platform === 'darwin' ? 'Meta' : 'Ctrl';
  const foreignModifier = platform === 'darwin' ? 'Ctrl' : 'Meta';
  const { mods } = splitChord(chord);
  if (!mods.includes(foreignModifier) || mods.includes(platformModifier)) return false;
  const neutral = neutralChord(chord);
  return chords.some(
    (other) =>
      other !== chord &&
      neutralChord(other) === neutral &&
      splitChord(other).mods.includes(platformModifier),
  );
}

/**
 * Канонические сочетания без парных форм другой ОС (порядок сохранён).
 * `baseline` — полный набор действия: если переопределение заменило основную,
 * парная форма всё равно опознаётся по умолчанию (иначе `Meta+=` без `Ctrl+=`
 * в действующем наборе выглядел бы отдельной комбинацией).
 */
export function platformChords(
  chords: readonly string[],
  platform: ClientPlatform,
  baseline: readonly string[] = chords,
): readonly string[] {
  return chords.filter((chord) => !hasOtherPlatformTwin(chord, baseline, platform));
}

/**
 * Подпись одного сочетания: `Ctrl+Shift+=` → `Ctrl+Shift++`, `Ctrl+Add` →
 * `Ctrl+Num +`. Платформенный модификатор: на macOS `Meta` показывается как
 * `Cmd` (решение заказчика 2026-11-28 — модификатор по ОС клиента, не оба).
 */
export function formatChord(chord: string, platform: ClientPlatform): string {
  const { mods, key } = splitChord(chord);
  const prefix = DISPLAY_MODIFIER_ORDER.filter((modifier) => mods.includes(modifier))
    .map((modifier) => (platform === 'darwin' && modifier === 'Meta' ? 'Cmd' : modifier))
    .join('+');
  const label = KEY_LABELS[key] ?? key;
  return prefix === '' ? label : `${prefix}+${label}`;
}

/**
 * Подписи действующего набора: первая — основная, дальше «также». Парные формы
 * другой ОС (сверяются с полным набором умолчаний `baseline`) и повторы одной
 * подписи убираются.
 */
export function displayChords(
  chords: readonly string[],
  platform: ClientPlatform,
  baseline: readonly string[] = chords,
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chord of platformChords(chords, platform, baseline)) {
    const label = formatChord(chord, platform);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
}

/** Копия карты переопределений в изменяемый черновик. */
function copyOverrides(source: KeymapOverrides): DraftOverrides {
  const out: DraftOverrides = {};
  for (const [id, chord] of Object.entries(source)) out[id] = chord;
  return out;
}

/** Равны ли черновик и исходная карта (порядок ключей не важен). */
function sameDraft(a: Readonly<DraftOverrides>, b: Readonly<DraftOverrides>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

/**
 * Нормализация текста поиска: регистр и синонимы модификаторов. `Ctrl`, `Meta`,
 * `Cmd` и `Command` сводятся к одному токену, поэтому запрос находит
 * комбинацию в ОБЕИХ платформенных формах (решение заказчика 2026-11-28,
 * требование `e3bfd7a2`).
 */
function normalizeSearchText(text: string): string {
  return text.toLocaleLowerCase().replace(/command|control|cmd|meta/g, 'ctrl');
}

/**
 * Порядок модификаторов в нормализованном каноническом тексте поиска. Не
 * зависит от порядка записи в реестре: `Shift+Meta+P` даёт `ctrl+shift+p`, а не
 * `shift+ctrl+p` — иначе запрос `Ctrl+P` находил бы его подстрокой. Тот же
 * порядок применяется к слову запроса (`normalizeQueryWord`), поэтому порядок
 * модификаторов в запросе не важен.
 */
const SEARCH_MODIFIER_ORDER = ['ctrl', 'alt', 'shift'] as const;

/** Модификаторы, после нормализации синонимов: слово из них — сочетание. */
const CHORD_MODIFIERS: ReadonlySet<string> = new Set(SEARCH_MODIFIER_ORDER);

/** Нормализованный канонический текст сочетания диспетчера. */
function canonicalSearchChord(chord: string): string {
  const { mods, key } = splitChord(chord);
  const present = new Set(mods.map((modifier) => normalizeSearchText(modifier)));
  const ordered = SEARCH_MODIFIER_ORDER.filter((modifier) => present.has(modifier));
  return [...ordered, key.toLocaleLowerCase()].join('+');
}

/**
 * Тексты действующего набора для поиска: канонический текст и подпись ТОЛЬКО
 * тех сочетаний, которые видны в строке на платформе клиента —
 * {@link platformChords} отбрасывает парные формы другой ОС, сверяясь с полным
 * набором умолчаний `baseline`. Индексировать видимый набор ДРУГОЙ платформы
 * нельзя: её родные `Meta`-формы после нормализации снова дают `ctrl+…` и
 * возвращают снятую основную. Поэтому набор одной платформы достаточен — форма
 * другой ОС в запросе (`Cmd+Shift+P`, `Meta+Shift+P`) нормализуется в тот же
 * токен. Сырые сочетания скрытых форм не индексируются: после частичной замены
 * в наборе остаются `Meta`-двойники умолчаний, и запрос снятой основной
 * («Ctrl+=» после `zoomIn → Ctrl+M`) находил бы действие через них. Требование
 * `e3bfd7a2`.
 */
function chordSearchForms(
  chords: readonly string[],
  platform: ClientPlatform,
  baseline: readonly string[],
): string[] {
  const forms = new Set<string>();
  for (const chord of platformChords(chords, platform, baseline)) {
    // Канонический текст диспетчера (`Ctrl+Shift+=`) и подпись строки
    // (`Ctrl+Shift++`) — разные тексты одного сочетания; ищутся оба.
    forms.add(canonicalSearchChord(chord));
    forms.add(normalizeSearchText(formatChord(chord, platform)));
  }
  return [...forms];
}

/**
 * Нормализация слова запроса: слово, разбираемое как сочетание (все части до
 * последней — известные модификаторы), канонизируется теми же правилами, что и
 * индекс, — тогда `Shift+Ctrl+P` находит `Ctrl+Shift+P` (порядок модификаторов
 * у пользователя и в реестре разный, `app.ts` хранит `Shift+Meta+P`). Обычные
 * слова — названия — только приводятся к нижнему регистру: подстрочный поиск по
 * названиям не меняется.
 */
function normalizeQueryWord(word: string): string {
  const { mods } = splitChord(word);
  const isChord =
    mods.length > 0 && mods.every((modifier) => CHORD_MODIFIERS.has(normalizeSearchText(modifier)));
  return isChord ? canonicalSearchChord(word) : normalizeSearchText(word);
}

/** Слова запроса: подстрочный поиск без учёта регистра, все слова обязательны. */
function searchWords(query: string): string[] {
  const trimmed = query.trim().toLocaleLowerCase();
  return trimmed === '' ? [] : trimmed.split(/\s+/).map(normalizeQueryWord);
}

/**
 * Совпадает ли строка со всеми словами запроса. Строка поиска уже содержит
 * название и формы комбинаций — слово может найтись на любой оси, но все слова
 * обязательны («сохран enter» без такой пары даёт пусто).
 */
function matchesSearch(searchText: string, words: readonly string[]): boolean {
  return words.every((word) => searchText.includes(word));
}

/** Действующие сочетания действия по черновику — та же семантика, что у диспетчера. */
function draftChords(action: RegisteredAction, draft: Readonly<DraftOverrides>): readonly string[] {
  return chordsForAction(action.id, draft);
}

/** Модель строки действия. */
function rowModel(
  action: RegisteredAction,
  draft: Readonly<DraftOverrides>,
  platform: ClientPlatform,
  groupKey: string,
  titleKey: MessageKey,
): RowModel {
  const chords = draftChords(action, draft);
  const shown = displayChords(chords, platform, action.defaultChords);
  const [main, ...also] = shown;
  const title = t(titleKey);
  return {
    kind: 'row',
    key: `action:${action.id}`,
    id: action.id,
    title,
    searchText: [
      title.toLocaleLowerCase(),
      ...chordSearchForms(chords, platform, action.defaultChords),
    ].join(' '),
    main: main ?? '',
    also,
    custom: Object.prototype.hasOwnProperty.call(draft, action.id),
    groupKey,
  };
}

/**
 * Группы и строки списка по таблице {@link EDITOR_GROUP_DEFS}. Фильтр не
 * перегруппировывает строки, а пустые группы убирает; действие, которого нет в
 * реестре (тест/ранний экран), пропускается.
 */
function buildModel(
  query: string,
  draft: Readonly<DraftOverrides>,
  platform: ClientPlatform,
): { groups: GroupModel[]; rows: RowModel[] } {
  const words = searchWords(query);
  const registry = new Map(allActions().map((action) => [action.id, action]));
  const groups: GroupModel[] = [];
  const rows: RowModel[] = [];
  for (const def of EDITOR_GROUP_DEFS) {
    const groupKey = `group:${def.id}`;
    const groupRows: RowModel[] = [];
    for (const id of def.actions) {
      const action = registry.get(id);
      if (action === undefined) continue;
      const titleKey = def.titles?.[id] ?? (action.titleKey as MessageKey);
      const row = rowModel(action, draft, platform, groupKey, titleKey);
      if (!matchesSearch(row.searchText, words)) continue;
      groupRows.push(row);
    }
    if (groupRows.length === 0) continue;
    groups.push({
      kind: 'group',
      key: groupKey,
      title: t(def.titleKey),
      rows: groupRows,
    });
    rows.push(...groupRows);
  }
  return { groups, rows };
}

/**
 * Видимые строки для навигации: строки свёрнутых групп скрыты. При непустом
 * запросе группы раскрыты принудительно — показываем все совпадения.
 */
function visibleRowsOf(
  groups: readonly GroupModel[],
  collapsed: ReadonlySet<string>,
  filtering: boolean,
): RowModel[] {
  const out: RowModel[] = [];
  for (const group of groups) {
    if (!filtering && collapsed.has(group.key)) continue;
    out.push(...group.rows);
  }
  return out;
}

/** DOM-id строки для `aria-activedescendant` (уникален в документе). */
function optionId(seq: number, actionId: string): string {
  return `shortcut-editor-${seq}-option-${actionId}`;
}

/** Запись построенной группы: компонент, его постоянное тело и подпись. */
interface GroupRecord {
  readonly section: CollapsibleSection;
  readonly body: HTMLElement;
  readonly title: HTMLElement | null;
}

/**
 * Открыть редактор сочетаний клавиш (публичный вход модуля). Диалог
 * модальный, роль L с фиксированной высотой (требование `13464c39`).
 */
export function openShortcutEditor(options: ShortcutEditorOptions = {}): void {
  editorSeq += 1;
  const seq = editorSeq;
  const listId = `${LIST_ID}-${seq}`;
  const initial = copyOverrides(getKeymapOverrides());
  let draft: DraftOverrides = copyOverrides(initial);
  let query = '';
  let platform: ClientPlatform = knownPlatform ?? '';

  // Строка ошибки панели кнопок — требование 397c5a56: её покажет запись
  // черновика (задача 665c4cca), каркас уже отводит ей место в футере.
  const errorLine = footerErrorLine();

  const searchInput = fieldInput({
    placeholder: t('shortcutEditor.search'),
    ariaLabel: t('shortcutEditor.search'),
    onInput: (value) => {
      query = value;
      render();
    },
  });
  searchInput.setAttribute('role', 'combobox');
  searchInput.setAttribute('aria-expanded', 'true');
  searchInput.setAttribute('aria-autocomplete', 'list');
  searchInput.setAttribute('aria-controls', listId);
  searchInput.spellcheck = false;

  const searchRow = div('form-row');
  searchRow.append(searchInput);

  // Прокручиваемая область списка: `.admin-table-wrap` + `.list-dialog-body`
  // дают рамку и растяжение (существующие классы диалогов-списков).
  const scroll = div('admin-table-wrap');
  const list = div();
  list.id = listId;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('shortcutEditor.list'));
  const emptyHost = div();
  emptyHost.classList.add('hidden');
  scroll.append(list, emptyHost);

  const body = div('list-dialog-body');
  body.append(searchRow, scroll);

  /** Видимые строки текущей отрисовки — вход навигации списка. */
  let visibleRows: RowModel[] = [];
  /** Группы последней отрисовки — для пересчёта видимых строк при сворачивании. */
  let lastGroups: readonly GroupModel[] = [];
  /** Строки по id — для `elementOf` и обработки клика. */
  const rowsById = new Map<string, RowModel>();
  /** Свёрнутые группы (ключи `group:<id>`). */
  const collapsedGroups = new Set<string>();
  /** Записи групп: корень секции → компонент, тело и узел подписи. */
  const groupRecords = new WeakMap<HTMLElement, GroupRecord>();

  const rowNodeId = (row: RowModel): string => optionId(seq, row.id);

  const elementOfRow = (row: RowModel): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="${row.key}"]`);

  const groupNode = (key: string): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="${key}"]`);

  const recordOf = (key: string): GroupRecord | null => {
    const node = groupNode(key);
    return node === null ? null : (groupRecords.get(node) ?? null);
  };

  /**
   * Привести тела групп к состоянию «свёрнуто/развёрнуто». При непустом
   * поиске группы раскрываются (иначе совпадение спрятано), при пустом —
   * возвращается свёрнутость, выбранная пользователем.
   */
  const applyExpansion = (groups: readonly GroupModel[], filtering: boolean): void => {
    for (const group of groups) {
      const record = recordOf(group.key);
      if (record === null) continue;
      const wantCollapsed = !filtering && collapsedGroups.has(group.key);
      if (record.section.collapsed() !== wantCollapsed) record.section.setCollapsed(wantCollapsed);
    }
  };

  /** Пересчитать видимые строки после сворачивания и переприменить выделение. */
  const syncVisibleRows = (): void => {
    visibleRows = visibleRowsOf(lastGroups, collapsedGroups, query.trim() !== '');
    rowsById.clear();
    for (const row of visibleRows) rowsById.set(row.id, row);
    nav.refresh();
  };

  /** Свернуть/развернуть группу программно (Ctrl+↑ на строке, клик по заголовку). */
  const setGroupCollapsed = (key: string, collapsed: boolean): void => {
    if (collapsed) collapsedGroups.add(key);
    else collapsedGroups.delete(key);
    const record = recordOf(key);
    if (record !== null && record.section.collapsed() !== collapsed) {
      record.section.setCollapsed(collapsed);
    }
    syncVisibleRows();
  };

  const adapter: ListNavAdapter<RowModel> = {
    entries: () => visibleRows,
    tokenOf: (row) => row.id,
    elementOf: (row) => elementOfRow(row),
    applyHighlight: (row) => {
      for (const node of list.querySelectorAll<HTMLElement>('.shortcut-editor-row')) {
        const isCurrent = row !== null && node.getAttribute('data-key') === row.key;
        node.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
        node.classList.toggle('is-current', isCurrent);
      }
      if (row === null) searchInput.removeAttribute('aria-activedescendant');
      else searchInput.setAttribute('aria-activedescendant', rowNodeId(row));
    },
    // Фокус остаётся в поле поиска: набор запроса продолжается, а текущая
    // строка видна и объявлена `aria-activedescendant`. Исключение — фокус на
    // заголовке группы: это фокусируемая раскрывашка (WAI-ARIA disclosure), и
    // навигация не должна вытягивать фокус из неё в поиск — иначе повторный
    // Enter/Space уже не переключит группу.
    focus: () => {
      if (document.activeElement?.closest('.group-header') != null) return;
      searchInput.focus();
    },
    onActivate: (row) => options.onRequestCapture?.(row.id),
    onNavKey: () => {
      // Навигационная клавиша обработана при фокусе вне поля (заголовок группы,
      // кнопка строки): маршрут набора запроса продолжается в поиске.
      searchInput.focus();
    },
    onClick: (target) => {
      const node = target.closest<HTMLElement>('[data-key]');
      if (node === null) return;
      const key = node.getAttribute('data-key') ?? '';
      if (!key.startsWith('action:')) return;
      const row = rowsById.get(key.replace(/^action:/, ''));
      if (row !== undefined) nav.setCurrent(row);
      // Фокус после клика по строке возвращается в поле поиска (решение
      // 2026-11-28): div строки не фокусируем, иначе `focusout` снял бы контекст
      // списка и стрелки умирали бы. Заголовок группы — фокусируемая
      // раскрывашка, у неё фокус не отнимаем; вложенная кнопка (назначить,
      // сбросить) владеет фокусом сама.
      if (target.closest('.group-header') !== null) return;
      if (target.closest('button') !== null) return;
      searchInput.focus();
    },
    onCollapse: (row, collapsed) => {
      // Свёртка: текущая строка всегда в раскрытой группе, поэтому Ctrl+↑
      // сворачивает её группу (как свёрнутость узла дерева, стандарт b6b2821d).
      // Развернуть строкой нельзя — раскрытие делает заголовок группы
      // (клавиатурный disclosure `collapsibleSection`): событие не перехватываем.
      if (!collapsed) return false;
      // Во время поиска группы раскрыты принудительно (требование c089b880):
      // свёртка спрятала бы найденные строки, оставив навигацию по невидимым
      // узлам и `aria-activedescendant` на отсутствующем элементе. Заголовок в
      // этом режиме ведёт себя так же — отказываем, как и он.
      if (query.trim() !== '') return false;
      if (collapsedGroups.has(row.groupKey)) return false;
      setGroupCollapsed(row.groupKey, true);
      return true;
    },
  };

  const nav: ListNavHandle<RowModel> = createListNav<RowModel>(
    scroll as unknown as HTMLElement,
    adapter,
  );

  /** Построить сворачиваемую группу на общем компоненте `collapsibleSection`. */
  const createGroupSection = (group: GroupModel): HTMLElement => {
    // Телом владеем мы: компонент только показывает/прячет этот узел, поэтому
    // строки не пересоздаются при повторном раскрытии (черновик и фокус целы).
    const bodyBox = div('shortcut-editor-group-body');
    // Ссылка на компонент для `onToggle`: во время поиска свёртка заголовка
    // не должна прятать найденные строки, поэтому она сразу отменяется.
    const sectionRef: { current: CollapsibleSection | null } = { current: null };
    const section = collapsibleSection({
      id: group.key,
      title: group.title,
      getCollapsed: () => collapsedGroups.has(group.key),
      onToggle: (collapsed) => {
        // Во время поиска совпадения всех групп обязаны быть видны: заголовок
        // остаётся раскрывашкой, но свёртка не прячет найденные строки.
        if (query.trim() !== '') {
          if (collapsed) sectionRef.current?.setCollapsed(false);
          return;
        }
        if (collapsed) collapsedGroups.add(group.key);
        else collapsedGroups.delete(group.key);
        syncVisibleRows();
      },
      classes: {
        root: 'shortcut-editor-group',
        header: 'group-header',
        title: 'group-title',
        caret: 'group-caret',
        body: 'shortcut-editor-group-body',
      },
      body: bodyBox,
    });
    sectionRef.current = section;
    // Заголовок-раскрывашка — в Tab: Enter/Space сворачивает и разворачивает
    // группу (WAI-ARIA disclosure, прецедент `editor/group.ts`, задача 9f500b76).
    section.header.tabIndex = 0;
    section.root.setAttribute('role', 'group');
    section.root.setAttribute('aria-label', group.title);
    groupRecords.set(section.root, {
      section,
      body: bodyBox,
      title: section.header.querySelector<HTMLElement>('.group-title'),
    });
    return section.root;
  };

  const updateGroupNode = (node: HTMLElement, group: GroupModel): void => {
    const record = groupRecords.get(node);
    if (record === undefined) return;
    if (record.title !== null) record.title.textContent = group.title;
    node.setAttribute('aria-label', group.title);
  };

  /** Наполнить тело группы строками действий. */
  const renderGroupBody = (group: GroupModel, node: HTMLElement): void => {
    const record = groupRecords.get(node);
    if (record === undefined) return;
    reconcileKeyed<RowModel>(record.body, group.rows, {
      key: (row) => row.key,
      build: (row) => renderRow(row),
      update: (rowNode, row) => updateRowNode(rowNode, row),
      equals: () => false,
    });
  };

  const renderRow = (row: RowModel): HTMLElement => {
    const node = div('form-row shortcut-editor-row');
    // `data-key` строке ставит `reconcileKeyed` по ключу модели — вручную не
    // дублируем, чтобы адрес строки задавался одним местом.
    node.dataset['custom'] = row.custom ? 'true' : 'false';
    node.id = rowNodeId(row);
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');

    const title = span(row.title, 'shortcut-editor-title');
    title.dataset['title'] = '';
    title.title = row.title;
    node.append(title);

    // Колонка сочетаний: основная комбинация и подстрока «также: …».
    const chords = div('shortcut-editor-chords');
    const main = span('', 'shortcut-editor-chord');
    main.dataset['chords'] = '';
    const also = span('', 'shortcut-editor-also');
    also.dataset['also'] = '';
    chords.append(main, also);
    node.append(chords);

    const record = uiButton({
      label: t('shortcutEditor.record'),
      role: 'secondary',
      size: 's',
      onClick: () => options.onRequestCapture?.(row.id),
    });
    record.dataset['record'] = row.id;
    const reset = iconButton({
      icon: renderIcon('rotate-ccw'),
      title: t('shortcutEditor.resetRow'),
      role: 'ghost',
      size: 's',
      disabled: !row.custom,
      onClick: () => {
        if (!Object.prototype.hasOwnProperty.call(draft, row.id)) return;
        delete draft[row.id];
        render();
        // Кнопка сброса после перерисовки выключена, а сфокусированный
        // disabled-элемент теряет фокус (он уходит в body). Возвращаем фокус в
        // поле поиска — клавиатурный маршрут диалога продолжается оттуда
        // (замечание верификатора по кругу 1).
        searchInput.focus();
      },
    });
    reset.dataset['reset'] = row.id;
    node.append(record, reset);

    updateChords(chords, row);
    return node;
  };

  /**
   * Текст сочетаний: основная — «не назначено» приглушено, пользовательская
   * жирным; остальные варианты набора — подстрокой «также: …».
   */
  function updateChords(chords: HTMLElement, row: RowModel): void {
    const main = chords.querySelector<HTMLElement>('[data-chords]');
    if (main !== null) {
      main.textContent = row.main === '' ? t('shortcutEditor.chord.none') : row.main;
      main.classList.toggle('muted', row.main === '');
      main.classList.toggle('shortcut-editor-chord--custom', row.custom);
    }
    const also = chords.querySelector<HTMLElement>('[data-also]');
    if (also !== null) {
      const text =
        row.also.length === 0 ? '' : `${t('shortcutEditor.also')} ${row.also.join(', ')}`;
      also.textContent = text;
      also.hidden = text === '';
      also.title = text;
    }
  }

  const updateRowNode = (node: HTMLElement, row: RowModel): void => {
    node.dataset['custom'] = row.custom ? 'true' : 'false';
    const title = node.querySelector<HTMLElement>('[data-title]');
    if (title !== null) {
      title.textContent = row.title;
      title.title = row.title;
    }
    const chords = node.querySelector<HTMLElement>('.shortcut-editor-chords');
    if (chords !== null) updateChords(chords, row);
    const record = node.querySelector<HTMLButtonElement>('[data-record]');
    if (record !== null) record.textContent = t('shortcutEditor.record');
    const reset = node.querySelector<HTMLButtonElement>('[data-reset]');
    if (reset !== null) {
      reset.disabled = !row.custom;
      const resetTitle = t('shortcutEditor.resetRow');
      reset.title = resetTitle;
      reset.setAttribute('aria-label', resetTitle);
    }
    node.setAttribute('aria-selected', 'false');
  };

  function currentRow(): RowModel | null {
    return nav.current();
  }

  function render(): void {
    const model = buildModel(query, draft, platform);
    lastGroups = model.groups;
    reconcileKeyed<GroupModel>(list, model.groups, {
      key: (group) => group.key,
      build: (group) => createGroupSection(group),
      update: (node, group) => updateGroupNode(node, group),
      // Подпись группы зависит от языка, строка — от черновика: структурного
      // равенства недостаточно (прецедент старого диалога).
      equals: () => false,
    });
    for (const group of model.groups) {
      const node = groupNode(group.key);
      if (node !== null) renderGroupBody(group, node);
    }
    const filtering = query.trim() !== '';
    // При поиске все совпадения обязаны быть видны — группы раскрываем.
    applyExpansion(model.groups, filtering);
    visibleRows = visibleRowsOf(model.groups, collapsedGroups, filtering);
    rowsById.clear();
    for (const row of visibleRows) rowsById.set(row.id, row);

    searchInput.setAttribute('aria-expanded', visibleRows.length > 0 ? 'true' : 'false');
    if (visibleRows.length === 0) {
      emptyHost.classList.remove('hidden');
      emptyHost.replaceChildren(
        emptyState({
          title: t('shortcutEditor.emptyTitle'),
          hint: t('shortcutEditor.emptyHint'),
        }),
      );
    } else {
      emptyHost.classList.add('hidden');
      emptyHost.replaceChildren();
    }

    const before = currentRow();
    nav.refresh();
    if (visibleRows.length > 0 && nav.current() === null) {
      const target =
        (before !== null ? visibleRows.find((row) => row.id === before.id) : undefined) ??
        visibleRows[0];
      nav.setCurrent(target ?? null);
    }
  }

  const unbindSearchNav = bindSearchNav(searchInput, {
    handleKey: (key, modifiers) => nav.handleKey(key, modifiers),
  });

  const saveDraft = (close: () => void): void => {
    if (options.onSave === undefined) {
      close();
      return;
    }
    options.onSave({ ...draft }, close);
  };

  showDialog({
    title: () => t('shortcutEditor.title'),
    size: 'l',
    fixedHeight: true,
    body,
    footerError: errorLine,
    buttons: [
      {
        label: () => t('shortcutEditor.resetAll'),
        keepOpen: true,
        onClick: () => {
          draft = {};
          render();
        },
      },
      { label: () => t('actions.cancel') },
      {
        label: () => t('actions.save'),
        primary: true,
        keepOpen: true,
        onClick: (close) => saveDraft(close),
      },
    ],
    dirty: {
      isDirty: () => !sameDraft(draft, initial),
      save: (close) => saveDraft(close),
    },
    onLangChange: () => {
      searchInput.placeholder = t('shortcutEditor.search');
      searchInput.setAttribute('aria-label', t('shortcutEditor.search'));
      list.setAttribute('aria-label', t('shortcutEditor.list'));
      render();
    },
    onClose: () => {
      closed = true;
      unbindSearchNav();
      nav.destroy();
    },
  });

  // Платформа приходит из main уже после первого кадра: до ответа показываем
  // Ctrl-форму, после — перерисовываем на платформенную (Meta на macOS).
  let closed = false;
  void loadPlatform().then((value) => {
    if (closed || value === '' || value === platform) return;
    platform = value;
    render();
  });

  render();
  // Начальный фокус каркас ставит в первое текстовое поле — поиск.
  searchInput.focus();
}
