/**
 * Имя слоя в шаблонах — всегда именительный падеж (ошибка dd081c7d).
 *
 * Имя слоя задаёт пользователь, поэтому вычислить падеж нельзя. Правило:
 * подстановка имени стоит ПОСЛЕ слова «слой»/«layer»/「层」 — падеж и роль
 * несёт это слово, а само имя остаётся в той форме, в какой его ввели.
 * Сторож покрывает ВСЕ шаблоны локалей, куда подставляется имя слоя (карта
 * ниже), во всех локалях (ru/en/zh), и запрещает возвращать отдельные падежные
 * формы основы (`layers.menu.baseTo`, `layerMerge.base`), из-за которых и
 * появились фразы «Отличия от «Основа»» / «в «Основу»».
 *
 * Полнота карты проверяется отдельно: любой НОВЫЙ ключ группы `layers.*` /
 * `layerMerge.*` с подстановкой в кавычках обязан быть классифицирован —
 * либо это имя слоя (тогда он в карте и подчиняется правилу), либо мысль
 * (тогда он в {@link NON_LAYER_QUOTED_KEYS}).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { en } from '../src/renderer/lib/locales/en.js';
import { ru } from '../src/renderer/lib/locales/ru.js';
import { zh } from '../src/renderer/lib/locales/zh.js';

type Catalog = Record<string, string>;

const CATALOGS: ReadonlyArray<readonly [string, Catalog]> = [
  ['ru', ru as unknown as Catalog],
  ['en', en as unknown as Catalog],
  ['zh', zh as unknown as Catalog],
];

/**
 * Ключ → номера подстановок `%n`, в которые попадает ИМЯ СЛОЯ.
 * Остальные подстановки (заголовок мысли, количество, список имён) этой
 * проверке не подлежат.
 */
const LAYER_NAME_PLACEHOLDERS: Readonly<Record<string, readonly number[]>> = {
  'layers.menu.diff': [1],
  'layers.menu.merge': [1, 2],
  'layers.menu.delete': [1],
  'layers.propertiesLayer2': [1],
  'layers.deleteLayer': [1],
  'layers.otlichiya': [1, 2],
  'layers.allEditsLayerWillMovedKonflikte': [1],
  'layers.merge': [1, 2],
  'layerMerge.editsLayerRazreshayutsyaOtnosheniyu': [2, 3],
  'layerMerge.allEditsLayerWillDeletedVernetsya': [1],
  'layerMerge.versionLayerPerenositsyaCelikomChangesThis': [1],
  'layerMerge.mergeThought': [1],
  'layerMerge.mergeVybrannyeThought': [1],
  'layerMerge.merged': [1],
};

/**
 * Ключи-исключения: подстановка в кавычках несёт НЕ имя слоя, а заголовок
 * мысли. Значение — явное основание классификации (не пустая строка), которое
 * проверяется вместе с шаблоном: исключение не может содержать слово-«слой»
 * и обязано содержать слово-«мысль». Так ошибочный перенос ключа слоя сюда
 * краснит тест, а не остаётся зелёным.
 */
const NON_LAYER_QUOTED_KEYS: Readonly<Record<string, string>> = {
  'layerMerge.thought': 'одна мысль: заголовок в винительном контексте «Слить мысль…»',
  'layers.editsThought': 'правки мысли: заголовок в заголовке окна отличий',
};

/** Ключи группы слоёв (`layers.*`, `layerMerge.*`). */
const LAYER_KEY_RE = /^(?:layers|layerMerge)\./;

/** Подстановка `%n` в кавычках (`«%1»`, `“%1”`, `「%1」`). */
const QUOTED_SUBSTITUTION_RE = /[«“「]+%\d/u;

/**
 * Слово-носитель падежа, которое обязано стоять непосредственно перед
 * кавычками с именем слоя. Регулярка проверяет КОНЕЦ префикса до подстановки.
 */
const GENERIC_LAYER_NOUN: Readonly<Record<string, RegExp>> = {
  ru: /(?:^|\s)сло[а-яё]*$/u,
  en: /(?:^|\s)layer$/i,
  zh: /层$/,
};

/**
 * Слово «слой» в любом месте и падеже — запрещено в шаблоне-исключении: там
 * подставляется мысль, а не слой.
 */
const ANY_LAYER_NOUN: Readonly<Record<string, RegExp>> = {
  ru: /сло[а-яё]*/iu,
  en: /\blayers?\b/i,
  zh: /层/,
};

/** Слово «мысль» — обязательное основание исключения (все локали). */
const THOUGHT_TITLE_MARKER: Readonly<Record<string, RegExp>> = {
  ru: /мысл/iu,
  en: /\bthought\b/i,
  zh: /想法/,
};

