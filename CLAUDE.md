# Conikuvat.fi / Larppikuvat.fi photo gallery v4 ("Edegal")

Photo gallery behind conikuvat.fi and larppikuvat.fi: Next.js 16 App Router + Prisma 8
(prisma-next) + Auth.js v5, living at the repo root. The previous Django backend (`v2-backend/`,
kept only for its admin at `/admin`) has been decommissioned now that the remaining editing
features are in v4; it lives in git history, and `docs/legacy-migration-plan.md` records how its
content was migrated.

Deployment: `chart/` (Helm, Gateway API, per-site values files); workflow `.github/workflows/v4.yaml`.
New uploads go to S3 (the cluster's Garage) and are served with presigned URLs; the NFS media
export (uid 1082) stays mounted for rows still on it until the stage 2 migration in
`chart/README.md` ("Migrating media to S3") has run per site.

## Name of the application

The app used to be called "Edegal", but we're phasing the name out. No new name has been decided,
and it's okay to refer to the app internally by Edegal, but let's not prominently display it to
the user in new places.

## Working style

- Commit directly on `main` with a descriptive message; the owner pushes and watches CI.
- Never run anything against the production database from here. Locally, `edegal` holds a
  production dump plus the v4 tables and `edegal_test` is the integration-test database.

## Commands

- `npm run dev` – dev server on http://localhost:3160 (no automatic migrations; run `npm run db:migrate:dev` first)
- `npm run worker` – media worker; uploads become visible only when it runs
- `npm run build`, `npm run lint`, `npm run typecheck`, `npm run format`, `npm run format:check`
- `npm test` (unit), `npm run test:integration` (needs `TEST_DATABASE_URL`)
- `npm run db:plan -- <slug>` – emit contract and plan a migration; `npm run db:migrate:dev` – apply and advance the `db` ref
- `npm run db:seed` – example v4 content into the dev database and `MEDIA_ROOT`
- `npm run db:reset` – empty the v4 tables except users (local database only), migrate and seed

## Prisma 8 is not Prisma 7

Read `node_modules/@prisma/orm-postgres/skills/prisma-8/SKILL.md` and its `references/` before
touching the contract, migrations or queries. Key points:

- Contract source: `src/prisma/contract.prisma`. After editing, `prisma contract emit` regenerates
  `contract.json` + `contract.d.ts` (committed, never hand-edited).
- Queries: `db.orm.public.<Model>` and `db.sql.public.<table>` from `src/prisma/db.ts`.
- Reads may come from a replica. `src/prisma/reader.ts` has `primary` and `replica` (`{ db, pool }`; the same object when `DATABASE_URL_REPLICA` is unset), and `readerFor(viewer)` in `src/gallery/reader.ts` picks `replica` for anonymous viewers and `primary` for signed-in ones, who are the only writers. Gallery loaders take a trailing `reader = primary`; page and route handlers pass `readerFor(viewer)`. Writes always use `db`/`pool`.
- Migrations are TypeScript packages under `migrations/app/`; `ops.json` is compiled by running the
  migration file, never edited by hand.
- Production applies migrations with `src/bin/deploy-migrate.sh`, which runs `src/bin/migrate.mjs`
  (ORM command family only) so the migrator image stays small; local development uses the
  `prisma` CLI. The migrator image has no `prisma` package, which is why `@prisma/cli-engine`
  stays in `package.json` and `prisma.config.ts` imports `definePrismaConfig` from it rather than
  from `prisma/config`.
- Prisma packages are pinned exactly and move together: `@prisma/orm-postgres` and the platform
  packages it names as peers (`@prisma/orm-framework`, `-family-sql`, `-target-postgres`,
  `-toolchain`) share a version, the `prisma` CLI is the release whose own dependency on
  `@prisma/orm-toolchain` names that version (`npm view prisma@<ver> dependencies`), and
  `@prisma/cli-engine` is what that toolchain lists as a peer. A package added to that set also
  goes in the `keep` list of the migrator stage in the `Dockerfile`.
- **Never run `prisma db update` or `prisma db init` against a database that holds legacy tables.**
  `db update` reconciles the whole database to the contract and plans `DROP TABLE` for every table it
  does not know about, i.e. all `edegal_*` and Django tables. Use `migration plan` + `db migrate` only.
  `db verify` (without `--strict`) tolerates unmanaged tables and is safe.
- Prisma only appends native enum values: add new values at the end of the enum. Removing a value
  needs a hand-authored migration (`npx prisma migration new`); see `migrations/app/*drop_heif*`.
- Production PostgreSQL is 17: ids use `@default(uuid(7))` generated at runtime, not `uuidv7()`.
- `pg` and `@types/pg` are peer dependencies of the Prisma runtime, not bundled with it. Keep both
  inside the ranges it declares (`npm view @prisma/orm-postgres@<ver> peerDependencies`), so that
  the `pg.Pool` passed to Prisma and the `pg` types Prisma declares come from one copy.
- The CLI's "Prisma agent skills are out of date" warning is expected: skills are read from
  `node_modules`, and `prisma skills sync` (which copies them into four harness directories) is
  not used here.

## Legacy content

v4 no longer reads the Django tables: all site content was migrated into `v4_*` tables, and
`LEGACY_ENABLED` and the legacy data-merge code are gone. The `edegal_*`/`auth_*`/`django_*`/
`larppikuvat_*` tables and their media files are still in the shared database and NFS mount
(dropping the tables is Phase 6 of `docs/legacy-migration-plan.md`); nothing in this repo touches
them anymore. Leave existing legacy thumbnails and media files alone.

## Auth

Auth.js v5 (`next-auth` 5 beta) with JWT sessions and no adapter, Kompassi OIDC provider discovered
from `issuer`. Session cookies are derived flags only; Kompassi users may belong to hundreds of
groups. Auth.js's optional nodemailer peer is `^7 || ^8`, so nodemailer 9 bumps must be closed.
`@con2/components` v5.x is the matching release of the shared component library.

## Media rules

- Originals are stored byte for byte in their own format (JPEG, PNG, WebP or AVIF); never re-encode
  or rotate them. Previews and thumbnails are generated as JPEG + AVIF; HEIC is refused.
- Photos sort by EXIF capture time; photos without it sort last on purpose (no mtime fallback).
  Filename numbers only via the explicit sort action.
- Never derive a photographer's name or slug from an email address.

## Conventions

- Translations: `src/translations/en.ts` defines the `Translations` type, `fi.ts` implements it.
  Components take narrow `messages` props typed as `Translations["Namespace"]`. In Finnish, upload
  is lähettää/lähetä; ladata/lataa means download.
- Bootstrap + SCSS (no Tailwind). Constants in lowerCamelCase.
- Locale is negotiated by next-intl (`src/proxy.ts`) without URL prefixes; pages live under
  `src/app/[locale]/`.
- Lowercase SQL keywords in hand-written SQL.
- Containers must not set the `HOSTNAME` env var: with next-intl's prefixless routing every page
  redirect-loops. The server binds 0.0.0.0 without it.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
