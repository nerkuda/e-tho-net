/**
 * Фасад иконок дизайн-системы (задача 6d8db38b, ADR bd224643, требование
 * e52d249e, компонент lib/ui f3979068).
 *
 * Единственная точка доступа клиента к иконочной библиотеке **Lucide** (ISC):
 * рендер значка, каталог имён библиотеки и поиск по каталогу, применение
 * размера/цвета/толщины. Значки обвязки — tree-shake-абельные именованные
 * импорты `lucide` (см. `CHROME_ICONS`); полный каталог для вкладки выбора
 * иконки достаётся лениво (`loadIconCatalog`), в bundle, без CDN.
 *
 * Правила (ADR bd224643): прямой импорт `lucide` вне этого фасада запрещён;
 * собственные inline-SVG-значки обвязки вне фасада не заводят; эмодзи-иконки
 * пользовательского контента (мысли/типы) и картинки-иконки не сюда.
 *
 * Цвет значка — `currentColor` (наследует цвет хоста), толщина — атрибут.
 */

import type { IconNode, Icons } from 'lucide';
import { ICON_LIBRARY_ALIASES } from '@etn/shared';
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  AtSign,
  Bold,
  BookOpen,
  Calendar,
  CalendarDays,
  Camera,
  CheckCheck,
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  ClipboardCopy,
  ClipboardPaste,
  Code,
  Copy,
  Crosshair,
  Download,
  Ellipsis,
  Eraser,
  ExternalLink,
  Filter,
  Hash,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Indent,
  IndentDecrease,
  Italic,
  Layers,
  Link,
  List,
  ListOrdered,
  ListTodo,
  ListTree,
  Loader,
  Menu,
  Maximize,
  MessageSquareCode,
  Minus,
  Network,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  Plus,
  Replace,
  RotateCcw,
  Save,
  Scissors,
  Search,
  Settings,
  SkipBack,
  SkipForward,
  Split,
  Square,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  ToggleLeft,
  Trash2,
  TriangleAlert,
  Type,
  Underline,
  Undo2,
  User,
  Video,
  Waypoints,
  X,
} from 'lucide';

/** Класс значка обвязки: раскладка/цвет наследуются от хоста (`styles/layout.css`). */
export const ICON_CLASS = 'icon';

/** Имена значков обвязки клиента (kebab-case). */
export type IconName =
  | 'network'
  | 'settings'
  // Кнопки оформления мысли/связи/типа (задача 54fa326b): палитра вместо
  // шестерёнки — шестерёнка остаётся за настоящими настройками.
  | 'palette'
  | 'user'
  | 'menu'
  | 'chevron-down'
  // Группы дат ленты «Дневника»: «Развернуть все» — двойной шеврон вниз,
  // «Свернуть все» — двойной шеврон вверх.
  | 'chevrons-down'
  | 'chevrons-up'
  | 'arrow-left'
  | 'search'
  | 'alert'
  | 'x'
  // Переключатель видов (lucide): карта мыслей, дерево структур, хроника.
  | 'mindmap'
  | 'tree'
  | 'calendar-month'
  | 'activity'
  | 'plus'
  | 'trash'
  // Возврат из корзины (ошибка 009784ad): lucide «undo-2».
  | 'undo'
  | 'layers'
  | 'loader'
  | 'filter'
  // Команды модального чек-листа пикера (ошибка bd8b78a0): «Очистить»,
  // «Пометить все», «Вернуть умолчания».
  | 'eraser'
  | 'check-check'
  | 'rotate-ccw'
  // Строка сохранённых отборов (задача 2ebe4206): дискета и копия.
  | 'save'
  | 'copy'
  // Виды значения свойства (задача 6ebde54e): строка, число, дата, да/нет, URL,
  // ссылка на мысль.
  | 'value-text'
  | 'value-number'
  | 'value-date'
  | 'value-bool'
  | 'value-url'
  | 'value-ref'
  // Кросс-сетевая ссылка (задача 7849008a) и ссылка на публикацию
  // (задача 3275fd8d).
  | 'value-cross-network-ref'
  | 'value-publication'
  // Шапка рабочей области публикации (задача b51dbca4): экспорт и
  // разворот/сворачивание панели оглавления.
  | 'download'
  | 'panel-left-open'
  | 'panel-left-close'
  // Значки команд поля комментария (0.12.1, задача 3d6f98cb, ТП1): тулбар и
  // контекстное меню. Внутристрочные, блочные и команды уровня поля.
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'highlight'
  | 'inline-code'
  | 'list-bullet'
  | 'list-ordered'
  | 'list-task'
  | 'indent'
  | 'outdent'
  | 'heading-1'
  | 'heading-2'
  | 'heading-3'
  | 'quote'
  | 'code-block'
  | 'table'
  | 'separator'
  | 'html-comment'
  | 'cut'
  | 'paste'
  | 'copy-text'
  | 'split'
  | 'ellipsis'
  // Значки команд поля комментария (0.12.1, задача 3d6f98cb, ТП1): поиск
  // («следующее»/«предыдущее»), перемещение строки и «замена» — команды
  // поля: контекстное меню и панель поиска.
  | 'arrow-up'
  | 'arrow-down'
  | 'replace'
  // Смена ссылки трансклюзии (0.12.1, задача f72a9134, ТП2).
  | 'link-edit'
  // Команды контекстного меню блока трансклюзии (0.12.1, задача 955478e8,
  // ТП2): «Редактировать», «Изменить ссылку», «Открыть ссылку», «В фокус»,
  // «Копировать», «Копировать ID».
  | 'pencil'
  | 'external-link'
  | 'focus'
  | 'hash'
  // Кнопки таймлапса (0.18.1, задача ff013396, ревизия 6): Play/Square —
  // «Старт»/«Стоп», SkipBack/SkipForward — к началу/концу шкалы, Video —
  // переключатель записи ролика, Maximize — «Вписать сеть», Camera — кнопка
  // «Сделать скриншот» (волна 24, требование 44ab45ce).
  | 'play'
  | 'stop'
  | 'skip-back'
  | 'skip-forward'
  | 'video'
  | 'maximize'
  | 'camera';

