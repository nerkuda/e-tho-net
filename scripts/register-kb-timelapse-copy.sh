#!/usr/bin/env bash
# Рабочая копия базы знаний ETN на полигоне — для проверки таймлапса (и другого)
# на реальных объёмах в клиенте, подключённом к etn-dev.
#
# Отличается от источника kb_copy сервера dbhub (scripts/update-kb-copy.sh):
#   * kb_copy — бэкап etn-remote только для SQL-чтения, файл r--r--r--, сервер
#     etn-dev его не открывает;
#   * эта копия — ПЕРЕЗАПИСЫВАЕМЫЙ дубль того же файла, зарегистрированный в
#     _system.db как обычная сеть: открывается клиентом и MCP etn-dev, миграции
#     применяются сервером при первом открытии.
#
# Идентификатор и имя — НЕ как у настоящей сети ETN (253431e2), чтобы агент и
# человек не перепутали копию с базой знаний проекта: запись в копию ничего не
# меняет на etn-remote.
#
# Использование:
#   scripts/register-kb-timelapse-copy.sh                       — новая сеть
#   scripts/register-kb-timelapse-copy.sh --name "<имя сети>"  — новая сеть с именем
#   scripts/register-kb-timelapse-copy.sh --refresh <id сети>  — заменить данные
#                                                                существующей копии
#
# По умолчанию: новый UUID, имя «ETN — копия (полигон)». Эталон не меняется.
# --refresh: прежняя рабочая база сохраняется как data.db.before-refresh-<время>,
# запись в _system.db сохраняется.
#
# Что делает: снимает дубль data.db эталона через SQLite Online Backup API
# (эталон может держать dbhub; читаем, ничего не записываем), кладёт его в
# networks/<id>/data.db с правами rw, регистрирует сеть и членство владельца
# в _system.db полигона. Владелец — хозяин сети «Тест 1».
# Вложения не переносятся (для таймлапса не нужны).
#
# Артефакты в репозиторий не коммитятся.

set -euo pipefail

ETN_DATA_DIR="C:/zSpace/ETN_data"
SOURCE_ID="253431e2-780d-466b-879e-6373f73fbad5"
SOURCE_DB="$ETN_DATA_DIR/networks/$SOURCE_ID/data.db"
TEMPLATE_NETWORK="790bf625-f9e9-45d4-93f6-b695665311e1"   # «Тест 1» — у неё берём владельца
DEFAULT_NAME="ETN — копия (полигон)"
MIN_THOUGHTS=1000

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && (pwd -W 2>/dev/null || pwd))"
BS3="$REPO_ROOT/server/node_modules/better-sqlite3"
WORK="$REPO_ROOT/.tmp/kb-timelapse-copy"
SNAP="$WORK/snapshot.db"

NAME="$DEFAULT_NAME"
REFRESH_ID=""
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="$2"; shift 2 ;;
    --name=*) NAME="${1#--name=}"; shift ;;
    --refresh) REFRESH_ID="$2"; shift 2 ;;
    --refresh=*) REFRESH_ID="${1#--refresh=}"; shift ;;
    -h|--help) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Неизвестный аргумент: $1" >&2; exit 2 ;;
  esac
done

[ -f "$SOURCE_DB" ] || { echo "Эталон копии не найден: $SOURCE_DB" >&2; exit 1; }
[ -d "$BS3" ] || { echo "better-sqlite3 не установлен: npm install" >&2; exit 1; }
mkdir -p "$WORK"

# --- 1. Дубль эталона -------------------------------------------------------------------
# SQLite Online Backup API (db.backup(файл) — асинхронный, имя файла): источник
# открыт только на чтение и в WAL — дублируется согласованное содержимое, включая
# то, что ещё лежит в -wal. Ничего не блокирует и не записывает в эталон.
echo "→ дублирую эталон (SQLite backup API)…"
rm -f "$SNAP" "$SNAP-wal" "$SNAP-shm"
SOURCE_DB="$SOURCE_DB" SNAP="$SNAP" node -e '
const Database = require(process.argv[1]);
const src = new Database(process.env.SOURCE_DB, { readonly: true, fileMustExist: true });
src.backup(process.env.SNAP).then((p) => { src.close(); console.log("  страниц перенесено, осталось:", p.remainingPages); });
' "$BS3"

