# Changelog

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
