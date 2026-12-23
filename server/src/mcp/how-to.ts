/**
 * Общие тексты пошаговых инструкций `etn.how_to_*` (0.9.1, ошибка
 * e05d4688-8180-41c6-bcd9-733d088c8981).
 *
 * Текст «как делать батч-запись» нужен в двух местах: как MCP-промпт
 * `etn.how_to_write_batch` (prompts.ts) и как тема справочника
 * `etn.guide { topic: "how_to_write_batch" }` (tools/ops-catalog.ts). Держим
 * его в одном модуле без зависимостей, чтобы описания инструмента, промпта и
 * гайда не расходились и не дублировали текст.
 */

/** Пошаговая инструкция батч-записи `etn.thoughts.write` для сети `networkId`. */
export function writeBatchHowToText(networkId: string): string {
  return [
    `How to write a connected graph fragment in one transaction via \`etn.thoughts.write\` in network ${networkId}.`,
    ``,
    '1. Why: one call covers the scenarios of `etn.thoughts.create`/`update`/`set_active`/`upsert_bundle`, `etn.links.create`, `etn.properties.set`, `etn.comments.upsert` — those operations are replaced by the batch; it is their only replacement.',
    ``,
    '2. Top-level parameter: `thoughts[]` — an array of 1 to `MCP_MAX_THOUGHTS_PER_WRITE` (= 50, lives in `@etn/shared`). Exceeding it → `VALIDATION_ERROR` before the transaction. The contract is strict: any top-level key outside `network_id`/`local_refs`/`thoughts` (for example, `title` right in the call root) → `VALIDATION_ERROR` with `details.fields`, not a silent ignore. Item boundary: one `thoughts[]` item describes ONE thought in full — its identity (`thought`/`thought_id`), `comment`, `chronicle`, `properties`, `properties_remove`, `properties_replace`, `attachments` together in one item; parts of one thought cannot be spread across items (`VALIDATION_ERROR`) — links between batch thoughts are set by link properties (a value is a `ref` of the same batch), not by extra items. One write-budget slot for the WHOLE call, one `audit_log` row (`thought_count`/`link_count`/`item_count` in details), one transaction.',
    ``,
    '3. Local `ref`: each `thoughts[]` position either addresses an existing thought (`thought_id`) or describes a new one (`thought` with `title`/`synonyms`/`type`/`active`). Exactly one of the two (XOR) — otherwise `VALIDATION_ERROR`. An existing thought is edited with item-level `title`/`synonyms`/`type`/`type_id`/`active` right in the item (without a nested `thought`): `synonyms` REPLACE the whole set, `type`/`type_id` change the type. Item-level `title`/`synonyms`/`type`/`type_id` together with the `thought` block are rejected with `VALIDATION_ERROR` — for a new thought set them inside `thought`; item-level `active` is allowed with `thought` too and takes precedence over `thought.active`. If `thought` is given, declare `ref` at the `thoughts[]` item level, next to the `thought` block (not inside it: `{ "ref": "a", "thought": { "title": "…" } }`; `ref` inside `thought` is rejected with `VALIDATION_ERROR` and a hint); the name works ONLY inside the batch and must be unique (a repeat → `VALIDATION_ERROR`). At the `thought` stage the service first looks for duplicates (`find_duplicates`), but `on_duplicate` triggers ONLY on a blocking match — an exact (normalized) match of the new thought title with the title or a LITERAL synonym of an existing thought OF THE SAME type: `fail` (default, `details.candidates`), `reuse` (attaches the rest to the existing one), `update` (edits title/synonyms/type/active). A partial match, a wildcard synonym mask and an exact match with a foreign type do NOT block: the thought is created and the matches come back in `items[].duplicate_candidates` (`matched_on`/`type_id`/`parent_title`).',
    ``,
    "4. `comment` — the permanent one (create-or-update), `chronicle[]` — appended chronological entries (append-only, never overwritten). A `chronicle[]` item — `{ title?, body_md, valid_from, valid_to?, use_time? }`: `valid_from`/`valid_to` — a full UTC ISO-8601 instant or a bare date `YYYY-MM-DD` (= the UTC day); `valid_to` not set → equals `valid_from`; `use_time: true` — show the time in the client (does not affect the date format). WARNING: a chronological entry title is `chronicle[].title`; item-level `title` (point 3) RENAMES the thought itself — do not confuse them, otherwise a report text overwrites the task title (bug 8b329dc8). Editing an existing entry — `etn.comments.update` (`changes.targets` replaces the full owner list of a chronological entry: thought ids, first is primary, `[]` returns it to HOME). `properties` — a `key → value` map; the key is a name from the network registry. Any registry property can be set, even one not bound to the thought type — it is stored as out-of-type (`outside_type: true` on read); a property not bound to the type is added normally, not an error. A key absent from the registry → `VALIDATION_ERROR` ('not in the network registry') — register the property first via `etn.ontology.write`. A link property is addressed by its key — the property name visible on the thought card; the value is a real thought id OR a `ref` declared in this same batch. `properties` is ADD for a link property: the value adds targets to the live set, standing edges and their comments stay (an empty array is a no-op); a scalar replaces the value as before. Remove or replace targets with explicit blocks: `properties_remove` (key → target ids) and `properties_replace` (key → value; `[]` clears); the two explicit blocks of one key are exclusive, and a target in both `properties` and `properties_remove` of one key → `VALIDATION_ERROR` (`details.target_id`). To add one target without reading the current set, use `etn.properties.add`: it returns `{ link_id, created, restored }`; an already-live edge is a no-op — `created: false, restored: false`, and `link_id` is the id of that existing edge. `ref` is resolved to an id right after all batch thoughts are created (phase 2.5), before link property values are written (bug 93bc46bb), so a new fragment with link properties pointing at each other is written in one call. A scalar (text/number/…) whose value equals a `ref` name is NOT treated as a ref and is written as is. `attachments[]` — thought attachments: `url` (a link), `file_path` (a path), or file data — `kind=\"file\"` + `mime_type` + `data_base64`. Two kinds of file attachments: a server copy (`data_base64`, or a file already inside the network attachment directory) is stored in that directory (next to the DB, parity with REST `POST /attachments/file`) and is hashed and deduplicated (a file with the same bytes is reused — hash dedup, ADR `e3a35864`); `file_path` outside the network attachment directory is a path on the SERVER machine — the second kind: the server does not copy, hash or deduplicate it (`content_hash = null`, `reused = false`), a repeat adds a new row. Inline `data_base64` is capped at 512 KiB decoded (the documented MCP cap; the server limit is 10 MiB) — larger files go by the ready command of `etn.ops { action: \"attachments.upload\" }`. The content of an external path is read and written only with `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS` (off by default; only a local desktop installation turns it on — server and files under one OS user): `attachments.add` accepts an external `file_path` (a reference row; no copy, hash or dedup), and while the flag is off the content routes answer `404` with `details.reason = \"not_server_stored\"`. `data_base64` is not combined with `url`/`file_path`/`description`.",
    ``,
    '5. Links are set by link properties: fill the suitable property of the thought you are in (a thought id or a `ref` of this same batch) — the mirror property on the other thought fills automatically. A structural parent is set by the network parent property: its key is the name visible on the thought card (the example below uses the ETN network key); several parents — an array. An unknown `ref` in a property value → `VALIDATION_ERROR` BEFORE the write (visible in `details.known_refs`); an unresolvable ref is an explicit error, not silence (bug 2a3be0f3). Cycles `A → B → A` are valid: in phase 2 all thoughts are already created, link property values are resolved in phase 2.5.',
    ``,
    "6. An edge's own comment and properties are not written by this batch. Write the PERMANENT comment of an edge separately: `etn.ops { action: \"links.comment\" }` with `link_id` from the property write response (one comment per edge — a repeat updates it), and read it back via `etn.comments.get { comment_id }`. A failure anywhere inside the batch rolls back the whole transaction — no half-written graphs.",
    ``,
    '7. Activity: for every actually changed entity the server emits its own `thought.created`/`thought.updated`/`comment.created`/`comment.updated`/`link.created`/`attachment.created` through the same `emitAgentActivityEvent` as before — other network members see them in real time. `warnings` are aggregated across the whole batch; each item carries `ref` or `thought_id`.',
    ``,
    '8. Call template:',
    '   Network data — type, property and link-type names, thought titles — is not localized (ADR daab6ac4 §6). The example keeps the type/property/link-type names registered in the ETN network, so it stays copy-pasteable there; prose around the example is English.',
    `   \`\`\``,
    `   {`,
    `     "network_id": "${networkId}",`,
    `     "thoughts": [`,
    `       { "ref": "adr", "thought": { "title": "ADR-001", "type": "ADR", "active": true },`,
    `         "comment": { "body_md": "## Context\\n..." },`,
    `         "chronicle": [ { "body_md": "согласовано", "valid_from": "2026-09-06" } ],`,
    `         "properties": { "Родители": ["<parent thought id>"],`,
    `                         "для сервера": true,`,
    `                         "применяется к": "context" } },`,
    `       { "ref": "context", "thought": { "title": "Контекст" } }`,
    `     ]`,
    `   }`,
    `   \`\`\``,
    '   The `adr → context` link is set by a link property in the `adr` item: its value is the `ref` of the other batch thought, and the mirror property on `context` fills automatically. A structural parent is a property value too — an array of parent ids under the network parent key (the example shows the ETN network key). No separate link entry is needed for either.',
    ``,
    '9. Migration from the old tools:',
    '- `etn.thoughts.create` → one `thought` item in `thoughts[]`.',
    '- `etn.thoughts.update` → `thought_id` + item-level `title`/`synonyms`/`type`/`type_id`/`active` (a nested `thought` — only for a NEW thought, XOR with `thought_id`). `active: false` on HOME → `VALIDATION_ERROR`.',
    '- `etn.thoughts.set_active` → `thought_id` + item-level `active: false` (not a nested `thought`).',
    '- `etn.thoughts.upsert_bundle` → a new bundle: `ref` + `thought`; editing an existing one: `thought_id` + item-level fields; `on_duplicate` behaves the same.',
    '- `etn.links.create` → a link property value in the suitable thought (`properties`: a target id or a batch `ref`; the mirror side is automatic).',
    '- `etn.properties.set` → `properties` as a map in the required `thoughts[]` item.',
    '- `etn.comments.upsert` (permanent) → `comment`; (chronological) → `chronicle[]`.',
  ].join('\n');
}
