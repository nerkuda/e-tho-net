/**
 * Развилка клика по легаси-ссылке `[[Имя]]` (0.12.2, задача 8e4e3dc5) —
 * чистые решатели и сбой источника кандидатов. Поведение согласовано
 * пользователем (уточнение 2026-10-11, вечер):
 *
 *   ПРОСМОТР — конвертации НЕТ НИКОГДА (`convert: false`): ссылка остаётся
 *     `[[Имя]]`, работает только переход по развилке (одна → открыть;
 *     несколько → поповер → открыть выбранную; ни одной → создать → открыть
 *     созданную).
 *   ПРАВКА — конвертация в буфер без перехода (`convert: true`,
 *     `navigate: false`), КРОМЕ единственной ЗАХВАЧЕННОЙ цели — её открыть
 *     без конвертации.
 *   Кандидат — точное совпадение по названию ИЛИ синониму среди актуальных;
 *   точность классифицирует СЕРВЕР (`matched_on`: title/synonym/partial), в т.ч.
 *   `*`-синонимы («исправ* ошиб*» → «исправленные ошибки», уточнение дефекта
 *   визуальной проверки 2026-10-11).
 *
 * Чистая часть — без DOM; `resolveLegacyWikiCandidates` — с подменой
 * `window.etn` (живой прокси `lib/etn.ts`, как в `add-dialog.test.ts`);
 * поведенческая проверка флоу создания идёт под DOM-шимом (`dom-shim.ts`) и
 * подменённым `window.etn`, как в `add-dialog.test.ts`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';

import type { DuplicateHit } from '../src/main/ipc/contract.js';
import { store } from '../src/renderer/state.js';
import { findWikiCreateContext } from '../src/renderer/lib/wiki-create-context.js';
import {
  decideLegacyFork,
  exactLegacyCandidates,
  legacyCandidateWindow,
  legacyNameKey,
  LEGACY_CANDIDATE_LIMIT,
  planLegacyFork,
  resolveLegacyWikiCandidates,
} from '../src/renderer/editor/wiki-link-resolver.js';
import { ShimElement } from './dom-shim.js';
import { pressThroughDispatcher } from './key-press.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

let seq = 0;

/** Минимальный кандидат нужной формы (остальные поля цели не читаются). */
function hit(partial: Partial<DuplicateHit> & { title: string }): DuplicateHit {
  seq += 1;
  return {
    id: partial.id ?? `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    title: partial.title,
    synonyms: partial.synonyms ?? [],
    matched_on: partial.matched_on ?? 'title',
    ...(partial.matched_synonym !== undefined ? { matched_synonym: partial.matched_synonym } : {}),
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    parent_title: partial.parent_title ?? null,
  };
}

describe('legacyNameKey: нормализация имени', () => {
  it('NFC + trim + lowercase, как серверный find_duplicates', () => {
    assert.equal(legacyNameKey('  Проба  '), 'проба');
    assert.equal(legacyNameKey('Ёлка'), 'ёлка');
  });
});

describe('exactLegacyCandidates: точность по классификации сервера (matched_on)', () => {
  it('точное название (matched_on=title) — кандидат', () => {
    const hits = [hit({ title: 'Иванов' }), hit({ title: 'Петров', matched_on: 'partial' })];
    assert.deepEqual(
      exactLegacyCandidates(hits, 'Иванов').map((h) => h.title),
      ['Иванов'],
    );
  });

  it('точный синоним (matched_on=synonym) — кандидат', () => {
    const hits = [hit({ title: 'Пётр', synonyms: ['Петя', 'Petr'], matched_on: 'synonym' })];
    assert.equal(exactLegacyCandidates(hits, 'Петя').length, 1);
  });

  it('partial-совпадение не берётся', () => {
    const hits = [hit({ title: 'Ивановский', matched_on: 'partial' })];
    assert.deepEqual(exactLegacyCandidates(hits, 'Иванов'), []);
  });

  it('WILDCARD-синоним («исправ* ошиб*» → «исправленные ошибки») — кандидат (дефект визуальной проверки)', () => {
    // Красная фиксация: `find_duplicates` уже вернул `matched_on: 'synonym'`
    // для совпавшего `*`-паттерна синонима (общий матчер `synonymPatternToRegex`,
    // анкорится на ВСЁ имя). Прежняя ЛИТЕРАЛЬНАЯ фильтрация клиента сравнивала
    // «исправ* ошиб*» с «исправленные ошибки» буквально и отсеивала кандидата —
    // тест краснеет на литеральном сравнении.
    const hits = [
      hit({
        title: 'Ошибки',
        synonyms: ['исправ* ошиб*'],
        matched_on: 'synonym',
        matched_synonym: 'исправ* ошиб*',
      }),
    ];
    assert.deepEqual(
      exactLegacyCandidates(hits, 'исправленные ошибки').map((h) => h.title),
      ['Ошибки'],
    );
  });

  it('пустое имя — пустой список', () => {
    assert.deepEqual(exactLegacyCandidates([hit({ title: 'x' })], '   '), []);
  });
});

describe('ветка «создать»: просмотр не отказывает уведомлением (дефект визуальной проверки)', () => {
  it('в wiki-link.ts упразднено уведомление об отсутствии мысли', () => {
    // Красная фиксация дефекта: раньше ветка `create` при отсутствии контекста
    // владельца звала notice «Мысль «…» не найдена.» вместо открытия диалога.
    const src = readFileSync(
      new URL('../src/renderer/editor/wiki-link.ts', import.meta.url),
      'utf8',
    );
    assert.equal(src.includes('» не найдена.'), false);
  });

  it('tryCreateThoughtFromLegacyLink открывает диалог без контекста владельца', async () => {
    // Поведенческая проверка (замена хрупкого скана исходника на подстроку):
    // под DOM-шимом и подменённым `window.etn` вызываем РЕАЛЬНЫЙ флоу создания
    // с элементом БЕЗ привязанного контекста владельца (корень дефекта) и
    // убеждаемся, что диалог открылся и запустил поиск дублей по имени ссылки.
    // На прежнем коде (`if (ctx === null) return false`) диалог не открывался.
    const g = globalThis as any;
    const saved = { window: g.window, document: g.document };
    const windowListeners: Array<{ type: string; listener: (event: any) => void }> = [];
    const dupQueries: string[] = [];
    try {
      g.document = {
        createElement: (tag: string) => new ShimElement(tag),
        createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
        documentElement: new ShimElement('html'),
        body: new ShimElement('body'),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      g.window = {
        innerWidth: 1200,
        innerHeight: 800,
        setTimeout: (fn: () => void) => {
          fn();
          return 1;
        },
        clearTimeout: () => undefined,
        addEventListener: (type: string, listener: (event: any) => void) => {
          windowListeners.push({ type, listener });
        },
        removeEventListener: (type: string, listener: (event: any) => void) => {
          const index = windowListeners.findIndex((l) => l.type === type && l.listener === listener);
          if (index >= 0) windowListeners.splice(index, 1);
        },
        etn: {
          thoughts: {
            findDuplicates: async (_networkId: string, title: string) => {
              dupQueries.push(title);
              return [];
            },
            findDuplicatesAcrossNetworks: async () => ({ hits: [], networks: { networks: [] } }),
          },
          networks: { list: async () => [] },
          ui: { setState: async () => undefined },
        },
      };
      store.update({
        networkId: 'n1',
        rtStatus: 'connected',
        // Per-network status is the source of truth (de34b35b, verify remark 3).
        rtStatusByNetwork: { n1: 'connected' },
      });

      const mod = (await import('../src/renderer/editor/wiki-link-create.js')) as {
        tryCreateThoughtFromLegacyLink: (
          el: HTMLElement,
          name: string,
          options: { onCreated: (id: string) => void },
        ) => Promise<void>;
      };
      const linkEl = new ShimElement('span', undefined, 'Стенд-Отсутствующая');
      // Контекста владельца у элемента нет — ровно тот случай, что раньше
      // приводил к уведомлению «Мысль «…» не найдена.».
      assert.equal(findWikiCreateContext(linkEl as unknown as Element), null);

      let created = false;
      const flow = mod.tryCreateThoughtFromLegacyLink(
        linkEl as unknown as HTMLElement,
        'Стенд-Отсутствующая',
        {
          onCreated: () => {
            created = true;
          },
        },
      );
      await new Promise((resolve) => setImmediate(resolve));

      const body = g.document.body as ShimElement;
      assert.ok(
        body.children.some((child) => child.className === 'dialog-backdrop'),
        'диалог создания обязан открыться без контекста владельца',
      );
      assert.ok(
        dupQueries.includes('Стенд-Отсутствующая'),
        'диалог запускает поиск дублей по имени ссылки',
      );

      // Отказ (Esc) завершает поток без создания — и без залипшего промиса.
      // Нажатие идёт тем же путём, что из окна: через диспетчер (задача 103d39f5).
      pressThroughDispatcher({
        type: 'keydown',
        key: 'Escape',
        code: 'Escape',
        repeat: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
        stopImmediatePropagation: () => undefined,
      });
      await flow;
      assert.equal(created, false);
    } finally {
      g.window = saved.window;
      g.document = saved.document;
    }
  });
});

describe('decideLegacyFork: ветки развилки', () => {
  it('нет кандидатов → создать (ветка 3)', () => {
    assert.equal(decideLegacyFork(0, false), 'create');
  });

  it('один свободный кандидат → конвертация и открытие (ветка 1)', () => {
    assert.equal(decideLegacyFork(1, false), 'convert-open');
  });

  it('один ЗАХВАЧЕННЫЙ кандидат → открыть без конвертации', () => {
    assert.equal(decideLegacyFork(1, true), 'open-only');
  });

  it('несколько кандидатов → поповер (ветка 2)', () => {
    assert.equal(decideLegacyFork(2, false), 'popover');
    assert.equal(decideLegacyFork(50, false), 'popover');
  });
});

describe('planLegacyFork: просмотр — без конвертации; правка — буфер (уточнение 2026-10-11, вечер)', () => {
  it('ПРОСМОТР: все ветки — только переход, конвертации НЕТ', () => {
    // одна свободная, одна захваченная, несколько, ни одной — везде convert=false.
    for (const [count, locked] of [
      [1, false],
      [1, true],
      [2, false],
      [11, false],
      [0, false],
    ] as const) {
      const plan = planLegacyFork(count, locked, true);
      assert.equal(plan.convert, false, `просмотр, count=${count}, locked=${locked}: без конвертации`);
      assert.equal(plan.navigate, true, `просмотр, count=${count}, locked=${locked}: переход`);
    }
  });

  it('ПРАВКА: одна свободная — конвертация в буфер, без перехода', () => {
    assert.deepEqual(planLegacyFork(1, false, false), {
      action: 'convert-open',
      convert: true,
      navigate: false,
    });
  });

  it('ПРАВКА: несколько — конвертация выбранной в буфер, без перехода', () => {
    assert.deepEqual(planLegacyFork(3, false, false), {
      action: 'popover',
      convert: true,
      navigate: false,
    });
  });

  it('ПРАВКА: ни одной — создание, затем конвертация в буфер (без перехода)', () => {
    assert.deepEqual(planLegacyFork(0, false, false), {
      action: 'create',
      convert: true,
      navigate: false,
    });
  });

  it('ПРАВКА: единственная ЗАХВАЧЕННАЯ — ОТКРЫТЬ без конвертации', () => {
    assert.deepEqual(planLegacyFork(1, true, false), {
      action: 'open-only',
      convert: false,
      navigate: true,
    });
  });

  it('ПРОСМОТР: единственная захваченная — тоже просто открыть (конвертации нет)', () => {
    assert.deepEqual(planLegacyFork(1, true, true), {
      action: 'open-only',
      convert: false,
      navigate: true,
    });
  });
});

describe('legacyCandidateWindow: лимит выдачи ≤10 + пометка', () => {
  it('≤10 — все, без пометки', () => {
    const items = Array.from({ length: LEGACY_CANDIDATE_LIMIT }, (_, i) => i);
    const { shown, truncated } = legacyCandidateWindow(items);
    assert.equal(shown.length, LEGACY_CANDIDATE_LIMIT);
    assert.equal(truncated, false);
  });

  it('>10 — первые 10 + пометка', () => {
    const items = Array.from({ length: 13 }, (_, i) => i);
    const { shown, truncated } = legacyCandidateWindow(items);
    assert.equal(shown.length, LEGACY_CANDIDATE_LIMIT);
    assert.deepEqual(shown, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(truncated, true);
  });
});

describe('resolveLegacyWikiCandidates: источник кандидатов (window.etn)', () => {
  const originalWindow = (globalThis as any).window;

  afterEach(() => {
    (globalThis as any).window = originalWindow;
  });

  /** Режим последнего вызова `findDuplicates` — резолвер обязан просить `search`. */
  let lastDuplicateMode: string | undefined;

  /** Заглушка IPC: findDuplicates + resolve с картой актуальности. */
  function stubEtn(dupHits: DuplicateHit[], activeById: Record<string, boolean>): void {
    lastDuplicateMode = undefined;
    (globalThis as any).window = {
      etn: {
        thoughts: {
          findDuplicates: async (
            _networkId: string,
            _title: string,
            _synonyms?: string[],
            _typeIds?: string[],
            mode?: string,
          ) => {
            lastDuplicateMode = mode;
            return dupHits;
          },
          resolve: async (_networkId: string, ids: string[]) =>
            ids.map((id) => ({ id, active: activeById[id] !== false })),
        },
      },
    };
  }

  it('запрашивает живой поиск (mode=search): иначе теряет *-синонимы словоформ', async () => {
    // Сценарий блокера: легаси-ссылка «Исправленные ошибки», у мысли «Багфикс»
    // синоним «исправ* ошиб*». В dedupe (REST-дефолт после 11f14a81) сервер
    // такой словоформы не найдёт, и клик ушёл бы в ветку «создать».
    stubEtn(
      [
        hit({
          id: 'c0000000-0000-4000-8000-000000000003',
          title: 'Багфикс',
          synonyms: ['исправ* ошиб*'],
          matched_on: 'synonym',
          matched_synonym: 'исправ* ошиб*',
        }),
      ],
      {},
    );
    const out = await resolveLegacyWikiCandidates('net', 'Исправленные ошибки');
    assert.equal(lastDuplicateMode, 'search', 'резолвер обязан передать mode=search');
    assert.deepEqual(out.map((h) => h.title), ['Багфикс'], 'кандидат не потерян');
  });

  it('оставляет только точные совпадения (partial отсеивается)', async () => {
    stubEtn(
      [hit({ id: 'a0000000-0000-4000-8000-000000000001', title: 'Проба' }),
       hit({ id: 'b0000000-0000-4000-8000-000000000002', title: 'Пробный', matched_on: 'partial' })],
      {},
    );
    const out = await resolveLegacyWikiCandidates('net', 'Проба');
    assert.deepEqual(out.map((h) => h.title), ['Проба']);
  });

  it('неактуальные кандидаты исключаются из резолва', async () => {
    stubEtn(
      [hit({ id: 'a0000000-0000-4000-8000-000000000001', title: 'Проба' }),
       hit({ id: 'b0000000-0000-4000-8000-000000000002', title: 'Проба' })],
      { 'b0000000-0000-4000-8000-000000000002': false },
    );
    const out = await resolveLegacyWikiCandidates('net', 'Проба');
    assert.deepEqual(
      out.map((h) => h.id),
      ['a0000000-0000-4000-8000-000000000001'],
    );
  });
});
