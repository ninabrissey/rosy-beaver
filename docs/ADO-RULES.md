# Azure DevOps API — Rules & Gotchas

A running list of ADO-specific behaviors discovered while building this tool.
Add to it as new ones surface.

---

## Authentication

**R1. PAT goes in as Basic auth with an empty username.**
`Authorization: Basic base64(":" + PAT)` — note the leading colon. Not Bearer.

**R2. Scopes are granular and silently insufficient.**
A PAT with Work Items (Read) will authenticate fine and then 401/403 on any
write. If reads work but writes don't, check scopes before debugging the payload.

---

## Work item creation

**R3. The work item type goes in the URL with a `$` prefix.**
`POST /_apis/wit/workitems/$Epic` — the dollar sign is required syntax, not a typo.
URL-encode types with spaces: `$Product%20Backlog%20Item`.

**R4. Content-Type must be `application/json-patch+json`.**
Not `application/json`. The body is a JSON Patch array of ops, not an object.

**R5. Type names are process-template-specific and NOT interchangeable.**
- **Basic:** Epic → Issue → Task *(no Bug type — bugs are Issues)*
- **Agile:** Epic → Feature → User Story → Task, plus Bug
- **Scrum:** Epic → Feature → Product Backlog Item → Task, plus Bug
- **CMMI:** Epic → Feature → Requirement → Task, plus Bug

Posting `$User Story` to a Basic project 400s. Always confirm the template first.

**R6. Title max length is 255 characters.** Longer titles are rejected, not truncated.

**R7. `System.Description` renders HTML, not markdown.**
Plain text with newlines collapses into one paragraph. Convert to `<p>`/`<br/>` first.
Escape `&`, `<`, `>` or the payload can break.

**R8. Tags are one semicolon-separated string, not an array.**
`{"op":"add","path":"/fields/System.Tags","value":"path-planning; costmap"}`

---

## States

**R9. ⚠️ The allowed-states list is NOT the same as the allowed-*initial*-states list.**

`GET /_apis/wit/workitemtypes/{type}/states` returns every state a type supports.
It does **not** tell you which are valid at creation time. ADO enforces state
*transition* rules separately, and violating them produces a confusing error:

```
The field 'State' contains the value 'Done' that is not in the list of supported values
```

...even though `/states` clearly lists `Done` as supported.

**Observed in Basic:** `Issue` can be created directly in `Done`. `Task` cannot —
it must start in `To Do`. Same states listed for both types, different creation rules.

**Rule: always create in a `Proposed`-category state, then PATCH to the target state.**
Costs one extra call per non-default item, and it's immune to whatever custom
transition rules a client's process has. Applies to any bulk import.

**R10. State names are per-process and often customized.**
Basic defaults to To Do / Doing / Done. A customized board may use anything
(e.g. Analysis / Dev Ready / In Progress / QA / Done). Never hardcode — query
`/workitemtypes/{type}/states` at startup and validate against the result.

**R11. Board *columns* are not the same as *states*.**
Columns are a board-level view mapped onto states. Two columns can map to one
state. The API only accepts state names, not column names.

---

## Hierarchy & links

**R12. Parent links are added as relations, using `Hierarchy-Reverse`.**
```json
{"op":"add","path":"/relations/-","value":{
  "rel":"System.LinkTypes.Hierarchy-Reverse",
  "url":"<full API url of the parent>"
}}
```
`Hierarchy-Reverse` = child → parent. `Hierarchy-Forward` = parent → child.

**R13. Parent links need the parent's full API URL, not its ID.**
So imports must be two-phase: create parents, capture their returned `url`, then
create children. You cannot link to something that doesn't exist yet.

**R14. A bad parent link fails silently.**
The work item is created successfully, just orphaned. Nothing errors. Always
verify hierarchy visually after a bulk import rather than trusting the exit code.

**R15. Hierarchy is enforced by the process template.**
You can't parent an Issue to an Issue in Basic. Only the defined tier order works.

---

## Queries (WIQL)

**R16. WIQL returns IDs only — always a two-step read.**
`POST /_apis/wit/wiql` gives you work item IDs regardless of what you put in the
SELECT clause. Then `GET /_apis/wit/workitems?ids=1,2,3` for actual field values.

**R17. Batch GET caps at 200 IDs per request.** Chunk anything larger.

**R18. Escape single quotes in WIQL string literals by doubling them.**
`'it''s'` — standard SQL escaping. Unescaped quotes break the query.

---

## Rate limits & etiquette

**R19. ADO throttles on sustained bulk writes.**
A ~200ms delay between creates was sufficient for a 70-item import. For larger
loads, watch for `429` and back off on the `Retry-After` header.

---

## Confluence (related, for cross-reference)

**C1. Updates require the version number to be exactly current + 1.**
Every write is a GET-then-PUT pair. A 409 means your version was stale.

**C2. Page bodies use Confluence storage format (XHTML-ish), not markdown.**

**C3. Use API v2 (`/wiki/api/v2/`), not v1 (`/wiki/rest/api/`).**
Most search results reference v1. v2 has cleaner pagination.
