# Changelog

## 1.10.0

### Added

- Added optional support for BGE-M3 Q8 in **AI → Models**. Install it alone
  or alongside Blink. It runs locally with WebGPU when available and falls
  back to the CPU.
- BGE picks a quote independently of the main list, even in **Text only**.
  The **By meaning** card can show a loosely related passage when the list
  is empty. Press Tab to reach the card and Enter to open the source.
- The card defaults to **Automatic**. In **On demand** mode, click
  **Search by meaning** in the results. Choose **Off** to skip BGE in search.
- When you allow new tags, **Find new topics** groups untagged notes by
  content. Read excerpts, choose or edit a tag, then select notes to preview.
- With a custom tag list, **Choose notes for a tag** lets you filter notes
  by path and preview a tag assignment even if no note uses that tag yet.
- A status line tracks model downloads, indexing, property updates, file
  imports and moves on the board. If indexing skips notes or fails, you can
  retry the affected model separately.

### Changed

#### Search

- In **AI → Search**, click the Blink or BGE row to turn that model on or off
  for search. Your choice of model for note properties stays the same.
- Removed the AI influence and strictness controls. Saved values no longer
  affect results. If you used 0% influence to skip Blink, choose **Text only**.
- Blink appends weaker matches without reordering other results. The limit
  of 20 semantic matches still applies.
- In **Text and meaning**, Blink gives semantic matches more weight for
  questions. With **Prefer exact matches** on, exact titles still come first.
  If no title matches, a single `#tag` or a unique alias of at least four
  characters can bring one note to the top.
- In hybrid search, a query like `FR-38` or `72` requires that exact code
  or number in the note, file name or path.
- Search can show a matching sentence with nearby context. In the Markdown
  editor, Grid Board selects the passage when it can verify its location.
- BGE can show quotes while its index is incomplete. The card shows how many
  notes it covers. Grid Board automatically retries skipped files.

#### Background tasks

- Grid Board rebuilds old search indexes on first use after the update.
  Installed models stay on the device. With full-text search on, models
  enabled for search prepare their indexes while a board is open, even
  before you type a query.
- Model downloads, startup, indexing and property analysis continue when
  you close the AI panel. Saving or undoing changes also continues. Reopen
  the panel on the same board to check progress or review the results.
  Undo stays available until you choose **Done** or close the board.

#### Note properties

- Choose Blink or BGE for tags and `type` in **AI → Properties**,
  independently of the models used for search.
- Tag suggestions draw on similar notes in the vault, your list and phrases
  in the note. The built-in topic catalog is gone. Each model filters out
  weak suggestions when the same tag recurs across many notes.
- Expand a note in the preview to see examples or the passage behind a tag.
  Tags suggested from phrases in the note and custom tags without examples
  start unchecked and carry a **Review** label. **Select recommended** leaves
  them for individual review.
- The default limit is now six distinct tags in total per note. Tags in
  properties and in the text count together. Existing tags are preserved
  even if the note already exceeds the limit.

### Fixed

- A word like “check” in one section no longer prevents a checklist
  suggestion when checkboxes appear throughout the note.
- Switching the interface language now updates the property preview and
  undo messages in place, keeping your selections and expanded explanations.
- While a new query is pending, results from the previous query can no longer
  open the wrong note. Late model replies cannot reorder a list you are browsing.
- When restoring a saved index, Grid Board detects edits to Markdown files
  even if their size and modification time stayed the same.
- File and folder menus no longer show a second **Delete** command when
  Obsidian already provides one.

## 1.9.0

### Added

- Local `tags` and `type` suggestions in AI → Properties (Beta) using the
  existing Blink Multilingual installation. Analysis covers all Markdown
  notes in the vault, including folded folders and search exclusions.
  Full-text indexing is optional.
- Independent value sources for each property. Automatic mode combines
  vault values, extracted phrases and dictionaries. Suggestions can also
  be restricted to existing values or a custom list.
- Per-note language detection and a choice of 20 languages for new values.
  Vault and custom list entries retain their original spelling.
- Configurable tag limit with a default of five additions per note.
  Duplicate checks include inline tags. Only missing or empty `type`
  fields are eligible.
- Preview with note excerpts, existing values, selection by note or value,
  and separate lists of skipped notes and errors.
- Selective YAML updates with file and content checks before each write.
  Moved, replaced or edited notes and unsupported YAML are skipped.
