/**
 * Признаки сохранённого определения отбора (wire-формат).
 *
 * `definitionUsesKeywords` отвечает на вопрос: меняет ли правка заголовка или
 * синонимов мысли состав этого отбора (блокер G3; блокер круга 4 проверки
 * 10f61d81). Понимает оба формата определения:
 *  - легаси-плоский `{ keywords: '…', keyword_scope: [...] }`;
 *  - AST `{ version, filter: <дерево> }`, где критерий «Найти слова» — лист
 *    `entity.kind === 'keywords'` с непустой областью и значением.
 *
 * Для AST обходятся группы `and`/`or`/`not` (поле `children`). Лист keywords
 * с пустой/отсутствующей областью или пустым значением — отключённое условие
 * (тип `FilterAstEntity` в `@etn/shared`: «пустой/отсутствующий scope —
 * условие отключено») и использованием не считается. Сортировка (`sort`) на
 * состав не влияет и не обходится.
 */

/** Есть ли в определении отбора непустой критерий «Найти слова». */
export function definitionUsesKeywords(definition: unknown): boolean {
  if (typeof definition !== 'object' || definition === null) return false;
  const flat = (definition as { keywords?: unknown }).keywords;
  if (typeof flat === 'string' && flat.trim() !== '') return true;
  return astNodeUsesKeywords((definition as { filter?: unknown }).filter);
}

/** Лист AST «Найти слова»: активен ли критерий (область и значение не пусты). */
function astLeafUsesKeywords(leaf: {
  entity: { kind?: unknown; scope?: unknown };
  value?: unknown;
}): boolean {
  if (leaf.entity.kind !== 'keywords') return false;
  const scope = leaf.entity.scope;
  if (!Array.isArray(scope) || scope.length === 0) return false;
  const value = leaf.value;
  if (value === undefined || value === null) return false;
  return !(typeof value === 'string' && value.trim() === '');
}

/** Обход дерева AST: лист keywords или группа с детьми. */
function astNodeUsesKeywords(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return false;
  const candidate = node as { entity?: unknown; value?: unknown; children?: unknown };
  if (typeof candidate.entity === 'object' && candidate.entity !== null) {
    return astLeafUsesKeywords(candidate as {
      entity: { kind?: unknown; scope?: unknown };
      value?: unknown;
    });
  }
  if (Array.isArray(candidate.children)) {
    return candidate.children.some((child) => astNodeUsesKeywords(child));
  }
  return false;
}
