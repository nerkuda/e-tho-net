/**
 * Полуфокусные элементы и облачка: клавиатурный путь к действию
 * (требования cc3747f1 и b0be323e, задача edf978c4).
 *
 * Проверяем поведение и контракт:
 *   • облачко с действием — точка Tab, без действия — вне Tab-порядка
 *     (поведение фабрики — `thought-cloud.test.ts`, здесь — контракт экрана);
 *   • wiki-ссылка и date-чип в просмотре комментария получают tabIndex/role и
 *     Enter/Space исполняют то же, что клик (`wireWikiLinkKeys`);
 *   • авто-упоминание и фраза диагностики условия отбора — клавиатурная
 *     активация Enter/Space; фраза живёт внутри roving-строки дерева и достижима
 *     Tab-обходом контролов строки после входа в неё (стандарт 6136196f,
 *     задача 9ccc567b; спецификация b0be323e v2);
 *   • рамка фокуса у этих элементов — существующее состояние lib/ui
 *     (`:focus-visible` с токеном кольца), без новых CSS-классов.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { WIKI_LINK_CLASS, WIKI_LINK_DATE_ATTR, WIKI_LINK_MISSING_CLASS } from '@etn/markdown';

import { clickDateChip, setDateChipClickHandler } from '../src/renderer/editor/md-live.js';
import { wireWikiLinkKeys } from '../src/renderer/editor/wiki-link.js';
import { ShimElement } from './dom-shim.js';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

function source(relative: string): string {
  return readFileSync(path.join(RENDERER, relative), 'utf8');
}

/** Ключевое событие для шима. */
function keyEvent(key: string): Record<string, unknown> {
  const event: Record<string, unknown> = {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
  };
  event['preventDefault'] = () => {
    event['defaultPrevented'] = true;
  };
  event['stopPropagation'] = () => undefined;
  return event;
}

/** Корень с одной ссылкой нужного класса. */
function linkRoot(
  className: string,
  date?: string,
): { root: HTMLElement; link: HTMLElement; shim: ShimElement } {
  const root = new ShimElement('div');
  const link = new ShimElement('span');
  link.className = className;
  // Исходное состояние — вне Tab-порядка: признак «разметка поставила Tab»
  // виден по переходу в 0 (у шима tabIndex по умолчанию 0).
  link.tabIndex = -1;
  if (date !== undefined) link.setAttribute(WIKI_LINK_DATE_ATTR, date);
  root.append(link);
  // Шим отдаёт узлы как HTMLElement — продукт ждёт именно их.
  return {
    root: root as unknown as HTMLElement,
    link: link as unknown as HTMLElement,
    shim: link,
  };
}

describe('wiki-ссылки и date-чипы: полуфокус в просмотре комментария (b0be323e)', () => {
  it('date-чип — точка Tab с ролью кнопки, Enter открывает день', () => {
    const opened: string[] = [];
    setDateChipClickHandler((date) => opened.push(date));
    const { root, link, shim } = linkRoot(`${WIKI_LINK_CLASS} wiki-link-date`, '2026-12-01');
    wireWikiLinkKeys(root);

    assert.equal(link.tabIndex, 0, 'чип встаёт в Tab-порядок');
    assert.equal(link.getAttribute('role'), 'button', 'чип объявляет себя кнопкой');
    shim.dispatch('keydown', keyEvent('Enter'));
    assert.deepEqual(opened, ['2026-12-01'], 'Enter = клик по чипу');
    setDateChipClickHandler(null);
  });

  it('Space на чипе работает так же, как Enter', () => {
    const opened: string[] = [];
    setDateChipClickHandler((date) => opened.push(date));
    const { root, shim } = linkRoot(`${WIKI_LINK_CLASS} wiki-link-date`, '2026-12-02');
    wireWikiLinkKeys(root);

    shim.dispatch('keydown', keyEvent(' '));
    assert.deepEqual(opened, ['2026-12-02']);
    setDateChipClickHandler(null);
  });

  it('wiki-ссылка на мысль — роль ссылки, модификаторы не перехватываются', () => {
    const { root, link, shim } = linkRoot(WIKI_LINK_CLASS, undefined);
    link.setAttribute('data-wiki-id', 'a0086529-2e15-49af-ad3e-c12435785f1d');
    wireWikiLinkKeys(root);

    assert.equal(link.tabIndex, 0);
    assert.equal(link.getAttribute('role'), 'link');
    const ctrlEnter: Record<string, unknown> = { ...keyEvent('Enter'), ctrlKey: true };
    shim.dispatch('keydown', ctrlEnter);
    assert.equal(ctrlEnter['defaultPrevented'], false, 'модифицированный Enter — не наш жест');
  });

  it('ссылка на отсутствующую/удалённую мысль в Tab не встаёт', () => {
    const missing = linkRoot(`${WIKI_LINK_CLASS} ${WIKI_LINK_MISSING_CLASS}`);
    wireWikiLinkKeys(missing.root);
    assert.notEqual(missing.link.tabIndex, 0, 'нет цели — нет точки Tab');

    const deleted = linkRoot(`${WIKI_LINK_CLASS} wiki-link-deleted`);
    wireWikiLinkKeys(deleted.root);
    assert.notEqual(deleted.link.tabIndex, 0, 'ссылка удалена — нет действия');
  });

  it('повторный проход по тому же DOM не ставит второй обработчик', () => {
    let calls = 0;
    setDateChipClickHandler(() => {
      calls += 1;
    });
    const { root, shim } = linkRoot(`${WIKI_LINK_CLASS} wiki-link-date`, '2026-12-03');
    wireWikiLinkKeys(root);
    wireWikiLinkKeys(root);
    shim.dispatch('keydown', keyEvent('Enter'));
    assert.equal(calls, 1, 'идемпотентность: одно действие на нажатие');
    setDateChipClickHandler(null);
  });

  it('просмотр комментария размечает ссылки после отрисовки HTML', () => {
    const code = source('editor/markdown-field.ts');
    assert.match(
      code,
      /wireWikiLinkKeys\(view\)/,
      'поле комментария зовёт клавиатурную разметку ссылок',
    );
    assert.match(
      code,
      /import \{ wireWikiLinkKeys \} from '\.\/wiki-link\.js';/,
      'разметка приходит из общего модуля wiki-ссылок',
    );
  });
});