/** Кавычки, в которые шаблоны заворачивают имя слоя. */
const OPENING_QUOTES_RE = /[«“"「]+$/u;

/** Префикс шаблона до подстановки `%index`, без открывающей кавычки. */
function prefixBefore(template: string, index: number): string {
  const marker = `%${index}`;
  const at = template.indexOf(marker);
  assert.ok(at >= 0, `в шаблоне нет подстановки ${marker}: ${template}`);
  return template.slice(0, at).replace(OPENING_QUOTES_RE, '').trimEnd();
}

/** Подставить значения в шаблон (как `t()` — позиционные `%1`, `%2`, …). */
function render(template: string, params: readonly string[]): string {
  return template.replace(/%(\d+)/g, (_match, number: string) => params[Number(number) - 1] ?? '');
}

describe('имя слоя в шаблонах — именительный падеж (ошибка dd081c7d)', () => {
  for (const [code, catalog] of CATALOGS) {
    it(`${code}: каждая подстановка имени слоя стоит после слова «слой»`, () => {
      const noun = GENERIC_LAYER_NOUN[code];
      assert.ok(noun !== undefined, `нет правила для локали ${code}`);
      for (const [key, indices] of Object.entries(LAYER_NAME_PLACEHOLDERS)) {
        const template = catalog[key];
        assert.ok(typeof template === 'string' && template !== '', `${code}: шаблон ${key} есть`);
        for (const index of indices) {
          const prefix = prefixBefore(template, index);
          assert.match(
            prefix,
            noun,
            `${code}.${key}: имя слоя %${index} обязано идти после слова-«слоя» (падеж несёт оно), а не в падежной фразе: «${template}»`,
          );
        }
      }
    });
  }

  it('падежные формы основы удалены из всех локалей', () => {
    for (const [code, catalog] of CATALOGS) {
      assert.equal('layers.menu.baseTo' in catalog, false, `${code}: нет отдельной винительной формы`);
      assert.equal('layerMerge.base' in catalog, false, `${code}: нет отдельной падежной подписи цели`);
      // Имя основы — ровно именительный падеж, его подставляют в шаблоны.
      assert.equal(typeof catalog['layers.menu.base'], 'string', `${code}: имя основы есть`);
    }
    assert.equal((ru as unknown as Catalog)['layers.menu.base'], 'Основа');
  });

  it('карта покрывает все ключи слоёв с подстановкой в кавычках', () => {
    for (const [code, catalog] of CATALOGS) {
      const quoted = Object.entries(catalog)
        .filter(
          ([key, template]) => LAYER_KEY_RE.test(key) && QUOTED_SUBSTITUTION_RE.test(template),
        )
        .map(([key]) => key)
        .filter((key) => !(key in NON_LAYER_QUOTED_KEYS))
        .sort();
      assert.deepEqual(
        quoted,
        Object.keys(LAYER_NAME_PLACEHOLDERS).sort(),
        `${code}: новый ключ слоёв с подстановкой в кавычках обязан быть классифицирован — ` +
          'имя слоя (в LAYER_NAME_PLACEHOLDERS и после слова-«слоя») или заголовок мысли ' +
          '(в NON_LAYER_QUOTED_KEYS с основанием)',
      );
    }
  });

  it('исключения карты — только заголовки мыслей, с основанием', () => {
    for (const [code, catalog] of CATALOGS) {
      const layerNoun = ANY_LAYER_NOUN[code];
      const thoughtMarker = THOUGHT_TITLE_MARKER[code];
      assert.ok(layerNoun !== undefined && thoughtMarker !== undefined, `нет правил для ${code}`);
      for (const [key, reason] of Object.entries(NON_LAYER_QUOTED_KEYS)) {
        assert.ok(reason.trim() !== '', `${code}.${key}: у исключения должно быть основание`);
        const template = catalog[key];
        assert.ok(typeof template === 'string' && template !== '', `${code}: шаблон ${key} есть`);
        // Ключ слоя, ошибочно отнесённый к исключениям, почти всегда несёт
        // слово-«слой» перед подстановкой — это ловится ЗДЕСЬ, даже если
        // правило падежа такой ключ уже не проверяет.
        assert.doesNotMatch(
          template,
          layerNoun,
          `${code}.${key}: исключение не может быть шаблоном имени слоя (в нём слово-«слой»): «${template}»`,
        );
        // И наоборот: основание исключения обязано подтверждаться шаблоном —
        // в кавычках подставляется мысль.
        assert.match(
          template,
          thoughtMarker,
          `${code}.${key}: в исключении должна подставляться мысль, а не слой: «${template}»`,
        );
      }
    }
  });

  it('фразы из постановки читаются правильно для любого имени', () => {
    const base = (ru as unknown as Catalog)['layers.menu.base'];
    assert.ok(typeof base === 'string', 'ru: имя основы есть');
    const arbitrary = 'Правки августа';
    assert.equal(render(ru['layers.menu.diff'], [base]), 'Отличия от слоя «Основа»…');
    assert.equal(
      render(ru['layers.menu.merge'], ['реструктуризация раздела X', base]),
      'Слить слой «реструктуризация раздела X» в слой «Основа»…',
    );
    assert.equal(
      render(ru['layers.allEditsLayerWillMovedKonflikte'], [base]),
      'Все правки слоя будут перенесены в слой «Основа». При конфликте (строка изменилась в основе после создания слоя) слияние не выполнится — вы увидите список расхождений.',
    );
    assert.equal(
      render(ru['layerMerge.allEditsLayerWillDeletedVernetsya'], [base]),
      'Все правки в слое будут удалены — вернётся версия из слоя «Основа». Отменить нельзя.',
    );
    assert.equal(
      render(ru['layerMerge.merged'], [base, '3']),
      'Слито в слой «Основа»: 3.',
    );
    // Произвольное имя (без падежных форм) стоит как введено — шаблон его не склоняет.
    assert.equal(render(ru['layers.merge'], [arbitrary, base]), 'Слить слой «Правки августа» в слой «Основа»?');
    assert.equal(
      render(ru['layers.otlichiya'], [arbitrary, base]),
      'Отличия слоя «Правки августа» от слоя «Основа»',
    );
    assert.equal(render(ru['layers.deleteLayer'], [arbitrary]), 'Удалить слой «Правки августа»?');
    assert.equal(
      render(ru['layers.propertiesLayer2'], [arbitrary]),
      'Свойства слоя «Правки августа»',
    );
  });
});
