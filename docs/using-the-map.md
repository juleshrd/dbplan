# Using the map

The map draws each table as a card, and cards are joined by lines that show which table points at which. At the top level the cards sit inside rooms, one room per area of the database.

## Getting around

| To… | Do this |
|---|---|
| open a table's details | click the card, or select it and hit **Enter** |
| go inside an area | click the area's room, or a table name inside it |
| go back up | the breadcrumbs at the top, or **All areas** |
| switch between the business map, diagram and catalog | **Areas**, **Schema** or **Tables** in the top bar |
| pan | drag the background, or the **arrow keys** when the canvas has focus |
| zoom | scroll with **Control** held, or **+** / **−**, or the zoom buttons bottom-left |
| fit everything on screen | **0** or **Fit** (bottom left) |
| search for anything | **/** or **Ctrl/⌘ K** opens search; type a name, column or file |
| preview a draft migration | open **Tools** and choose **Migration preview** |
| close a menu, stop a tour, clear a selection | **Esc** |

Below a zoom of about 0.5 the cards collapse to names only, keeping the overview legible at a distance.

## Views

- **Overview** (when the database has more than one area): each area is a room on a floor plan. The number on a line between two rooms counts the links between them. Click a table name inside a room to open that area with the table selected.

  <img src="images/overview.png" alt="The overview: five area rooms on a floor plan, joined by lines that count the links between them" width="720">

- **Area view**: the tables of one area, with the tables from other areas that point at them on the left and the ones they point at on the right.

  <img src="images/area.png" alt="Inside one area: its tables in the middle, tables from other areas that point at them on the left and on the right" width="720">
- **Schema**: every table and view on one board, whatever its area. Cards use SQL names, keys and column types. A declared foreign key connects its source and target columns when those rows are visible. Select or hover over a table to highlight its links. Zoom in to see the columns when the board is too dense.
- **Tables**: a searchable catalog of tables and views. Search by table or column name, or filter by SQL schema. Use **More filters** to narrow results by object kind. The active kind stays visible when the filter is closed. **Clear additional filters** clears only the kind; **Clear filters** resets the whole catalog search. Open an entry to inspect its structure, then choose **Show in Schema** to see its connections. The catalog does not read or display database rows.
- **Recent work**: appears when there is recent work to show. The changed tables on one board, with what was asked and a note on each.

The browser address tracks your position, so any view can be bookmarked or linked.

## Cards

- **Title and summary:** the plain name, plus one line describing the table's contents.
- **Column rows:** each column with a marker and what it holds. The markers are:
  - a filled dot for a **primary key** (identifies one row);
  - a link symbol for a **foreign key** (links to a row in another table);
  - a ring for **unique** (no two rows share this value).
- **Footer:** how many columns are inside, and a green tag when the table is part of recent work.
- **A small badge** when the table has health findings.

In **Developer** mode the cards show real table and column names and column types instead of plain labels. The constraint words move to the details panel and to each row's tooltip.

<img src="images/developer.png" alt="The Orders and payments area in Developer mode: real table and column names with column types" width="720">

Rest the pointer on a card to see its real name, area and defining file; rest it on a line to see what the link carries.

## The side panel

The right-hand panel shows whatever is selected: full summary, every column with its description and constraints, what it **points at** and what **points at it**, which views and functions read it, which files use it, its health findings, and any recent work note.

For a Postgres table with row level security or policies, the panel also has a **Who can access** section. It says in plain words whether row level security is on, then translates each policy into a sentence about who can read, add, change or delete which rows, with a **Show rule** button that reveals the SQL condition.

With no selection, the panel describes the view you are in.

Each health finding in the panel has **Show on map** (highlights the table), **Copy fix request** (copies a ready-to-paste request for your AI), and **Not a problem** (dismisses it, with **Restore** to bring it back).

The panel has a **What breaks if I change this?** button that opens the impact view: everything that points at the table, everything it points at, the views and functions that read it, and the files that touch it.

<img src="images/impact.png" alt="The impact view for a table, listing the tables, views, functions and files that depend on it" width="720">

## Header actions

### Search
Opens the search overlay. Type to search tables, areas, columns and files. **Arrow keys** move through the results, **Enter** opens the active one, **Escape** closes.

### Health
Shows a badge when there are active findings, and opens a plain-language list of what the checks found. Each finding has **Show on map**, **Copy fix request**, and **Not a problem**. Under the list, **What was checked** records what each check examined, or why it stayed silent (wrong dialect, not a Supabase project, no code scanned). No badge does not prove that the database is healthy: a check may not have run, or an export may omit the results. See [Health checks](health-checks.md) for what every check looks for.

## Tools

Open **Tools** on any screen size to find guided walkthroughs, migration preview, recent work, display settings, export and help.

### Start here
Replays the guided tour shown on a map's first open. It steps through a few key tables with a note at each stop. Use **←** / **→** or the player's **Previous** / **Next** buttons to step through, and **Esc** or the close button to stop.

### Journeys
Opens the journeys panel: guided walkthroughs of the database's main paths, like "Someone buys coffee". Pick one and **Play** to step through it on the map. Starting a journey closes the panel.

### Migration preview
Opens a keyboard-accessible side panel for checking draft SQL against the current map. Paste SQL into **Draft SQL** and choose **Preview changes**. The heading receives focus when the panel opens; **Tab** moves through the editor, button, result links and **Close**, and **Esc** closes the panel.

The preview sends `{ "sql": "..." }` only to the map's local server. It never executes the SQL or saves the draft. The draft stays in memory while the page is open, is cleared when the page reloads, and is not included in an export.

This is a structural preview, not migration validation. SQL is not executed, so the database can still reject the migration even when the preview result is normal. A normal result is not a guarantee that the migration will succeed.

Only **ALTER TABLE ADD COLUMN**, **ALTER TABLE DROP COLUMN**, **ALTER TABLE RENAME COLUMN**, and **DROP TABLE** are recognized. Other forms may be skipped.

Results review **one changed table at a time**. When more than one table changed, choose **Changed table**, or use **Previous table** and **Next table**. **Tab** follows that same visual order. With either button focused, **Left** / **Right Arrow** moves between tables and **Home** / **End** jumps to the first or last; the table menu also supports its normal keyboard controls. The draft and the rest of the result stay in place while you move through the review.

**Column changes in the draft** compares **Before** and **After** names and types exactly as reported. A missing side says **Not present**. A rename can appear as a paired before/after row or as separate old and new entries. On narrow screens each row becomes labeled Before and After blocks. An older preview response without column comparison data says so and still shows its reported details; the viewer does not invent defaults or extra SQL.

Choose a changed table name, or a view or foreign-key dependent, to **Show on map**. This highlights and pans to the existing card without opening its details or clearing the draft, results, or current review. **Clear map focus** removes the highlight. On narrow screens the review becomes a lower sheet while map focus is active so the card remains visible above it. A new table that is not on the current map cannot be focused. Functions retain their names and, when known, their source file and line. File evidence retains the operation, path, line, method when known, and **Copy** button.

The column comparison and details are changes recognized in the draft. **Table-level dependency evidence** and **Table-level usage evidence** come from the current map: they show existing views, foreign keys, functions and files related to the table, labeled **View**, **Foreign key** and **Function** where applicable. They do not prove that the exact changed column is referenced, that the draft changes those dependencies, or that the migration will break those files.

Warnings identify their SQL line. An empty result says that no changes were recognized. A **partial** result keeps a compact **Partial preview** badge pinned in the panel header, including in the narrow-screen lower sheet, while the full explicit notice remains beside the review. Both say that the result is not safe to treat as complete because some SQL may have been skipped. Server and connection errors appear in the panel. The tool needs the local server and is removed from offline HTML exports; offline pages still cannot send SQL or save a draft.

### Recent work
Shows up after your AI changed something: the changed tables together on one board, each with the request, a summary of the work, and a per-table note. Elsewhere, changed tables get a green outline and a **Changed** or **New** label.

### Simple / Developer
Switches between plain-English labels (Simple) and real names and types (Developer). The browser remembers the choice. Schema cards and the Tables catalog always show SQL names.

### Export
Produces a single HTML file you can hand to anyone (teammate, client, anyone with a browser); nothing to install on their side. You pick what the copy contains:
- **Recent work**, off by default;
- **Health findings**, off by default; the health list names the database's weak spots, so share it only with people you trust.

Stripped always: the project folder path, code file paths under Used by, the Ask bar, and Migration preview. Draft SQL and preview results are never included. The title gains an **Exported** label with the date.

### Theme
Switches between the light **paper** theme and the dark **blueprint** theme. The browser remembers the choice, and follows your system preference the first time.

### Help
Opens the About dialog: the project name, table and area counts, when the map was built, the keyboard shortcuts, and the marker legend.

## Asking questions

Write your question in the bar at the bottom of the map and hit **Enter**. The reply arrives as a few sentences plus an **answer panel**: the written answer, the tables involved (each with a short note), and a step-by-step walkthrough for sequential answers. Follow-up questions carry the earlier ones as context.

The bar needs the map's local server (`node dbplan/serve.mjs`) and an AI helper (`claude`, `codex` or `vibe`) on your machine. A label in the bar names the engine that will answer. When neither is present, the bar says what is missing; [Troubleshooting](troubleshooting.md) has the fixes.

The AI that answers is read-only: it can read files and run dbplan's lookup script, but it cannot edit files or run other commands.

## Keyboard shortcuts

| Key | What it does |
|---|---|
| `/` or `Ctrl/⌘ K` | Open search |
| `0` | Fit the map to the screen |
| `+` / `−` | Zoom in and out |
| Arrow keys | Pan the canvas (when it has focus), step through a tour or journey, or move between preview tables when **Previous table** / **Next table** has focus |
| `Enter` on a card | Open its details |
| `Esc` | Close the top most panel, dialog, menu or tour |
| Drag | Pan the map |
| `Ctrl` + wheel, or pinch | Zoom |

## Touch screens

On a phone or tablet: one finger drags, two fingers pinch to zoom, and a tap opens a card's details. Areas, Schema, Tables, Search, Health and Tools stay available in the header.

<img src="images/phone.png" alt="The map on a phone, with areas stacked in one column" width="240">
