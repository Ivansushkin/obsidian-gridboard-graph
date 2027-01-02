import { runDeepSearch } from "./browser/deep-search.mjs";
import { runFullText } from "./browser/full-text.mjs";
import { assert, withGraph } from "./browser/fixture.mjs";
import { runControls } from "./browser/controls.mjs";
import { runLayoutPreview } from "./browser/layout-preview.mjs";
import { runNoteProperties } from "./browser/note-properties.mjs";
import { runReleaseNotes } from "./browser/release-notes.mjs";
import { runImagePreviews } from "./browser/image-previews.mjs";
import { runScene } from "./browser/scene.mjs";
import { runFileDrop } from "./browser/file-drop.mjs";
import { runSearchFocus } from "./browser/search-focus.mjs";
import { runPins } from "./browser/pins.mjs";
import { runKeyboardNavigation } from "./browser/keyboard-navigation.mjs";
import { runViewport } from "./browser/viewport.mjs";

async function runChecks() {
	const results = document.getElementById("results");
	let failures = 0;
	let count = 0;

	async function check(name, run) {
		count++;
		const row = document.createElement("li");
		const errors = [];
		const captureError = (event) => {
			errors.push(event.message);
			event.preventDefault();
		};
		window.addEventListener("error", captureError);
		try {
			await run();
			assert(errors.length === 0, `browser error: ${errors.join(", ")}`);
			row.textContent = `PASS: ${name}`;
		} catch (error) {
			failures++;
			row.textContent = `FAIL: ${name}: ${error.message}`;
		} finally {
			window.removeEventListener("error", captureError);
		}
		results.append(row);
	}

	const suite = {
		check,
		checkGraph: (name, run, data, actions) =>
			check(name, () => withGraph(run, data, actions)),
	};
	await runControls(suite);
	await runLayoutPreview(suite);
	await runScene(suite);
	await runFileDrop(suite);
	await runSearchFocus(suite);
	await runFullText(suite);
	await runDeepSearch(suite);
	await runKeyboardNavigation(suite);
	await runPins(suite);
	await runViewport(suite);
	await runImagePreviews(suite);
	await runNoteProperties(suite);
	await runReleaseNotes(suite);
	document.body.dataset.testsState = failures ? "failed" : "passed";
	document.title = `${count - failures}/${count} browser checks passed`;
	const summary = document.createElement("p");
	summary.id = "summary";
	summary.textContent = document.title;
	results.after(summary);
}
void runChecks().catch((error) => {
	document.body.dataset.testsState = "failed";
	document.title = "Browser checks failed";
	document.body.append(String(error));
});
