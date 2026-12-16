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
 *
 * Слово-«слой» и слово-«мысль» распознаются ТОЛЬКО в своих словоформах и с
 * границами слов: иначе сторож ложно краснел бы на «числе», «сложном», «слове»
 * (ошибка dd081c7d) и отвергал бы легитимное исключение с иной формулировкой.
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
 * кавычками с именем слоя. Регулярка проверяет КОНЕЦ префикса до подстановки
 * и принимает только словоформы существительного «слой»: «число», «сложный»,
 * «слово» и прочие слова с корнем «сло» падеж не несут.
 */
const GENERIC_LAYER_NOUN: Readonly<Record<string, RegExp>> = {
  ru: /(?:^|[^\p{L}])сло(?:й|я|ю|ем|е|и|ёв|ям|ями|ях)$/iu,
  en: /(?:^|[^\p{L}])layers?$/iu,
  zh: /层$/u,
};

/**
 * Слово «слой» в любой падежной форме — запрещено в шаблоне-исключении: там
 * подставляется мысль, а не слой. Границы слов (не буква слева и справа)
 * не дают совпасть «числу», «сложному» и «слову».
 */
const ANY_LAYER_NOUN: Readonly<Record<string, RegExp>> = {
  ru: /(?<![\p{L}])сло(?:й|я|ю|ем|е|и|ёв|ям|ями|ях)(?![\p{L}])/iu,
  en: /(?<![\p{L}])layers?(?![\p{L}])/iu,
  // В китайском нет пробелов: 层 — слово «слой», пока не входит в известные
  // составные слова не про слои (层次/层面/层级/层出不穷).
  zh: /层(?![次面级出])/,
};

/**
 * Слово «мысль» — обязательное основание исключения (все локали). Принимаются
 * разумные падежные формы: мысль, мысли, мыслью, мыслей, мыслям, мыслями,
 * мыслях (en — thought/thoughts, zh — 想法).
 */
const THOUGHT_TITLE_MARKER: Readonly<Record<string, RegExp>> = {
  ru: /(?<![\p{L}])мысл(?:ь|и|ью|ей|ям|ями|ях)(?![\p{L}])/iu,
  en: /(?<![\p{L}])thoughts?(?![\p{L}])/iu,
  zh: /想法/,
};

/** Правило локали по умолчанию. */
function ruleFor(rules: Readonly<Record<string, RegExp>>, code: string): RegExp {
  const rule = rules[code];
  assert.ok(rule !== undefined, `нет правила для локали ${code}`);
  return rule;
}

/** Упоминает ли текст слово-«слой» в любой падежной форме. */
function mentionsLayerNoun(code: string, text: string): boolean {
  return ruleFor(ANY_LAYER_NOUN, code).test(text);
}

/** Подтверждает ли текст, что подстановка в кавычках — мысль. */
function mentionsThoughtNoun(code: string, text: string): boolean {
  return ruleFor(THOUGHT_TITLE_MARKER, code).test(text);
}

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
      const noun = ruleFor(GENERIC_LAYER_NOUN, code);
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
      for (const [key, reason] of Object.entries(NON_LAYER_QUOTED_KEYS)) {
        assert.ok(reason.trim() !== '', `${code}.${key}: у исключения должно быть основание`);
        const template = catalog[key];
        assert.ok(typeof template === 'string' && template !== '', `${code}: шаблон ${key} есть`);
        // Ключ слоя, ошибочно отнесённый к исключениям, почти всегда несёт
        // слово-«слой» перед подстановкой — это ловится ЗДЕСЬ, даже если
        // правило падежа такой ключ уже не проверяет.
        assert.equal(
          mentionsLayerNoun(code, template),
          false,
          `${code}.${key}: исключение не может быть шаблоном имени слоя (в нём слово-«слой»): «${template}»`,
        );
        // И наоборот: основание исключения обязано подтверждаться шаблоном —
        // в кавычках подставляется мысль.
        assert.equal(
          mentionsThoughtNoun(code, template),
          true,
          `${code}.${key}: в исключении должна подставляться мысль, а не слой: «${template}»`,
        );
      }
    }
  });

  it('регресс: «число»/«сложный»/«слово» не считаются словом-«слоем»', () => {
    // Основание будущего исключения — произвольный текст; корень «сло» в
    // обычных словах не делает его шаблоном имени слоя (ошибка dd081c7d:
    // широкий шаблон /сло[а-яё]*/ краснил на «числе», «сложном», «слове»).
    const thoughtText = 'Слить мысль «%1»: это сложный случай, число правок и слово-маркер';
    assert.equal(mentionsLayerNoun('ru', thoughtText), false, 'обычные слова с «сло» — не слой');
    assert.equal(mentionsThoughtNoun('ru', thoughtText), true, '«мысль» — основание исключения');

    // А слово-«слой» в любой падежной форме по-прежнему считается шаблоном слоя.
    for (const phrase of [
      'Слить слой «%1» в слой «%2»?',
      'Отличия от слоя «%1»…',
      'Слито в слой «%1»: %2.',
      'Все правки в слое будут удалены',
      'слоями',
      'слоёв',
    ]) {
      assert.equal(mentionsLayerNoun('ru', phrase), true, `слово-«слой» пропущено: «${phrase}»`);
    }

    assert.equal(mentionsLayerNoun('en', 'Edits of thought “%1”'), false);
    assert.equal(mentionsLayerNoun('en', 'Merge layer “%1” into layer “%2”?'), true);
    // 层 в составном слове не про слой — не шаблон имени слоя.
    assert.equal(mentionsLayerNoun('zh', '想法「%1」的层次修改'), false);
    assert.equal(mentionsLayerNoun('zh', '层「%1」与层「%2」的差异'), true);
  });

  it('регресс: мысль-основание принимается в любой разумной словоформе', () => {
    for (const form of ['мысль', 'мысли', 'мыслью', 'мыслей', 'мыслями', 'мыслях']) {
      assert.equal(
        mentionsThoughtNoun('ru', `${form} «%1»`),
        true,
        `форма «${form}» обязана приниматься как основание исключения`,
      );
    }
    assert.equal(mentionsThoughtNoun('en', 'Edits of thought “%1”'), true);
    assert.equal(mentionsThoughtNoun('en', 'Edits of thoughts “%1”'), true);
    assert.equal(mentionsThoughtNoun('zh', '想法「%1」的修改'), true);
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
