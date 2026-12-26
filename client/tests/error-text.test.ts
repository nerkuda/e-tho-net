/**
 * Дружелюбные сообщения об ошибках (ошибка de34b35b, замечания заказчика
 * после проверки GUI): единый маппинг `lib/dom.ts::errText`.
 *
 * Правило: технические слова и коды (`fetch`, `ECONN*`, `ETIMEDOUT`,
 * `AbortError`, «запрос», «сокет», «WebSocket», «REST») не попадают к
 * пользователю; `connection-lost` и `INTERNAL`/сырые сетевые сбои получают
 * человеческие формулировки, серверные ошибки — текст словаря по коду и
 * `details.reason`/`details.issue` (ADR daab6ac4), а не серверный `message`.
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { EtnError, NOT_CONNECTED_ERROR_TEXT } from '@etn/shared';

import { errText, isConnectionLostError, isServerUpdatingError } from '../src/renderer/lib/dom.js';
import { DEFAULT_LANG, setLang, t } from '../src/renderer/lib/i18n.js';

const CONNECTION_LOST = 'нет соединения с сервером';
const SERVER_UNAVAILABLE = 'сервер недоступен, попробуйте позже';
const ACTION_CANCELLED = 'действие отменено';

/** Кириллица в переводе en/zh — признак непереведённого текста main. */
const CYRILLIC_RE = /[\u0400-\u04FF]/;

afterEach(() => {
  setLang(DEFAULT_LANG);
});

/** Слова, которых не должно быть в дружелюбном сообщении. */
const TECHNICAL_RE = /запрос|IPC|fetch|abort|сокет|WebSocket|REST|ECONN|ETIMEDOUT|stack/i;

function assertFriendly(text: string): void {
  assert.equal(TECHNICAL_RE.test(text), false, `техническое слово в сообщении: «${text}»`);
  assert.equal(/INTERNAL|VALIDATION_ERROR|DUPLICATE|LOCKED|VERSION_CONFLICT/.test(text), false);
}

