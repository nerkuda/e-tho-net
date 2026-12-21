/**
 * Markdown-секции для частичной правки комментариев (задача d28abe04, версия
 * 0.7.2, спека 154df95d «etn.comments.edit — правка комментария частями»).
 *
 * «Секция» — заголовок верхнего уровня (ATX `#`…`######` или setext) и всё до
 * следующего заголовка верхнего уровня; вложенные подразделы — отдельные
 * секции (модель плоская). Тексты без единого заголовка трактуются как одна
 * виртуальная секция, заголовком которой становится первая непустая строка,
 * обрезанная до 255 символов — это адресация, а не правка форматирования,
 * поэтому сам текст при этом не меняется и `#` в тело не вставляется.
 * Усечение — только имя для ответа и эха `sections[]`; адресом служит и
 * полная первая строка (ошибка 1d0504aa): поиск секции принимает обе формы.
 *
 * Вводный абзац перед первым `#`-заголовком тоже адресуем: он становится
 * первой виртуальной секцией (ошибка a39046d9). До правки такой текст не
 * попадал ни в одну секцию, был невидим в `sections[]` и недоступен
 * `replace_section`/`delete_section`.
 *
 * `replace_section` меняет только тело адресованной секции, её заголовок
 * сохраняется (ошибка f15f389e): заголовок в `text` допустим лишь как эхо
 * того же текста (уровень игнорируется) либо как подраздел более низкого
 * уровня; заголовок того же/более высокого уровня с другим текстом даёт
 * `VALIDATION_ERROR` — иначе в теле оставался пустой старый заголовок и
 * рядом появлялся второй.
 *
 * Тело секции — всё после строки заголовка ДОСЛОВНО, включая пустые строки
 * (ошибка dff59afa): `## Заголовок` + пустая строка + тело переживают замену
 * тем же текстом байт в байт, и раздел без пустой строки её не получает.
 * Результат зависит только от заголовка и `text`, а не от прежнего
 * форматирования, — это и нужно побайтно сверяемым артефактам генератора.
 * Пересборка не изобретает разделители: пустая строка перед следующим
 * заголовком — часть тела, её наличие определяется `text` (ошибка b57a2267).
 * Концы строк документа сохраняются: CRLF-документ остаётся CRLF, голый CR —
 * CR, смешанный приводится к преобладающему стилю (при равенстве CRLF > CR >
 * LF) — так перекодируется меньшая часть строк (ошибка b57a2267, круг 2).
 * `text` перекодируется к стилю документа всегда, включая LF-документы:
 * CRLF/CR во вставке не дают смешанных концов строк.
 *
 * Файл держит только парсер секций и применение ops к строкам; запись в БД
 * делает `comment-service.ts::editComment` поверх `updateComment` — так
 * версионирование, теневые строки и журнал активности остаются единой
 * точкой прохода.
 *
 * Заголовки распознаёт {@link extractHeadings} из `@etn/markdown` (block-токены
 * markdown-it): разбор markdown-блоков живёт только в пакете рендерера
 * (ADR 01ec1467). Поэтому секциями считаются ровно те заголовки, что рендерер
 * показывает как `<h1>`…`<h6>` верхнего уровня: fence внутри списка/цитаты,
 * indented-код, закрывающие решётки `## X ##` и setext-подчёркивания трактуются
 * одинаково при разборе и рендере (ошибка f15f389e, круги 1–2).
 *
 * При пересборке тела заголовок печатает {@link formatHeading}: ATX — в
 * ATX-форме (закрывающие решётки снимаются), однострочный setext нормализуется
 * в ATX, а многострочный setext сохраняется setext-блоком. Иначе `## Внимание`
 * + абзац «Это важно» терял строки заголовка и правил чужую секцию (ошибка
 * f15f389e, круг 3).
 */

import { extractHeadings, formatHeading, type MarkdownHeading } from '@etn/markdown';
import { EtnError } from '@etn/shared';

/** Максимальная длина виртуального заголовка для текстов без `#`. */
const VIRTUAL_HEADING_MAX_CHARS = 255;

/** Регулярка пустой строки (любые пробельные символы). */
const BLANK_RE = /^\s*$/;

/** Ведущие пустые строки текста замены — часть тела дословно (ошибка
 *  dff59afa); для поиска эха заголовок ищется уже после них. */
const LEADING_BLANK_LINES_RE = /^(?:[ \t]*\n)+/;

/** Тип одной операции секционной правки. */
export type EditOp =
  | { op: 'append'; text: string }
  | { op: 'prepend'; text: string }
  | { op: 'replace_section'; section: string; text: string }
  | { op: 'delete_section'; section: string };

