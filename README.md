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
2. **Find a file or folder.** Search by name or path. The **All**, **Notes**,
   **Folders**, and **Files** filters narrow the matches. Press `Enter` in the
   search field to center and focus the first match at your current zoom.
   Visible matches come first, from top to bottom and left to right. When you
   navigate to a match inside a hidden folder, Grid Board temporarily opens
   the folders along its path.
3. **Explore the graph.** Drag the background to pan. Scroll or use the zoom
   buttons to change the scale. Select **Fit graph to window** to see the
   whole vault.

Above the zoom controls, choose **Graph settings**, **What’s new**, or
**Keyboard shortcuts**. Click the highlighted button again to close its
panel, or choose another panel.

**What’s new** opens automatically after an update. Once you close it or
switch panels, use the **What’s new** button to reread that release’s notes.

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
- **Note details.** Full list cards show Markdown properties by default.
  Note cards show status, type, and tags. Select the info icon to see all
  properties in a read-only dialog.
- **Colors.** Customize folder and file type colors for the current theme.
  **Reset colors for current theme** restores Obsidian's colors.

## Open files beside the graph

Click a card to open its file. By default, each file Obsidian can display
opens in a tab on the right, with the graph still visible. Opening it again
switches to the same tab. If you close the group, Grid Board recreates it the
next time you open a file. To change this behavior, turn off **Split screen
when opening notes and files** under **Behavior** in graph settings or in
**Settings → Grid Board**.

Right-click a file or folder for its Obsidian context menu, or the empty
canvas for the vault root menu. **New note** and **New folder** create an
item with the first available untitled name.

Deleting an item from the menu highlights its parent folder at the current
zoom. Deleting from the vault root leaves the view in place.

## Keyboard navigation

Select **Keyboard shortcuts** above the zoom controls to see the full list.
The same list is in **Obsidian Settings → Grid Board → Keyboard shortcuts**.

| Keys                                             | Action                                                                                                                                                          |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`Shift + D&D`**                                | Move a file, folder, or [group of pinned items](#drag-and-drop).                                                                                                |
| `Cmd+F` on macOS, `Ctrl+F` on Windows and Linux  | Focus search in the active graph.                                                                                                                               |
| `Tab` and `Shift+Tab`                            | Enter the graph at the last focused item or leave it. The current card has a separate stop for its pin.                                                         |
| Arrow keys, `Home`, and `End`                    | Move to a neighboring item or jump to the first or last item. After `Enter` in search, move among matches.                                                      |
| `Enter` or `Space` on a card, `Space` on its pin | Open the file or toggle its pin.                                                                                                                                |
| `Shift+F10` or the context menu key              | Open the menu for the focused file, folder, or canvas. `Escape` closes the menu and returns focus.                                                              |
| `Escape`                                         | Focus the canvas from a card or folder. From a search result, return to search. Press it again there to clear the query and restore the previous view and zoom. |
| `Shift` with the arrow keys, `+`, `=`, or `−`    | Pan or change the zoom.                                                                                                                                         |
| `Shift+1` or `0`                                 | Fit the whole graph to the window.                                                                                                                              |
| `Shift+2`                                        | Fit visible pinned cards and folders to the window.                                                                                                             |
| `Shift+Backspace` (`⇧⌫` on Mac)                  | Clear all pins in the current graph tab.                                                                                                                        |

## Language and vault settings

Grid Board follows Obsidian's language by default and falls back to English.
Use **Interface language** to choose English, Русский, Қазақша, Беларуская,
O‘zbekcha, 简体中文, 繁體中文, or 日本語.

Settings are shared across vaults in the same Obsidian profile. Turn off
**Share settings between vaults** to configure them separately. Turning
sharing back on makes the current vault's preferences the shared settings.
Turning it off again restores previously saved per-vault preferences.

## Local data

Grid Board builds the graph from Obsidian's local file list and resolved link
metadata. It reads preview images from the vault, stores preferences locally,
works offline, and collects no telemetry.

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
