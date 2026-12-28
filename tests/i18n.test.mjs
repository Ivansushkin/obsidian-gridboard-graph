import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./fixtures/load-module.mjs";

const { LANGUAGE_NAMES, getMessages, getTranslator, resolveLanguage } =
	loadModule("src/i18n.ts");

test("system locales resolve regional variants and fall back safely", () => {
	for (const [locale, expected] of [
		["RU_ru", "ru"],
		["zh_Hans", "zh"],
		["zh-Hant-TW", "zh-TW"],
		["zh-TW", "zh-TW"],
		["toString", "en"],
	]) {
		assert.equal(resolveLanguage("system", locale), expected, locale);
	}
	assert.equal(resolveLanguage("ru", "zh-TW"), "ru");
});

test("localized messages retain the parameters required at runtime", () => {
	const parameters = (message) =>
		[...message.matchAll(/\{([^{}]+)\}/gu)].map((match) => match[1]).sort();
	const reference = Object.entries(getMessages("en", "en"));
	for (const language of Object.keys(LANGUAGE_NAMES)) {
		const messages = getMessages(language, "en");
		for (const [key, message] of reference) {
			assert.deepEqual(
				parameters(messages[key]),
				parameters(message),
				`${language}.${key}`,
			);
		}
	}
});

test("translation inserts a file path literally", () => {
	const translate = getTranslator("en", "ru");
	const path = "folder/$&-$`-$'-$$-{notes}.md";
	const message = translate("previewOpen", { path });
	assert.ok(message.includes(path));
});