- Cancellation of analysis, writes and undo. Stopping a write preserves
  completed changes. Session undo removes added tags and restores the
  previous `type` unless edited manually. Retries cover pending files only.
- Per-folder visibility settings for `status`, `type`, `deadline` and `tags`.
  Overrides apply to direct child notes and reset when the global property
  setting changes.

#### Property ranking

- Two-pass analysis collects existing values and usage examples before
  scoring notes. Duplicate texts count once. Suggestions from the current
  run do not affect subsequent scores.
- Tag ranking combines topic similarity, section coverage and evidence
  from up to eight similar notes. Each example splits its weight among
  its tags. Ranking accounts for tag frequency across the vault.
- Tag filtering discounts repeated template text and near synonyms, ignores
  isolated numbers in tables and groups common Russian word forms.
- Type scoring uses titles, headings, checkboxes, numbered steps and word
  combinations. Weak or closely scored candidates leave `type` empty.

### Changed

- Split the AI panel into Search, Properties and Models. Moved AI search
  controls from Graph settings to AI → Search. Plugin settings retain
  the same controls.
- Replaced search presets with Text and meaning (default), Text only and
  Meaning only. Upgrades from Reorder only and When no matches migrate to
  Text only. AI influence, strictness and exact-match settings are retained.
- Updated both index formats. Indexes rebuild on demand using the installed
  model. The semantic index now stores compact passage vectors alongside
  whole-note vectors.
- Semantic search scores overlapping passages of up to 80 words. The final
  score is the higher of the whole-note score and a weighted average of
  the best passage (85%) and the whole note (15%).
- Hybrid search combines up to 20 text and 20 semantic matches using
  weighted reciprocal ranks. Exact-match priority applies only to full
  file and folder titles. The first two text results lose automatic priority.
- Full-text search scores excerpts independently and favors nearby terms
  in query order within the same field.
- Extended matching for adjacent letter swaps, English and Russian word
  forms and Russian keyboard layout errors. Filtered partial matches based
  solely on common connecting words or weak typo matches.
- Search results update incrementally during indexing. Active queries and
  excerpt requests take priority over indexing and property analysis.
- Moved folder controls below the folder name. Folded headers reserve a
  second line only for wrapped names.
- Property tooltips, search results and previews preserve the original
  Obsidian property keys across interface languages.

### Fixed

- Fixed false prefix matches for identifiers with numeric suffixes
  (`QA-128` and `QA-1280`).
- Preserved significant symbols in searches for `C++` and `C#`.
- Prevented stale search responses from restoring results for moved,
  edited or replaced files.

## 1.8.0

### Added

#### Local AI search