/** Внутреннее представление секции после парсинга. */
interface Section {
  /** 1–6 для реальных заголовков; для текста без `#` — 1 (виртуальная). */
  level: number;
  /** Текст заголовка без решёток (для виртуальной — первая строка, усечённая
   *  до {@link VIRTUAL_HEADING_MAX_CHARS}). У многострочного setext содержит
   *  `\n` — строки заголовка. */
  heading: string;
  /** Полная первая непустая строка виртуальной секции — второй допустимый
   *  адрес, когда `heading` усечён до {@link VIRTUAL_HEADING_MAX_CHARS}
   *  (ошибка 1d0504aa). У реальных заголовков не заполняется. */
  headingFull?: string;
  /** Содержимое секции без заголовка — дословно, строками: для текста без
   *  `#` — весь текст (чтобы сохранить содержимое дословно при обратной
   *  склейке), для реальной секции — всё после строки заголовка, включая
   *  пустые строки (ошибка dff59afa). Массив строк, а не строка: пустая
   *  секция (`[]`) и секция из одной пустой строки (`['']`) — разные вещи,
   *  иначе пересборка изобретает пустую строку (ошибка b57a2267). */
  contentLines: string[];
  /** Секция виртуальная: в исходном теле не было `#`-заголовка. Это
   *  адресация, а не правка форматирования — при `replace_section`/`delete`
   *  реальный `#` в тело не добавляется. */
  virtual: boolean;
  /** Ведущие пустые (пробельные) строки документа до первого заголовка —
   *  часть тела, но не секция: не попадает в `sections[]` и не адресуется.
   *  Хранится отдельным блоком, чтобы пересборка не теряла их при правке
   *  чужих секций (ошибка b57a2267, круг 2). */
  leading?: boolean;
}

/** Нормализовать блок переводов строки до максимум двух подряд `\n`. */
function collapseBlankRuns(input: string): string {
  return input.replace(/\n{3,}/g, '\n\n');
}

/**
 * Первая непустая строка тела без ведущих и хвостовых пробелов — полное имя
 * виртуальной секции (второй адрес, ошибка 1d0504aa) и основа для
 * {@link virtualHeading}.
 */
function firstNonEmptyLine(body: string): string {
  const trimmed = body.split('\n').find((line) => !BLANK_RE.test(line)) ?? '';
  return trimmed.trim();
}

/**
 * Выделить первую непустую строку из тела. Виртуальный заголовок для текста
 * без `#`: обрезается до {@link VIRTUAL_HEADING_MAX_CHARS} — это имя секции
 * для эха `sections[]`; полная строка тоже принимается при поиске секции
 * ({@link findSectionIndex}, ошибка 1d0504aa).
 */
function virtualHeading(body: string): string {
  return firstNonEmptyLine(body).slice(0, VIRTUAL_HEADING_MAX_CHARS);
}

/**
 * Заголовки ВЕРХНЕГО уровня документа (они и есть секции). Заголовок внутри
 * списка или цитаты (`tokenLevel > 0`) принадлежит контейнеру: пересборка
 * тела по строкам вынесла бы его из контейнера, поэтому секцией он не
 * считается (ошибка f15f389e, круг 2).
 */
function collectHeadings(body: string): MarkdownHeading[] {
  return extractHeadings(body).filter((h) => h.tokenLevel === 0);
}

/**
 * Разобрать тело комментария на секции. Если в тексте есть хотя бы один
 * заголовок верхнего уровня — возвращаются они; иначе возвращается одна
 * виртуальная секция с первой непустой строкой в роли заголовка и полным
 * телом в роли содержимого (дословно — без вставки `#`). Непустой вводный
 * текст до первого заголовка тоже становится первой виртуальной секцией
 * (ошибка a39046d9) — иначе он не адресуем и молча пропадает из `sections[]`.
 * Ведущие пустые строки до первого заголовка — отдельный неадресуемый блок:
 * они часть тела и сохраняются дословно при правке других секций (ошибка
 * b57a2267, круг 2). Пустое тело — пустой массив секций: адресовать нечего,
 * и `sections[]` в ответе будет пустым.
 */
