-- 060: поля дат истории таймлапса (0.18.1, задача db54196a; ADR b1a6fe13
-- «Даты истории таймлапса»; тех.проект aa432b2b).
--
-- В таблицы `thoughts` и `links` добавляются два поля истории:
--
--   * `content_changed_at` — момент последней правки содержимого мысли
--     (тип, название, синонимы, свойства, постоянный комментарий) / связи
--     (тип, концы, свойства, постоянный комментарий);
--   * `actuality_changed_at` — момент последней смены актуальности
--     (`active` или `marked_for_deletion`).
--
-- Поля ветвятся вместе со строками: копия тени в слой (`materializeShadow`) и
-- реплей слияния берут столбцы из `PRAGMA table_info`, поэтому отдельной
-- логики слоёв не требуют.
--
-- Backfill: существующим строкам обе даты ставятся равными `created_at` —
-- история изменений до миграции неизвестна, это осознанное приближение
-- (ADR, раздел «Миграция и backfill»). Запрет «не выводить давность из
-- updated_at» соблюдён: `updated_at` не используется.
--
-- Идемпотентность в контрольной точке: UPDATE-ы повторяемы (после backfill
-- условие `= ''` ложно), `ALTER TABLE ADD COLUMN` повторно мигратор не
-- выполняет (файл применённый — не перезапускается; тот же приём, что у
-- 033/046/049). Колонки NOT NULL DEFAULT '' по образцу 033/046/056 — после
-- backfill пустых значений не остаётся, новые записи заполняет write-path.

ALTER TABLE thoughts ADD COLUMN content_changed_at TEXT NOT NULL DEFAULT '';
ALTER TABLE thoughts ADD COLUMN actuality_changed_at TEXT NOT NULL DEFAULT '';

ALTER TABLE links ADD COLUMN content_changed_at TEXT NOT NULL DEFAULT '';
ALTER TABLE links ADD COLUMN actuality_changed_at TEXT NOT NULL DEFAULT '';

UPDATE thoughts SET content_changed_at = created_at WHERE content_changed_at = '';
UPDATE thoughts SET actuality_changed_at = created_at WHERE actuality_changed_at = '';

UPDATE links SET content_changed_at = created_at WHERE content_changed_at = '';
UPDATE links SET actuality_changed_at = created_at WHERE actuality_changed_at = '';