describe('errText: дружелюбные сообщения', () => {
  it('connection-lost (details.kind) → «нет соединения с сервером»', () => {
    const err = new EtnError('INTERNAL', 'Нет связи с сервером — запрос отменён', {
      kind: 'connection-lost',
      networkId: 'n1',
    });
    assert.equal(isConnectionLostError(err), true);
    const text = errText(err);
    assert.equal(text, CONNECTION_LOST);
    assertFriendly(text);
  });

  it('connection-lost распознаётся структурно (plain-объект после IPC)', () => {
    const err = { code: 'INTERNAL', message: 'socket closed', details: { kind: 'connection-lost' } };
    assert.equal(isConnectionLostError(err), true);
    assert.equal(errText(err), CONNECTION_LOST);
  });

  it('канонический «Not connected…» из main — тоже обрыв связи (f803afb6)', () => {
    const err = new Error(NOT_CONNECTED_ERROR_TEXT);
    assert.equal(isConnectionLostError(err), true);
    const text = errText(err);
    assert.equal(text, CONNECTION_LOST);
    assertFriendly(text);
  });

  it('INTERNAL без признака связи → «сервер недоступен, попробуйте позже»', () => {
    const text = errText(new EtnError('INTERNAL', 'SQLITE_BUSY: database is locked'));
    assert.equal(text, SERVER_UNAVAILABLE);
    assertFriendly(text);
  });

  it('канонический INTERNAL с request_id — отказ сервера, а не «недоступен» (df6ce440)', () => {
    const text = errText(new EtnError('INTERNAL', 'Internal server error', undefined, 'req-9'));
    assert.equal(text, t('errors.serverInternal', 'req-9'));
    assert.notEqual(text, SERVER_UNAVAILABLE, 'сервер ответил — «недоступен» лгал бы');
    assert.match(text, /req-9/);
    assertFriendly(text);
  });

  it('HTTP 413 от сервера/прокси — текст про размер, а не про связь (df6ce440)', () => {
    const text = errText(
      new EtnError('VALIDATION_ERROR', 'HTTP 413: Payload Too Large', { status: 413 }),
    );
    assert.equal(text, t('errors.payloadTooLarge'));
    assert.notEqual(text, SERVER_UNAVAILABLE);
    assertFriendly(text);
  });

  it('доменный лимит вложения (details.limit) — фактический предел сервера (df6ce440)', () => {
    const limit = 10 * 1024 * 1024;
    const text = errText(
      new EtnError('VALIDATION_ERROR', `file exceeds the ${limit} byte limit`, {
        field: 'data_base64',
        limit,
      }),
    );
    assert.equal(text, t('attachments.fileGreaterMbLimitAttachments', 10));
    assertFriendly(text);
  });

  it('сырые сетевые ошибки не показывают технический текст', () => {
    for (const message of [
      'fetch failed',
      'connect ECONNREFUSED 127.0.0.1:3000',
      'read ECONNRESET',
      'ETIMEDOUT',
      'Сетевая ошибка',
    ]) {
      const text = errText(new Error(message));
      assert.equal(text, SERVER_UNAVAILABLE, `сообщение «${message}»`);
      assertFriendly(text);
    }
  });

  it('пользовательская отмена — «действие отменено», не сетевой сбой', () => {
    const abortLike = new Error('The operation was aborted');
    abortLike.name = 'AbortError';
    assert.equal(errText(abortLike), ACTION_CANCELLED);

    // Plain DOMException-shaped object (contextBridge теряет класс, имя живёт).
    assert.equal(errText({ name: 'AbortError', message: 'Aborted' }), ACTION_CANCELLED);

    // Сообщение без имени тоже распознаётся; «ECONNABORTED» — сетевой сбой.
    assert.equal(errText(new Error('aborted')), ACTION_CANCELLED);
    assert.equal(errText(new Error('read ECONNABORTED')), SERVER_UNAVAILABLE);
  });

  it('серверный бюджет обхода иерархии — причина с числами, а не «действие отменено» (d7334ead)', () => {
    // Сервер отвечает VALIDATION_ERROR с reason=hierarchy_budget и английским
    // текстом со словом «aborted»: это не отмена пользователем, а превышение
    // бюджета обхода — пользователь видит причину по details (ADR daab6ac4).
    const budget = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'The "in hierarchy" traversal was aborted: the resource budget was exceeded (node count); narrow the root set or the filter depth.',
        { field: 'filter', reason: 'hierarchy_budget', cause: 'max_nodes', collected: 2000, limit: 2000 },
      ),
    );
    assert.equal(
      budget,
      'Отбор слишком велик: найдено 2000 мыслей (предел 2000). Сузьте условие — ограничьте типы связей или выберите корень поменьше',
    );
    assert.notEqual(budget, ACTION_CANCELLED);
    assertFriendly(budget);

    // Причина по времени — вариант про время (limit — миллисекунды, в тексте секунды).
    const timeout = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'The "in hierarchy" traversal was aborted: the resource budget was exceeded (time); narrow the root set or the filter depth.',
        { field: 'filter', reason: 'hierarchy_budget', cause: 'timeout', collected: 731, limit: 5000 },
      ),
    );
    assert.equal(timeout, t('errors.hierarchyBudgetTimeout', [5, 731]));
    assert.notEqual(timeout, ACTION_CANCELLED);
    assertFriendly(timeout);

    // Старый сервер (без collected/cause) — общий дружелюбный текст, не отмена.
    const legacy = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'The "in hierarchy" traversal was aborted: the resource budget was exceeded (node count); narrow the root set or the filter depth.',
        { field: 'filter', reason: 'hierarchy_budget', limit: 2000 },
      ),
    );
    assert.equal(legacy, t('errors.hierarchyBudgetGeneric'));
    assert.notEqual(legacy, ACTION_CANCELLED);
    assertFriendly(legacy);
  });

  it('серверный код разбирается до шаблона отмены: слово aborted в message не отмена (d7334ead)', () => {
    const text = errText(
      new EtnError('VALIDATION_ERROR', 'The operation was aborted by policy', {
        field: 'filter',
        reason: 'unknown_reason',
      }),
    );
    assert.equal(text, 'проверьте введённые данные');
    assert.notEqual(text, ACTION_CANCELLED);
    assertFriendly(text);

    // Транспортная отмена без серверного кода — по-прежнему «действие отменено».
    assert.equal(errText(new Error('The operation was aborted')), ACTION_CANCELLED);
    // Имени AbortError (DOMException/undici) достаточно — это транспортная отмена.
    assert.equal(
      errText({ name: 'AbortError', code: 'ABORT_ERR', message: 'aborted' }),
      ACTION_CANCELLED,
    );
  });

  it('серверные ошибки — словарный текст по коду, message не показывается (ADR daab6ac4)', () => {
    // Сервер отдаёт английский диагностический message; пользователь видит
    // текст словаря, выбранный по machine-readable коду.
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['VALIDATION_ERROR', 'проверьте введённые данные'],
      ['DUPLICATE', 'такая запись уже существует'],
      ['LOCKED', 'объект редактирует другой участник'],
      ['VERSION_CONFLICT', 'данные уже изменились — обновите и повторите'],
      ['NOT_FOUND', 'объект не найден — возможно, его удалили'],
      ['CLIENT_VERSION_UNSUPPORTED', 'версия клиента не поддерживается — обновите клиент'],
    ];
    for (const [code, expected] of cases) {
      const text = errText(
        new EtnError(code as EtnError['code'], 'server-authored English diagnostic'),
      );
      assert.equal(text, expected, `код ${code}`);
      assertFriendly(text);
    }
  });

  it('уточняющая причина 426 — текст по details.reason (ADR daab6ac4)', () => {
    const text = errText(
      new EtnError('CLIENT_VERSION_UNSUPPORTED', 'client version is out of range', {
        reason: 'version-out-of-range',
      }),
    );
    assert.equal(text, 'версия клиента не подходит серверу — обновите клиент');
    assertFriendly(text);
  });

  it('недостижимая серия напоминания — текст по details.issue, без серверного message', () => {
    // Сервер объясняет причину агентам по-английски; пользователю нужен текст
    // словаря по машиночитаемому `details.issue` (приёмка 173f1540).
    const text = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'Reminder series has no occurrence: day 29 of month 2 is not a valid date in any year of the series (every 4 year(s)).',
        { status: 400, field: 'schedule', issue: 'no-occurrence' },
      ),
    );
    assert.equal(
      text,
      'с указанным интервалом вхождений не будет: выбранной даты не бывает в месяцах или годах этой серии — измените дату или шаг',
    );
    assert.doesNotMatch(text, /occurrence|series|schedule/i);
    assertFriendly(text);
  });

  it('неизвестный код — общий текст, без серверного message (ADR daab6ac4)', () => {
    const err = { code: 'SOME_FUTURE_CODE', message: 'internal diagnostic text' };
    const text = errText(err);
    assert.equal(text, 'не удалось выполнить действие');
    assert.doesNotMatch(text, /SOME_FUTURE_CODE|internal diagnostic/);
    assertFriendly(text);
  });

  it('422 по стороне свойства-связи — пользовательский текст, без source/target/side (d9bc6012)', () => {
    // Серверный текст адресован API/агентам: в нём `side`, `source`, `target`.
    // Пользователю показываем формулировку по машиночитаемому `details.reason`.
    const required = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'имя свойства «см. также» адресует обе стороны связи, и обе стороны живые — укажите side',
        { field: 'side', reason: 'side-required', allowed: ['source', 'target'] },
      ),
    );
    assert.equal(required, 'у свойства есть связи с обеих сторон — выберите сторону');
    assert.doesNotMatch(required, /source|target|side/i);

    const mismatch = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'сторона «target» не совпадает с фактическим направлением рёбер свойства «см. также»',
        { field: 'side', reason: 'side-mismatch', actual_side: 'source' },
      ),
    );
    assert.equal(
      mismatch,
      'с выбранной стороны связей нет — значение уже изменили, обновите карточку',
    );
    assert.doesNotMatch(mismatch, /source|target|side/i);
  });

  it('422 коллизии display-имён — русский текст по details.reason (d9bc6012, круг 2)', () => {
    // Сервер отвечает английской фразой API-уровня; пользователь видит
    // формулировку словаря по машиночитаемой причине, без внутренних терминов.
    const text = errText(
      new EtnError('VALIDATION_ERROR', 'property name "связано с" is ambiguous', {
        field: 'property',
        reason: 'property-ambiguous',
        name: 'связано с',
        candidates: [],
      }),
    );
    assert.equal(text, 'имя свойства неоднозначно — его используют несколько свойств сети');
    assert.doesNotMatch(text, /ambiguous|source|target|side/i);
  });

  it('422 недопустимого типа значения — пользовательский текст по details.reason (d9bc6012, круг 3)', () => {
    // Значение свойства-связи не того типа, который допускает привязка.
    // Сервер отдаёт русскую формулировку с `field: "value"` и машиночитаемой
    // причиной; клиент переводит её централизованно, без внутренних терминов.
    const text = errText(
      new EtnError('VALIDATION_ERROR', 'свойство «Работы версии» не принимает значение этого типа', {
        key: 'Работы версии',
        ref: '11111111-2222-4333-8444-555555555555',
        field: 'value',
        reason: 'target-type-mismatch',
        allowed_type_ids: ['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'],
        actual_type_id: '11111111-2222-4333-8444-555555555555',
      }),
    );
    assert.equal(text, 'значение не того типа, который допускает свойство');
    assert.doesNotMatch(text, /thought|required type|source|target|side/i);
    assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);

    // Совместимость: даже если сервер старше и текст английский, пользователь
    // видит словарную формулировку — перевод идёт по `details.reason`.
    const legacy = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'thought 11111111-2222-4333-8444-555555555555 is not of a required type',
        { field: 'value', reason: 'target-type-mismatch' },
      ),
    );
    assert.equal(legacy, 'значение не того типа, который допускает свойство');
    assert.doesNotMatch(legacy, /thought|required type|[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  it('422 self-ссылки — конкретная причина вместо общей (884919f6)', () => {
    // Массовое изменение значений: сервер обязан назвать причину, клиент —
    // показать её в отчёте, а не общий «проверьте введённые данные».
    const text = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'property "Прикреплено" cannot link a thought to itself',
        {
          key: 'Прикреплено',
          ref: '11111111-2222-4333-8444-555555555555',
          field: 'value',
          reason: 'self-link',
        },
      ),
    );
    assert.equal(text, 'нельзя связать мысль с самой собой — выберите другую цель');
    assert.doesNotMatch(text, /cannot link|source|target|self/i);
  });

  it('422 по стороне без details.reason (сервер старше 0.14.1) — всё равно без внутренних терминов', () => {
    const text = errText(
      new EtnError('VALIDATION_ERROR', 'имя свойства «X» адресует обе стороны — укажите side', {
        field: 'side',
      }),
    );
    assert.equal(text, 'у свойства есть связи с обеих сторон — выберите сторону');
    assert.doesNotMatch(text, /source|target|side/i);
  });

  it('не-Error значения приводятся к строке (совместимость)', () => {
    assert.equal(errText('строка'), 'строка');
  });

  it('503 SERVER_UPDATING → «сервер обновляется» со сроком, без «недоступен» (479e37ed)', () => {
    const text = errText(
      new EtnError('SERVER_UPDATING', 'Server is updating', {
        retry_after: 42.4,
        target_version: '0.15.2',
      }),
    );
    assert.equal(text, 'сервер обновляется, попробуйте примерно через 43 с');
    assert.doesNotMatch(text, /недоступен|Server is updating|503/i);
    // Конверт без пригодного срока — формулировка без числа.
    assert.equal(
      errText({ code: 'SERVER_UPDATING', details: { retry_after: 0 } }),
      'сервер обновляется, попробуйте позже',
    );
    assert.equal(
      errText({ code: 'SERVER_UPDATING' }),
      'сервер обновляется, попробуйте позже',
    );
  });

  it('isServerUpdatingError распознаёт обслуживание в EtnError и конверте IPC', () => {
    // Цикл досыла черновиков по этому признаку останавливает волну без
    // красного тоста (задача 479e37ed): штатное обновление — не сбой.
    assert.equal(
      isServerUpdatingError(new EtnError('SERVER_UPDATING', 'updating', { retry_after: 300 })),
      true,
    );
    assert.equal(isServerUpdatingError({ code: 'SERVER_UPDATING' }), true);
    assert.equal(isServerUpdatingError(new EtnError('INTERNAL', 'down')), false);
    assert.equal(isServerUpdatingError({ code: 'NOT_FOUND' }), false);
    assert.equal(isServerUpdatingError(null), false);
  });

  it('422 по роли сети — адресный текст вместо общего «проверьте введённые данные» (d4802371)', () => {
    // Удаление типа, чей потомок занят ролью сети: сервер кладёт `details.role`
    // (REST и MCP), общий код давал невнятное «проверьте введённые данные».
    const text = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'The type is used by the network in the "table_of_contents" role',
        {
          entity: 'thought_type',
          id: '11111111-2222-4333-8444-555555555555',
          role: 'table_of_contents',
        },
      ),
    );
    assert.equal(text, t('thoughtTypes.deleteRoleBlocked', t('settings.label.uzlovoyTypeRazdela')));
    assert.match(text, /Узловой тип раздела/);
    assert.doesNotMatch(text, /table_of_contents|VALIDATION_ERROR|Проверьте|проверьте/i);
    assertFriendly(text);

    // Незнакомая роль (сеть новее клиента) — её ключ как есть, без выдумок.
    assert.equal(
      errText({ code: 'VALIDATION_ERROR', details: { role: 'future_role' } }),
      t('thoughtTypes.deleteRoleBlocked', 'future_role'),
    );
    assert.match(
      errText({ code: 'VALIDATION_ERROR', details: { role: 'future_role' } }),
      /future_role/,
    );

    // Остальные VALIDATION_ERROR идут прежним путём: общий словарный текст.
    assert.equal(
      errText({ code: 'VALIDATION_ERROR', details: { field: 'kind' } }),
      'проверьте введённые данные',
    );
    assert.equal(errText(new EtnError('VALIDATION_ERROR', 'bad input')), 'проверьте введённые данные');
  });

  it('422 ограничений свойства: причина по details.field и details.fields (ошибка 0033ea14)', () => {
    // DoD 3: диалог записи свойства обязан назвать поле/правило, а не отдавать
    // общий «проверьте введённые данные». Идентификаторы типов не показываем.
    const missingTargetType = errText(
      new EtnError(
        'VALIDATION_ERROR',
        'thought type 11111111-1111-4111-8111-111111111111 not found',
        { field: 'config.allowed_target_type_ids', id: '11111111-1111-4111-8111-111111111111' },
      ),
    );
    assert.equal(
      missingTargetType,
      'ограничение «Типы назначений» ссылается на несуществующий тип — выберите типы заново',
    );
    assert.doesNotMatch(missingTargetType, /[0-9a-f]{8}-[0-9a-f]{4}/i);
    assertFriendly(missingTargetType);

    const missingSourceType = errText(
      new EtnError('VALIDATION_ERROR', 'thought type X not found', {
        field: 'config.allowed_source_type_ids',
        id: 'X',
      }),
    );
    assert.equal(
      missingSourceType,
      'ограничение «Типы источников» ссылается на несуществующий тип — выберите типы заново',
    );
    assertFriendly(missingSourceType);

    const missingLinkType = errText(
      new EtnError('VALIDATION_ERROR', 'link type missing', { field: 'config.link_type_id' }),
    );
    assert.equal(missingLinkType, 'тип связи свойства не найден — выберите тип связи заново');
    assertFriendly(missingLinkType);

    // Остальные реальные поля отказа записи свойства — своя подпись, а не
    // общий «проверьте введённые данные» (замечание верификации 0033ea14:
    // property-service.ts плюс контракты реестра свойств и привязок).
    const fieldCases: ReadonlyArray<readonly [string, string]> = [
      ['key', 'имя свойства задано неверно — введите непустое имя'],
      ['name_forward', 'имя свойства задано неверно — введите непустое имя'],
      ['value_type', 'вид значения задан неверно — выберите вид заново'],
      ['description', 'описание задано неверно — проверьте текст'],
      ['config.direction', 'направление связи задано неверно — выберите направление заново'],
      ['property_id', 'свойство задано неверно или неоднозначно — выберите его заново'],
      ['value', 'значение задано неверно — проверьте выбранное'],
      ['owner_type', 'вид типа задан неверно — обновите клиент и повторите'],
      ['mode', 'форма данных не совпала — обновите клиент и повторите'],
      ['link_style', 'оформление связи задано неверно — выберите цвет, стиль и толщину заново'],
      ['parent_link_type_id', 'родительский тип связи задан неверно — выберите его заново'],
      ['required', 'параметры привязки заданы неверно — откройте тип и повторите'],
    ];
    for (const [field, expected] of fieldCases) {
      const text = errText(
        new EtnError('VALIDATION_ERROR', 'server-authored English diagnostic', { field }),
      );
      assert.equal(text, expected, `поле ${field}`);
      assertFriendly(text);
    }

    // Неизвестные поля тела запроса: конкретный список, без серверного
    // английского сообщения (именно этот случай давал «Unknown fields: mode»
    // при сохранении ограничений свойства-связи).
    const unknownFields = errText(
      new EtnError('VALIDATION_ERROR', 'Unknown fields: mode. Allowed: property_id, side.', {
        fields: ['mode'],
        allowed: ['property_id', 'side'],
      }),
    );
    assert.equal(unknownFields, 'сервер не понимает эти поля: mode');
    assert.doesNotMatch(unknownFields, /Unknown|Allowed/);
    assertFriendly(unknownFields);
  });

  it('422 динамических имён details.field — конкретная причина (84a39e75)', () => {
    // Сервер строит поле из имени свойства (`<имя>.default_value_target`,
    // `normalizeLinkDefaultValueTarget`) и индекса элемента порядка
    // (`items[N].position/property_id/side`, `property-order-service`).
    // Статическая карта такие имена не знала и давала общий текст.
    const dynamicCases: ReadonlyArray<readonly [string, string]> = [
      [
        'Принадлежит.default_value_target',
        'значение по умолчанию для назначений задано неверно — проверьте выбранные мысли',
      ],
      ['Принадлежит.direction', 'направление связи задано неверно — выберите направление заново'],
      [
        'Принадлежит.allowed_target_type_ids',
        'ограничение «Типы назначений» ссылается на несуществующий тип — выберите типы заново',
      ],
      [
        'Принадлежит.allowed_source_type_ids',
        'ограничение «Типы источников» ссылается на несуществующий тип — выберите типы заново',
      ],
      ['Принадлежит.link_type_id', 'тип связи свойства не найден — выберите тип связи заново'],
      [
        'items[0].position',
        'порядок свойств задан неверно — позиция должна быть неотрицательным числом',
      ],
      [
        'items[7].property_id',
        'в порядке указано свойство, которое сейчас нельзя упорядочить (его задаёт тип мысли или у мысли нет его значения) — обновите список порядка',
      ],
      ['items[12].side', 'сторона связи в порядке задана неверно — выберите сторону связи заново'],
    ];
    for (const [field, expected] of dynamicCases) {
      const text = errText(
        new EtnError('VALIDATION_ERROR', 'server-authored English diagnostic', {
          field,
          property_id: '11111111-2222-4333-8444-555555555555',
        }),
      );
      assert.equal(text, expected, `поле ${field}`);
      assertFriendly(text);
      // Имя свойства и идентификаторы пользователю не показываются.
      assert.doesNotMatch(text, /Принадлежит|items\[|11111111-2222/);
    }

    // Незнакомый динамический суффикс не угадывается: остаётся общий текст
    // (а не подпись «похожего» поля).
    const unknownDynamic = errText(
      new EtnError('VALIDATION_ERROR', 'server-authored English diagnostic', {
        field: 'Принадлежит.unknown_suffix',
      }),
    );
    assert.equal(unknownDynamic, 'проверьте введённые данные');
  });

  it('NOT_FOUND удалённого типа привязки — строка ограничения и тип (ошибка eb3afd06)', () => {
    // Сервер адресует строку через `details.field`, имя типа — `type_name`,
    // иначе `type_id` (короткий id). Футер диалога свойства показывает этот
    // текст через `errText`, поэтому общий «объект не найден» недопустим.
    const sourceRow = errText(
      new EtnError('NOT_FOUND', 'type 11111111-2222-4333-8444-555555555555 not found', {
        entity: 'type',
        id: '11111111-2222-4333-8444-555555555555',
        field: 'type_property.owner_id',
        type_id: '11111111-2222-4333-8444-555555555555',
        type_name: 'Тип C',
        side: 'source',
      }),
    );
    assert.equal(
      sourceRow,
      'тип «Тип C» в строке «Типы источников» больше не существует — выберите другой тип и повторите',
    );
    assertFriendly(sourceRow);
    assert.doesNotMatch(sourceRow, /11111111-2222|type_property\.owner_id/);

    // Назначения — своя строка таблицы.
    const targetRow = errText({
      code: 'NOT_FOUND',
      message: 'type X not found',
      details: {
        entity: 'type',
        id: 'X',
        field: 'type_property.owner_id',
        type_id: 'X',
        type_name: 'Тип D',
        side: 'target',
      },
    });
    assert.equal(
      targetRow,
      'тип «Тип D» в строке «Типы назначений» больше не существует — выберите другой тип и повторите',
    );

    // ОСНОВА: тип удалён физически, `type_name` сервер не отдаёт. Имя берётся
    // из снимка строки редактора свойства (`hints.typeName`) — пользователь
    // видит «Тип C» в той же таблице, короткий id был бы загадкой.
    const baseLayer = errText(
      new EtnError('NOT_FOUND', 'type b79b6066-2222-4333-8444-555555555555 not found', {
        entity: 'type',
        id: 'b79b6066-2222-4333-8444-555555555555',
        field: 'type_property.owner_id',
        type_id: 'b79b6066-2222-4333-8444-555555555555',
        side: 'source',
      }),
      { typeName: 'Тип C' },
    );
    assert.equal(
      baseLayer,
      'тип «Тип C» в строке «Типы источников» больше не существует — выберите другой тип и повторите',
    );
    assert.doesNotMatch(baseLayer, /b79b6066/);

    // Имени нет ни в ответе, ни в подсказке — короткий id (последний резерв).
    const byId = errText({
      code: 'NOT_FOUND',
      message: 'type abcdef01-2222-4333-8444-555555555555 not found',
      details: {
        entity: 'type',
        id: 'abcdef01-2222-4333-8444-555555555555',
        field: 'type_property.owner_id',
        type_id: 'abcdef01-2222-4333-8444-555555555555',
      },
    });
    assert.match(byId, /тип «abcdef01»/);
    assert.match(byId, /«Типы мыслей»/);
    assert.doesNotMatch(byId, /[0-9a-f]{8}-[0-9a-f]{4}/i);

    // NOT_FOUND без адреса строки — прежний общий текст (класс не расширяем).
    assert.equal(
      errText(new EtnError('NOT_FOUND', 'type X not found', { entity: 'type', id: 'X' })),
      'объект не найден — возможно, его удалили',
    );
  });
});

