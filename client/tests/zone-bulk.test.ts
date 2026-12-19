/**
 * Массовые команды зоны карты «Добавить все к выделению» и «Удалить все из
 * выделения» (задача 10f61d81, версия 0.17.2).
 *
 * Юнит-проверки чистой логики `canvas/zone-bulk.ts`:
 *  - доступность пунктов меню зоны по снимку состава и выделению (пустая зона,
 *    догрузка, отбор, «всё уже выделено», выделенное вне зоны);
 *  - полный сбор состава страницами (all-or-nothing, дедупликация, фокус);
 *  - применение к выделению: число фактических изменений и «только мысли зоны»;
 *  - цикл команды: ошибка страницы ничего не добавляет и даёт повтор, повтор
 *    догружает целиком, отмена сменой контекста не трогает выделение.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  collectZonePages,
  EMPTY_ZONE_BULK,
  runZoneBulkCommand,
  zoneBulkAvailability,
  type ZoneBulkPage,
  type ZoneBulkPorts,
  type ZoneBulkReport,
  type ZoneBulkSnapshot,
} from '../src/renderer/canvas/zone-bulk.js';

/** Снимок непустой зоны, загруженной частично (первая страница). */
function snapshot(over: Partial<ZoneBulkSnapshot> = {}): ZoneBulkSnapshot {
  return {
    total: 5,
    mode: 'neighbors',
    collecting: false,
    viewUnavailable: false,
    knownIds: ['a', 'b'],
    completeIds: null,
    ...over,
  };
}

/** Страница состава зоны. */
function page(ids: string[], total: number): ZoneBulkPage {
  return { items: ids.map((id) => ({ id })), total };
}

describe('доступность массовых команд зоны', () => {
  it('пустая и неизвестная зона — оба пункта недоступны', () => {
    assert.deepEqual(zoneBulkAvailability(snapshot({ total: 0 }), []), {
      add: false,
      remove: false,
    });
    assert.deepEqual(zoneBulkAvailability(EMPTY_ZONE_BULK, []), {
      add: false,
      remove: false,
    });
  });

  it('идущая догрузка и недоступный отбор — оба пункта недоступны', () => {
    assert.deepEqual(zoneBulkAvailability(snapshot({ collecting: true }), ['a']), {
      add: false,
      remove: false,
    });
    assert.deepEqual(zoneBulkAvailability(snapshot({ viewUnavailable: true }), ['a']), {
      add: false,
      remove: false,
    });
  });

  it('частично загруженная зона: добавить можно, удалять нечего', () => {
    assert.deepEqual(zoneBulkAvailability(snapshot(), []), { add: true, remove: false });
  });

  it('выделена часть зоны — доступны обе команды', () => {
    assert.deepEqual(zoneBulkAvailability(snapshot(), ['b']), { add: true, remove: true });
  });

  it('выделено вне зоны — «Удалить все» недоступен', () => {
    assert.deepEqual(zoneBulkAvailability(snapshot(), ['outside']), {
      add: true,
      remove: false,
    });
  });

  it('недогруженная зона: «всё выделено» не утверждается даже при полном выделении видимого', () => {
    // 2 из 5 загружено и выделено — недогруженные страницы могут быть не выделены.
    assert.deepEqual(zoneBulkAvailability(snapshot(), ['a', 'b']), {
      add: true,
      remove: true,
    });
  });

  it('полностью загруженная зона с полным выделением — «Добавить все» недоступен', () => {
    assert.deepEqual(
      zoneBulkAvailability(snapshot({ knownIds: ['a', 'b', 'c'], total: 3 }), ['a', 'b', 'c']),
      { add: false, remove: true },
    );
  });

  it('собранный полный состав: повторное добавление недоступно, часть — доступна', () => {
    const complete = snapshot({ completeIds: ['a', 'b', 'c'], total: 3 });
    assert.deepEqual(zoneBulkAvailability(complete, ['a', 'b', 'c']), {
      add: false,
      remove: true,
    });
    assert.deepEqual(zoneBulkAvailability(complete, ['a']), { add: true, remove: true });
  });

  it('кэш полного состава покрывает известный состав — «всё выделено» достоверно', () => {
    // Известные id входят в собранный состав; выделены все и, кроме того,
    // мысль вне зоны — повторное добавление недоступно.
    const complete = snapshot({ completeIds: ['a', 'b', 'c'], knownIds: ['a', 'b'], total: 3 });
    assert.deepEqual(zoneBulkAvailability(complete, ['a', 'b', 'c', 'outside']), {
      add: false,
      remove: true,
    });
  });

  it('состав отбора сменился при том же total — кэш недействителен (блокер 1 круга 2)', () => {
    // После «Добавить все» (4 мысли) отбор пересобрался: одна мысль вышла из
    // типа, внешняя вошла. `total` тот же 4, окрестность не менялась; кэш
    // хранит старые id. «Вся зона выделена» — неверно: в известном составе
    // есть id вне кэша, и «Добавить все» обязан быть доступен.
    const recomposed = snapshot({
      mode: 'view',
      total: 4,
      knownIds: ['new1', 'new2', 'new3', 'new4'],
      completeIds: ['old1', 'old2', 'old3', 'old4'],
    });
    assert.deepEqual(zoneBulkAvailability(recomposed, ['old1', 'old2', 'old3', 'old4']), {
      add: true,
      remove: false,
    });
    // Как только новый состав собран полностью и выделен — пункт гаснет.
    const collected = snapshot({
      mode: 'view',
      total: 4,
      knownIds: ['new1', 'new2', 'new3', 'new4'],
      completeIds: ['new1', 'new2', 'new3', 'new4'],
    });
    assert.deepEqual(zoneBulkAvailability(collected, ['new1', 'new2', 'new3', 'new4']), {
      add: false,
      remove: true,
    });
  });

  it('кэш покрывает известные id при частично известном составе — граница второго слоя', () => {
    // Известны первые 100 id из 120, кэш — все 120 старых. Покрытие есть,
    // поэтому кэш применяется и «всё выделено» считается достоверным. Замена
    // мысли на недогруженной странице вторым слоем НЕ видна: в снимке нет
    // версии/подписи состава. На живом пути её закрывает событийный сброс кэша
    // ДО фонового прогона (canvas.ts, onQueryInvalidated, режим view): прогон
    // может не дойти до onViewResultUpdated при неизменной сигнатуре
    // загруженных страниц (блокер круга 3 проверки 10f61d81). Здесь
    // зафиксировано поведение самой функции при частично известном составе.
    const oldIds = Array.from({ length: 120 }, (_, index) => `old${index}`);
    const partial = snapshot({
      mode: 'view',
      total: 120,
      knownIds: oldIds.slice(0, 100),
      completeIds: oldIds,
    });
    assert.deepEqual(zoneBulkAvailability(partial, oldIds), { add: false, remove: true });
  });

  it('отбор: размер и известная часть берутся из прогона представления', () => {
    const view = snapshot({
      mode: 'view',
      total: 120,
      knownIds: ['a', 'b'],
      viewUnavailable: false,
    });
    assert.deepEqual(zoneBulkAvailability(view, []), { add: true, remove: false });
    assert.deepEqual(zoneBulkAvailability(view, ['a']), { add: true, remove: true });
  });
});