You can now install [Blink Multilingual 64M INT8](https://huggingface.co/minishlab/blink-multilingual-64M-int8)
to search Markdown notes by meaning. Describe what you remember in the
usual search field. For example, `what to pack for a hike` can bring up a
gear checklist written in another language.

- **Get started.** Choose **AI** beside the search field, then **Install**.
  Grid Board downloads 75.65 MB from Hugging Face and verifies the files.
  The model is optional. Updating the plugin does not start a download.
- **Search offline.** Blink compares your query with note titles, headings
  and body text on your device. Grid Board sends no notes, paths or queries
  to the model host. Keep **Full-text search** enabled to use Blink.
- **See why a note matched.** Grid Board marks related passages from your
  notes with **By meaning**. If the same file also contains the words you
  typed, you can see both kinds of matches in one result. Selecting a
  passage found by meaning alone opens the note without selecting text.
- **Text-only queries.** Blink skips queries with double quotes, paths
  and filenames such as `Trips/Gear` and `gear.md`. Terms containing
  Han, Hiragana, Katakana or Hangul characters also use text search only.

#### Choosing how Blink affects results

Open **AI search** in Graph settings or in Obsidian’s Grid Board settings.
Changes apply to your current query without rebuilding the index.

| Profile                | What changes in the results                                        | AI influence | Strictness |
| ---------------------- | ------------------------------------------------------------------ | -----------: | ---------- |
| **Balanced** (default) | Adds related notes and keeps the first two text results in place.  |          50% | Medium     |
| **Precise**            | Reorders text matches only and keeps the first two in place.       |          25% | High       |
| **Explore**            | Gives related notes more weight, including at the top of the list. |          75% | Low        |

- **Hybrid** combines text results with up to 20 related notes.
  **Reorder only** keeps the same set of results. Choose **Meaning only**
  to see just the notes Blink finds, or **When no matches** to use Blink
  only if text search comes up empty.
- **Fine-tuning.** Adjust **AI influence** to change the order in Hybrid
  and Reorder only. Raise **Strictness** to filter out weaker matches.
  **Prefer exact matches** keeps the original text results when you enter
  a complete file or folder title. In Hybrid and Reorder only, it also
  protects the first two text results for other queries.
- **Reset AI search** restores the Balanced profile. The model stays
  installed and your excluded folders stay the same.

#### Managing the model and your data

- **AI panel.** Check download and indexing progress beside the search
  field. Closing the panel keeps the download running. Text search stays
  available while Blink prepares the index. If semantic search fails,
  choose **Retry** in the AI panel.
- **Vaults.** One installation serves all vaults in the Obsidian profile.
  If you turn off settings sharing, you can enable Blink and choose
  a search profile separately for each vault.
  Each vault has a separate local index that respects excluded folders.
  It stores paths, file versions and vectors without encryption. It
  contains no excerpts or query history.
- **Disable or delete.** Disable Blink to keep the files and indexes for
  offline use later. Deleting the model removes it and the semantic indexes
  from **all vaults in the profile**. Notes and text indexes stay intact.
- **Rebuild index** now also resets the semantic index. Blink rebuilds it
  on the next search by meaning. Turning off **Full-text search** clears
  both indexes for the current vault and leaves the model installed.

### Changed

- **Search on the graph.** When pinned or hovered cards and their neighbors
  have no matches, the matching cards elsewhere on the board stay bright.
  You can keep your pins while searching for an unrelated note.
- **Search results.** When the list changes order, Grid Board keeps the
  selected row or passage in the same spot on screen where possible.
  The **×** button clears the query and returns focus to the search field.
- **Keyboard navigation.** When you browse matches on the graph and the
  focused card drops out of the results, focus returns to the search
  field. Choose another result before pressing **Enter**.
- **Graph settings.** Layout, Display and Behavior now start collapsed.
  Expand only the sections you need. They stay open when you reopen the
  panel on the same board. In Obsidian’s plugin settings, Search has moved
  above Layout, next to AI search.

### Fixed

- **Opening files.** If a file is deleted and replaced at the same path,
  an earlier click can no longer open the replacement in the right pane.
  Replacement files and folders no longer inherit keyboard focus or
  temporary highlights.
- **Graph highlights.** Panning a focused card out of view stops it from
  dimming the board. Pressing **Shift** after a click no longer highlights
  connections. After zooming or moving the graph, the highlight follows
  the card under the pointer.
- **Menus and windows.** Closing a context menu no longer takes focus
  away from a newly selected card. Moving the board between windows clears
  the old menu and temporary highlights.
- **Interrupted drags.** Panning and Shift-dragging now stop if you
  release the mouse button outside the board or the window loses focus.

## 1.7.0

### Added

- **Smart search.** Search file contents and properties by default, including
  Markdown aliases and tags. Use quotes for an exact phrase such as
  `"route plan"`. Search recognizes some typos, English and Russian word
  forms, and text typed with the wrong English or Russian keyboard layout.
- **Search results.** Each file appears once with its path and a highlighted
  match. Expand a result to see other passages. Select a passage to jump
  to it in the Markdown editor when its location can be identified.
- **Search settings.** Exclude folders from both content and name searches.
  Turning off full-text search clears this vault’s local index and keeps
  name and path search available.
- **Note properties in grid view.** In **Full** mode, both grid and list
  cards show `status`, `type`, `deadline`, and tags.
- **Properties button.** Use **Show note properties** next to the grid
  toggle in the top-left toolbar to show or hide these fields.
- **Deadlines and status colors.** Cards show the date and time as written
  in the note. Hover over a deadline to see the full date and any UTC offset.
  Statuses such as Done, In progress, and Blocked have distinct colors.
- **Open file outline.** An amber outline marks the card for the file open
  in the board’s right tab group. It stays visible when you return to the
  graph. In a tab stack, the most recently active visible tab takes priority.

### Changed

- **One list for files and folders.** Results are ranked by relevance.
  The **All**, **Notes**, **Folders**, and **Files** filters have been removed.
- **Keyboard navigation in search.** Use **↑** and **↓** to select a result.
  **Enter** now opens the selected file.
  Hold **Cmd** or **Ctrl** while pressing **Enter** to open it in a new tab.
  Press **Escape** in the search field to collapse passages, close the list,
  then clear the query and restore the previous view.
- **Fit the open file’s folder.** When nothing is pinned, click the fit
  button with the dot or press **Shift+2** to fit the outlined file’s folder
  in the window. For a file at the vault root, the graph fits the card itself.
- **Folder pins.** A pinned folder and its subfolders share one outer
  outline. Subfolders keep their tinted backgrounds, even when pinned
  separately.
- **Note titles.** In **Full** mode, list titles wrap to two lines with
  properties off and three with them on. In the grid, titles replace the
  Markdown icon and start at the top left. They wrap to three lines, or
  up to five on cards with no visible fields when properties are on.
- **Card sizes.** With properties on in **Full** mode, each list card grows
  to fit its contents. In the grid, a folder’s notes share one square size.
  If no note shows any fields, each square measures 120 px per side.
  Otherwise, all squares in the folder start at 152 px and grow to fit the
  largest card. Subfolders and files at the vault root are sized separately.
  **Compact** mode is unchanged.
- **Tags.** All tags from the `tags` property wrap onto the card, including
  long nested tags. Tags in the note body stay in the note.
- **Property details.** Hover over a field to see its name. The info button
  and properties dialog have been removed. Open the note to see all its
  properties.

## 1.6.0

### Added

- **Move files and folders.** Hold **Shift** and drag a file card or folder
  name. Release the mouse button to move it. Press **Escape** or release
  **Shift** first to cancel.
- **Move pinned items together.** Hold **Shift** and drag any pinned item
  to move the pinned files and folders in this tab, including those inside
  collapsed folders. Pinned files inside a pinned folder move with it.
  The items stay pinned.
- **Import from your desktop.** Drag files or folders onto the graph to
  copy them into the vault, including subfolders. The originals stay in place.
  Grid Board skips names starting with a dot, `Thumbs.db`, and `desktop.ini`.
- **Choose a destination.** Drop on a folder or one of its file cards.
  Drop on the background or a root file card for the vault root.
  The graph highlights the destination and shows its path. Hover over a
  collapsed folder to open it temporarily or drag near the edge to pan.
- **Handle name conflicts and errors.** Imports and moves add a number to
  duplicate names without overwriting files or merging folders. If an item
  fails, Grid Board continues with the others. Select **Details** in the
  notification to see which items failed.
- **Keep your zoom after a drop.** Dropping notes into a folder highlights
  that folder. Other drops show the items together. If the group won’t fit,
  the graph shows the destination folder or, at the vault root, the first
  visible item in the group.
- **What’s new and keyboard shortcuts.** Two buttons above the zoom controls
  let you reopen the release notes and view keyboard shortcuts.

### Changed

- **Focus after deletion.** Deleting a file or folder from the graph menu
  highlights its parent at the current zoom. Deleting from the vault root
  leaves the view in place.
- **Switching panels.** Opening **Graph settings**, **What’s new**, or
  **Keyboard shortcuts** closes the previous panel and highlights the
  active button. Switching away from **What’s new** marks that release as read.

## 1.5.0

### Added

- **Hide folders.** Leave a folder header on the graph while hiding its
  files, subfolders, and their links. Long names wrap onto two lines.
  Use **Hide** in the graph toolbar to hide all folders and keep files at
  the vault root visible. Opening a parent folder after this leaves its
  subfolders hidden.
- **Search hidden folders.** Search includes files and folders inside hidden
  branches. Selecting a result temporarily reveals its parent folders.
- **Image previews in grid view.** Previews fill square cards with a
  centered crop in both **Full** and **Compact**. Hover to see the file name.
  Use the existing **Show image previews** setting to control them.

### Changed

- The folder and graph toolbars now offer **Full**, **Compact**, and
  **Hide**. **Full** and **Compact** in the graph toolbar reopen all folders
  and apply the chosen density to their files and the vault root.

## 1.4.0

### Added

- Press **Shift+1** to fit the graph, **Shift+2** to fit pins, or
  **Shift+Backspace** to clear all pins. Find the full shortcut list in
  **Obsidian Settings → Grid Board → Keyboard shortcuts**.

### Changed

- Switching a folder between list and grid, or collapsing and expanding it,
  keeps the button you used in view at the current zoom.
- When you move from a keyboard-focused folder or card to the graph controls,
  switching the view, changing display options, or sorting keeps that item
  in view.
- After **Fit pins to window**, actions on a fitted item or inside a fitted
  folder fit the pins again. Toggling image previews or note properties in
  graph settings also refits the pins. Pins follow items renamed or moved
  in Obsidian.

## 1.3.0

### Added

- **Square grid view.** Use the grid button in the top-left toolbar to switch
  the whole graph, including files at the vault root, between lists and
  square cards. Use the button in a folder header to change only that folder's
  own files. The icon and tooltip show what the next click does. When lists
  and grids are mixed, **Show all as grid** switches the whole graph to the
  grid. Switching views keeps your pins and current search. Grid settings
  follow **Share settings between vaults**.
- **Two grid densities.** Expanded cards are 88 × 88 px and show a file-type
  icon above up to three lines of the file name. Compact cards are 63 × 63 px
  and show the icon, with the file name available on hover. Both densities
  use 12 px gaps between rows and columns. Image previews and note properties
  are available in expanded lists.
- **Cards per row.** Set a limit of 3 to 9 cards per row for both grid
  densities. The default is 3. Find the slider under **Layout** in graph
  settings or under **Obsidian Settings → Grid Board → Layout**. The graph
  previews changes while you move the slider. Press Escape to cancel an
  uncommitted change. Cards fill rows left to right and top to bottom using the
  selected file sort order.
- **Folder width in grids.** The card area uses the occupied columns, with a
  minimum of two card widths plus the gap so that even empty folders have room
  for their headers. Subfolders move closer when the preceding columns narrow.
- **Links between square cards.** Links between cards in the same column use a
  wide curve to the right and a larger arrowhead. Links render behind the cards.

### Changed

- **Collapse all** and **Expand all** include files at the vault root in
  both list and grid views, including in vaults without folders. Switching
  between views keeps the chosen density.
- **Block spacing** also controls the gap between the last occupied root
  column and the first folder frame. That gap is the slider value plus
  20 graph pixels.
- **Layout balance** starts spreading very wide folder blocks earlier along
  the slider, giving more room to choose between vertical and horizontal
  layouts.
- Clicking outside graph settings closes the panel. The clicked card or
  control still performs its usual action.

## 1.2.0

### Added

- **Note properties on the graph.** Expanded Markdown cards at the vault root
  and in expanded folders show status, type, and tags below the note title.
  The `+N` counter at the end of the tag row shows how many tags are hidden.
  Properties are on by default. To hide the summary and info button, select
  the sliders button at the top right of the graph and turn off
  **Display → Show note properties**. The same switch is under
  **Obsidian Settings → Grid Board → Display**. It follows
  **Share settings between vaults** at the top of the plugin settings.
- **Read-only properties dialog.** Select the info button at the bottom right
  of an expanded Markdown card with properties to see all fields, including
  lists and nested values. Close the dialog with the × in its top-right
  corner or with Escape. Dates and yes/no values follow the interface language.
  Follow internal links to files, headings, and blocks. Relative links resolve
  from the source note. To control opening beside the graph, use
  **Behavior → Split screen when opening notes and files** in graph settings
  or **Obsidian Settings → Grid Board → Behavior**. Grid Board reuses an
  existing right-hand tab for the same file. Ctrl/Cmd-click uses Obsidian's
  usual behavior.
- **Folder pins.** Hover over a folder frame or one of its cards to reveal
  the pin in the folder's top-left corner. Click it to pin or unpin the folder.
  With the keyboard, press Tab from the folder heading and Space to toggle
  the pin. Pinning highlights the frame of the folder and every subfolder,
  including empty folders. Pin multiple branches independently. Pinned
  branches stay highlighted during search, with matching folders still
  marked separately. The crossed-out pin button
  **Clear all pins** in the top-left quick actions clears folder and file
  pins in the current graph.
- **Fit pins to window.** Pin a file or folder to reveal the frame icon with
  a dot in the right-hand zoom controls, directly below **Fit graph to window**.
  Select it to frame all pinned cards and entire pinned folders in the space
  around the controls. A small pinned folder can be enlarged to fill that space.
  The button disappears when you remove the last pin.
- **Folder and vault root menus.** Right-click a folder to use Obsidian's
  folder commands. Right-click empty canvas space to open the vault root menu.
  Use Shift+F10 to open the menu for the focused card, folder, or canvas.
- **Quick creation.** **New note** and **New folder** immediately create an item
  using the first available name in the Untitled, Untitled 1, Untitled 2 sequence.
- **Reveal new items.** When the graph stays visible, creating a note, folder,
  canvas, base, or folder copy from its menu fits the new item in view.
  The highlight holds for one second and then fades. The camera stays in place.
- **What's new in the graph.** Open the graph to see the release summary
  on the right, beside the zoom controls. **Full changelog** is below the
  list. The × in the top-right corner of the panel dismisses it for this
  version in the active settings scope. The summary appears in Russian for
  the Russian interface and in English for other languages.

### Changed

- Image previews are on by default for new settings. They appear in expanded
  folders and at the vault root. To hide them, turn off
  **Display → Show image previews** in graph settings or go to
  **Obsidian Settings → Grid Board → Display**. Upgrades keep the saved choice.
- The **Block spacing** slider under **Layout** sets the minimum visible gap
  between top-level folder frames on both axes. Find it in graph settings or
  under **Obsidian Settings → Grid Board → Layout**.
- Vertical gaps stay even when Markdown cards with properties, standard
  cards, and image previews share a column. Folder headings sit slightly
  lower beside their new corner pins.
- Scroll the zoom controls on the right in short panes to reach all the buttons.
  The release panel scrolls its summary and keeps the changelog link reachable
  when graph settings are open.

### Fixed

- Keep the graph's hover and link highlights visible while the properties
  dialog is open. On close, restore focus to the info button, card, or graph
  and resume keyboard navigation through search results if the note still matches.
  Preserve the focused link and scroll position when settings or the interface
  language change while the dialog is open.
- Apply **Fit pins to window** after the latest layout calculation. Use the
  last visible layout if the calculation fails. A later pan, zoom, whole-graph
  fit, or removal of the last pin cancels a pending pin fit. Confirming a preview
  that's already on screen avoids fitting the whole graph a second time.
- Restore the fitted zoom after zooming out from a folder enlarged past 250%.
  Clearing a search restores that zoom range along with the previous camera.
  Keyboard navigation keeps focused controls visible around the release panel,
  and focus returns to **Fit graph to window** when the last pin is removed
  while **Fit pins to window** has focus.
- Refresh card summaries when note properties change. Reuse the current
  layout when the card sizes and sort order stay the same. Fit tags to the
  card in CSS pixels so zooming keeps the same tags visible. Measure changed
  rows in batches and limit the work for long tag lists and deeply nested YAML
  aliases.

## 1.1.0

- Open notes and supported attachments in tabs to the right of the graph by
  default. Reopening a file switches to its existing tab, including after a
  workspace restore. Turn this off under **Behavior** in settings.
- Sort files by extension in either direction. Markdown comes first in
  ascending order and last in descending order.
- Improve folder readability with larger headings, more space above cards,
  and tighter spacing below cards and between nested folders.
- Keep search and filters on the toolbar at graph widths of 600 px and above.
- Expose the image preview switch’s label and description to assistive technology.

## 1.0.0

- Explore vault notes, attachments, and folders on a fixed grid grouped by
  folder depth. Follow directed links across folders and see unlinked files in
  their original folders.
- Highlight a card's incoming and outgoing connections on hover or focus. Pin
  several cards to keep their connections highlighted while exploring the graph.
- Search by name or path and filter results to notes, folders, or attachments.
  Move through matches with the keyboard and return to the previous view after
  clearing the search.
- Open files from the graph and use Obsidian's context menus for files and
  folders. Navigate cards and folders with the keyboard, pan and zoom, or fit
  the entire graph to the window.
- Sort files by name, modification time, or creation time in either direction.
  Switch individual folders or the full graph between expanded cards and compact
  lists, and adjust the layout balance and spacing between folder blocks.
- Show image thumbnails and customize folder and file type colors separately for
  light and dark themes. The graph respects the system's reduced-motion setting.
- Share preferences across vaults in one Obsidian profile or keep separate
  preferences per vault. Follow Obsidian's interface language or select one of
  eight languages in the plugin settings.
