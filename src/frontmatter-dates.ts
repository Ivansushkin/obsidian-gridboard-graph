interface SourceDate {
	value: string;
	offset?: number;
}

/** Recover the author's timestamp without converting its wall time to UTC. */
export function originalDates(
	yaml: string,
	parseYaml?: (source: string) => unknown,
): (path: readonly string[]) => SourceDate | undefined {
	const dates = new Map<string, SourceDate | undefined>();
	const parents: { indent: number; key: string }[] = [];
	const lines =
		/^( *)(?:"([^"\r\n]+)"[ \t]*|'([^'\r\n]+)'[ \t]*|([^:#\s][^:\r\n]*)):[ \t]*(.*)$/gmu;
	for (const match of yaml.matchAll(lines)) {
		const indent = match[1]!.length;
		const key = match[2] ?? match[3] ?? match[4]!.trimEnd();
		while (parents.length && parents.at(-1)!.indent >= indent) {
			parents.pop();
		}
		const raw =
			/^(?:!!timestamp[ \t]+)?["']?(\d{4}-\d{1,2}-\d{1,2}[\dT:+.Z \t-]*)["']?[ \t]*(?:#.*)?$/iu.exec(
				match[5]!,
			)?.[1];
		if (raw) {
			const path = JSON.stringify([
				...parents.map((p) => p.key),
				key,
			]).toLowerCase();
			const start = match[0].length - match[5]!.length;
			dates.set(
				path,
				dates.has(path)
					? undefined
					: {
							value: raw.trimEnd(),
							offset: match.index + match[0].indexOf(raw, start),
						},
			);
		}
		parents.push({ indent, key });
	}

	// Resolve aliases, flow mappings and list positions only when the simple lookup misses.
	let parsed: unknown;
	return (path) => {
		const id = JSON.stringify(path).toLowerCase();
		if (dates.has(id)) {
			return dates.get(id);
		}
		if (!parseYaml) {
			return;
		}
		if (parsed === undefined) {
			try {
				parsed =
					parseYaml(
						yaml.replace(
							/(?:!!timestamp[ \t]+)?(\d{4}-\d{1,2}-\d{1,2})/gu,
							"gb-$1",
						),
					) ?? null;
			} catch {
				// Metadata may belong to a previous revision.
				parsed = null;
			}
		}
		let value: unknown = parsed;
		for (const part of path) {
			if (!value || typeof value !== "object") {
				return;
			}
			const matching = Object.keys(value).filter(
				(key) => key.toLowerCase() === part.toLowerCase(),
			);
			if (matching.length !== 1) {
				return;
			}
			value = (value as Record<string, unknown>)[matching[0]!];
		}
		if (
			typeof value === "string" &&
			/^gb-\d{4}-\d{1,2}-\d{1,2}/u.test(value)
		) {
			const stamp = value.slice(3);
			const at = yaml.indexOf(stamp);
			return {
				value: stamp,
				offset:
					at >= 0 && at === yaml.lastIndexOf(stamp) ? at : undefined,
			};
		}
		return undefined;
	};
}
