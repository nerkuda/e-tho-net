#!/usr/bin/env bash
# Обновление копии базы знаний ETN на локальном полигоне (источник kb_copy сервера dbhub).
#
# Копия — файл только для SQL-чтения через dbhub: в системной БД полигона сеть
# 253431e2 не регистрируется, сервер etn-dev её не открывает. Скрипт распаковывает
# из полного бэкапа etn-remote только data.db сети 253431e2, проверяет целостность
# и объёмы, сохраняет прежний файл резервной копией, убирает устаревшие -shm/-wal,
# подменяет файл, снова проверяет и обновляет дату/версию копии в description
# источника kb_copy в обоих TOML (.zcode и .opencode).
#
# Использование:
#   scripts/update-kb-copy.sh <etn-backup-YYYY-MM-DD_vX.Y.Z.tar.gz> \
#       [--copy-date YYYY-MM-DD] [--etn-version X.Y.Z]
#
# Дата копии и версия ETN по умолчанию берутся из имени архива.
#
# Блокировку файла MCP-сервером dbhub скрипт снимает через hot reload конфига
# .zcode/dbhub.polygon.toml (источник kb_copy подключён с lazy = true): описание
# kb_copy меняется, dbhub отключает соединение и не открывает файл до первого
# SQL-запроса. Процессы не убиваются; если файл держит не dbhub — скрипт печатает
# командные строки node.exe и выходит с ошибкой, ничего не изменив.
#
# Артефакты (*.db, .tmp/) в репозиторий не коммитятся.

set -euo pipefail

NETWORK_ID="253431e2-780d-466b-879e-6373f73fbad5"
ETN_DATA_DIR="C:/zSpace/ETN_data"
NETWORK_DIR="$ETN_DATA_DIR/networks/$NETWORK_ID"
TARGET_DB="$NETWORK_DIR/data.db"
ARCHIVE_MEMBER="var/lib/etn/networks/$NETWORK_ID/data.db"
MIN_THOUGHTS=1000

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && (pwd -W 2>/dev/null || pwd))"
TOML_ZCODE="$REPO_ROOT/.zcode/dbhub.polygon.toml"
TOML_OPENCODE="$REPO_ROOT/.opencode/dbhub.polygon.toml"
BS3="$REPO_ROOT/server/node_modules/better-sqlite3"
TMP_ROOT="$REPO_ROOT/.tmp"

usage() {
  cat <<'EOF'
Использование: scripts/update-kb-copy.sh <путь к etn-backup-*.tar.gz> [--copy-date YYYY-MM-DD] [--etn-version X.Y.Z]

Обновляет копию базы знаний ETN на полигоне (источник kb_copy сервера dbhub):
распаковывает только data.db сети 253431e2, проверяет целостность и объёмы,
делает резервную копию прежнего файла, подменяет файл и обновляет описание
источника kb_copy в .zcode/dbhub.polygon.toml и .opencode/dbhub.polygon.toml.
EOF
}