function parseSections(body: string): Section[] {
  if (body === '') return [];
  const headings = collectHeadings(body);
  if (headings.length === 0) {
    return [
      {
        level: 1,
        heading: virtualHeading(body),
        headingFull: firstNonEmptyLine(body),
        contentLines: body.split('\n'),
        virtual: true,
      },
    ];
  }
  const lines = body.split('\n');
  const sections: Section[] = [];
  // Вводный абзац (всё до первого заголовка) — виртуальная секция, если
  // в нём есть хоть одна непустая строка. Пустой/пробельный префикс
  // адресуемой секции не даёт, но его строки сохраняются отдельным блоком.
  const firstHeadingLine = headings[0]!.line;
  const preambleLines = lines.slice(0, firstHeadingLine);
  const preamble = preambleLines.join('\n');
  if (!BLANK_RE.test(preamble)) {
    sections.push({
      level: 1,
      heading: virtualHeading(preamble),
      headingFull: firstNonEmptyLine(preamble),
      contentLines: preambleLines,
      virtual: true,
    });
  } else if (preambleLines.length > 0) {
    sections.push({
      level: 1,
      heading: '',
      contentLines: preambleLines,
      virtual: true,
      leading: true,
    });
  }
  for (let i = 0; i < headings.length; i++) {
    const start = headings[i]!;
    const endLine = i + 1 < headings.length ? headings[i + 1]!.line : lines.length;
    const contentLines = lines.slice(start.contentLine, endLine);
    sections.push({
      level: start.level,
      heading: start.text,
      contentLines,
      virtual: false,
    });
  }
  return sections;
}

/**
 * Собрать секции обратно в тело. Реальные секции дают заголовок (в форме,
 * которую выберет {@link formatHeading}: ATX или setext для многострочного
 * текста) и строки содержимого; виртуальная секция (нет `#`-заголовка) —
 * только строки без префикса. Блоки соединяются одним `\n`: строки хранятся
 * дословно, поэтому разделитель не изобретается — `## A` + тело + `## B`
 * остаются без пустой строки, а документ с пустой строкой её сохраняет
 * (ошибка b57a2267). Схлопываем тройные `\n` в `\n\n` по всему телу —
 * действующая нормализация `editComment`.
 */
function joinSections(sections: Section[]): string {
  const blocks = sections.map((s) => {
    if (s.virtual) return s.contentLines.join('\n');
    const header = formatHeading(s.level, s.heading);
    if (s.contentLines.length === 0) return header;
    return header + '\n' + s.contentLines.join('\n');
  });
  return collapseBlankRuns(blocks.join('\n'));
}

/**
 * Список заголовков секций тела. Виртуальная первая строка возвращается для
 * текстов без `#`. Уровень не учитывается — агент адресуется только по
 * тексту заголовка. Ведущие пустые строки документа — не секция: в списке их
 * нет, как и в адресации (ошибка b57a2267, круг 2).
 */
export function listSections(body: string): string[] {
  return parseSections(body)
    .filter((s) => s.leading !== true)
    .map((s) => s.heading);
}

/**
 * Проверить тело на наличие повторяющихся заголовков одного уровня —
 * молча править первый из двух одинаковых заголовков опасно, поэтому
 * бросаем `VALIDATION_ERROR`. Применяется к телу **до** ops, чтобы ошибочный
 * ввод был виден сразу, а не после первой успешной замены.
 */
export function validateSections(body: string): void {
  const counts = new Map<string, { level: number; heading: string; n: number }>();
  for (const { level, text } of collectHeadings(body)) {
    const key = `${level}\u0000${text}`;
    const prev = counts.get(key);
    if (prev === undefined) {
      counts.set(key, { level, heading: text, n: 1 });
    } else {
      prev.n += 1;
    }
  }
  for (const { level, heading, n } of counts.values()) {
    if (n > 1) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `section with heading "${heading}" (level ${level}) repeats ${n} times`,
        { section: heading, level, count: n },
      );
    }
  }
}

/**
 * Развернуть переданный текст замены в полное тело реальной секции.
 *
 * `replace_section` заменяет только ТЕЛО адресованной секции — её заголовок
 * сохраняется. Поэтому заголовок в `text` необязателен и трактуется так
 * (ошибка f15f389e — задвоение заголовка):
 *   * эхо адресованного заголовка — первый заголовок ВЕРХНЕГО уровня в `text`
 *     с тем же текстом, уровень не важен (агент скопировал заголовок из
 *     другого места или сменил уровень) — строки заголовка отбрасываются,
 *     остаётся исходный заголовок; вводный текст перед эхом сохраняется
 *     (ошибка f15f389e, круг 3);
 *   * заголовок более низкого уровня (подраздел) — это содержимое, он
 *     остаётся в теле;
 *   * заголовок того же или более высокого уровня с другим текстом в самом
 *     начале `text` — попытка переименовать/подменить секцию:
 *     `VALIDATION_ERROR`. Иначе в теле оставался пустой старый заголовок и
 *     появлялся второй (грабля 0.8.3).
 *
 * Ведущие пустые строки — часть тела дословно (ошибка dff59afa): раздел
 * `## Заголовок` + пустая строка + тело обязан пережить замену тем же
 * текстом байт в байт, а раздел без пустой строки — её не получить.
 * Распознаванию заголовка они не мешают: эхо и подмена ищутся в остатке
 * после ведущих пустых строк, чтобы `\n## Заголовок` не прятал эхо.
 * Заголовком считается только блок ВЕРХНЕГО уровня: `- ## X`, `> ## X` и
 * код-блоки — это тело, а не эхо (ошибка f15f389e, круг 2).
 */
