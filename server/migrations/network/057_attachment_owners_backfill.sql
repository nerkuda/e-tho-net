-- 057: ремонтный перенос владельцев вложений — строки владения для вложений,
-- импортированных без них (0.17.2, задача f227b2c7; следствие ошибки 6da6de72
-- «импорт .etnx пишет вложения только в legacy-колонки»; исправление записи
-- импорта — a2d0e8f5).
--
-- Между v0.12.1 (aba7fb7f — чтение вложений переведено на `attachment_owners`)
-- и a2d0e8f5 импорт `.etnx` писал только legacy-колонки `attachments`: строки
-- вложений в базах есть, строк владения нет, поэтому `listAttachments`/REST их
-- не показывают. Вложения, жившие на момент миграции 050, перенесены её
-- заполнением; эта миграция добирает строки, созданные импортом ПОСЛЕ 050.
--
-- Что делает миграция — по строке владения на каждое логическое вложение,
-- у которого нет живого владения. Одна вставка: ничего не удаляется и не
-- переписывается, существующие строки не трогаются.
--
--   1. Строка владения ложится в ОСНОВУ (`layer_id` основы; решение задачи
--      «включая layer_id основы»). Дефектные строки пишет импорт, а он физически
--      пишет и `attachments` (SQL DEFAULT слоя), и владения — явно в основу
--      (`insertAttachment`/`insertAttachmentOwnership`, ошибка f6210ab6).
--      Для гипотетической legacy-строки неосновного слоя владение в основе
--      всё равно видно по цепочке слоёв; пара (вложение, владелец) в слое не
--      задваивается — страж `UNIQUE (attachment_id, owner_type, owner_id,
--      layer_id)`.
--   2. ИСТОЧНИК — ровно одна физическая строка на логический `attachments.id`:
--      строка основы; иначе самый близкий к основе рабочий слой (наименьшая
--      `layers.depth`); при равенстве — первая по `pk`. Служебные (резервные)
--      слои слияния не осматриваются: их строки — технические копии для отката.
--      Основа авторитетна: в неё пишет импорт, а строки неосновных слоёв — её
--      слепки с тем же логическим id. Без выбора одной строки обе строки
--      проецируются в основу: при одинаковой зеркальной паре это падение на
--      `UNIQUE`, при разных — два владельца у одного вложения. Из выбранной
--      строки берутся `deleted`, `position`, `created_at`, `created_by`;
--      зеркало остальных физических строк не используется.
--   3. Из legacy-колонок копируются `owner_type`, `owner_id`, `position`,
--      `created_at`, `created_by`; `id` — новый UUID (`gen_uuid()`);
--      `base_version` = 0 (строка создаётся в основе, предка у неё нет).
--      `deleted` повторяет надгробие СТРОКИ ВЛОЖЕНИЯ: по решению заказчика
--      16.12.2026 владение создаётся и для удалённых вложений — без
--      восстановления вложения и без снятия его пометки. Сама строка
--      `attachments` не меняется.
--   4. Идемпотентность (повторный прогон — no-op) держат два условия вставки:
--      * у вложения нет ЖИВОГО владения в рабочих слоях (служебные слои
--        слияния не считаются — как `hasLiveOwnershipAnywhere`). Чинится ровно
--        невидимое вложение: legacy-колонки — зеркало ПЕРВИЧНОГО владельца, а
--        `addOwners`/`removeOwner` его не обновляют, поэтому ремонт «по
--        зеркалу» у вложения с живым другим владельцем оживил бы мёртвого или
--        уже снятого владельца;
--      * нет строки владения с той же парой (вложение, владелец) в ЛЮБОМ слое.
--        Надгробие владения — осознанное снятие владения, такую пару не
--        воскрешаем («ничего не переписывать»); заодно это страхует `UNIQUE`
--        от неустранимого конфликта вставки.
--
-- Не ремонтируется этой миграцией (вне её предмета): импортированные пустыми
-- значения свойств до f649f4bc — восстанавливаются повторным импортом архива.

INSERT INTO attachment_owners
  (id, layer_id, deleted, base_version, attachment_id, owner_type, owner_id,
   position, created_at, created_by)
SELECT gen_uuid(),
       '00000000-0000-4000-8000-0000000000ba5e',
       picked.deleted,
       0,
       picked.attachment_id,
       picked.owner_type,
       picked.owner_id,
       picked.position,
       picked.created_at,
       picked.created_by
  FROM (
         SELECT a.id AS attachment_id,
                a.deleted AS deleted,
                a.owner_type AS owner_type,
                a.owner_id AS owner_id,
                a.position AS position,
                a.created_at AS created_at,
                a.created_by AS created_by,
                ROW_NUMBER() OVER (
                  PARTITION BY a.id
                  ORDER BY (a.layer_id = '00000000-0000-4000-8000-0000000000ba5e') DESC,
                           l.depth ASC,
                           a.pk ASC
                ) AS rn
           FROM attachments a
           JOIN layers l ON l.id = a.layer_id AND l.is_service = 0
       ) picked
 WHERE picked.rn = 1
   AND NOT EXISTS (
         SELECT 1
           FROM attachment_owners o
           JOIN layers l ON l.id = o.layer_id
          WHERE o.attachment_id = picked.attachment_id
            AND o.deleted = 0
            AND l.is_service = 0
       )
   AND NOT EXISTS (
         SELECT 1
           FROM attachment_owners o
          WHERE o.attachment_id = picked.attachment_id
            AND o.owner_type = picked.owner_type
            AND o.owner_id = picked.owner_id
       );
