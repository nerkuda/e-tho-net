/**
 * Сторож объявленных mute-флагов GUI-сценариев стенда (0.17.2, ошибка
 * 93c9cee2 — остаток класса 5de0d411).
 *
 * Сценарий, чей гейт держится на подавлении realtime-кадра, обязан объявить
 * подстроку в самом файле — верхний ключ `stand.muteWsEvent`: генеративный
 * прогон «все сценарии» передаёт только `--scenario` и `--server-language`, и
 * без mute гейт ложно краснеет (правило — `ui-probe.md`, «Флаг объявляется
 * самим сценарием»).
 *
 * Граница сторожа. Проверяется ЯВНО записанный флаг с целевым значением
 * (`--mute-ws-event edit.released`) — исторический путь регресса: команда
 * запуска в описании обещает mute, а объявления в файле нет (так жили три
 * сценария до ошибки 93c9cee2). Проза без значения («явный --mute-ws-event
 * перекрывает объявление») не считается: значением может быть только
 * ASCII-тип события сервера. Зависимость от mute БЕЗ такого упоминания
 * статически не видна — её доказывает красная фаза прогона без флага.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const SCRIPTS_ROOT = path.join(path.resolve(import.meta.dirname, '..'), 'scripts');
/** Целевое значение: ASCII-тип события сервера (`edit.released`, `property-value.deleted`). */
const MUTE_FLAG = /--mute-ws-event\s+([a-z][a-z0-9_.:-]*)/g;

describe('GUI-сценарии: подавленный кадр объявлен в самом сценарии', () => {
  it('флаг с целевым значением объявлен в stand.muteWsEvent', () => {
    const found: string[] = [];
    for (const file of fs.readdirSync(SCRIPTS_ROOT).filter((name) => name.endsWith('.scenario.json'))) {
      const raw = fs.readFileSync(path.join(SCRIPTS_ROOT, file), 'utf8');
      const declared = (JSON.parse(raw) as { stand?: { muteWsEvent?: string } }).stand?.muteWsEvent ?? null;
      for (const match of raw.matchAll(MUTE_FLAG)) {
        if (match[1] !== declared) found.push(`${file} :: --mute-ws-event ${match[1]}; stand.muteWsEvent = ${JSON.stringify(declared)}`);
      }
    }
    const unique = [...new Set(found)];
    assert.deepEqual(
      unique,
      [],
      'Сценарий с гейтом на подавленном realtime-кадре объявляет подстроку в файле ' +
        '(ui-probe.md, «Флаг объявляется самим сценарием»); явный CLI-флаг её перекрывает:\n' +
        unique.join('\n'),
    );
  });
});