describe('авто-упоминание и фраза диагностики: точка Tab (b0be323e)', () => {
  it('авто-упоминание объявляет себя кнопкой и обрабатывает Enter/Space на себе', () => {
    const code = source('editor/mentions-annotate.ts');
    assert.match(code, /wrapper\.tabIndex = 0;/, 'упоминание встаёт в Tab-порядок');
    assert.match(code, /wrapper\.setAttribute\('role', 'button'\);/, 'роль кнопки');
    assert.match(
      code,
      /wrapper\.addEventListener\('keydown', \(event\) => \{/,
      'событие привязано к самому упоминанию',
    );
    assert.match(code, /event\.key !== 'Enter' && event\.key !== ' '/, 'Enter и Space равнозначны');
  });

  it('фраза диагностики условия отбора — Enter/Space из roving-строки (b0be323e v2)', () => {
    const code = source('lib/filter-tree.ts');
    assert.match(
      code,
      /text\.tabIndex = -1;/,
      'фраза вне Tab-порядка: в строку входят кареткой, фраза — её контрол',
    );
    assert.match(code, /text\.setAttribute\('tabindex', '-1'\);/, 'атрибут согласован со свойством');
    assert.match(code, /text\.setAttribute\('role', 'button'\);/, 'роль кнопки');
    assert.match(code, /event\.key !== 'Enter' && event\.key !== ' '/, 'Enter и Space равнозначны');
  });

  it('рамка фокуса — существующее состояние lib/ui (токен кольца)', () => {
    const editorCss = readFileSync(path.join(RENDERER, 'styles', 'editor.css'), 'utf8');
    assert.match(
      editorCss,
      /\.wiki-link:focus-visible,\s*\n\.thought-mention:focus-visible \{/,
      'ссылки и упоминания получают видимую рамку фокуса',
    );
    assert.match(editorCss, /outline: var\(--focus-ring-width\) solid var\(--accent\)/);
    const treeCss = readFileSync(path.join(RENDERER, 'styles', 'filter-tree.css'), 'utf8');
    assert.match(
      treeCss,
      /\.ft-issue__text--action:focus-visible \{/,
      'фраза диагностики получает видимую рамку фокуса',
    );
    assert.match(treeCss, /outline: var\(--focus-ring-width\) solid var\(--accent\)/);
  });
});

describe('облачка: фокусируемость только при наличии действия (cc3747f1)', () => {
  it('фабрика связывает tabIndex с наличием действий', () => {
    const code = source('lib/thought-cloud.ts');
    assert.match(code, /const interactive = options\.actions !== undefined;/);
    assert.match(code, /root\.tabIndex = interactive \? 0 : -1;/);
    assert.match(
      code,
      /if \(profile !== 'canvas' && interactive\) \{/,
      'роль кнопки — только у интерактивного облачка',
    );
  });

  it('дата-чип без подключённой навигации не падает', () => {
    assert.equal(clickDateChip('2026-12-04'), false, 'навигация не инициализирована — false');
  });
});
