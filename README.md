# Grid Board

**English** · [Русский](README_RU.md) · [Installation](#installation) · [What's new](CHANGELOG.md)

Grid Board puts your Obsidian notes and attachments on one board. Each level
of nested folders adds a column to the right. Arrows show links between files.
Follow them from a trip plan to a ferry timetable, a coastal hike and the
trail map you saved in another folder.

![A trip to Lofoten with a nested Hikes folder, note properties, image previews and a trail map](docs/media/gridboard-vault-overview.png)

## What you can do on the board

- **Choose a view for each folder.** Show hikes in a grid and bookings in a
  list. Display `status`, `type`, `deadline` and `tags` right on the cards.
- **Trace connections.** Hover over a card to highlight its links. Pin files
  and folders to keep them in view as you explore.
- **Find and open notes.** Search names, paths, text and properties. Files
  open on the right by default, keeping the board visible.
- **Organize files.** Drop files from your computer onto a folder to copy
  them into the vault. Hold `Shift` while dragging to move items on the board.

## AI on your device

Open **AI → Models** beside the search box and install
[Blink Multilingual](https://huggingface.co/minishlab/blink-multilingual-64M-int8)
(75.65 MB). One download powers both features below, even offline.
The board works without a model.

### Search by meaning

Remember booking a place to stay but can’t recall the note’s title?
Try `overnight accommodation`. Grid Board can find a passage about a cabin
that sleeps four even if neither word appears in the note.

![The query “overnight accommodation” finds a passage in Book a cabin by meaning](docs/media/gridboard-ai-search-en.png)

By default, search combines text matches with related passages. Choose
**AI → Search** to use text or meaning alone. Semantic search requires
full-text search to be enabled.

### Property suggestions · Beta

In **AI → Properties**, choose `tags`, `type` or both. For each field,
reuse values from your vault, supply a list or allow new suggestions.

For `tags`, Grid Board considers the note’s topics and the tags you’ve used
on similar notes. For `type`, it looks at how the document is structured.
Checkboxes in a packing list, for example, suggest a checklist. Grid Board
keeps existing tags and fills `type` only when it’s empty or missing.

Select **Generate properties** to analyze **every Markdown note** in the
vault, even in folders excluded from search. This feature is still in
development and can suggest incorrect values.

![Preview of suggested tags and type for Packing list and Coastal trail before applying changes](docs/media/gridboard-ai-properties-en.png)

Remove individual suggestions or deselect entire notes in the preview.
Only **Apply** writes your selection to YAML. **Undo changes** is available
until you select **Done** or close the board.

[How Grid Board chooses values](CHANGELOG.md#property-ranking) · [Algorithm walkthrough (Russian)](docs/ai-algorithms.md)

## Installation

Requires **Obsidian Desktop 1.15.0** or later.

1. Open **Settings → Community plugins → Browse** and search for
   [Grid Board](https://community.obsidian.md/plugins/gridboard).
2. Select **Install**, then **Enable**.
3. Run **Grid Board: Open graph** from the command palette.

Drag the background to pan, scroll to zoom and press `0` to fit the whole
board in the window. Open **Keyboard shortcuts** on the right for the full list.

## Board examples

All screenshots use sample notes and illustrative AI results.

<details>
<summary>Grid, list and property settings by folder</summary>

Use the buttons below a folder name to change its cards. Subfolders keep
their own settings. The global properties toggle resets all folder overrides.

![Note properties on Hikes grid cards and in the Lofoten list](docs/media/gridboard-properties-en.png)

![Square cards for notes, images and a PDF in grid view](docs/media/gridboard-grid-view.png)

</details>

<details>
<summary>Text search and pinned connections</summary>

Press `Ctrl+F` or `Cmd+F` and type `ferry`. Use quotes for an exact phrase.
Choose a result with the arrow keys and press `Enter`.

![Matches for “ferry” in note titles and text, with more excerpts available](docs/media/gridboard-search.png)

Pin cards and press `Shift+2` to frame them together. Pins belong to the
current board tab.

![The pinned Hikes folder and highlighted links from Trip index to the lake photo](docs/media/gridboard-pins.png)

</details>

<details>
<summary>Copying files into the vault and moving them on the board</summary>

Check the path beside the pointer before dropping. Imports leave the
originals in place. Holding `Shift` and dragging a pinned item moves all
pins in the tab, including hidden ones. Press `Esc` before releasing the
mouse button to cancel the move.

![A dashed outline and destination path show where the imported file will go](docs/media/gridboard-drop.png)

</details>

## Local data

Grid Board collects no telemetry. Notes, paths and queries stay on your
device. Each vault has separate, unencrypted search indexes in IndexedDB.
Turning off full-text search clears both indexes. The model is shared across
your Obsidian profile. Remove it under **AI → Models**.

<details>
<summary>Run the demo locally with Node.js 22 and npm</summary>

```sh
npm ci
npm run build -- --no-install
```

Open `build/index.html` to explore a sample vault in your browser.

</details>

[User scenarios (Russian)](docs/user-scenarios.md) · [Development (Russian)](docs/development.md) · [MIT license](LICENSE)
