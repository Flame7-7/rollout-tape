# RolloutTape

**Find the execution order that breaks a database migration. Replay it in your browser.**

RolloutTape runs every allowed ordering of migration SQL and app writes up to a configurable limit. It starts each run with a fresh SQLite fixture, checks the resulting rows, and exports a single HTML file you can attach to a pull request. The replay shows the SQL and watched rows after each step.

[![RolloutTape replay showing the two email columns diverging after a stale backfill](docs/preview.png)](docs/index.html)

## Try the demo

A backfill snapshots an email address. While the batch is waiting to be applied, a profile edit updates both the old and new columns. Applying the snapshot overwrites the newer value in `contact_email`. Only one of the three valid execution orders exposes the bug. Select **Guarded backfill** in the demo to replay that same order with `AND contact_email IS NULL` added to the update. All three orders then pass.

Clone the repository or [download it as a ZIP](https://github.com/Flame7-7/rollout-tape/archive/refs/heads/main.zip), then open [`docs/index.html`](docs/index.html) in a browser. The replay runs offline.

```sh
git clone https://github.com/Flame7-7/rollout-tape.git
cd rollout-tape
```

The CLI requires Node.js 24.12+ on the 24 LTS line or Node.js 25.1+. It has zero package dependencies.

```sh
node src/cli.mjs check examples/backfill-race.json --html out/race.html --json out/race.json
node src/cli.mjs check examples/backfill-fixed.json
```

The first `check` exits with `1` because it reproduces the example bug. To replay only the order that failed, copy the step IDs from the report or use the sequence printed by the CLI.

```sh
node src/cli.mjs check examples/backfill-race.json --schedule expand,snapshot,edit,apply,contract
```

## Rehearse your own migration

Start from [`examples/backfill-race.json`](examples/backfill-race.json). Use your migration SQL and representative fixture rows. Model old- and new-version queries as SQL steps. Give each dependency its own stage or put dependent steps in the same lane.

| Field | Purpose |
| --- | --- |
| `version` | Set to `1`. |
| `title`, `description` | Identify the report. The description is optional. |
| `setup` | Create the initial schema and fixture rows before each run. |
| `stages` | Run stages in order. A stage’s `lanes` represent actors such as a migration worker or an app version. |
| `lanes[].steps` | Give each step a unique `id`, a `label`, and its `sql`. Steps within a lane stay in order. RolloutTape interleaves steps across lanes. Each SQL step is atomic. |
| `stages[].checks` | Run read-only queries after the stage’s lanes finish. Each check has a `label`, a `query`, and the expected rows in `expect`. Use `ORDER BY` where row order matters. An empty `expect` can assert that no rows violate an invariant. |
| `watch` | Optional labeled queries for inspecting a few rows after each step. Their results appear in the replay. |

Declare checks at the points where you want a release to proceed or stop. An SQL error or a check mismatch stops that schedule, while the remaining schedules continue to run. RolloutTape keeps the first failing and first passing replay it encounters.

The default budget is 128 schedules. Set `--max-runs` to a value from 1 to 1,000. The summary reports both coverage and failures. `--schedule` runs one specific order, with checks at the original stage boundaries.

| Exit code | Meaning |
| --- | --- |
| `0` | Every order in scope passed. |
| `1` | At least one order failed. |
| `2` | Invalid input, failed setup, or an operational error. |
| `3` | The run limit was reached without a failure and some orders are still unexplored. |

## Scope

RolloutTape models the order of atomic SQLite steps declared in a fixture. The runner manages transactions, so use plain statements without explicit transaction commands or `PRAGMA` directives. Use deterministic SQL and give result sets explicit ordering for reproducible runs. Database-specific DDL, lock timing, and production load need separate testing. Use synthetic data for public reports because exports include SQL and queried rows.

## Development

`npm test` exercises the migration race, lane scheduling, SQL error handling, bounded exploration, and report generation. Run `npm run demo` after changing the fixtures or viewer. The generated demo can be served as a static page from `docs/`.

Background on the expand-and-contract pattern. [Parallel Change](https://martinfowler.com/bliki/ParallelChange.html)

Licensed under the [MIT License](LICENSE).
