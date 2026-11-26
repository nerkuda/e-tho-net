/**
 * Сворачиваемая группа — единый компонент сворачиваемых секций клиента
 * (задача a57e7998, требование 88a9225a, инвентаризация 3fc7c54d:
 * «Collapsible — эталон group.ts обобщить»).
 *
 * Эталон поведения — `editor/group.ts` (счётчик, ленивое тело, событие,
 * персист свёрнутости): механизм перенесён сюда без изменений, а сам
 * `group.ts` стал тонким потребителем с редакторским персистом. Вторая
 * реализация (`<details>` в icon-dialog, своя стрелка в
 * `filter-form.buildFilterBlock`) упразднена.
 *
 * Почему свой компонент, а не вендорский `wa-accordion`: нужен компактный
 * API эталона (счётчик с ленивой загрузкой, построение тела один раз и его
 * переиспользование при повторных раскрытиях, событие переключения) и
 * тестируемость на DOM-шиме без исполнения custom elements (та же причина,
 * что у `lib/ui/tabs.ts`). API компонента стабилен — вендорскую реализацию
 * можно подставить позже, не трогая потребителей (ADR 03eb2c61).
 *
 * Вид задаётся классами потребителя (`classes`): группа редактора носит
 * `group-*`, блок панели отбора — `st-f-*`, эмодзи-группа — `emoji-*`.
 * Компонент отвечает за состояние и разметку, не за оформление.
 */

import { div, el, span } from '../dom.js';
import { t } from '../i18n.js';
import { svgIcon } from './icon.js';

/** Классы разметки: потребитель подставляет своё оформление. */
export interface CollapsibleClasses {
  root?: string;
  header?: string;
  title?: string;
  count?: string;
  caret?: string;
  body?: string;
  actions?: string;
}

/** Спецификация сворачиваемой группы. */
export interface CollapsibleSpec {
  /**
   * Стабильный идентификатор группы: попадает в `data-group-id` корня.
   * Подпись группы локализована (ADR `daab6ac4`), поэтому адресовать группу в
   * тестах и GUI-сценариях можно только так; у потребителя без своего id
   * атрибута нет (у редактора id даёт `groupSection`).
   */
  id?: string;
  title: string;
  /** Статический текст счётчика. */
  count?: string;
  /** Асинхронный счётчик (показывается, когда нет статического). */
  loadCount?: () => Promise<string | undefined>;
  /**
   * Отложить счётчик до первого раскрытия: бейдж начинается с `…`, а
   * `loadCount` зовётся при первом раскрытии. Тело может опубликовать
   * посчитанное значение событием `etn:set-count`.
   */
  lazyCount?: boolean;
  /** Начальное состояние, когда {@link getCollapsed} не задан (иначе — свёрнута). */
  collapsed?: boolean;
  /** Внешнее состояние свёрнутости (персист потребителя). */
  getCollapsed?: () => boolean;
  /** Уведомление о переключении (запись персиста). */
  onToggle?: (collapsed: boolean) => void;
  /** Компактный вид (подгруппы). */
  compact?: boolean;
  /** Дополнительные кнопки в правой части заголовка. */
  actions?: HTMLElement[];
  /** Дополнительные узлы заголовка между подписью и действиями (маркер, бейдж). */
  headerExtra?: HTMLElement[];
  /** Вид указателя: шеврон (по умолчанию) или текстовый треугольник. */
  caretKind?: 'chevron' | 'triangle';
  /** Сворачивается ли группа кликом по заголовку (по умолчанию да). */
  collapsible?: boolean;
  /** Классы разметки. */
  classes?: CollapsibleClasses;
  /**
   * Строит тело. Зовётся при построении, если группа показана, и при каждом
   * повторном раскрытии (потребитель возвращает тот же узел, если значения
   * формы должны переживать сворачивание). Не задаётся вместе с {@link body}.
   */
  buildBody?(): HTMLElement | Promise<HTMLElement>;
  /**
   * Готовое тело, которым владеет потребитель: компонент только показывает и
   * прячет его (свёрнутая группа снимает узел с экрана, раскрытая возвращает
   * тот же узел). Нужно формам, наполняющим тело заранее (`filter-form`).
   */
  body?: HTMLElement;
  /**
   * Зовётся ПЕРЕД снятием построенного тела с экрана (сворачивание, пересборка).
   * Потребитель фиксирует в нём недописанные значения полей: удалённый из
   * документа сфокусированный узел события `blur` не получает, и набранное
   * терялось бы молча (ошибка bfe1bc24).
   */
  onBeforeHide?(): void;
  /** Имя события переключения (по умолчанию `etn:toggled`). */
  toggleEventName?: string;
}