/**
 * Значки обвязки: kebab-имя проекта → узел Lucide (`IconNode`). Именованные
 * импорты tree-shake-аются — в bundle попадают только использованные значки.
 */
const CHROME_ICONS: Record<IconName, IconNode> = {
  network: Network,
  settings: Settings,
  palette: Palette,
  user: User,
  menu: Menu,
  'chevron-down': ChevronDown,
  'chevrons-down': ChevronsDown,
  'chevrons-up': ChevronsUp,
  'arrow-left': ArrowLeft,
  search: Search,
  alert: TriangleAlert,
  x: X,
  mindmap: Waypoints,
  tree: ListTree,
  'calendar-month': CalendarDays,
  activity: Activity,
  plus: Plus,
  trash: Trash2,
  undo: Undo2,
  layers: Layers,
  loader: Loader,
  filter: Filter,
  eraser: Eraser,
  'check-check': CheckCheck,
  'rotate-ccw': RotateCcw,
  save: Save,
  copy: Copy,
  'value-text': Type,
  'value-number': Hash,
  'value-date': Calendar,
  'value-bool': ToggleLeft,
  'value-url': Link,
  'value-ref': AtSign,
  'value-cross-network-ref': ExternalLink,
  'value-publication': BookOpen,
  download: Download,
  'panel-left-open': PanelLeftOpen,
  'panel-left-close': PanelLeftClose,
  // Команды поля комментария (0.12.1, задача 3d6f98cb, ТП1).
  bold: Bold,
  italic: Italic,
  underline: Underline,
  strikethrough: Strikethrough,
  highlight: Highlighter,
  'inline-code': Code,
  'list-bullet': List,
  'list-ordered': ListOrdered,
  'list-task': ListTodo,
  indent: Indent,
  outdent: IndentDecrease,
  'heading-1': Heading1,
  'heading-2': Heading2,
  'heading-3': Heading3,
  quote: TextQuote,
  'code-block': SquareCode,
  table: Table,
  separator: Minus,
  'html-comment': MessageSquareCode,
  cut: Scissors,
  paste: ClipboardPaste,
  'copy-text': ClipboardCopy,
  split: Split,
  ellipsis: Ellipsis,
  // Команды поля комментария: поиск, перемещение строки, «замена» (0.12.1).
  'arrow-up': ArrowUp,
  'arrow-down': ArrowDown,
  replace: Replace,
  // Смена ссылки трансклюзии (0.12.1, задача f72a9134).
  'link-edit': Pencil,
  // Команды контекстного меню блока трансклюзии (0.12.1, задача 955478e8).
  pencil: Pencil,
  'external-link': ExternalLink,
  focus: Crosshair,
  hash: Hash,
  play: Play,
  stop: Square,
  'skip-back': SkipBack,
  'skip-forward': SkipForward,
  video: Video,
  maximize: Maximize,
  camera: Camera,
};

