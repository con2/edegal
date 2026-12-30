#!/bin/sh
# What the migrate init container runs on every rollout.
set -e

node src/bin/migrate.mjs migration check
node src/bin/migrate.mjs db migrate --no-advance-ref

# Contracts emitted by Prisma 8.0 list more database capabilities than those of 8.0.0-rc.28, and
# `db migrate` records them only when it applies a migration. Signing changes nothing in a database
# that is already up to date. Remove this once production has been deployed with Prisma 8.0.
node src/bin/migrate.mjs db sign --no-advance-ref