/** Дескриптор построенной группы. */
export interface CollapsibleSection {
  root: HTMLElement;
  header: HTMLElement;
  /** Текущее тело (пока группа показана) либо `null`. */
  body: HTMLElement | null;
  collapsed(): boolean;
  setCollapsed(value: boolean): void;
  /** Перечитать асинхронный счётчик (например, после изменения содержимого). */
  refreshCount(): void;
}

/** Текст бейджа `lazyCount`-группы до первого раскрытия. */
const LAZY_COUNT_PLACEHOLDER = '…';

/** Признак «клавиатура disclosure уже подключена к заголовку». */
const DISCLOSURE_KEYS_ATTR = 'data-disclosure-keys';

/** Уникальные id тел сворачиваемых секций для `aria-controls` (не перетирают id владельца). */
const collapsibleBodyIds = new Set<string>();

/**
 * Зарезервировать id тела секции: стабилен между сворачиванием и пересборкой
 * (тело снимается с экрана, а `aria-controls` заголовка продолжает указывать на
 * будущий узел). `spec.id` даёт читаемый адрес, счётчик разводит совпадения.
 */
function reserveBodyId(specId: string | undefined): string {
  const slug = (specId ?? 'section').replace(/[^\w-]/g, '_');
  let id = `ui-collapsible-${slug}-body`;
  let suffix = 1;
  while (collapsibleBodyIds.has(id)) {
    suffix += 1;
    id = `ui-collapsible-${slug}-body-${suffix}`;
  }
  collapsibleBodyIds.add(id);
  return id;
}

/** Роли вложенных узлов, которым Space/Enter принадлежат по смыслу. */
const NESTED_CONTROL_ROLES = new Set(['button', 'link', 'menuitem', 'checkbox', 'switch', 'tab']);

/** Теги вложенных контролов заголовка (кнопки действий, меню группы). */
const NESTED_CONTROL_TAGS = new Set(['button', 'input', 'select', 'textarea', 'summary', 'a']);

/**
 * Узел вложенного контрола: сам обрабатывает Space/Enter, а событие лишь
 * всплывает через заголовок. Признаки — тег контрола, интерактивная роль,
 * `contenteditable` или собственный `tabindex`.
 */
function isControlNode(element: HTMLElement): boolean {
  if (NESTED_CONTROL_TAGS.has(element.tagName.toLowerCase())) return true;
  const role = element.getAttribute('role');
  if (role !== null && NESTED_CONTROL_ROLES.has(role)) return true;
  if (element.getAttribute('contenteditable') === 'true') return true;
  return element.hasAttribute('tabindex');
}

/**
 * Клавиатурное событие пришло из вложенного контрола заголовка. Та же страховка,
 * что у клика (`.ui-collapsible-actions`, строка ниже): кнопка в зоне действий
 * (отмена/обновление задачи, меню группы, «Очистить все», «+ свойство») получает
 * Enter/Space первой, и переключать секцию за ней нельзя — регресс круга 1
 * приёмки 59271539.
 */
function fromNestedControl(header: HTMLElement, target: EventTarget | null): boolean {
  // `HTMLElement` может отсутствовать в окружении без DOM (тестовый шим):
  // тогда цель события заведомо не контрол.
  const ctor = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  if (ctor === undefined || !(target instanceof ctor)) return false;
  let node: Element | null = target;
  while (node !== null && node !== header) {
    if (node instanceof ctor && isControlNode(node)) return true;
    node = node.parentElement;
  }
  return false;
}

/**
 * Клавиатура заголовка-раскрывашки (WAI-ARIA disclosure, требование `0f4d4571`):
 * Space и Enter переключают состояние, событие принадлежит самому фокусируемому
 * заголовку (элемент-scoped, белый список `guard-keymap-single-point`).
 *
 * Один обработчик на элемент: повторный вызов для того же заголовка — no-op
 * (`false`), чтобы два владельца (группа `collapsible` и панель `panel-nav`) не
 * переключили состояние дважды. Клик не трогается — он остаётся у потребителя.
 * События из вложенных контролов заголовка пропускаются: они их собственные.
 */