/** Имена значков обвязки — каталог в порядке объявления. */
export const ICON_NAMES: readonly IconName[] = Object.keys(CHROME_ICONS) as IconName[];

/** Параметры рендера значка (значения по умолчанию — для значков обвязки). */
export interface IconOptions {
  /** Сторона значка в px (по умолчанию 16). */
  size?: number;
  /** Цвет штриха (по умолчанию `currentColor` — наследует цвет хоста). */
  color?: string;
  /** Толщина штриха (по умолчанию 2). */
  strokeWidth?: number;
  /** Дополнительные классы к `ICON_CLASS`. */
  className?: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Экранирование значения атрибута при сборке статической SVG-разметки. */
function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Сериализует узел Lucide во внутреннюю SVG-разметку. Данные библиотеки
 * доверенные (статические), значения атрибутов всё равно экранируются.
 */
function serializeIconNode(node: IconNode): string {
  let markup = '';
  for (const [tag, attrs] of node) {
    let attrText = '';
    for (const [name, value] of Object.entries(attrs)) {
      attrText += ` ${name}="${escapeAttr(String(value))}"`;
    }
    markup += `<${tag}${attrText}/>`;
  }
  return markup;
}

/**
 * Собирает `<svg>` из узла Lucide с применением параметров оформления.
 * Разметка строится из доверенных данных библиотеки, пользовательский ввод
 * сюда не попадает.
 */
export function renderIconNode(node: IconNode, options: IconOptions = {}): SVGSVGElement {
  const size = options.size ?? 16;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.classList.add(ICON_CLASS);
  if (options.className !== undefined && options.className !== '') {
    svg.classList.add(options.className);
  }
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', options.color ?? 'currentColor');
  svg.setAttribute('stroke-width', String(options.strokeWidth ?? 2));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = serializeIconNode(node);
  return svg;
}

/** Рисует значок обвязки по имени с параметрами оформления. */
export function renderIcon(name: IconName, options: IconOptions = {}): SVGSVGElement {
  return renderIconNode(CHROME_ICONS[name], options);
}

/**
 * Совместимый API значков обвязки: `<svg>` со стороной `size` px и классом
 * `icon`. Цвет наследуется через `currentColor`.
 */
export function svgIcon(name: IconName, size = 16): SVGSVGElement {
  return renderIcon(name, { size });
}

/**
 * Сериализует значок фасада в автономную SVG-разметку для растрового кэша
 * (экспорт таймлапса, задача de752e56, ОВ10 вариант А): клон получает `xmlns`
 * и размер 64×64, вычисленные цвета (включая `currentColor` и `var(...)`
 * инлайн-стилей) переносятся явными атрибутами — в автономном изображении
 * переменные страницы недоступны.
 */
export function serializeIconForRaster(svg: SVGSVGElement): string {
  try {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', SVG_NS);
    clone.setAttribute('width', '64');
    clone.setAttribute('height', '64');
    const origNodes: Element[] = [svg, ...Array.from(svg.querySelectorAll('*'))];
    const cloneNodes: Element[] = [clone, ...Array.from(clone.querySelectorAll('*'))];
    for (let i = 0; i < origNodes.length; i += 1) {
      const orig = origNodes[i];
      const target = cloneNodes[i];
      if (orig === undefined || target === undefined) continue;
      const cs = getComputedStyle(orig);
      const stroke = cs.stroke;
      if (stroke !== '') target.setAttribute('stroke', stroke);
      const fill = cs.fill;
      if (fill !== '') target.setAttribute('fill', fill);
      if (cs.color !== '') target.setAttribute('color', cs.color);
      const inline = target.getAttribute('style');
      if (inline !== null && inline.includes('var(')) target.removeAttribute('style');
    }
    return new XMLSerializer().serializeToString(clone);
  } catch {
    return '';
  }
}

/** Проверка, что строка — имя значка обвязки. */
export function isIconName(value: string): value is IconName {
  return Object.prototype.hasOwnProperty.call(CHROME_ICONS, value);
}

export interface IconCatalog {
  /** Отсортированные kebab-имена всех значков библиотеки. */
  readonly names: readonly string[];
  /** Узел значка по kebab-имени; `null` — имени нет в каталоге. */
  node(name: string): IconNode | null;
}

/** PascalCase-экспорт Lucide → kebab-имя каталога (`CalendarDays` → `calendar-days`). */
export function iconNameFromExport(exportName: string): string {
  return exportName
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([a-zA-Z])([0-9])/g, '$1-$2')
    .toLowerCase();
}

/**
 * Строит каталог из набора экспортов Lucide: kebab-имена, дедупликация
 * алиасов (одна и та же геометрия под разными именами — один значок),
 * сортировка по имени.
 */
