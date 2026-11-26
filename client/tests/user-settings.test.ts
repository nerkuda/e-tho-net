/**
 * Юнит-тесты слоя серверных пользовательских настроек (0.12.1, задача d534eb35;
 * 0.17.1, задача 9230c527, ADR 3a829d25 / c4ea4ea8 / 0011f77a):
 * `lib/user-settings.ts`.
 *
 * Проверяют связку «настройки ↔ диспетчер»: приоритет ключей
 * `keymap_overrides` и legacy `comment_hotkeys`, применение к диспетчеру
 * сочетаний, канонизацию и отбрасывание негодных записей, полную карту при
 * записи с сохранением записей чужой версии клиента, миграцию старого ключа и
 * поведение при недоступном сервере.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

type Settings = typeof import('../src/renderer/lib/user-settings.js');
type Keymap = typeof import('../src/renderer/lib/keymap.js');

let settings: Settings;
let keymap: Keymap;

/** Подменяет `window.etn.me` минимальным моком. */
function stubMe(me: Record<string, unknown>): void {
  (globalThis as unknown as { window: { etn: unknown } }).window.etn = { me };
}

/** Мок `me` с серверными настройками; запись складывается в `written`. */
function stubServer(
  server: Record<string, unknown>,
  written: Array<{ key: string; value: unknown }> = [],
) {
  stubMe({
    getSettings: async () => ({ ...server }),
    setSetting: async (key: string, value: unknown) => {
      written.push({ key, value });
    },
  });
  return written;
}

/** Сочетание из значения, отправленного на сервер (для кратких проверок). */
function writtenMap(written: Array<{ key: string; value: unknown }>): unknown {
  assert.equal(written.length, 1, 'ровно одна запись на сервер');
  return written[0]!.value;
}