export function wireDisclosureKeys(header: HTMLElement, toggle: () => void): boolean {
  if (header.hasAttribute(DISCLOSURE_KEYS_ATTR)) return false;
  header.setAttribute(DISCLOSURE_KEYS_ATTR, '');
  header.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    if (fromNestedControl(header, event.target)) return;
    event.preventDefault();
    toggle();
  });
  return true;
}

const DEFAULT_CLASSES: Required<CollapsibleClasses> = {
  root: 'ui-collapsible',
  header: 'ui-collapsible-header',
  title: 'ui-collapsible-title',
  count: 'ui-collapsible-count',
  caret: 'ui-collapsible-caret',
  body: 'ui-collapsible-body',
  actions: 'ui-collapsible-actions',
};

/** Разбирает `class="a b"` в список классов. */
function classList(value: string | undefined, fallback: string): string[] {
  return (value ?? fallback).split(/\s+/).filter((token) => token !== '');
}

/**
 * Строит сворачиваемую группу. Тело строится при построении (развёрнутая) или
 * при первом раскрытии (свёрнутая); повторное раскрытие перезапрашивает тело у
 * потребителя. Заголовок с шевроном вращает указатель при сворачивании.
 */
export function collapsibleSection(spec: CollapsibleSpec): CollapsibleSection {
  const classes = {
    root: classList(spec.classes?.root, DEFAULT_CLASSES.root),
    header: classList(spec.classes?.header, DEFAULT_CLASSES.header),
    title: classList(spec.classes?.title, DEFAULT_CLASSES.title),
    count: classList(spec.classes?.count, DEFAULT_CLASSES.count),
    caret: classList(spec.classes?.caret, DEFAULT_CLASSES.caret),
    body: classList(spec.classes?.body, DEFAULT_CLASSES.body),
    actions: classList(spec.classes?.actions, DEFAULT_CLASSES.actions),
  };

  const initial = spec.getCollapsed?.() ?? spec.collapsed === true;
  let collapsed = initial;
  let built = !collapsed;
  const collapsible = spec.collapsible !== false;
  const bodyId = collapsible ? reserveBodyId(spec.id) : '';

  const root = div();
  root.classList.add(...classes.root);
  // Стабильный адрес группы для тестов и сценариев: подпись локализована, а
  // `data-group-id` не зависит от языка (ошибка c73bcb60).
  if (spec.id !== undefined) root.dataset.groupId = spec.id;
  if (spec.compact === true) root.classList.add('compact');

  const header = div();
  header.classList.add(...classes.header);
  // Заголовок-раскрывашка — кнопка WAI-ARIA disclosure (требование `0f4d4571`):
  // `role="button"`, `aria-expanded` (обновляется в `apply`) и `aria-controls` на
  // тело. Фокусируемость даёт потребитель (у групп редактора — `groupSection`),
  // механика клавиатуры — `wireDisclosureKeys` ниже. У блока без свёрнутого
  // состояния своего состояния раскрытия нет — кнопкой он не объявляется.
  if (collapsible) {
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    header.setAttribute('aria-controls', bodyId);
  }

  const caret = span('', classes.caret.join(' '));
  const triangle = spec.caretKind === 'triangle';
  if (triangle) caret.textContent = collapsed ? '▸' : '▾';
  else caret.append(svgIcon('chevron-down', 11));
  caret.classList.toggle('collapsed', collapsed);
  // У несворачиваемого блока каретка не показывается (деталь в header нет).
  if (spec.collapsible !== false) header.append(caret);

  const title = span(spec.title, classes.title.join(' '));
  header.append(title);
  if (spec.headerExtra !== undefined) {
    for (const extra of spec.headerExtra) header.append(extra);
  }

  const lazy = spec.lazyCount === true && spec.count === undefined;
  const withCount = spec.count !== undefined || spec.loadCount !== undefined || lazy;
  const countBadge = span(
    spec.count ?? (lazy ? LAZY_COUNT_PLACEHOLDER : ''),
    classes.count.join(' '),
  );
  if (withCount) {
    if (spec.count === undefined && !lazy) countBadge.classList.add('hidden');
    header.append(countBadge);
  }
  if (spec.actions !== undefined && spec.actions.length > 0) {
    const actionsBox = div();
    actionsBox.classList.add(...classes.actions);
    for (const action of spec.actions) actionsBox.append(action);
    header.append(actionsBox);
  }
  root.append(header);

  // Асинхронный счётчик: резолвится независимо от раскрытия и перечитывается,
  // когда тело сообщает об изменении (добавили/убрали элемент).
  let countLoaded = false;
  const updateCount = (): void => {
    if (spec.count !== undefined || spec.loadCount === undefined) return;
    countLoaded = true;
    void Promise.resolve(spec.loadCount()).then((value) => {
      if (value !== undefined && value !== null) {
        countBadge.textContent = value;
        countBadge.classList.remove('hidden');
      }
    });
  };
  if (!lazy) updateCount();
  // Ленивый счётчик при РАЗВЁРНУТОЙ по умолчанию группе: она уже показана
  // пользователю, поэтому «первое раскрытие» наступило сразу — бейдж не должен
  // висеть на «…» до ручного сворачивания/раскрытия (0.14.1, группа
  // «Свойства вне типа», задача 626b29bd).
  if (lazy && !collapsed) updateCount();
  root.addEventListener('etn:refresh-count', updateCount);
  root.addEventListener('etn:set-count', (event) => {
    const detail = (event as CustomEvent<string>).detail;
    if (typeof detail === 'string' && detail !== '') {
      countBadge.textContent = detail;
      countBadge.classList.remove('hidden');
      countLoaded = true;
    }
  });

  let body: HTMLElement | null = null;

  const apply = (): void => {
    caret.classList.toggle('collapsed', collapsed);
    if (triangle) caret.textContent = collapsed ? '▸' : '▾';
    // Состояние раскрытия — в разметку (WAI-ARIA disclosure, требование 0f4d4571).
    if (collapsible) header.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    if (body !== null) {
      // Тело уходит с экрана: поля сообщают хосту о недописанном до снятия.
      spec.onBeforeHide?.();
      body.remove();
    }
    body = null;
    if (collapsed || !built) return;
    // Готовое тело потребителя: показываем тот же узел (состояние формы цело).
    if (spec.body !== undefined) {
      if (bodyId !== '' && spec.body.id === '') spec.body.id = bodyId;
      root.append(spec.body);
      body = spec.body;
      return;
    }
    if (spec.buildBody === undefined) return;
    // Обёртка тела живёт до перерисовки: в неё монтируется содержимое, и по ней
    // оформление и сплиттеры адресуют тело надёжно.
    const bodyBox = div();
    if (bodyId !== '') bodyBox.id = bodyId;
    bodyBox.classList.add(...classes.body);
    bodyBox.append(el('span', 'muted', t('common.loading')));
    root.append(bodyBox);
    body = bodyBox;
    void Promise.resolve(spec.buildBody()).then((content) => {
      if (body !== bodyBox) return; // свернули/пересобрали за это время
      bodyBox.replaceChildren(content);
    });
  };

  /** Общее переключение свёрнутости для клика и клавиатуры заголовка. */
  const toggle = (): void => {
    collapsed = !collapsed;
    built = true;
    spec.onToggle?.(collapsed);
    if (!collapsed && lazy && !countLoaded) updateCount();
    apply();
    root.dispatchEvent(
      new CustomEvent(spec.toggleEventName ?? 'etn:toggled', { detail: collapsed }),
    );
  };

  if (spec.collapsible !== false) {
    header.addEventListener('click', (event) => {
      const actionsClass = classes.actions[0]!;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(`.${actionsClass}`) !== null
      ) {
        return;
      }
      toggle();
    });
    // Space/Enter на фокусируемом заголовке: та же конвенция, что у панели
    // (требование `0f4d4571`). У группы заголовок не в Tab, поэтому обработчик
    // срабатывает только там, где потребитель сделал его фокусируемым.
    wireDisclosureKeys(header, toggle);
  }

  apply();

  return {
    root,
    header,
    get body(): HTMLElement | null {
      return body;
    },
    collapsed: (): boolean => collapsed,
    setCollapsed: (value: boolean): void => {
      if (collapsed === value) return;
      collapsed = value;
      built = true;
      if (!collapsed && lazy && !countLoaded) updateCount();
      apply();
    },
    refreshCount: updateCount,
  };
}