function buildReplacement(level: number, heading: string, text: string): string {
  const headLine = formatHeading(level, heading);
  if (text === '') return headLine;
  const leadBlank = LEADING_BLANK_LINES_RE.exec(text)?.[0] ?? '';
  const afterBlank = text.slice(leadBlank.length);
  const lead = extractHeadings(afterBlank).find((h) => h.tokenLevel === 0);
  if (lead !== undefined && lead.text === heading.trim()) {
    // Эхо адресованного заголовка: исходный заголовок уже будет в теле,
    // строки заголовочного блока из `text` не дублируем. Уровень игнорируется;
    // ведущие пустые строки, текст до эха (вводный абзац) и после него
    // сохраняются дословно.
    const lines = afterBlank.split('\n');
    lines.splice(lead.line, lead.contentLine - lead.line);
    const rest = collapseBlankRuns(leadBlank + lines.join('\n'));
    return rest === '' ? headLine : headLine + '\n' + rest;
  }
  if (lead !== undefined && lead.line === 0 && lead.level <= level) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'replace_section text must not start with a heading of the same or higher level: ' +
        'the section heading is preserved automatically — pass only the section body',
      {
        section: heading,
        level,
        text_heading: lead.text,
        text_level: lead.level,
      },
    );
  }
  // Более низкий уровень или вводный текст перед заголовком — это тело;
  // заголовок секции нужен.
  return headLine + '\n' + text;
}

/**
 * Соединить два блока текста одной пустой строкой-разделителем — без тройных
 * `\n`, даже если один из блоков уже заканчивается или начинается на `\n`.
 * Используется для `append` / `prepend`.
 */
function joinWithBlank(left: string, right: string): string {
  if (left === '') return right;
  if (right === '') return left;
  const l = left.replace(/\n+$/, '');
  const r = right.replace(/^\n+/, '');
  return collapseBlankRuns(`${l}\n\n${r}`);
}

/**
 * Стиль переводов строки документа — преобладающий: при пересборке
 * перекодируется меньшая часть строк, одна случайная строка с чужим концом
 * не перекрашивает весь документ (ошибка b57a2267, круг 2). При равенстве
 * стилей — приоритет CRLF > CR > LF; документ без переводов строк — LF
 * (перекодировать нечего). Смешанный документ после правки однороден: иначе
 * заголовок печатался LF, а тело оставалось CRLF (ошибка b57a2267).
 */
function detectLineEnding(body: string): '\r\n' | '\r' | '\n' {
  let crlf = 0;
  let cr = 0;
  let lf = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '\r') {
      if (body[i + 1] === '\n') {
        crlf += 1;
        i += 1;
      } else {
        cr += 1;
      }
    } else if (ch === '\n') {
      lf += 1;
    }
  }
  const max = Math.max(crlf, cr, lf);
  if (max === 0) return '\n';
  if (crlf === max) return '\r\n';
  if (cr === max) return '\r';
  return '\n';
}

/** Привести все концы строк (CRLF и CR) к `\n` для разбора и пересборки. */
function normalizeLineEndings(input: string): string {
  return input.replace(/\r\n?/g, '\n');
}

/**
 * Применить массив ops к телу комментария. Ops идут **последовательно** —
 * каждый видит результат предыдущего. Текст валидируется после каждой правки:
 * повторяющиеся заголовки одного уровня дают `VALIDATION_ERROR` (откат
 * транзакции делает вызывающий код). Виртуальная первая строка для текста
 * без `#` представляется как единственная секция с `level: 1`.
 *
 * Концы строк: тело и `text` всегда приводятся к `\n` для разбора и
 * пересборки (для LF-документа — тоже, иначе CRLF/CR внутри вставки давали
 * смешанные концы строк и рассинхрон номеров строк markdown-it и `split('\n')`
 * — ошибка b57a2267, круг 2), затем результат возвращается в преобладающий
 * стиль документа (`\r\n` / `\r` / `\n`). Документ с CRLF остаётся CRLF, а не
 * получает смешанные концы строк.
 *
 * Возвращает новое тело и список заголовков секций (для ответа агенту).
 */
