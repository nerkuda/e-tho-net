/**
 * Листовой помощник границы серверного хранения файлов вложений (ошибки
 * 079163d8, 378341fd, fb21b6ba).
 *
 * Единственная реализация правила «реальный путь внутри реального каталога
 * вложений сети». Модуль намеренно без импортов домена и БД: ту же границу
 * применяет миграционный хеш `etn_file_sha256` в `db/network-db.ts`, а
 * `attachment-service.ts` импортирует `NetworkDb` — импорт из сервиса дал бы
 * цикл `attachment-service ↔ db`.
 */

import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * Реальный путь `realTarget` лежит внутри реального каталога `realDir` (или
 * совпадает с ним). На Windows сравнение регистронезависимо, на остальных
 * платформах — регистрозависимо.
 */
function realPathWithinDir(realDir: string, realTarget: string): boolean {
  const fold = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
  const dirPrefix = fold(path.normalize(realDir)).replace(/[\\/]+$/, '');
  const target = fold(path.normalize(realTarget));
  return target === dirPrefix || target.startsWith(dirPrefix + path.sep);
}

/**
 * РЕАЛЬНЫЙ путь файла внутри реального каталога `dir` либо `null`.
 *
 * ЕДИНСТВЕННАЯ реализация правила границы серверного каталога (ошибки
 * 079163d8 и 378341fd): каталог и цель раскрываются `realpathSync.native`,
 * поэтому символьные ссылки и junction раскрываются — ссылка из каталога
 * наружу даёт `null`. `null` также для относительного пути, несуществующего
 * каталога/файла и пути вне каталога. Сравнение — {@link realPathWithinDir}
 * (на Windows без учёта регистра).
 *
 * Используется продуктовым `fileContentHash` (через
 * `isServerStoredAttachmentPath`), миграционным хешем `etn_file_sha256`,
 * raw-потоком, удалением, копированием и экспортом. Не дублировать сравнение
 * реальных путей в других местах — все границы идут через этот помощник.
 */
export function resolveStoredAttachmentPathInside(dir: string, filePath: string): string | null {
  if (!path.isAbsolute(filePath)) return null;
  let realDir: string;
  let realFile: string;
  try {
    realDir = realpathSync.native(dir);
    realFile = realpathSync.native(filePath);
  } catch {
    return null;
  }
  return realPathWithinDir(realDir, realFile) ? realFile : null;
}

/**
 * Реальный родительский каталог `filePath` лежит внутри реального `dir`.
 * Ответ на вопрос для ОТСУТСТВУЮЩЕГО файла: сам файл разрешить через
 * `realpath` нельзя, но место серверное — прежний `422` («файл не читается»)
 * или предупреждение `file_missing`, а не «путь не серверный». Родитель
 * раскрывается через `realpath`, поэтому ссылка (junction/симлинк) из каталога
 * наружу сюда не проходит.
 */
export function isPathParentInsideDir(dir: string, filePath: string): boolean {
  if (!path.isAbsolute(filePath)) return false;
  let realDir: string;
  let realParent: string;
  try {
    realDir = realpathSync.native(dir);
    realParent = realpathSync.native(path.dirname(filePath));
  } catch {
    return false;
  }
  return realPathWithinDir(realDir, realParent);
}

/**
 * Сам каталог границы `boundaryDir` лежит внутри реального каталога данных
 * `dataDir` (ошибка 75d37f9b). `resolveStoredAttachmentPathInside` берёт
 * `realpath(boundaryDir)` за корень проверки — если каталог границы подменён
 * ссылкой (junction/симлинк) наружу, корень уводит проверку за `dataDir`.
 * Отсутствующий каталог границы (создаётся под первую операцию) проверяется
 * по ближайшему существующему предку; битая или нечитаемая ссылка — `false`
 * (fail-closed).
 */
export function isBoundaryDirInsideDataDir(boundaryDir: string, dataDir: string): boolean {
  if (boundaryDir === '' || dataDir === '') return false;
  let realDataDir: string;
  try {
    realDataDir = realpathSync.native(path.resolve(dataDir));
  } catch {
    return false;
  }
  let probe = path.resolve(boundaryDir);
  for (;;) {
    try {
      return realPathWithinDir(realDataDir, realpathSync.native(probe));
    } catch {
      // Каталога ещё нет либо ссылка битая/нечитаемая — решает lstat ниже.
    }
    let present = true;
    try {
      lstatSync(probe);
    } catch {
      present = false;
    }
    if (present) return false;
    const parent = path.dirname(probe);
    if (parent === probe) return false;
    probe = parent;
  }
}