export function buildIconCatalog(icons: Icons): IconCatalog {
  const byNode = new Map<IconNode, string>();
  for (const [exportName, node] of Object.entries(icons)) {
    if (!byNode.has(node)) byNode.set(node, iconNameFromExport(exportName));
  }
  const names = [...byNode.values()].sort((a, b) => a.localeCompare(b));
  const byName = new Map<string, IconNode>();
  for (const [node, name] of byNode) {
    if (!byName.has(name)) byName.set(name, node);
  }
  return {
    names,
    node: (name: string): IconNode | null => byName.get(name) ?? null,
  };
}

let catalogPromise: Promise<IconCatalog> | null = null;

/**
 * Лениво загружает полный каталог значков библиотеки (для вкладки выбора
 * иконки). Результат кешируется; значки в поставке, сетевых запросов нет.
 */
export function loadIconCatalog(): Promise<IconCatalog> {
  catalogPromise ??= import('lucide').then((mod) => buildIconCatalog(mod.icons as Icons));
  return catalogPromise;
}

/**
 * Псевдонимы Lucide, сгруппированные по каноническому kebab-имени:
 * `home` → [`house`, …]. Единый источник псевдонимов — генератор
 * `@etn/shared` (`ICON_LIBRARY_ALIASES`, см. `shared/scripts/gen-icon-catalog.mjs`),
 * поэтому поиск фасада и каталог сервера не расходятся.
 */
const ALIASES_BY_CANONICAL: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const [alias, canonical] of Object.entries(ICON_LIBRARY_ALIASES)) {
    const list = map.get(canonical);
    if (list === undefined) map.set(canonical, [alias]);
    else list.push(alias);
  }
  return map;
})();

/** Псевдонимы (kebab) канонического имени значка; пустой список — их нет. */
export function iconAliases(name: string): readonly string[] {
  return ALIASES_BY_CANONICAL.get(name) ?? [];
}

/**
 * Поиск по каталогу: регистронезависимо, все слова запроса должны входить в
 * каноническое имя значка ИЛИ в один из его псевдонимов Lucide. Возвращаются
 * КАНОНИЧЕСКИЕ имена (единственные, что принимает сервер и хранит БД), поэтому
 * запрос по псевдониму (`house`) находит значок (`home`) и подсказывает его
 * каноническое имя. Пустой запрос — весь каталог.
 */
export function searchIconCatalog(names: readonly string[], query: string): string[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter((t) => t !== '');
  if (tokens.length === 0) return [...names];
  return names.filter((name) => {
    const lower = name.toLowerCase();
    const aliases = ALIASES_BY_CANONICAL.get(name);
    return tokens.every((token) => {
      if (lower.includes(token)) return true;
      return aliases !== undefined && aliases.some((alias) => alias.includes(token));
    });
  });
}

/** Номер поколения отложенной отрисовки по узлу — гасит устаревший ответ. */
const libraryIconGeneration = new WeakMap<HTMLElement, number>();

/**
 * Рисует значок КАТАЛОГА по имени в узел `host` ОТЛОЖЕННО: полный каталог
 * достаётся лениво ({@link loadIconCatalog}), поэтому `<svg>` появляется,
 * когда каталог доступен. Узел при этом становится ОДИНОЧНЫМ слотом значка:
 * пока каталог не пришёл, он остаётся пустым; имя не из каталога — в слот
 * кладётся `fallback`. Ответ устаревшего вызова (узел уже перерисован
 * следующим) отбрасывается, поэтому частые перерисовки не накапливаются.
 *
 * `fallback` — что показать вместо значка, когда имени нет в каталоге
 * (устаревшие данные): строка (кладётся в `textContent`; пустая — слот
 * очищается) или функция-отрисовщик, заменяющая содержимое слота (например,
 * дефолтное облачко мысли, `lib/ui/thought-default-icon.ts`).
 */
export function renderLibraryIcon(
  host: HTMLElement,
  name: string,
  options: IconOptions = {},
  fallback: string | (() => void) = '',
): Promise<void> {
  const generation = (libraryIconGeneration.get(host) ?? 0) + 1;
  libraryIconGeneration.set(host, generation);
  return loadIconCatalog().then((catalog) => {
    if (libraryIconGeneration.get(host) !== generation) return;
    const node = catalog.node(name);
    if (node === null) {
      if (typeof fallback === 'function') fallback();
      else host.textContent = fallback;
      return;
    }
    host.replaceChildren(renderIconNode(node, options));
  });
}
