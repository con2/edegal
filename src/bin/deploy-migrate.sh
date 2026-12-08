#!/bin/sh
# What the migrate init container runs on every rollout.
set -e

migrate() {
  node src/bin/migrate.mjs "$@"
}

migrate migration check

# A database last signed by a Prisma 8 release candidate up to rc.25 keeps Prisma's own tables in
# the schema `prisma_contract` and names hashes computed by rules this release no longer uses, so
# `db migrate` cannot place it in the migration graph. Sign it once; `db sign` checks the schema
# against the contract first. Matching the situation keeps this from signing a new database or
# one that a pending migration has not reached. Remove this block once every deployment has
# rolled out with it (chart/README.md).
verify=$(migrate db verify --signature-only --json || true)
case "$verify" in
  *'"situation":"releaseCandidateSchema"'*) migrate db sign --no-advance-ref ;;
esac

migrate db migrate --no-advance-ref
