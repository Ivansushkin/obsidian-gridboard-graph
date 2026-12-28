# Grid Board

Grid Board maps your Obsidian vault by folder. Notes and attachments sit in
columns based on folder depth, and arrows show their links across the vault.
Use the graph to find files, pin the material you're working with, or switch
from lists to square cards.

**English** · [Русский](README_RU.md)

[Installation](#installation) · [Getting started](#getting-started) · [Drag and drop](#drag-and-drop) · [Pins](#pins-and-connections) · [Layout](#layout-and-appearance) · [Keyboard shortcuts](#keyboard-navigation)

![Overview of a vault in Grid Board with nested folders, linked notes, file attachments, and image previews](docs/media/gridboard-vault-overview.png)

## Installation

Requires Obsidian Desktop 1.15.0 or later.

1. Open **Settings → Community plugins → Browse** and search for **Grid Board**.
2. Select **Install**, then **Enable**.

If **Browse** is unavailable, select **Turn on community plugins** first.
You can also select **Add to Obsidian** on the
[Grid Board listing](https://community.obsidian.md/plugins/gridboard).

## Getting started

1. **Open the graph.** Run **Grid Board: Open graph** from the command palette.
2. **Find a file or folder.** Type a name, part of a path or words from a file.
   Click a result or use the arrow keys and press `Enter`. Opening a file
   fits its containing folder to the window, or the card itself for a file
   at the vault root. Selecting a folder fits the entire folder. Grid Board
   temporarily expands folded folders along the way.
3. **Explore the graph.** Drag the background to pan. Scroll or use the zoom
   buttons to change the scale. Select **Fit graph to window** to see the
   whole vault.

Above the zoom controls, choose **Graph settings**, **What’s new**, or
**Keyboard shortcuts**. Click the highlighted button again to close its
panel, or choose another panel.

**What’s new** opens automatically after an update. Once you close it or
switch panels, use the **What’s new** button to reread that release’s notes.

## Search

Every file and folder is searchable by name and path. Search covers Markdown
text and all properties, including aliases, tags and nested fields. It also
covers Canvas text cards, group names and edge labels, plus lines in TXT, CSV
and JSON files.

- Type `trail map` to find words anywhere in the same file. Partial matches
  appear last. Use `"trail map"` for an exact phrase.
- Search ignores case and supports prefixes, some English and Russian word
  forms, typos in longer words and Russian or English keyboard layout mistakes.
- Hover over a row or select it with the arrow keys to highlight just that
  result in green on the graph. Folders get a tinted background. Closing
  the list clears the green highlight.
- Each file has one row. Click **more** to see additional excerpts. Choosing
  an excerpt selects the match in the Markdown editor when Grid Board can
  locate it reliably.
- If the selected excerpt disappears when results refresh, `Enter` opens
  the note without selecting any text. If the note disappears, choose another row.
- When a result opens on the right, keyboard focus stays on its graph card.
  Arrow keys, `Home` and `End` move between matches. Press `Enter` or click
  a result to change the file on the right. If the graph cannot show the card,
  the file still opens, a notice appears and focus stays in search.

![Search results showing file types, paths, highlights and additional matches](docs/media/gridboard-search.png)

**Full-text search** is on by default. Names are available immediately on
the first query. Results arrive as the index builds. An ellipsis in the
counter means search is still running.

In **Settings → Grid Board → Search**, enter one vault-relative folder path
per line. Excluded folders and their contents stay on the graph and disappear
from all searches, including name searches. Use **Rebuild index** if results
are stale. Turning off full-text search clears the local index and keeps
name and path search available. If the index cannot be cleared, Grid Board
shows a warning and retries the next time the plugin starts.

## Drag and drop

- **From your computer.** Drag files or folders onto the graph. Grid Board
  copies them into the vault, including subfolders. The originals stay in place.
- **Within the graph.** Hold `Shift` and drag a file card or folder name.
  Release the mouse button first to move the item. To cancel, release
  `Shift` first or press `Escape`.
- **As a group.** Hold `Shift` and drag a pinned item to move all pinned files
  and folders in this tab, including hidden ones. The number beside the pointer
  shows the group size.

**Where to drop.** Drop on a folder header, inside its frame, or on one of
its file cards. For the vault root, drop on the background or a root file
card. Check the path beside the pointer before releasing the mouse button.

Hover over a collapsed folder to open it temporarily. Drag near the edge
of the graph to pan.

![Destination path under the pointer while importing a file into Routes](docs/media/gridboard-drop.png)

The graph keeps your zoom. When you drop items into a folder, the graph
shows that folder if the group includes notes or won’t fit in the window.

**If a name is taken**, Grid Board adds a number, such as `Map 1.pdf`.
Folders with the same name stay separate. Imports leave note contents
unchanged, so check links if a file was renamed. Moves within the vault
follow Obsidian’s link update settings.

**What you can import.** Grid Board accepts any file type. It skips names
starting with a dot, `Thumbs.db`, and `desktop.ini`. Files hidden only by a
system attribute can still be copied. If a copied file is missing from the
graph, check **Show all file types** in Obsidian.

If Grid Board can’t copy or move an item, it continues with the others.
Select **Details** in the notification to see what went wrong.

## Pins and connections

Hover over a card to highlight its links. Pin a card to keep its links
highlighted, or pin a folder to outline the whole branch. The pin appears
in the top-left corner on hover or keyboard focus.

![Pinned Routes folder in grid view, pinned Trip plan note and Topo map PDF, and their highlighted links](docs/media/gridboard-pins.png)

_The pinned Routes folder uses square cards. Its neighbors stay in list view._

- **Fit pins to window** frames visible pinned files and folders. After
  fitting the pins, Grid Board refits them when you change the layout of a
  fitted folder or toggle previews or properties in the graph settings.
- With no pins, the same button fits the folder containing the card with
  the amber outline. For a file at the vault root, it fits the card itself.
  The button stays hidden when all pins are inside hidden branches.
- Pins follow files and folders when you rename or move them in Obsidian.
  Select **Clear all pins** to reset the current graph tab. Closing the tab
  also clears its pins.

## Layout and appearance

Use **Show as grid** in the top-left toolbar to switch the whole graph to
square cards. The grid button next to a folder name changes that folder's own
cards. Use **Show as list** to switch back.

![The same vault in grid view, with square cards for notes, PDFs, images, and other attachments](docs/media/gridboard-grid-view.png)

_In this example, each folder shows up to three cards per row._

- **Folder display.** Choose **Full**, **Compact**, or **Hide** in a folder
  header. **Hide** leaves a header with up to two lines for the folder name
  and hides the entire branch below it. Use the same buttons in the graph
  toolbar to change all folders at once. **Full** and **Compact** also set
  the density of files at the vault root. **Hide** keeps root files visible, and subfolders stay hidden when
  you reopen a parent. In grid view, **Cards per row** sets a limit from 3
  to 9 for both card densities.
- **Sorting.** Use **Sort files** to order files within each folder and at the
  vault root without moving folders. The default is by name from A to Z. You
  can also sort by extension, modification time, or creation time in either
  direction. In extension order, Markdown comes first from A to Z and last
  from Z to A. Files within each extension group are ordered by name.
- **Spacing.** Use **Layout balance** to arrange folder blocks in rows or
  columns and **Block spacing** to adjust the gaps between them.
- **Image previews.** Use **Show image previews** to see a centered crop
  filling each image card in both grid densities. Hover for the file name.
  Full list cards show the entire image. If a preview is unavailable,
  the card shows the file icon.
- **Note properties.** The second button in the top-left toolbar shows or
  hides properties and stays in sync with **Show note properties** in settings.
  By default, expanded Markdown cards show `status`, `type`, `deadline`, and
  all tags from `tags`. Hover over a field for details. Deadlines keep the date
  and time written in the note. Open the note to see its other properties.
  Tags in the body stay in the note.
- **Card sizes.** Expanded list titles wrap to two lines with **Show note
  properties** off and three with it on. Expanded grid titles wrap to three
  lines. With properties on, squares without visible fields allow up to
  five lines. Folders containing notes use 120 px squares in this mode.
  If any fields are visible, squares start at 152 px
  and match the largest card in the folder. List cards grow individually.
  Subfolders and root files are sized
  independently. Compact mode hides properties.
- **Colors.** Customize folder and file type colors for the current theme.
  **Reset colors for current theme** restores Obsidian's colors.

![Note properties in grid and list views](docs/media/gridboard-properties-en.png)

## Open files beside the graph

Click a card to open its file. By default, each file Obsidian can display
opens in a tab on the right, with the graph still visible. Opening it again
switches to the same tab. If you close the group, Grid Board recreates it the
next time you open a file. To change this behavior, turn off **Split screen
when opening notes and files** under **Behavior** in graph settings or in
**Settings → Grid Board**.

An amber outline marks the file visible in the tab group this board opened.
It stays on the card when you return to the graph. In a tab stack, only the
most recently active visible tab gets an outline. Other groups and windows
do not affect it.

Right-click a file or folder for its Obsidian context menu, or the empty
canvas for the vault root menu. **New note** and **New folder** create an
item with the first available untitled name.

Deleting an item from the menu highlights its parent folder at the current
zoom. Deleting from the vault root leaves the view in place.

## Keyboard navigation

Select **Keyboard shortcuts** above the zoom controls to see the full list.
The same list is in **Obsidian Settings → Grid Board → Keyboard shortcuts**.

| Keys                                             | Action                                                                                                                                                |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`Shift + D&D`**                                | Move a file, folder, or [group of pinned items](#drag-and-drop).                                                                                      |
| `Cmd+F` on macOS, `Ctrl+F` on Windows and Linux  | Focus search in the active graph.                                                                                                                     |
| `↑`, `↓`, `Enter` in search                      | Choose and open a result. Hold `Cmd` or `Ctrl` to open a file in a new tab.                                                                           |
| `Tab` and `Shift+Tab`                            | Enter the graph at the last focused item or leave it. The current card has a separate stop for its pin.                                               |
| Arrow keys, `Home`, and `End`                    | Move to a neighboring item or jump to the first or last item. After `Enter` in search, move among matches.                                            |
| `Enter` or `Space` on a card, `Space` on its pin | Open the file or toggle its pin. Use `Enter` to open a file while browsing matches.                                                                   |
| `Shift+F10` or the context menu key              | Open the menu for the focused file, folder, or canvas. `Escape` closes the menu and returns focus.                                                    |
| `Escape`                                         | Focus the canvas or return from a result to search. In search, collapse excerpts, close the list, then clear the query and restore the previous view. |
| `Shift` with the arrow keys, `+`, `=`, or `−`    | Pan or change the zoom.                                                                                                                               |
| `Shift+1` or `0`                                 | Fit the whole graph to the window.                                                                                                                    |
| `Shift+2`                                        | Fit visible pins. With no pins, fit the folder containing the outlined file.                                                                          |
| `Shift+Backspace` (`⇧⌫` on Mac)                  | Clear all pins in the current graph tab.                                                                                                              |

## Language and vault settings

Grid Board follows Obsidian's language by default and falls back to English.
Use **Interface language** to choose English, Русский, Қазақша, Беларуская,
O‘zbekcha, 简体中文, 繁體中文, or 日本語.

Settings are shared across vaults in the same Obsidian profile. Turn off
**Share settings between vaults** to configure them separately. Turning
sharing back on makes the current vault's preferences the shared settings.
Turning it off again restores previously saved per-vault preferences.

## Optional local model

Choose **AI** beside the search field, then **Install** to download
[Blink Multilingual 64M INT8](https://huggingface.co/minishlab/blink-multilingual-64M-int8)
from Hugging Face and its file delivery servers. The download includes only
the weights, tokenizer data and configuration (75.65 MB). Grid Board verifies
the size and SHA-256 of each file against a pinned revision before storing
the bundle in IndexedDB. No notes, paths or search terms are sent.

The download starts only when you choose to install or reinstall. Closing
the panel keeps the download running. **Cancel** discards unfinished work,
although an in-flight request may finish. There are no automatic downloads
or updates. The model information link opens the external model page.

One copy is shared within the current Obsidian profile. **Disable** keeps
the files and follows your settings sharing preference. **Enable** works
offline. **Remove** deletes the model for all vaults in this profile after
confirmation. Remove it here before uninstalling the plugin to reclaim space.

With full-text search enabled, enter a description in the usual search field.
Text results are available while Blink prepares the index. **By meaning**
identifies a related Markdown passage. A result without a literal match
opens without selecting text. Paths, quoted phrases and other literal queries
always use text search.

Open **AI search** in Grid Board's plugin settings or the board's settings
panel. **Balanced** combines text and semantic matches and protects the
first two text results. **Precise** only reorders text hits. **Explore**
gives semantic matches more weight. You can also use meaning alone or
only when text search returns nothing. Adjust influence, strictness and
exact-match priority, or reset these four options. Settings follow the
plugin's sharing preference. Changing the ranking reuses the index.

Each vault has a separate unencrypted semantic index in local IndexedDB.
It contains paths, file versions and vectors, without excerpts or query
history. Disabling AI retains the cache. Turning off full-text search clears
both indexes for the vault. Removing the model clears semantic indexes
across the profile. The bundled tokenizer runs locally in a separate worker.

## Local data

Grid Board builds the graph from Obsidian's local file list and resolved link
metadata. It reads preview images from the vault, stores preferences locally,
works offline, and collects no telemetry. Each vault has a separate compressed
search index in IndexedDB. It contains paths and terms from files and is
stored without encryption.

## Demo and development

Build Grid Board from a local copy of this repository with Node.js 22 and npm.

```sh
npm ci
npm run build -- --no-install
```

Open `build/index.html` in a browser to try the graph with sample notes. To
install the local build, copy `main.js`, `manifest.json`, and `styles.css` from
`build/release/` into `.obsidian/plugins/gridboard/` in a test vault. Restart
Obsidian and enable **Grid Board** under **Settings → Community plugins**.

[User scenarios (in Russian)](docs/user-scenarios.md) · [Technical documentation (in Russian)](docs/development.md)

## License

[MIT](LICENSE).
