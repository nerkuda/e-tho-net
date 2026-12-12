/**
 * Сторож: запись значения свойства-связи проверяет СУЩЕСТВОВАНИЕ цели, но НЕ
 * её тип (ошибка 55853d6e; ревизия карточки 12.12.2026).
 *
 * Класс дефекта: на общем доменном пути записи (REST `PUT …/properties/{key}`,
 * MCP `etn.thoughts.write` / `etn.properties.add`, реестр и применение
 * дефолта) исчезает проверка существования цели — создаётся ребро к
 * несуществующей мысли. Обратный класс: возвращается отказ по типу цели
 * (`allowed_opposite_type_ids` / legacy `config.allowed_target_type_ids`),
 * которого нет в контракте 0.17.2: набор привязок — подсказка пикера GUI,
 * а не ограничение записи.
 *
 * Четыре прямые точки проверки существования (DoD ревизии 12.12.2026):
 *   * `setLinkPropertyTargets` (set-запись, REST и MCP);
 *   * `addLinkPropertyTarget` (add-запись, REST и MCP);
 *   * `normalizeLinkDefaultValue` (путь записи дефолта в реестр :609);
 *   * `filterApplicableLinkDefaultTargets` (применение дефолта — молчаливый
 *     пропуск неприменимой цели).
 *
 * Сторож структурный: читает исходник `property-service.ts` и требует вызов
 * `assertLinkTargetExists` в каждой из четырёх функций. Поведение этих точек
 * проверяют `link-property-write-service.test.ts` и
 * `property-freedom-0.14.1.test.ts`; структурная проверка ловит возврат
 * проверки типа или потерю вызова существования на любой из точек.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const PROPERTY_SERVICE_SOURCE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'domain',
  'property-service.ts',
);

const SOURCE = fs.readFileSync(PROPERTY_SERVICE_SOURCE, 'utf8');

/** Исходник одной top-level функции — до следующей top-level `function`. */
function functionSource(name: string): string {
  const marker = `function ${name}(`;
  const start = SOURCE.indexOf(marker);
  assert.notEqual(start, -1, `property-service.ts: функция ${name} не найдена`);
  const tail = SOURCE.slice(start + marker.length);
  const boundary = tail.search(/\n(?:export )?function /u);
  return boundary === -1 ? tail : tail.slice(0, boundary);
}

describe('guard: запись свойства-связи проверяет существование, а не тип цели (55853d6e)', () => {
  it('проверка типа цели снята: остался только assertLinkTargetExists', () => {
    assert.match(SOURCE, /function assertLinkTargetExists\(/u, 'нет отдельной проверки существования');
    assert.doesNotMatch(SOURCE, /validateLinkTargetType/u, 'проверка типа цели вернулась');
    assert.doesNotMatch(
      SOURCE,
      /does not accept a value of this type/u,
      'вернулся отказ записи по типу цели',
    );
    assert.doesNotMatch(
      SOURCE,
      /allowedOppositeTypeIdsForValidation/u,
      'вернулся отбор типов цели для валидации записи',
    );
  });

  it('существование цели проверяется на четырёх прямых точках', () => {
    for (const name of [
      'setLinkPropertyTargets',
      'addLinkPropertyTarget',
      'normalizeLinkDefaultValue',
      'filterApplicableLinkDefaultTargets',
    ]) {
      const body = functionSource(name);
      assert.match(
        body,
        /assertLinkTargetExists\(/u,
        `${name}: потеряна проверка существования цели при записи`,
      );
    }
  });
});