describe('полный сбор состава зоны страницами', () => {
  it('обходит все страницы, схлопывает дубли и сохраняет порядок', async () => {
    const requested: number[] = [];
    const sizes = [
      page(['a', 'b'], 120),
      page(['b', 'c'], 120),
      page([], 120),
    ];
    const collected = await collectZonePages(
      (offset) => {
        requested.push(offset);
        return Promise.resolve(sizes.shift() ?? page([], 120));
      },
      50,
    );
    assert.deepEqual(collected, { ids: ['a', 'b', 'c'], total: 120 });
    // Offset серверной пагинации считается по строкам страницы (дубль «b»
    // тоже занимает строку), а не по уникальным id.
    assert.deepEqual(requested, [0, 2, 4]);
  });

  it('мысль в фокусе в состав не попадает', async () => {
    const collected = await collectZonePages(
      () => Promise.resolve(page(['focus', 'a'], 2)),
      50,
      'focus',
    );
    assert.deepEqual(collected.ids, ['a']);
  });

  it('ошибка любой страницы отменяет сбор целиком (all-or-nothing)', async () => {
    let calls = 0;
    await assert.rejects(
      collectZonePages(() => {
        calls += 1;
        if (calls === 2) return Promise.reject(new Error('страница недоступна'));
        return Promise.resolve(page(['a', 'b'], 200));
      }, 50),
      /страница недоступна/,
    );
    assert.equal(calls, 2);
  });

  it('пустая страница считается концом набора даже при большем total', async () => {
    const collected = await collectZonePages(
      (offset) => Promise.resolve(offset === 0 ? page(['a'], 500) : page([], 500)),
      50,
    );
    assert.deepEqual(collected.ids, ['a']);
  });

  it('предохранитель цикла ограничивает 10 000 СТРАНИЦ, а не id (замечание 2)', async () => {
    // Каждая страница несёт один новый id, сервер обещает 20 000: цикл обязан
    // остановиться на 10 000-й странице. Это граница фактического поведения
    // (защита от зацикливания на битом ответе), а не обещание «10 000 id»:
    // при pageSize 50 предел — 500 000 id, при 100 — 1 000 000.
    let calls = 0;
    const collected = await collectZonePages((offset) => {
      calls += 1;
      return Promise.resolve(page([`id${offset}`], 20_000));
    }, 1);
    assert.equal(calls, 10_000, 'итераций ровно на предохранителе');
    assert.equal(collected.ids.length, 10_000, 'собрано по одному id со страницы');
    assert.equal(collected.total, 20_000);
  });
});