STATS="$(SNAP="$SNAP" node -e '
const Database = require(process.argv[1]);
const db = new Database(process.env.SNAP, { readonly: true });
const c = t => db.prepare("SELECT COUNT(*) AS n FROM " + t).get().n;
console.log(c("thoughts"), c("links"), db.prepare("SELECT name FROM _migrations ORDER BY name DESC LIMIT 1").get().name);
' "$BS3")"
read -r SRC_THOUGHTS SRC_LINKS SRC_MIGRATION <<<"$STATS"
echo "  эталон: мыслей $SRC_THOUGHTS, связей $SRC_LINKS, миграция $SRC_MIGRATION"
[ "${SRC_THOUGHTS:-0}" -ge "$MIN_THOUGHTS" ] || { echo "Дубль пуст или неполон: мыслей $SRC_THOUGHTS" >&2; exit 1; }

# --- 2. Каталог сети --------------------------------------------------------------------
if [ -n "$REFRESH_ID" ]; then
  NET_ID="$REFRESH_ID"
  NET_DIR="$ETN_DATA_DIR/networks/$NET_ID"
  [ -d "$NET_DIR" ] || { echo "--refresh: каталог сети не найден: $NET_DIR" >&2; exit 1; }
  if [ -f "$NET_DIR/data.db" ]; then
    mv "$NET_DIR/data.db" "$NET_DIR/data.db.before-refresh-$(date +%Y%m%dT%H%M%S)"
  fi
  rm -f "$NET_DIR/data.db-wal" "$NET_DIR/data.db-shm" "$NET_DIR/data.db-journal"
  echo "→ обновляю данные существующей копии $NET_ID…"
else
  NET_ID="$(node -e 'console.log(require("crypto").randomUUID())')"
  NET_DIR="$ETN_DATA_DIR/networks/$NET_ID"
  [ ! -e "$NET_DIR" ] || { echo "Каталог уже существует: $NET_DIR" >&2; exit 1; }
  mkdir -p "$NET_DIR"
fi
cp "$SNAP" "$NET_DIR/data.db"
chmod 644 "$NET_DIR/data.db"
echo "  рабочая база: $NET_DIR/data.db"

# --- 3. Регистрация в _system.db (та же запись, что создаёт сервер) --------------------
if [ -n "$REFRESH_ID" ]; then
  echo "→ запись в _system.db сохранена (обновлены только данные)."
else
  echo "→ регистрирую сеть в _system.db…"
  ETN_DATA_DIR="$ETN_DATA_DIR" NET_ID="$NET_ID" NAME="$NAME" TEMPLATE="$TEMPLATE_NETWORK" node -e '
const Database = require(process.argv[1]);
const path = require("path");
const db = new Database(path.join(process.env.ETN_DATA_DIR, "_system.db"));
const now = new Date().toISOString();
const tpl = db.prepare("SELECT owner_id FROM networks WHERE id = ?").get(process.env.TEMPLATE);
if (!tpl) { console.error("Сеть-образец не найдена"); process.exit(1); }
if (db.prepare("SELECT 1 FROM networks WHERE id = ?").get(process.env.NET_ID)) {
  console.error("Сеть с таким id уже зарегистрирована"); process.exit(1);
}
const description = "Копия базы знаний проекта ETN (бэкап etn-remote от 2026-12-19, v0.17.1) для проверки таймлапса и других вещей на реальных объёмах. Это ПОЛИГОН: правки здесь ничего не меняют на etn-remote. Истина проекта — сеть «ETN» на etn-remote, не эта копия.";
const whenToUse = "- проверять таймлапс, экспорт и производительность на реальных объёмах (9 тыс. мыслей, 25 тыс. связей);\n- любой эксперимент, где жалко настоящую базу.\nНЕ использовать как источник спецификаций и для проектных записей — только etn-remote.";
db.prepare(`INSERT INTO networks (id, display_name, owner_id, description, when_to_use, conventions, examples, type_roles, first_day_of_week, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`)
  .run(process.env.NET_ID, process.env.NAME, tpl.owner_id, description, whenToUse, "{}", 1, now, now);
db.prepare("INSERT INTO network_members (network_id, user_id, role, added_at, added_by) VALUES (?, ?, ?, ?, ?)")
  .run(process.env.NET_ID, tpl.owner_id, "owner", now, tpl.owner_id);
console.log("  сеть: " + process.env.NAME + "  id=" + process.env.NET_ID);
console.log("  владелец: " + tpl.owner_id);
' "$BS3"
fi

rm -f "$SNAP" "$SNAP-wal" "$SNAP-shm"
echo "Готово. Сеть появится в клиенте после переподключения к etn-dev."
echo "Миграции применяются сервером при первом открытии сети."
