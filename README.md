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

Open **AI → Models** beside the search box.
[Blink Multilingual](https://huggingface.co/minishlab/blink-multilingual-64M-int8)
(75.65 MB) is selected by default. It runs faster for frequent searches and
large batches of notes. You can also install
[BGE-M3 Q8](https://huggingface.co/gpustack/bge-m3-GGUF) (634.55 MB).
The plugin includes wllama, so you need no separate software.

To install just BGE-M3, uncheck Blink, check BGE-M3 Q8 and click **Install**.
Both models work offline after installation. The board works without a model.

In **AI → Search**, click the Blink or BGE row to turn that model on or off
for search. You can use both at once. If both are enabled, click the model
name at the top of **AI → Properties** to choose one for tags and note types.
If only one is enabled, Grid Board selects it automatically. Search and
property choices are independent.

BGE-M3 uses WebGPU when available. It falls back to the CPU,
which can take much longer for large vaults. The property progress panel
shows the active engine beside the fragment count.

With full-text search on, Grid Board prepares an index in the background
for each model you use for search. A spinner appears beside the current task
under the AI panel title. Hover over the status to see each model’s progress.
If indexing fails or skips files, select **Retry** in the status line.
If both indexes need attention, click the name of the model to retry.

Model downloads, startup, indexing and property analysis continue when
you close the AI panel. Long tasks appear at the bottom of the board.
The brain icon pulses while a model processes data. Between tasks, the panel
shows the status of your models.

As long as a board is open in the vault, updates continue even with an empty
search field. Disable the model or close all boards to stop preparation.
Grid Board reuses saved vectors when you reopen a board.

### Search by meaning

Try `Where can we stay in Reine?`. Blink adds related notes to the main list.
BGE may show a separate **By meaning** card below it with a quote from the
booking. Click the card to open its source. Use the arrow keys and Enter in
the search field to navigate the main list, or press Tab to reach the card.
If **Retry** is available in the results, Tab stops there first.

![A Blink result and a separate quote from Book a cabin](docs/media/gridboard-ai-search-en.png)

Keep full-text search enabled. In **AI → Search**, choose how to search the
**Main list** and when to show the **“By meaning” card**.

- **Main list** defaults to **Text and meaning** with Blink. **Prefer exact
  matches** puts matching titles first. If no title matches, a single
  `#tag` or a unique alias of at least four characters can bring a note
  to the top. Choose **Text only** to keep Blink out of the list or
  **Meaning only** to search by meaning alone.
- For the card, choose **Automatic**, **On demand** or **Off**. By default,
  BGE checks queries of two or more words after a pause in typing.
  **Meaning only** allows single words. If only BGE is enabled, eligible
  queries in this mode can return a card without a list. With **On demand**,
  click **Search by meaning** in the results. The card also works with
  **Text only**. Exact titles, tags and numbers skip deep search.

To search without AI and keep property suggestions, choose **Text only**
for the list and **Off** for the card.

The previous list stays visible while the new query runs. You can open
results once it updates. Blink puts weaker matches at the end of the
list. BGE chooses a quote independently of the list order. The card can
appear even when the list is empty. A passage may be related to your
question without answering it.

If a Blink excerpt in the first three results or in an expanded note
matches the BGE quote, a link to the card replaces the duplicate excerpt.
If the BGE index is incomplete, the card shows how many notes it covers.
Grid Board retries missing files automatically.

### Property suggestions

In **AI → Properties**, choose `tags`, `type` or both. For each field,
reuse values from your vault, supply a list or allow new suggestions.

**Tag limit per note** defaults to 6. Each distinct tag in properties or
in the text counts once. With four existing tags, Grid Board may suggest
up to two more, including none if the note is already covered. Lowering
the limit keeps all existing tags.

Grid Board suggests tags based on examples in the current vault. You set the
vocabulary by tagging notes or entering a list. A vault with few tagged notes
may get few suggestions. In open modes, Grid Board can also pick out repeated
words and phrases from the note.

With new tags allowed, **Find new topics** groups untagged notes by their
text. Open a file path to read an excerpt. Choose a suggested name, edit it
or reuse a tag, then check the notes to include in the preview. Changing
the name clears your selection for that group.

With **List only**, use **Choose notes for a tag** to assign a tag from
your list even if no note uses it yet. With **List and other values**, you can
choose notes manually below the suggested groups.

For `type`, it looks at how the document is structured.
Checkboxes in a packing list, for example, suggest a checklist. Grid Board
keeps existing tags and fills `type` only when it’s empty or missing.

Select **Generate properties** to analyze **every Markdown note** in the
vault, even in folders excluded from search. This feature is still in
development and can suggest incorrect values.

<img src="docs/media/gridboard-ai-properties-en.png" width="488" alt="Preview of suggested tags and note types for Packing list and Coastal trail">

Expand a note to see examples or the phrase behind a suggested tag.
When a tag is suggested frequently, Grid Board filters out weak matches.
**Review** marks new phrases and list entries without examples.
Select these individually, even when using **Select recommended**.
You can also deselect a tag or an entire note.

Only **Apply** writes your selection to YAML. Applying or undoing changes
continues if you close the panel. Reopen AI on the same board to see progress
or review the result. **Undo changes** is available until you select **Done**
or close the board.

[What changed in 1.10.0](CHANGELOG.md#1100) ·
[Algorithm walkthrough (Russian)](docs/ai-algorithms.md)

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
Turning off full-text search clears that vault’s indexes. Model files are
shared across your Obsidian profile. Removing a model under **AI → Models**
also clears its vectors for every vault in that profile.

<details>
<summary>Run the demo locally with Node.js 22 and npm</summary>

```sh
npm ci
npm run build -- --no-install
```

Open `build/index.html` to explore a sample vault in your browser.

</details>

[User scenarios (Russian)](docs/user-scenarios.md) · [Development (Russian)](docs/development.md) · [MIT license](LICENSE)
