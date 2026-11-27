# Grid Board development

## Communication and code quality

- Communicate with the user in Russian. Keep this file in English.
- Read plugin identity, version and minimum Obsidian version from `manifest.json`.
- Do not use emoji. Use braces for all control-flow bodies, including single
  statements. Follow ESLint and Prettier.
- Write concise English JSDoc for non-trivial functions and classes. Avoid
  comments that restate the code and deeply nested control flow.
- Reuse existing modules. Introduce shared abstractions only when at least
  two independent callers need them.

## Project and tooling

- Use Node 22 and npm. Bundle TypeScript in `src/` with esbuild.
- Keep `src/main.ts` as the plugin composition root, `src/layout.ts` for the
  graph model and grid algorithm, and `src/renderer.ts` for shared rendering.
  `src/preview.ts` and `preview/index.html` use synthetic notes only.
- Register and dispose of views, events and timers through the plugin
  lifecycle. Release DOM listeners when replacing or closing a graph.
- `npm run build` writes the plugin files to `build/release/` and the browser
  preview to `build/`.
  Optional `GRID_GRAPH_PLUGIN_PATHS` in the ignored `.env` contains absolute
  plugin directories in explicit test vaults, ending in the manifest's plugin ID.
  `--vault` overrides configured paths; `--no-install` skips all installation
  and local configuration reads. CI skips destinations from `.env`.
- Run `npm run check` and `git diff --check` before handoff. Preserve unrelated
  edits when applying lint and formatting fixes. Keep Husky enabled.
- Keep build output, dependencies, `.env`, `.npmrc` and plugin data out of Git.
  Keep `manifest.json.id` stable. On version bumps synchronize `manifest.json`,
  `package.json` and `package-lock.json`.

## Git workflow

- Check the active branch, upstream if present, and working-tree status before
  editing. Preserve unrelated changes.
- Work on the active branch. Create or switch branches only with explicit
  user permission. Use `codex/` for authorized feature branches.
- Create, amend or rewrite commits only with explicit user permission.
- Treat GitHub as read-only. The user handles pushes, remote branches, tags,
  pull requests, releases and assets. Release requests authorize local work.

## Graph behavior and Obsidian

- Use the full vault-relative file path as note identity. Basenames can repeat.
- Keep the layout deterministic and aligned to fixed grid cells. Hover,
  focus, search, pan and zoom must not rearrange nodes.
- Derive levels from folder depth, with root notes in a separate column.
  Keep each full file path unique, preserve links between different notes,
  omit self-links, and retain isolated notes at their folder level.
- Use public Obsidian APIs and metadata. Keep plugin styles under `.gg-`
  classes. Do not modify the stock graph or unrelated workspace controls.
- Respect reduced motion. Keep mouse and keyboard access working.
- All current and future settings must follow the plugin's shared/local settings
  toggle. Shared settings apply across vaults in the current Obsidian profile;
  local settings are keyed by the full vault path. Use the unified settings store
  for every control, including controls in graph toolbars. Initialize local values
  from shared values once; preserve prior local values; enabling shared settings
  atomically promotes the current vault's settings. Do not introduce settings
  that bypass this scope or modify another plugin's settings.
- Store only data owned by this plugin. Do not execute remote code or add
  telemetry. Do not read or log `.env`, secrets, private note contents,
  authentication state or plugin data during agent work. Use sanitized fixtures.
- Trusted build scripts may handle installation configuration internally;
  suppress potentially sensitive stdout and stderr before tool capture.

## Documentation and testing

- At the start of every repository task, consult the
  [development guide](docs/development.md). For graph work, also consult the
  [graph architecture](docs/graph.md). Verify the details the task depends on
  against the current source and tests.
- Update `docs/` only when adding or correcting important information that will
  help future agents develop or verify the plugin. Document durable decisions,
  non-obvious constraints, and verification workflows. Keep documentation diffs
  focused and skip routine implementation details, duplicated release notes,
  and incidental rewording. Keep `README.md` focused on product behavior and setup.
- Before adding a test, identify the concrete failure it catches and check
  for coverage at the same boundary. Prefer real observable behavior and small
  fixtures; avoid large UI mocks and tests of trivial wrappers.
- Run installation tests only against disposable synthetic vaults. Automated
  checks do not establish runtime behavior in Obsidian.
- Verify relevant graph changes in the target Obsidian version using two
  synthetic test vaults; report the scenarios actually exercised and gaps.
  Avoid the normal Obsidian CLI on the user's desktop; use an isolated
  graphical session or VM for runtime acceptance.
