/**
 * Сторож полноты карты дизайн-системы `lib/ui` (ошибка
 * e0604ba5-4b2f-4fae-93dd-1a3a7649abf9, карточка компонента
 * 997cc029-77ff-4c26-b7a5-37077e96ba40).
 *
 * AGENTS.md (раздел 0) делает `lib/ui/README.md` точкой входа агента в каталог
 * фасадов: перед созданием своего контрола агент сверяется с картой, а карточка
 * `lib/ui` требует обновлять карту при добавлении фасада. Сторож краснеет, если
 * модуль `lib/ui/*.ts` не заведён строкой каталога: фасад существует, а агент о
 * нём из карты не узнает — так и вышло с `nav-activation.ts`,
 * `nested-control.ts`, `slider.ts` и `focus-anchor.ts`.
 *
 * Строкой считается строка markdown-таблицы (`| ... |`) с именем модуля в
 * обратных кавычках: упоминание в прозе правил карту не заменяет. Barrel
 * `index.ts` не проверяется — его роль описана в разделе «Как пользоваться», а
 * реэкспорт каждого модуля стережёт `guard-ui-facades`.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'ui');

/**
 * Модули `lib/ui/*.ts` (кроме barrel `index.ts`), не упомянутые строкой
 * каталога в `README.md`. Упоминание модуля в прозе карту не заменяет.
 */
function findMissingReadmeRows(uiDir: string): string[] {
  const readme = fs.readFileSync(path.join(uiDir, 'README.md'), 'utf8');
  const rows = readme.split(/\r?\n/).filter((line) => line.trimStart().startsWith('|'));
  return fs
    .readdirSync(uiDir)
    .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
    .filter((name) => !rows.some((row) => row.includes(`\`${name}\``)))
    .sort();
}

describe('guard: карта lib/ui/README.md полна (ошибка e0604ba5)', () => {
  it('каждый модуль lib/ui заведён строкой каталога карты', () => {
    const missing = findMissingReadmeRows(UI_ROOT);
    assert.deepEqual(
      missing,
      [],
      `Модули lib/ui без строки каталога в README.md: ${missing.join(', ')}. ` +
        'Карта — точка входа агента (AGENTS.md, раздел 0): новый фасад обязан ' +
        'получить строку «назначение / экспорт / ссылки» вместе с кодом.',
    );
  });

  it('правило полноты карты краснеет на умышленном нарушении', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-ui-readme-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'README.md'),
        '# Карта\n\nВ прозе упомянут `orphan.ts`.\n\n' +
          '| Модуль | Назначение |\n| --- | --- |\n| `known.ts` | есть строка |\n',
        'utf8',
      );
      fs.writeFileSync(path.join(dir, 'known.ts'), 'export const a = 1;\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'orphan.ts'), 'export const b = 2;\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'index.ts'), 'export {} from "./known.js";\n', 'utf8');
      assert.deepEqual(
        findMissingReadmeRows(dir),
        ['orphan.ts'],
        'модуль без строки каталога обязан попадать в нарушение, а упоминание в прозе — нет',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