describe('применение состава зоны к выделению', () => {
  it('«Добавить все» сообщает число новых id и не дублирует существующие', async () => {
    let selection = ['a', 'outside'];
    const reports: ZoneBulkReport[] = [];
    const ports: ZoneBulkPorts = {
      collect: () => Promise.resolve(['a', 'b', 'c']),
      selection: () => selection,
      add: (ids) => {
        selection = [...new Set([...selection, ...ids])];
      },
      remove: (ids) => {
        const drop = new Set(ids);
        selection = selection.filter((id) => !drop.has(id));
      },
      report: (message) => reports.push(message),
    };
    await runZoneBulkCommand('add', ports);
    assert.deepEqual(selection, ['a', 'outside', 'b', 'c']);
    assert.deepEqual(reports, [{ kind: 'added', count: 2 }]);
  });

  it('«Удалить все» снимает только мысли зоны, выделенное вне зоны остаётся', async () => {
    let selection = ['a', 'outside', 'b'];
    const reports: ZoneBulkReport[] = [];
    const ports: ZoneBulkPorts = {
      collect: () => Promise.resolve(['a', 'b', 'c']),
      selection: () => selection,
      add: () => undefined,
      remove: (ids) => {
        const drop = new Set(ids);
        selection = selection.filter((id) => !drop.has(id));
      },
      report: (message) => reports.push(message),
    };
    await runZoneBulkCommand('remove', ports);
    assert.deepEqual(selection, ['outside']);
    assert.deepEqual(reports, [{ kind: 'removed', count: 2 }]);
  });

  it('повторное добавление при полном выделении ничего не меняет и сообщает 0', async () => {
    let selection = ['a', 'b'];
    const reports: ZoneBulkReport[] = [];
    await runZoneBulkCommand('add', {
      collect: () => Promise.resolve(['a', 'b']),
      selection: () => selection,
      add: (ids) => {
        selection = [...new Set([...selection, ...ids])];
      },
      remove: () => undefined,
      report: (message) => reports.push(message),
    });
    assert.deepEqual(selection, ['a', 'b']);
    assert.deepEqual(reports, [{ kind: 'added', count: 0 }]);
  });

  it('ошибка сбора: выделение не меняется, сбой уходит с повтором, повтор догружает целиком', async () => {
    let selection = ['outside'];
    let attempt = 0;
    const reports: ZoneBulkReport[] = [];
    const ports: ZoneBulkPorts = {
      collect: () => {
        attempt += 1;
        if (attempt === 1) return Promise.reject(new Error('сеть недоступна'));
        return Promise.resolve(['a', 'b', 'c']);
      },
      selection: () => selection,
      add: (ids) => {
        selection = [...new Set([...selection, ...ids])];
      },
      remove: () => undefined,
      report: (message) => reports.push(message),
    };
    await runZoneBulkCommand('add', ports);
    assert.deepEqual(selection, ['outside'], 'при ошибке ничего не добавлено');
    assert.equal(reports.length, 1);
    const failure = reports[0];
    assert.equal(failure?.kind, 'failed');
    assert.equal(failure?.kind === 'failed' ? failure.action : null, 'add');

    // Повтор из уведомления — тот же цикл: сбор заново и полное применение.
    (failure as Extract<ZoneBulkReport, { kind: 'failed' }>).retry();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(selection, ['outside', 'a', 'b', 'c']);
    assert.deepEqual(reports[1], { kind: 'added', count: 3 });
  });

  it('отменённый сбор не трогает выделение и ничего не сообщает', async () => {
    let selection = ['outside'];
    const reports: ZoneBulkReport[] = [];
    await runZoneBulkCommand('remove', {
      collect: () => Promise.resolve(null),
      selection: () => selection,
      add: () => undefined,
      remove: () => {
        selection = [];
      },
      report: (message) => reports.push(message),
    });
    assert.deepEqual(selection, ['outside']);
    assert.deepEqual(reports, []);
  });
});