# Описание источника kb_copy из TOML (одна строка, как записана в файле).
get_description() {
  node - "$1" <<'NODE'
const fs = require('fs');
const file = process.argv[2];
const lines = fs.readFileSync(file, 'utf8').split('\n');
let i = 0;
while (i < lines.length) {
  if (!/^\s*\[\[sources\]\]\s*$/.test(lines[i])) { i++; continue; }
  let j = i + 1;
  while (j < lines.length && !/^\s*\[/.test(lines[j])) j++;
  const block = lines.slice(i, j);
  if (block.some((l) => /^\s*id\s*=\s*"kb_copy"\s*$/.test(l))) {
    for (const l of block) {
      if (/^\s*description\s*=/.test(l)) {
        const q1 = l.indexOf('"');
        const q2 = l.lastIndexOf('"');
        if (q1 >= 0 && q2 > q1) process.stdout.write(l.slice(q1 + 1, q2));
        process.exit(0);
      }
    }
    console.error('TOML ' + file + ': у источника kb_copy нет строки description');
    process.exit(1);
  }
  i = j;
}
console.error('TOML ' + file + ': источник kb_copy не найден');
process.exit(1);
NODE
}

# Обновляет description источника kb_copy в TOML: по умолчанию в обоих
# (.zcode и .opencode); конкретные файлы можно передать после desc (запись
# на месте — её замечает watcher dbhub в .zcode/dbhub.polygon.toml).
set_description() {
  local desc="$1"
  shift
  local -a files=("$@")
  if [ "${#files[@]}" -eq 0 ]; then files=("$TOML_ZCODE" "$TOML_OPENCODE"); fi
  KB_COPY_DESC="$desc" node - "${files[@]}" <<'NODE'
const fs = require('fs');
const desc = process.env.KB_COPY_DESC;
const plans = [];
for (const file of process.argv.slice(2)) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  let blockFound = false;
  let descIndex = -1;
  let i = 0;
  while (i < lines.length) {
    if (!/^\s*\[\[sources\]\]\s*$/.test(lines[i])) { i++; continue; }
    let j = i + 1;
    while (j < lines.length && !/^\s*\[/.test(lines[j])) j++;
    const block = lines.slice(i, j);
    if (block.some((l) => /^\s*id\s*=\s*"kb_copy"\s*$/.test(l))) {
      blockFound = true;
      for (let k = i + 1; k < j; k++) {
        if (/^\s*description\s*=/.test(lines[k])) { descIndex = k; break; }
      }
    }
    i = j;
  }
  if (!blockFound) { console.error('TOML ' + file + ': источник kb_copy не найден'); process.exit(1); }
  if (descIndex < 0) { console.error('TOML ' + file + ': у источника kb_copy нет строки description — добавьте её вручную'); process.exit(1); }
  plans.push({ file, lines, descIndex });
}
const changed = [];
for (const plan of plans) {
  const next = 'description = ' + JSON.stringify(desc);
  if (plan.lines[plan.descIndex] === next) continue;
  plan.lines[plan.descIndex] = next;
  fs.writeFileSync(plan.file, plan.lines.join('\n'));
  changed.push(plan.file);
}
if (changed.length > 0) {
  const where = changed.length === 2 ? 'в обоих TOML' : 'в TOML: ' + changed.join(', ');
  console.log('    Описание kb_copy обновлено ' + where);
}
NODE
}

# Проверка SQLite-файла копии: целостность, объём, дата, отсутствие тестовых мыслей.
verify_db() {
  local db="$1" stage="$2"
  BS3="$BS3" node - "$db" "$MIN_THOUGHTS" "${COPY_DATE:-}" "$stage" <<'NODE'
const Database = require(process.env.BS3);
const [dbPath, minStr, copyDate, stage] = process.argv.slice(2);
const min = Number(minStr);
let db;
try {
  db = new Database(dbPath, { readonly: true, fileMustExist: true });
  const qc = db.pragma('quick_check', { simple: true });
  if (qc !== 'ok') throw new Error('PRAGMA quick_check: ' + qc);
  const total = db.prepare('SELECT COUNT(*) AS c FROM thoughts').get().c;
  if (total < min) throw new Error(`мыслей ${total} — меньше порога ${min} (это не копия базы знаний?)`);
  const range = db.prepare('SELECT MIN(created_at) AS min_c, MAX(created_at) AS max_c FROM thoughts').get();
  if (copyDate && range.max_c && range.max_c.slice(0, 10) > copyDate) {
    throw new Error(`MAX(created_at)=${range.max_c} позже даты копии ${copyDate}`);
  }
  const tests = db
    .prepare("SELECT COUNT(*) AS c FROM thoughts WHERE title IN ('7102308b-Focus','7102308b-Child','ZZZ probe root')")
    .get().c;
  if (tests !== 0) throw new Error(`в копии есть тестовые мысли: ${tests}`);
  const active = db.prepare('SELECT COUNT(*) AS c FROM thoughts WHERE active = 1').get().c;
  const mig = db.prepare('SELECT name FROM _migrations ORDER BY id DESC LIMIT 1').get();
  console.log(
    `    [${stage}] БД OK: мыслей=${total}, активных=${active}, created_at ${range.min_c}..${range.max_c}, последняя миграция=${mig ? mig.name : '?'}`,
  );
} catch (e) {
  console.error(`    [${stage}] Проверка БД не пройдена: ${e.message}`);
  process.exit(1);
} finally {
  if (db) db.close();
}
NODE
}

if [ $# -eq 0 ]; then usage >&2; exit 2; fi
ARCHIVE=""
COPY_DATE=""
ETN_VERSION=""
while [ $# -gt 0 ]; do
  case "$1" in
    --copy-date)
      [ $# -ge 2 ] || { usage >&2; exit 2; }
      COPY_DATE="$2"; shift 2 ;;
    --etn-version)
      [ $# -ge 2 ] || { usage >&2; exit 2; }
      ETN_VERSION="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    --*) echo "Неизвестный параметр: $1" >&2; usage >&2; exit 2 ;;
    *)
      if [ -n "$ARCHIVE" ]; then echo "Лишний параметр: $1" >&2; usage >&2; exit 2; fi
      ARCHIVE="$1"; shift ;;
  esac
done
[ -n "$ARCHIVE" ] || { echo "Не указан путь к архиву" >&2; usage >&2; exit 2; }
[ -f "$ARCHIVE" ] || { echo "Архив не найден: $ARCHIVE" >&2; exit 1; }
ARCHIVE_ABS="$(cd "$(dirname "$ARCHIVE")" && (pwd -W 2>/dev/null || pwd))/$(basename "$ARCHIVE")"

BASE="$(basename "$ARCHIVE")"
if [[ "$BASE" =~ ^etn-backup-([0-9]{4}-[0-9]{2}-[0-9]{2})_v(.+)\.tar\.gz$ ]]; then
  PARSED_DATE="${BASH_REMATCH[1]}"
  PARSED_VERSION="${BASH_REMATCH[2]}"
  [ -n "$COPY_DATE" ] || COPY_DATE="$PARSED_DATE"
  [ -n "$ETN_VERSION" ] || ETN_VERSION="$PARSED_VERSION"
fi
if [ -n "$COPY_DATE" ] && ! [[ "$COPY_DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  echo "Неверный формат --copy-date: $COPY_DATE (нужно YYYY-MM-DD)" >&2
  exit 2
fi
if [ -z "$COPY_DATE" ] || [ -z "$ETN_VERSION" ]; then
  echo "Внимание: дата/версия копии не определены — описание kb_copy в TOML не обновляется" >&2
  FINAL_DESC=""
else
  FINAL_DESC="Копия базы знаний проекта ETN (253431e2): бэкап etn-remote от ${COPY_DATE}, v${ETN_VERSION}, только SQL-чтение; обновление — scripts/update-kb-copy.sh"
fi

command -v node >/dev/null || { echo "node не найден в PATH (нужен Node 22)" >&2; exit 1; }
command -v tar >/dev/null || { echo "tar не найден в PATH" >&2; exit 1; }
[ -d "$BS3" ] || { echo "Не найден better-sqlite3: $BS3" >&2; exit 1; }
[ -d "$NETWORK_DIR" ] || { echo "Каталог сети полигона не найден: $NETWORK_DIR" >&2; exit 1; }
[ -f "$TARGET_DB" ] || { echo "Файл копии не найден: $TARGET_DB" >&2; exit 1; }

TMP_DIR="$TMP_ROOT/kb-copy-update-$$"
BACKUP=""
BACKUP_DONE=0
NEW_IN_PLACE=0
ORIG_DESC=""
ORIG_DESC_OPENCODE=""
ORIG_DESC_SET=0
ORIG_DESC_OPENCODE_SET=0
DESC_TOUCHED=0

cleanup() {
  local code=$?
  trap - EXIT
  if [ "$NEW_IN_PLACE" = 0 ] && [ "$DESC_TOUCHED" = 1 ]; then
    if [ "$ORIG_DESC_SET" = 1 ]; then set_description "$ORIG_DESC" "$TOML_ZCODE" >/dev/null 2>&1 || true; fi
    if [ "$ORIG_DESC_OPENCODE_SET" = 1 ]; then set_description "$ORIG_DESC_OPENCODE" "$TOML_OPENCODE" >/dev/null 2>&1 || true; fi
  fi
  if [ "$BACKUP_DONE" = 1 ] && [ "$NEW_IN_PLACE" = 0 ] && [ -f "${BACKUP:-}" ] && [ ! -f "$TARGET_DB" ]; then
    echo "Откат: возвращаю прежний файл копии из $BACKUP" >&2
    mv "$BACKUP" "$TARGET_DB" || echo "Не удалось вернуть файл — прежняя копия лежит в $BACKUP" >&2
  fi
  if [ -d "$TMP_DIR" ]; then rm -rf "$TMP_DIR"; fi
  exit "$code"
}
trap cleanup EXIT
mkdir -p "$TMP_DIR"

echo "1/6 Распаковка $ARCHIVE_MEMBER из $(basename "$ARCHIVE")..."
tar --force-local -xzf "$ARCHIVE_ABS" --strip-components=5 -C "$TMP_DIR" "$ARCHIVE_MEMBER"
NEW_DB="$TMP_DIR/data.db"
[ -s "$NEW_DB" ] || { echo "Ошибка: в архиве нет члена $ARCHIVE_MEMBER" >&2; exit 1; }
echo "    data.db: $(wc -c < "$NEW_DB" | tr -d ' ') байт, SHA256 $(sha256sum "$NEW_DB" | awk '{print $1}')"

echo "2/6 Проверка распакованной БД..."
verify_db "$NEW_DB" "новый файл"

STAMP="$(date +%Y-%m-%dT%H-%M-%S)"
BACKUP="$NETWORK_DIR/data.db.before-kb-copy-$STAMP"
[ ! -e "$BACKUP" ] || BACKUP="$BACKUP-$$"

try_move() {
  local tries="$1" i=0
  while [ "$i" -lt "$tries" ]; do
    if mv "$TARGET_DB" "$BACKUP" 2>/dev/null; then
      BACKUP_DONE=1
      return 0
    fi
    [ -f "$TARGET_DB" ] || { echo "Ошибка: $TARGET_DB отсутствует" >&2; return 1; }
    sleep 0.5
    i=$((i + 1))
  done
  return 1
}

# Маскирует во входном тексте (stdin) значения секретных флагов (--auth-token,
# --api-key, --token, --secret, --password, --key, --authorization, --bearer и
# аналогичных), присваивания *TOKEN=/*SECRET=/*API_KEY=, Bearer <токен> и
# значения секретных заголовков (имя содержит сегмент authorization/
# authentication/auth/bearer/token/secret/password/passwd/credential/key/apikey
# через - или _) в --header, -H и bare-форме. Учитывает реальные формы Win32
# CommandLine: аргумент целиком в кавычках (в т.ч. "--flag=..." / "--header=..."),
# экранированные кавычки \"...\" и многословные значения. Заголовки с
# безопасными именами (например X-Custom, X-Request-Id, Accept) не меняются.
mask_cmdline() {
  node -e "$(cat <<'NODE'
const fs = require('fs');
let text = '';
try { text = fs.readFileSync(0, 'utf8'); } catch (e) { process.exit(0); }
const SENSITIVE_FLAG = /token|secret|password|passwd|credential|api[-_]?key|(?:^|[-_])auth(?:orization)?(?:$|[-_])|(?:^|[-_])bearer(?:$|[-_])|(?:^|[-_])key$/i;
const SENSITIVE_HEADER_PART = /^(?:authorization|authentication|auth|bearer|token|secret|password|passwd|credential|key|apikey)$/i;
function isSensitiveHeader(name) {
  return name.split(/[-_]+/).some((part) => SENSITIVE_HEADER_PART.test(part));
}
const DOUBLE_QUOTED = '"(?:[^"\\\\]|\\\\.)*"';
const SINGLE_QUOTED = "'[^']*'";
const VALUE = '(?:' + DOUBLE_QUOTED + '|' + SINGLE_QUOTED + '|[^\\s]+)';
function maskValue(value) {
  if (value.startsWith('"')) return '"***"';
  if (value.startsWith("'")) return "'***'";
  return '***';
}
const flagRe = new RegExp('(^|\\s)(--?[A-Za-z0-9][A-Za-z0-9_-]*)(=|\\s+)(' + VALUE + ')', 'g');
text = text.replace(flagRe, (match, pre, flag, sep, value) => {
  if (!SENSITIVE_FLAG.test(flag.replace(/^-+/, ''))) return match;
  return pre + flag + sep + maskValue(value);
});
const envRe = new RegExp('\\b([A-Za-z_][A-Za-z0-9_]*)=(' + VALUE + ')', 'g');
text = text.replace(envRe, (match, name, value) => {
  if (!/token|secret|password|passwd|credential|api[-_]?key/i.test(name)) return match;
  return name + '=' + maskValue(value);
});
function maskHeaderArgument(content) {
  const match = /^(\s*)([A-Za-z][A-Za-z0-9_-]*)(\s*:\s*)([\s\S]*)$/.exec(content);
  if (match === null) return content;
  const lead = match[1];
  const name = match[2];
  const sep = match[3];
  if (!isSensitiveHeader(name)) return content;
  return lead + name + sep + '***';
}
function maskQuotedHeaderValue(rest) {
  if (rest.length >= 2) {
    if (rest.startsWith('"') && rest.endsWith('"')) {
      const inner = rest.slice(1, -1);
      const masked = maskHeaderArgument(inner);
      return masked === inner ? rest : '"' + masked + '"';
    }
    if (rest.startsWith("'") && rest.endsWith("'")) {
      const inner = rest.slice(1, -1);
      const masked = maskHeaderArgument(inner);
      return masked === inner ? rest : "'" + masked + "'";
    }
    if (rest.startsWith('\\"') && rest.endsWith('\\"')) {
      const inner = rest.slice(2, -2);
      const masked = maskHeaderArgument(inner);
      return masked === inner ? rest : '\\"' + masked + '\\"';
    }
  }
  return maskHeaderArgument(rest);
}
function maskQuotedToken(content) {
  const headerOption = /^(\s*--header)(\s+|=)([\s\S]*)$/.exec(content);
  if (headerOption !== null) {
    const prefix = headerOption[1] + headerOption[2];
    const rest = headerOption[3];
    const masked = maskQuotedHeaderValue(rest);
    return masked === rest ? content : prefix + masked;
  }
  const flagMatch = /^(\s*)(--?[A-Za-z0-9][A-Za-z0-9_-]*)(=|\s+)([\s\S]+)$/.exec(content);
  if (flagMatch !== null && SENSITIVE_FLAG.test(flagMatch[2].replace(/^-+/, ''))) {
    return flagMatch[1] + flagMatch[2] + flagMatch[3] + maskValue(flagMatch[4]);
  }
  return maskHeaderArgument(content);
}
text = text.split('\n').map((line) => line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (token, offset) => {
  const before = line.slice(0, offset);
  if (/(?:^|\s)--header(?:\s+|=)$/.test(before)) return token;
  const quote = token[0];
  const inner = token.slice(1, -1);
  const masked = maskQuotedToken(inner);
  if (masked === inner) return token;
  return quote + masked + quote;
})).join('\n');
const headerArgRe = new RegExp('(^|\\s)(--header)(\\s+|=)(' + VALUE + ')', 'g');
text = text.replace(headerArgRe, (match, pre, flag, sep, value) => {
  const quoted = value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")));
  const quote = quoted ? value[0] : '';
  const inner = quoted ? value.slice(1, -1) : value;
  const masked = maskHeaderArgument(inner);
  if (masked === inner) return match;
  return pre + flag + sep + quote + masked + quote;
});
const BARE_HEADER_VALUE = '(?:(?:Basic|Bearer)\\s+)?(?:' + DOUBLE_QUOTED + '|' + SINGLE_QUOTED + '|[^\\s"\']+)';
const ESCAPED_DOUBLE_QUOTED = '\\\\"[^"]*?\\\\"';
const PLAIN_HEADER_RUN = "(?!(?:Basic|Bearer)\\b)[^\\s\"']+(?:\\s+(?!(?:--?[A-Za-z]|[A-Za-z][A-Za-z0-9_-]*\\s*:))[^\\s\"']+)*";
const BARE_HEADER_VALUE_EXT = '(?:' + '(?:(?:Basic|Bearer)\\s+)?' + ESCAPED_DOUBLE_QUOTED + '|' + PLAIN_HEADER_RUN + '|' + BARE_HEADER_VALUE + ')';
const headerRe = new RegExp('\\b([A-Za-z][A-Za-z0-9_-]*)(\\s*:\\s*)(' + BARE_HEADER_VALUE_EXT + ')', 'gi');
function isInsideQuotes(line, index) {
  let quote = null;
  for (let i = 0; i < index; i += 1) {
    const ch = line[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (quote === null) {
      if (ch === '"' || ch === "'") quote = ch;
    } else if (ch === quote) {
      quote = null;
    }
  }
  return quote !== null;
}
text = text.split('\n').map((line) => line.replace(headerRe, (match, name, sep, value, offset) => {
  if (!isSensitiveHeader(name)) return match;
  if (isInsideQuotes(line, offset)) return match;
  return name + sep + maskValue(value);
})).join('\n');
text = text.replace(/\b(Bearer\s+)((?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"']+))/gi, (match, pre, value) => {
  return pre + maskValue(value);
});
process.stdout.write(text);
NODE
)"
}

print_holders() {
  echo "Ошибка: не удалось освободить $TARGET_DB (файл держит процесс)." >&2
  echo "Процессы node.exe (проверьте держащего файл; секретные значения флагов скрыты):" >&2
  (powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$_.CommandLine -match 'dbhub|253431e2|ETN' } | ForEach-Object { [Console]::Out.WriteLine(\"\$(\$_.ProcessId) \$(\$_.CommandLine)\") }" 2>&1 || true) | mask_cmdline >&2 || true
  echo "Перезапустите MCP-сервер dbhub (Stop-ScheduledTask/Start-ScheduledTask ZCode-MCP-dbhub) и повторите." >&2
}

echo "3/6 Резервная копия прежнего файла -> $(basename "$BACKUP")..."
WAIT_TRIES=2
if [ -n "$FINAL_DESC" ]; then
  if [ ! -f "$TOML_ZCODE" ]; then echo "Ошибка: не найден $TOML_ZCODE" >&2; exit 1; fi
  if [ ! -f "$TOML_OPENCODE" ]; then echo "Ошибка: не найден $TOML_OPENCODE" >&2; exit 1; fi
  ORIG_DESC="$(get_description "$TOML_ZCODE")"
  ORIG_DESC_SET=1
  ORIG_DESC_OPENCODE="$(get_description "$TOML_OPENCODE")"
  ORIG_DESC_OPENCODE_SET=1
  if [ "$ORIG_DESC" != "$FINAL_DESC" ] || [ "$ORIG_DESC_OPENCODE" != "$FINAL_DESC" ]; then
    set_description "$FINAL_DESC"
    DESC_TOUCHED=1
    WAIT_TRIES=20
  fi
fi
if ! try_move "$WAIT_TRIES"; then
  if [ -n "$FINAL_DESC" ] && [ -f "$TOML_ZCODE" ]; then
    echo "    Файл занят — меняю description kb_copy для hot reload dbhub..."
    set_description "$FINAL_DESC "
    DESC_TOUCHED=1
    if ! try_move 24; then
      print_holders
      exit 1
    fi
  else
    print_holders
    exit 1
  fi
fi

echo "4/6 Очистка -shm/-wal и замена data.db..."
rm -f "$TARGET_DB-shm" "$TARGET_DB-wal"
mv "$NEW_DB" "$TARGET_DB"
NEW_IN_PLACE=1
chmod a-w "$TARGET_DB"
if [ -n "$FINAL_DESC" ]; then
  DESC_ZCODE="$(get_description "$TOML_ZCODE")"
  DESC_OPENCODE="$(get_description "$TOML_OPENCODE")"
  if [ "$DESC_ZCODE" != "$FINAL_DESC" ] || [ "$DESC_OPENCODE" != "$FINAL_DESC" ]; then
    set_description "$FINAL_DESC"
  fi
fi

echo "5/6 Проверка установленной копии..."
verify_db "$TARGET_DB" "файл копии"

echo "6/6 Готово: $TARGET_DB обновлён; резервная копия: $BACKUP"
