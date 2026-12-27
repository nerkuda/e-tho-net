/**
 * Юнит-тесты Ctrl+наведения на чип полосы дневниковых записей таймлапса
 * (0.18.1, волна 21, ошибка d6c99732, требование b7227b2b — ревизия
 * 27.12.2026): маркер `markDiaryRecordPreview` (атрибуты data-hp-* через
 * setAttribute), резолвер `resolveDiaryRecordContent` (`etn.comments.get`:
 * шапка — имя записи, тело — строка периода + отрендеренный body_html в
 * commentShell, пустое тело — попап с именем и периодом, откаты имени/периода)
 * и кэш тел на сеанс (повторное наведение — без повторного GET; ошибка не
 * кэшируется; параллельные запросы одной записи — один GET).
 *
 * DOM — общий шим `dom-shim.ts`; мост `window.etn` — заглушка.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { Comment } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
  };
  (globalThis as any).document = doc;
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.document = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
}

interface FetchRecord {
  networkId: string;
  recordId: string;
}

let calls: FetchRecord[] = [];
let behavior: 'ok' | 'fail' = 'ok';
let commentFor: (recordId: string) => Comment | null = () => null;

function makeComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: 'rec-1',
    owner_type: 'thought',
    owner_id: 't1',
    targets: [{ owner_type: 'thought', owner_id: 't1' }],
    kind: 'chronological',
    title: 'Заголовок записи',
    body_md: 'Текст записи',
    body_html: '<p>Текст записи</p>',
    valid_from: '2026-09-17T00:00:00.000Z',
    valid_to: '2026-09-17T00:00:00.000Z',
    use_time: false,
    ...overrides,
  } as Comment;
}

async function loadInternals(): Promise<{
  markDiaryRecordPreview: (el: HTMLElement, id: string, title: string, period: string) => void;
  resolveDiaryRecordContent: (el: HTMLElement) => Promise<{
    title: string;
    body: HTMLElement;
  } | null>;
  diaryRecordBodies: Map<string, Comment>;
}> {
  const mod = await import('../src/renderer/lib/hover-preview.js');
  return {
    markDiaryRecordPreview: mod.markDiaryRecordPreview,
    resolveDiaryRecordContent: mod.hoverPreviewInternals.resolveDiaryRecordContent,
    diaryRecordBodies: mod.hoverPreviewInternals.diaryRecordBodies,
  };
}

function triggerEl(attrs: Record<string, string> = {}): ShimElement {
  const el = new ShimElement('span');
  const merged: Record<string, string> = {
    'data-hp-kind': 'diary-record',
    'data-hp-owner-id': 'rec-1',
    'data-hp-title': 'Заголовок записи',
    'data-hp-period': '2026-09-17',
    ...attrs,
  };
  for (const [name, value] of Object.entries(merged)) el.setAttribute(name, value);
  return el;
}

describe('волна 21: Ctrl-предпросмотр дневниковой записи (hover-preview kind diary-record)', () => {
  beforeEach(async () => {
    installShim();
    calls = [];
    behavior = 'ok';
    commentFor = () => makeComment();
    (globalThis as any).window.etn = {
      comments: {
        get: async (networkId: string, recordId: string) => {
          calls.push({ networkId, recordId });
          if (behavior === 'fail') throw new Error('network');
          return commentFor(recordId);
        },
      },
    };
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'net-a' } as any);
    const { diaryRecordBodies } = await loadInternals();
    diaryRecordBodies.clear();
  });

  it('маркер ставит data-hp-* через setAttribute (kind, id записи, полное имя, период)', async () => {
    const { markDiaryRecordPreview } = await loadInternals();
    const el = new ShimElement('span');
    markDiaryRecordPreview(
      el as unknown as HTMLElement,
      'rec-42',
      'Полное имя записи',
      '2026-09-14 — 2026-09-20',
    );
    assert.equal(el.getAttribute('data-hp-kind'), 'diary-record');
    assert.equal(el.getAttribute('data-hp-owner-id'), 'rec-42');
    assert.equal(el.getAttribute('data-hp-title'), 'Полное имя записи');
    assert.equal(el.getAttribute('data-hp-period'), '2026-09-14 — 2026-09-20');
    // Маркер не пишет нативный title и не добавляет классы.
    assert.equal(el.title, '');
    assert.equal(el.className, '');
  });

  it('резолвер: шапка — имя записи; тело — строка периода + body_html в commentShell', async () => {
    const { resolveDiaryRecordContent } = await loadInternals();
    commentFor = () =>
      makeComment({
        id: 'rec-1',
        title: 'Собственный заголовок',
        body_md: 'Первая строка',
        body_html: '<p>Первая строка</p>',
        valid_from: '2026-09-14T00:00:00.000Z',
        valid_to: '2026-09-16T00:00:00.000Z',
        use_time: false,
      });
    const content = await resolveDiaryRecordContent(
      triggerEl({ 'data-hp-period': '2026-09-14 — 2026-09-16' }) as unknown as HTMLElement,
    );
    assert.ok(content !== null);
    assert.equal(content!.title, 'Собственный заголовок');
    assert.deepEqual(calls, [{ networkId: 'net-a', recordId: 'rec-1' }]);
    const body = content!.body as unknown as ShimElement;
    assert.equal(body.className, 'hp-diary-record');
    const period = body.querySelector('.hp-diary-period') as unknown as ShimElement;
    assert.ok(period !== null, 'строка периода есть в теле');
    assert.equal(period.flatText(), '2026-09-14 — 2026-09-16');
    const shell = body.querySelector('.ui-comment') as unknown as ShimElement;
    assert.ok(shell !== null, 'тело записи — в commentShell (.ui-comment)');
    const view = body.querySelector('.comment-view') as unknown as ShimElement;
    assert.ok(view !== null, 'отрендеренный body_html — в .comment-view');
    assert.equal(view.innerHTML, '<p>Первая строка</p>');
  });

  it('имя из тела (title null) — шапка recordDisplayTitle — полная первая строка; период чипа в теле', async () => {
    const { resolveDiaryRecordContent } = await loadInternals();
    const longLine = 'Длинная строка записи '.repeat(12).trim();
    commentFor = () =>
      makeComment({
        id: 'rec-1',
        title: null,
        body_md: longLine,
        body_html: `<p>${longLine}</p>`,
        valid_from: '2026-09-17T09:30:00.000Z',
        valid_to: '2026-09-17T09:30:00.000Z',
        use_time: true,
      });
    const content = await resolveDiaryRecordContent(
      triggerEl({
        'data-hp-title': longLine.slice(0, 100),
        'data-hp-period': '2026-09-17 09:30',
      }) as unknown as HTMLElement,
    );
    assert.ok(content !== null);
    assert.equal(content!.title, longLine, 'полная строка имени из тела в Ctrl-предпросмотре (без усечения)');
    assert.ok(!content!.title.endsWith('…'));
    assert.ok(content!.title.length > 150);
    const body = content!.body as unknown as ShimElement;
    const period = body.querySelector('.hp-diary-period') as unknown as ShimElement;
    assert.equal(period.flatText(), '2026-09-17 09:30');
  });

  it('пустое тело записи — попап с именем и периодом (без commentShell)', async () => {
    const { resolveDiaryRecordContent } = await loadInternals();
    commentFor = () =>
      makeComment({
        id: 'rec-1',
        title: 'Запись без тела',
        body_md: '',
        body_html: '',
        valid_from: '2026-09-17T00:00:00.000Z',
        valid_to: '2026-09-17T00:00:00.000Z',
      });
    const content = await resolveDiaryRecordContent(
      triggerEl({ 'data-hp-period': '2026-09-17' }) as unknown as HTMLElement,
    );
    assert.ok(content !== null, 'пустое тело — попап, а не «ничего»');
    assert.equal(content!.title, 'Запись без тела');
    const body = content!.body as unknown as ShimElement;
    const period = body.querySelector('.hp-diary-period') as unknown as ShimElement;
    assert.equal(period.flatText(), '2026-09-17');
    assert.equal(body.querySelector('.ui-comment'), null);
    assert.equal(body.querySelector('.comment-view'), null);
  });

  it('откаты: пустое имя — из data-hp-title, иначе «Пустая запись»; период — из data-hp-period', async () => {
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { resolveDiaryRecordContent } = await loadInternals();
    commentFor = () =>
      makeComment({
        id: 'rec-1',
        title: null,
        body_md: '',
        body_html: '',
        valid_from: 'not-a-date',
        valid_to: null,
      });
    const byAttr = await resolveDiaryRecordContent(
      triggerEl({ 'data-hp-title': 'Имя из чипа', 'data-hp-period': '2026-09-17' }) as unknown as HTMLElement,
    );
    assert.ok(byAttr !== null);
    assert.equal(byAttr!.title, 'Имя из чипа');
    const periodAttr = (byAttr!.body as unknown as ShimElement).querySelector(
      '.hp-diary-period',
    ) as unknown as ShimElement;
    assert.equal(periodAttr.flatText(), '2026-09-17');

    const noName = await resolveDiaryRecordContent(
      triggerEl({ 'data-hp-title': '', 'data-hp-period': '2026-09-17' }) as unknown as HTMLElement,
    );
    assert.ok(noName !== null);
    assert.equal(noName!.title, t('diary.emptyTitle'));
  });

  it('кэш тел на сеанс: повторное наведение — без повторного etn.comments.get', async () => {
    const { resolveDiaryRecordContent, diaryRecordBodies } = await loadInternals();
    const first = await resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    assert.ok(first !== null);
    assert.equal(calls.length, 1);
    const second = await resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    assert.ok(second !== null);
    assert.equal(calls.length, 1, 'тело записи взято из кэша сеанса');
    assert.equal(diaryRecordBodies.size, 1);
    // Другая сеть — свой ключ кэша и свой запрос.
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: 'net-b' } as any);
    const otherNet = await resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    assert.ok(otherNet !== null);
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.networkId, 'net-b');
    store.update({ networkId: 'net-a' } as any);
    await resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    assert.equal(calls.length, 2, 'возврат в прежнюю сеть — снова из кэша');
  });

  it('ошибка GET не кэшируется: null, следующий вызов повторяет запрос', async () => {
    const { resolveDiaryRecordContent, diaryRecordBodies } = await loadInternals();
    behavior = 'fail';
    const failed = await resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    assert.equal(failed, null);
    assert.equal(calls.length, 1);
    assert.equal(diaryRecordBodies.size, 0, 'ошибка не оседает в кэше');
    behavior = 'ok';
    const ok = await resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    assert.ok(ok !== null);
    assert.equal(calls.length, 2);
  });

  it('параллельные наведения на одну запись ждут один GET (in-flight)', async () => {
    const { resolveDiaryRecordContent } = await loadInternals();
    commentFor = () => {
      const base = makeComment();
      return base;
    };
    let release: (() => void) | null = null;
    (globalThis as any).window.etn.comments.get = (networkId: string, recordId: string) => {
      calls.push({ networkId, recordId });
      return new Promise<Comment>((resolve) => {
        release = () => resolve(makeComment());
      });
    };
    const p1 = resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    const p2 = resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    await Promise.resolve();
    assert.equal(calls.length, 1, 'второй запрос ждёт первый');
    (release as unknown as () => void)();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.ok(r1 !== null && r2 !== null);
    assert.equal(calls.length, 1);
  });

  it('без сети или id записи резолвер не показывает ничего', async () => {
    const { resolveDiaryRecordContent } = await loadInternals();
    const noId = await resolveDiaryRecordContent(
      triggerEl({ 'data-hp-owner-id': '' }) as unknown as HTMLElement,
    );
    assert.equal(noId, null);
    const { store } = await import('../src/renderer/state.js');
    store.update({ networkId: null } as any);
    const noNet = await resolveDiaryRecordContent(triggerEl() as unknown as HTMLElement);
    assert.equal(noNet, null);
    assert.equal(calls.length, 0);
  });
});