describe('errText: отказы main и локальная валидация локализуются (ошибка e0c0ef0c)', () => {
  it('INTERNAL + details.kind=safe-storage-unavailable → словарный текст во всех локалях', () => {
    const err = new EtnError('INTERNAL', 'secure storage (safeStorage) is unavailable', {
      kind: 'safe-storage-unavailable',
    });
    for (const lang of ['ru', 'en', 'zh'] as const) {
      assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
      const text = errText(err);
      assert.equal(text, t('errors.safeStorageUnavailable'), `язык ${lang}`);
      assertFriendly(text);
      if (lang !== 'ru') {
        assert.equal(CYRILLIC_RE.test(text), false, `кириллица в ${lang}: «${text}»`);
      }
    }
  });

  it('INTERNAL + details.kind=client-log-unavailable → словарный текст во всех локалях', () => {
    // Значение может прийти конвертом IPC (plain-объект) или EtnError.
    const envelope = { code: 'INTERNAL', details: { kind: 'client-log-unavailable' } };
    for (const lang of ['ru', 'en', 'zh'] as const) {
      assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
      const text = errText(envelope);
      assert.equal(text, t('errors.clientLogUnavailable'), `язык ${lang}`);
      assertFriendly(text);
      if (lang !== 'ru') {
        assert.equal(CYRILLIC_RE.test(text), false, `кириллица в ${lang}: «${text}»`);
      }
    }
  });

  it('VALIDATION_ERROR + details.code адреса/ключа → адресный текст по словарю', () => {
    const cases: ReadonlyArray<readonly ['server_address_invalid' | 'api_key_empty', string]> = [
      ['server_address_invalid', 'errors.serverAddressInvalid'],
      ['api_key_empty', 'errors.apiKeyEmpty'],
    ];
    for (const [detailsCode, key] of cases) {
      const err = new EtnError('VALIDATION_ERROR', 'main diagnostic in English', {
        field: 'field',
        code: detailsCode,
      });
      for (const lang of ['ru', 'en', 'zh'] as const) {
        assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
        const text = errText(err);
        assert.equal(text, t(key as Parameters<typeof t>[0]), `${detailsCode} / ${lang}`);
        assertFriendly(text);
        if (lang !== 'ru') {
          assert.equal(CYRILLIC_RE.test(text), false, `кириллица в ${lang}: «${text}»`);
        }
      }
    }
  });

  it('бюджет обхода иерархии локализован ru/en/zh (d7334ead)', () => {
    const err = new EtnError(
      'VALIDATION_ERROR',
      'The "in hierarchy" traversal was aborted: the resource budget was exceeded (node count); narrow the root set or the filter depth.',
      { field: 'filter', reason: 'hierarchy_budget', cause: 'max_nodes', collected: 2000, limit: 2000 },
    );
    for (const lang of ['ru', 'en', 'zh'] as const) {
      assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
      const text = errText(err);
      assert.equal(text, t('errors.hierarchyBudget', [2000, 2000]), `язык ${lang}`);
      assertFriendly(text);
      assert.doesNotMatch(text, /aborted|VALIDATION_ERROR/i, `язык ${lang}`);
      if (lang !== 'ru') {
        assert.equal(CYRILLIC_RE.test(text), false, `кириллица в ${lang}: «${text}»`);
      }
    }
  });

  it('диагностический английский message main не проявляется в en/zh', () => {
    // Раньше main отдавал готовые русские фразы, а при en/zh текст оставался
    // русским. Теперь код/kind из main переводится словарём.
    for (const lang of ['en', 'zh'] as const) {
      assert.equal(setLang(lang), true);
      const text = errText({
        code: 'INTERNAL',
        message: 'secure storage (safeStorage) is unavailable',
        details: { kind: 'safe-storage-unavailable' },
      });
      assert.equal(text, t('errors.safeStorageUnavailable'));
      assert.equal(CYRILLIC_RE.test(text), false);
    }
  });
});