describe('слой серверных пользовательских настроек (lib/user-settings.ts)', () => {
  beforeEach(async () => {
    (globalThis as unknown as { window: Record<string, unknown> }).window = {};
    keymap = (await import('../src/renderer/lib/keymap.js')) as Keymap;
    keymap.keymapInternals.reset();
    settings = (await import('../src/renderer/lib/user-settings.js')) as Settings;
    // Слой держит прочитанную карту в памяти модуля: без сброса тесты делили бы её.
    settings.resetUserSettings();
  });

  afterEach(() => {
    settings.resetUserSettings();
  });

  it('parseCommentHotkeys: только карта «строка → непустая строка»', () => {
    assert.deepEqual(settings.parseCommentHotkeys(null), {});
    assert.deepEqual(settings.parseCommentHotkeys('Ctrl+B'), {});
    assert.deepEqual(settings.parseCommentHotkeys(['Ctrl+B']), {});
    assert.deepEqual(
      settings.parseCommentHotkeys({
        'comment.bold': 'Ctrl+Alt+B',
        'comment.italic': '',
        'comment.h3': 42,
        '': 'Ctrl+Q',
      }),
      { 'comment.bold': 'Ctrl+Alt+B' },
    );
  });

  it('parseKeymapOverrides: известные действия, канонизация, мусор отброшен', () => {
    assert.deepEqual(
      settings.parseKeymapOverrides({
        'comment.bold': 'ctrl+alt+b',
        'comment.italic': 'Ctrl',
        'comment.h1': '',
        'comment.h2': 42,
        'future.action': 'Ctrl+Alt+F',
        '': 'Ctrl+Q',
      }),
      { 'comment.bold': 'Ctrl+Alt+B' },
    );
    assert.deepEqual(settings.parseKeymapOverrides('Ctrl+B'), {});
    assert.deepEqual(settings.parseKeymapOverrides(['Ctrl+B']), {});
    assert.deepEqual(settings.parseKeymapOverrides(null), {});
  });

  it('loadUserSettings: keymap_overrides приоритетнее comment_hotkeys', async () => {
    stubServer({
      keymap_overrides: { 'comment.bold': 'Ctrl+Alt+B' },
      comment_hotkeys: { 'comment.bold': 'Ctrl+Shift+B', 'comment.italic': 'Ctrl+Alt+I' },
    });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.bold': 'Ctrl+Alt+B' });
  });

  it('loadUserSettings: legacy comment_hotkeys — резервный источник при отсутствии ключа', async () => {
    stubServer({
      comment_hotkeys: { 'comment.bold': 'Ctrl+B', 'comment.italic': 'Ctrl+Alt+I' },
    });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), {
      'comment.bold': 'Ctrl+B',
      'comment.italic': 'Ctrl+Alt+I',
    });
  });

  it('loadUserSettings: невалидное значение keymap_overrides = отсутствие ключа', async () => {
    for (const invalid of ['Ctrl+B', ['Ctrl+B'], null, 42, true]) {
      keymap.setKeymapOverrides({});
      stubServer({
        keymap_overrides: invalid,
        comment_hotkeys: { 'comment.italic': 'Ctrl+Alt+I' },
      });
      await settings.loadUserSettings();
      assert.deepEqual(
        keymap.getKeymapOverrides(),
        { 'comment.italic': 'Ctrl+Alt+I' },
        `значение ${JSON.stringify(invalid)} не должно закрывать legacy-ключ`,
      );
    }
  });

  it('loadUserSettings: пустая карта keymap_overrides — валидный ключ, legacy не читается', async () => {
    stubServer({
      keymap_overrides: {},
      comment_hotkeys: { 'comment.italic': 'Ctrl+Alt+I' },
    });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), {}, 'миграция завершена — старый ключ молчит');
  });

  it('loadUserSettings: одна негодная запись не мешает остальным, чужие actionId не применяются', async () => {
    stubServer({
      keymap_overrides: {
        'comment.bold': 'ctrl+alt+b',
        'comment.italic': '',
        'comment.h2': 42,
        'comment.h3': 'Ctrl',
        'future.action': 'Ctrl+Alt+F',
      },
    });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.bold': 'Ctrl+Alt+B' });
  });

  it('loadUserSettings: применяются действия лениво регистрируемых групп', async () => {
    // `allActions()` в момент загрузки их ещё не знает: `dialog.*`/`menu.*`
    // регистрируются при первом открытии диалога/меню.
    const registry = await import('../src/renderer/lib/action-registry.js');
    assert.equal(registry.getAction('menu.close'), undefined, 'группа не зарегистрирована');
    stubServer({ keymap_overrides: { 'menu.close': 'Ctrl+Alt+Q', 'dialog.close': 'Alt+X' } });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), {
      'menu.close': 'Ctrl+Alt+Q',
      'dialog.close': 'Alt+X',
    });
  });

  it('loadUserSettings: все объявленные группы реестра известны слою', async () => {
    const registry = (await import('../src/renderer/lib/action-registry.js')) as unknown as Record<
      string,
      unknown
    >;
    const groupIds = Object.entries(registry)
      .filter(([name, value]) => name.endsWith('_ACTION_DEFS') && Array.isArray(value))
      .flatMap(([, defs]) => (defs as ReadonlyArray<{ id: string }>).map((def) => def.id));
    assert.ok(groupIds.length > 0, 'в реестре есть объявленные группы');

    const value = Object.fromEntries(groupIds.map((id) => [id, 'Ctrl+Alt+Z']));
    stubServer({ keymap_overrides: value });
    await settings.loadUserSettings();
    const applied = keymap.getKeymapOverrides();
    const missing = groupIds.filter((id) => applied[id] !== 'Ctrl+Alt+Z');
    assert.deepEqual(
      missing,
      [],
      'новая группа реестра обязана попасть в известные действия — иначе её переназначения не применятся',
    );
  });

  it('loadUserSettings: сбой getSettings не сбрасывает действующий набор', async () => {
    keymap.setKeymapOverrides({ 'comment.bold': 'Ctrl+Alt+B' });
    stubMe({
      getSettings: async () => {
        throw new Error('offline');
      },
    });
    await assert.rejects(settings.loadUserSettings(), /offline/);
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.bold': 'Ctrl+Alt+B' });
  });

  it('resetUserSettings: возвращает умолчания и забывает прочитанную карту', async () => {
    stubServer({
      keymap_overrides: { 'comment.bold': 'Ctrl+Alt+B', 'future.action': 'Ctrl+Alt+F' },
    });
    await settings.loadUserSettings();
    settings.resetUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), {});

    const written = stubServer({});
    await settings.saveKeymapOverrides({});
    assert.deepEqual(
      writtenMap(written),
      {},
      'кэш прочитанной карты очищен — чужих записей не осталось',
    );
  });

  it('saveKeymapOverrides: полная карта сохраняет записи неизвестных actionId', async () => {
    stubServer({
      keymap_overrides: { 'comment.bold': 'Ctrl+B', 'future.action': 'Ctrl+Alt+F' },
    });
    await settings.loadUserSettings();

    const written = stubServer({});
    await settings.saveKeymapOverrides({ 'comment.bold': 'Ctrl+Alt+B' });
    assert.deepEqual(writtenMap(written), {
      'future.action': 'Ctrl+Alt+F',
      'comment.bold': 'Ctrl+Alt+B',
    });
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.bold': 'Ctrl+Alt+B' });
  });

  it('saveKeymapOverrides: сброс действия удаляет запись, чужие записи остаются', async () => {
    stubServer({
      keymap_overrides: {
        'comment.bold': 'Ctrl+B',
        'comment.italic': 'Ctrl+I',
        'future.action': 'Ctrl+Alt+F',
      },
    });
    await settings.loadUserSettings();

    const written = stubServer({});
    await settings.saveKeymapOverrides({ 'comment.italic': 'Ctrl+I' });
    assert.deepEqual(writtenMap(written), {
      'future.action': 'Ctrl+Alt+F',
      'comment.italic': 'Ctrl+I',
    });
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.italic': 'Ctrl+I' });
  });

  it('saveKeymapOverrides: канонизирует сочетания и не пишет снятые/пустые', async () => {
    const written = stubServer({});
    await settings.saveKeymapOverrides({
      'comment.bold': 'ctrl+alt+b',
      'comment.italic': null,
      'comment.h1': '',
      'comment.h2': 'Ctrl',
      'future.action': 'Ctrl+Q',
    });
    assert.deepEqual(writtenMap(written), { 'comment.bold': 'Ctrl+Alt+B' });
  });

  it('saveKeymapOverrides: пишет только keymap_overrides и применяет набор после успешного PUT', async () => {
    stubServer({ keymap_overrides: { 'comment.bold': 'Ctrl+B' } });
    await settings.loadUserSettings();

    const written = stubServer({});
    await settings.saveKeymapOverrides({ 'comment.italic': 'Ctrl+Alt+I' });
    assert.deepEqual(writtenMap(written), { 'comment.italic': 'Ctrl+Alt+I' });
    assert.equal(written.length, 1);
    assert.equal(written[0]!.key, 'keymap_overrides', 'в comment_hotkeys новый клиент не пишет');
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.italic': 'Ctrl+Alt+I' });
  });

  it('saveKeymapOverrides: ошибка PUT не применяет набор и не теряет прочитанное', async () => {
    stubServer({ keymap_overrides: { 'comment.bold': 'Ctrl+B', 'future.action': 'Ctrl+Alt+F' } });
    await settings.loadUserSettings();

    stubMe({
      getSettings: async () => ({}),
      setSetting: async () => {
        throw new Error('PUT 500');
      },
    });
    await assert.rejects(settings.saveKeymapOverrides({ 'comment.bold': 'Ctrl+Alt+B' }), /PUT 500/);
    assert.deepEqual(
      keymap.getKeymapOverrides(),
      { 'comment.bold': 'Ctrl+B' },
      'набор не применён',
    );

    const written = stubServer({});
    await settings.saveKeymapOverrides({});
    assert.deepEqual(
      writtenMap(written),
      { 'future.action': 'Ctrl+Alt+F' },
      'прочитанная карта цела',
    );
  });

  it('миграция: первая запись переносит записи comment_hotkeys в keymap_overrides', async () => {
    stubServer({
      comment_hotkeys: { 'comment.bold': 'Ctrl+Alt+B', 'comment.italic': 'ctrl+alt+i' },
    });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), {
      'comment.bold': 'Ctrl+Alt+B',
      'comment.italic': 'ctrl+alt+i',
    });

    const written = stubServer({});
    await settings.saveKeymapOverrides(keymap.getKeymapOverrides());
    assert.deepEqual(writtenMap(written), {
      'comment.bold': 'Ctrl+Alt+B',
      'comment.italic': 'Ctrl+Alt+I',
    });
    assert.equal(written[0]!.key, 'keymap_overrides');
  });

  it('смешанные версии: правка comment_hotkeys после записи keymap_overrides не применяется (e6f14427)', async () => {
    // Старый клиент 0.16.x меняет legacy-ключ, новый ключ уже существует.
    stubServer({
      keymap_overrides: { 'comment.bold': 'Ctrl+Alt+B' },
      comment_hotkeys: { 'comment.bold': 'Ctrl+Shift+B' },
    });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.bold': 'Ctrl+Alt+B' });

    // Ветвление сценария: новый ключ повреждён (не объект) — снова действует legacy.
    stubServer({
      keymap_overrides: 'broken',
      comment_hotkeys: { 'comment.bold': 'Ctrl+Shift+B' },
    });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), { 'comment.bold': 'Ctrl+Shift+B' });
  });

  it('известны глобальные действия из app.ts (GLOBAL_ACTIONS)', async () => {
    // Глобальные действия объявлены не в реестре, а в `app.ts`: слой обязан
    // видеть их и при применении, и при записи — иначе переназначение
    // глобального действия молча теряется.
    const { appInternals } = await import('../src/renderer/app.js');
    appInternals.registerGlobalActions();

    stubServer({ keymap_overrides: { 'app.copyThought': 'Ctrl+Alt+C' } });
    await settings.loadUserSettings();
    assert.deepEqual(keymap.getKeymapOverrides(), { 'app.copyThought': 'Ctrl+Alt+C' });

    const written = stubServer({});
    await settings.saveKeymapOverrides({});
    assert.deepEqual(
      writtenMap(written),
      {},
      'сброс глобального действия удаляет запись, а не хранит её как чужую',
    );
  });

  it('saveCommentHotkeys: legacy-писатель шлёт ключ comment_hotkeys с непустой картой', async () => {
    const written = stubServer({});
    await settings.saveCommentHotkeys({ 'comment.italic': 'Ctrl+Alt+I', 'comment.bold': null });
    assert.deepEqual(writtenMap(written), { 'comment.italic': 'Ctrl+Alt+I' });
    assert.equal(written[0]!.key, 'comment_hotkeys');
  });
});
