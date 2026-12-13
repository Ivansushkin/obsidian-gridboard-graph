# Grid Board development

- Read [the development guide](docs/development.md) before editing. For graph
  work, also read [the graph architecture](docs/graph.md). Check relevant
  details against the current source and tests.
- Communicate with the user in Russian. Keep this file and concise JSDoc for
  non-trivial functions and classes in English. Use braces for all control-flow
  bodies, follow ESLint and Prettier, and avoid emoji.
- Reuse existing modules. Extract shared code when at least two independent
  callers need it.

## Working tree

- Check the active branch, upstream if present, and working-tree status.
  Preserve unrelated edits, including when applying lint and formatting fixes.
- Work on the active branch. Branch creation or switching and commit creation
  or rewriting require explicit permission. Use `codex/` for authorized
  feature branches.
- GitHub is read-only. The user handles pushes, remote branches, tags, PRs,
  releases and asset uploads. Prepare releases locally.

## Plugin contracts

- Use public Obsidian APIs and metadata. Keep styles under `.gg-` classes
  and leave the stock graph and unrelated controls alone. Dispose of views,
  subscriptions, timers and DOM listeners through the plugin lifecycle.
- Keep grid layout deterministic and based on folder depth, with a separate
  root column. Identify files by full vault-relative path, retain isolated
  notes, and omit self-links. Hover, focus, search, pan and zoom preserve
  geometry. Support mouse, keyboard and reduced motion.
- Route every persistent setting, including toolbar controls, through the
  unified settings store. Shared values apply across vaults in the current
  Obsidian profile. Local values are keyed by full vault path and seeded once
  from shared values. Switching to shared atomically promotes the current
  vault's values and preserves existing local values.
- Store only plugin-owned data. Remote code and telemetry are prohibited.
  Use synthetic data in previews and tests. Keep secrets, `.env`, private
  notes, authentication state and plugin data out of agent reads and logs.
  Suppress potentially sensitive stdout and stderr before capturing output
  from trusted scripts that handle local installation configuration.
- Keep build output, dependencies, `.env`, `.npmrc` and plugin data out of Git.

## Verification and documentation

- Run `npm run check` and `git diff --check` before handoff. Keep Husky enabled.
- Add or keep unit tests for critical regressions. Before adding a test, name
  the failure and check existing coverage. Reuse the closest test and use small
  synthetic fixtures to check distinct observable outcomes. Skip duplicates,
  trivial wrappers, and checks that repeat constants, lookup tables or UI copy.
- Install only in disposable synthetic vaults. Verify relevant graph changes
  in the target Obsidian version with two synthetic vaults in an isolated
  graphical session or VM. Report the scenarios exercised and any gaps.
  Automated checks cover the build and fixtures. Runtime acceptance requires
  Obsidian. Avoid the desktop Obsidian CLI.
- Keep developer docs focused on durable decisions, constraints and verification.
  Keep the README focused on product behavior and setup.
- Review the screenshots in `docs/media/` after substantial UI changes.
  Refresh outdated screenshots using the current UI and synthetic data.

## Release preparation

- Read the plugin ID, version and minimum Obsidian version from `manifest.json`.
  Keep the ID stable. Synchronize `manifest.json`, `package.json` and
  `package-lock.json` on version bumps. Map the release version to
  `minAppVersion` in `versions.json`.
- For every release, update `src/release-notes.json` from the matching
  `CHANGELOG.md` entry. Use short English and Russian bullets for features and
  changes to existing behavior. Exclude fixes and internal work. If there
  are no qualifying changes, update the version and leave both lists empty.
