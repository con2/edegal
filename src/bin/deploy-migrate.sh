#!/bin/sh
# What the migrate init container runs on every rollout.
set -e

node src/bin/migrate.mjs migration check
node src/bin/migrate.mjs db migrate --no-advance-ref