export function applySectionOps(
  body: string,
  ops: EditOp[],
): { body: string; sections: string[] } {
  const eol = detectLineEnding(body);
  const normalizedOps = ops.map((op) =>
    'text' in op ? { ...op, text: normalizeLineEndings(op.text) } : op,
  );
  let current = normalizeLineEndings(body);
  for (const op of normalizedOps) {
    current = applyOneOp(current, op);
    validateSections(current);
  }
  return {
    body: current.replace(/\n/g, eol),
    sections: listSections(current),
  };
}

function applyOneOp(body: string, op: EditOp): string {
  switch (op.op) {
    case 'append':
      return joinWithBlank(body, op.text);
    case 'prepend':
      return joinWithBlank(op.text, body);
    case 'replace_section':
      return replaceSection(body, op.section, op.text);
    case 'delete_section':
      return deleteSection(body, op.section);
  }
}

/**
 * Индекс адресованной секции. Имя виртуальной секции в `sections[]` усечено до
 * {@link VIRTUAL_HEADING_MAX_CHARS}, поэтому адресом принимается и полная
 * первая непустая строка из тела (ошибка 1d0504aa): агент копирует имя из
 * ответа или передаёт строку как она есть — работают обе формы. Сначала
 * строгое равенство по имени (реальные заголовки и усечённое эхо), затем
 * полная строка виртуальной секции. `-1` — не найдена.
 */
function findSectionIndex(sections: Section[], section: string): number {
  const target = section.trim();
  const exact = sections.findIndex((s) => s.leading !== true && s.heading.trim() === target);
  if (exact !== -1) return exact;
  return sections.findIndex(
    (s) => s.leading !== true && s.virtual && s.headingFull !== undefined && s.headingFull === target,
  );
}

function replaceSection(body: string, section: string, text: string): string {
  const sections = parseSections(body);
  const idx = findSectionIndex(sections, section);
  if (idx === -1) {
    throw new EtnError('NOT_FOUND', `section "${section}" not found`, {
      sections: sections.filter((s) => s.leading !== true).map((s) => s.heading),
    });
  }
  const found = sections[idx]!;
  if (found.virtual) {
    // Виртуальная секция: в исходном теле не было `#`-заголовка. Не вставляем
    // `#` ради замены — иначе сломается «Сам текст при этом НЕ меняется»
    // (спека 154df95d). Заменяем ТОЛЬКО содержимое виртуальной секции,
    // сохраняя остальные: у вводного абзаца перед `#`-заголовками (ошибка
    // a39046d9) соседние реальные секции обязаны уцелеть. Пустой текст
    // удаляет вводный абзац целиком.
    if (text === '') return collapseBlankRuns(joinSections(sections.slice(0, idx).concat(sections.slice(idx + 1))));
    // `text` разбираем теми же секциями, что и обычный `replace_section`:
    // заголовки, пришедшие в `text`, печатаются канонической формой
    // (спека 154df95d — нормализации «Побайтового равенства» применяются к
    // телу целиком). Без заголовков `text` остаётся одной виртуальной
    // секцией и сохраняется дословно.
    const replaced = parseSections(text);
    const next = sections.slice(0, idx).concat(replaced, sections.slice(idx + 1));
    return collapseBlankRuns(joinSections(next));
  }
  const replacement = buildReplacement(found.level, found.heading, text);
  // Разбираем replacement обратно в секции, чтобы подтянуть вложенные
  // заголовки внутрь (если `text` сам содержит подразделы) — это сохраняет
  // иерархию и позволяет `replace_section` менять сразу несколько уровней.
  const replaced = parseSections(replacement);
  const next = sections.slice(0, idx).concat(replaced, sections.slice(idx + 1));
  return collapseBlankRuns(joinSections(next));
}

function deleteSection(body: string, section: string): string {
  const sections = parseSections(body);
  const idx = findSectionIndex(sections, section);
  if (idx === -1) {
    throw new EtnError('NOT_FOUND', `section "${section}" not found`, {
      sections: sections.filter((s) => s.leading !== true).map((s) => s.heading),
    });
  }
  const next = sections.slice(0, idx).concat(sections.slice(idx + 1));
  if (next.length === 0) {
    // Удаление единственной секции: запись не удаляется, но тело становится
    // пустым. updateComment по умолчанию такое отвергает — вызывающий код
    // (editComment) знает, что здесь это допустимая граница операции.
    return '';
  }
  return collapseBlankRuns(joinSections(next));
}
