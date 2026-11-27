import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import test from "node:test";
import { runInNewContext } from "node:vm";

const module = { exports: {} };
runInNewContext(
	buildSync({
		entryPoints: ["src/i18n.ts"],
		bundle: true,
		write: false,
		format: "cjs",
	}).outputFiles[0].text,
	{ module },
);
const {
	LANGUAGE_NAMES,
	isLanguagePreference,
	getMessages,
	getTranslator,
	resolveLanguage,
} = module.exports;
const languages = ["en", "ru", "kk", "be", "uz", "zh", "zh-TW", "ja"];

test("the language selector offers exactly Vault Dock's eight languages", () => {
	assert.deepEqual(Object.keys(LANGUAGE_NAMES), languages);
	assert.equal(LANGUAGE_NAMES.zh, "简体中文");
	assert.equal(LANGUAGE_NAMES["zh-TW"], "繁體中文");
	assert.equal(LANGUAGE_NAMES.ja, "日本語");
	for (const preference of ["system", ...languages]) {
		assert.equal(isLanguagePreference(preference), true);
	}
	for (const value of [
		undefined,
		null,
		1,
		{},
		"",
		"fr",
		"RU",
		"toString",
		"__proto__",
	]) {
		assert.equal(isLanguagePreference(value), false);
	}
});

test("system selection resolves Obsidian's regional and Chinese script locales", () => {
	const cases = [
		["en-GB", "en"],
		["RU_ru", "ru"],
		["kk-KZ", "kk"],
		["be_BY", "be"],
		["uz-UZ", "uz"],
		["zh", "zh"],
		["zh-CN", "zh"],
		["zh_Hans", "zh"],
		["zh-TW", "zh-TW"],
		["ZH_hant", "zh-TW"],
		["zh-Hant-TW", "zh-TW"],
		["ja-JP", "ja"],
	];
	for (const [locale, language] of cases) {
		assert.equal(resolveLanguage("system", locale), language);
		assert.equal(
			getMessages("system", locale),
			getMessages(language, "en"),
		);
	}
	for (const locale of ["", "fr", "de-DE", "system", "toString"]) {
		assert.equal(resolveLanguage("system", locale), "en");
		assert.equal(getMessages("system", locale), getMessages("en", "en"));
	}
});

test("manual selection takes precedence over the Obsidian locale", () => {
	for (const language of languages) {
		assert.equal(resolveLanguage(language, "ru-RU"), language);
		assert.equal(
			getMessages(language, "ru-RU"),
			getMessages(language, "ja-JP"),
		);
	}
	assert.equal(
		getTranslator("en", "ru")("searchLabel"),
		"Search notes, folders and files",
	);
	assert.equal(
		getTranslator("ru", "en")("searchLabel"),
		"Поиск заметок, папок и файлов",
	);
});

test("each dictionary contains every message and preserves its parameters", () => {
	const english = getMessages("en", "en");
	const keys = Object.keys(english).sort();
	for (const key of [
		"graphTitle",
		"balanceTaller",
		"rootFolder",
		"previewSystemLanguage",
	]) {
		assert.ok(Object.hasOwn(english, key), `Missing message ${key}`);
	}
	const placeholders = (value) =>
		[...value.matchAll(/\{([^{}]+)\}/gu)].map((match) => match[1]).sort();
	for (const language of languages) {
		const messages = getMessages(language, "en");
		assert.deepEqual(Object.keys(messages).sort(), keys);
		for (const key of keys) {
			assert.equal(typeof messages[key], "string");
			assert.ok(messages[key].trim(), `${language}.${key} is empty`);
			assert.deepEqual(
				placeholders(messages[key]),
				placeholders(english[key]),
				`${language}.${key}`,
			);
		}
	}
});

test("the preview labels its automatic language source as the browser", () => {
	assert.equal(
		getTranslator("en", "ru")("previewSystemLanguage"),
		"Same as browser",
	);
	assert.equal(
		getTranslator("ru", "en")("previewSystemLanguage"),
		"Как в браузере",
	);
});

test("every supported language has split-screen settings and failure text", () => {
	for (const key of ["settingsBehavior", "splitOnOpen", "splitOpenFailed"]) {
		const translations = languages.map((language) => {
			const value = getMessages(language, "en")[key];
			assert.ok(value?.trim(), `${language}.${key} is missing`);
			return value;
		});
		assert.equal(new Set(translations).size, languages.length, key);
	}
	assert.equal(
		getTranslator("en", "en")("splitOnOpen"),
		"Split screen when opening notes and files",
	);
});

test("translation inserts values and literal paths without replacement-string expansion", () => {
	const t = getTranslator("en", "ru");
	assert.equal(t("balanceTaller", { value: 0 }), "Taller: 0%");
	const path = "folder/$&-$`-$'-$$-{notes}.md";
	assert.equal(
		t("previewOpen", { path }),
		`In Obsidian this would open: ${path}`,
	);
	assert.equal(t("balanceTaller", {}), "Taller: {value}%");
	assert.equal(
		t("balanceTaller", Object.create({ value: 2 })),
		"Taller: {value}%",
	);
});

test("balance labels distinguish square, endpoints and intermediate direction in every language", () => {
	const balanceModule = { exports: {} };
	runInNewContext(
		buildSync({
			entryPoints: ["src/settings/model.ts"],
			bundle: true,
			write: false,
			format: "cjs",
		}).outputFiles[0].text,
		{ module: balanceModule },
	);
	const { formatLayoutBalance } = balanceModule.exports;
	const english = getTranslator("en", "en");
	assert.equal(formatLayoutBalance(-100, english), "One column");
	assert.equal(formatLayoutBalance(0, english), "Square");
	assert.equal(formatLayoutBalance(100, english), "One row");
	assert.equal(formatLayoutBalance(-35, english), "Taller: 35%");
	assert.equal(formatLayoutBalance(35, english), "Wider: 35%");
	for (const language of languages) {
		const t = getTranslator(language, "en");
		for (const value of [-100, 0, 100, -35, 35]) {
			assert.ok(formatLayoutBalance(value, t).trim());
			assert.doesNotMatch(formatLayoutBalance(value, t), /[{}]/u);
		}
		assert.notEqual(
			formatLayoutBalance(-35, t),
			formatLayoutBalance(35, t),
		);
	}
});
