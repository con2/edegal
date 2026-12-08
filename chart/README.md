# v4 Helm chart

Deploys the v4 gallery: a Next.js Deployment (with a Prisma migration init container), the media
worker DaemonSet, and a per-namespace Gateway with HTTPRoutes. `/media/<key>` is served by the
app, which authorizes each file and either streams it from the shared NFS export or redirects to
a presigned S3 URL (see "Media in S3 (Garage)").
cert-manager issues the TLS certificate from the Gateway's `cert-manager.io/cluster-issuer`
annotation.

## Prerequisites per namespace (`conikuvat-v4`, `larppikuvat-v4`)

```sh
kubectl create namespace conikuvat-v4
kubectl -n conikuvat-v4 create secret generic v4 \
  --from-literal=DATABASE_URL='postgresql://conikuvat:...@siilo.tracon.fi/conikuvat?sslmode=verify-full' \
  --from-literal=AUTH_SECRET="$(openssl rand -base64 32)" \
  --from-literal=KOMPASSI_OIDC_CLIENT_ID=... \
  --from-literal=KOMPASSI_OIDC_CLIENT_SECRET=...
```

The Kompassi OIDC client must allow the redirect URI `https://<hostname>/api/auth/callback/kompassi`.
All four keys are mandatory: the server refuses to start without them rather than falling back
to development defaults. `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` join them once `s3.bucket`
is set (see "Media in S3 (Garage)").

A site whose database lives on the qb CloudNativePG cluster gets its `DATABASE_URL`,
`DATABASE_URL_POOLED` and `DATABASE_URL_REPLICA` from
`infrastructure/kubernetes/postgres/update-secret.sh`. With the replica key set, anonymous
viewers read from the streaming replicas behind `postgres-ro`; signed-in viewers, every mutation
and the worker keep using `DATABASE_URL`. Without it, everything goes to `DATABASE_URL`.

With `databasePooled: true` (both sites) the Next.js server and the media worker take
`DATABASE_URL_POOLED`, the PgBouncer pooler in transaction mode, as their `DATABASE_URL`. Each
process holds a `pg.Pool` of up to 10 connections open while idle and the worker runs on every
node; through the pooler those cost the shared database nothing. The migrate init container and
the one-off Jobs keep the direct URL. Nothing here needs session state: Prisma's migration lock
is `pg_advisory_xact_lock` and `pg` sends unnamed statements.

`sslmode=verify-full` (not `require`) since siilo.tracon.fi has a proper TLS certificate: `pg`
only warns on `require`/`prefer`/`verify-ca` today because it treats them as aliases for
`verify-full`, but a future major version will make them mean actual libpq semantics (weaker,
no hostname verification) instead - spelling out `verify-full` keeps today's behavior
unambiguous regardless of that future change.

**Never run `prisma db update` or `db init` against these databases.** They share the schema
with the legacy Django tables, and `db update` plans `DROP TABLE` for every table the contract
does not know about. The migration init container runs `src/bin/deploy-migrate.sh`:
`migration check`, then `db migrate`.

Prisma keeps its own records in the schema `prisma`: `signatures` (which contract the database
was last brought to), `ledger` and `contract`. `db migrate` decides what to apply from the
signature alone.

### The move from Prisma 8 rc.25 to rc.28

Prisma 8.0.0-rc.26 changed how every contract hash is computed and moved Prisma's records from
the schema `prisma_contract` to `prisma`. A database that rc.25 or earlier signed therefore names
a hash that is no longer in the migration graph. `deploy-migrate.sh` handles it: when
`db verify --signature-only` reports the situation `releaseCandidateSchema`, it runs
`db sign --no-advance-ref` before `db migrate`. `db sign` moves the records, checks the live
schema against the contract and only then writes the signature, so it fails rather than mislabels
a database that does not match. The first rollout on rc.28 moved the head from `2ca9fe8f…` to
`41478116…`.

- **Roll forward only.** A build from before the upgrade does not see the records in `prisma`:
  its init container would create an empty `prisma_contract` and apply every migration again from
  the first. Never `helm rollback` to, or redeploy, a commit older than the upgrade.
- If a rollout stops after the records moved but before the signature was written, the next
  `db migrate` fails with `MIGRATION.SIGNATURE_NOT_IN_GRAPH` and the guard no longer fires. Sign
  by hand, then roll out again:

  ```sh
  kubectl -n conikuvat-v4 run v4-sign --rm -it --restart=Never \
    --image=ghcr.io/con2/edegal-v4:<short sha>-migrate \
    --overrides='{"spec":{"containers":[{"name":"sign","image":"ghcr.io/con2/edegal-v4:<short sha>-migrate","command":["node","src/bin/migrate.mjs","db","sign","--no-advance-ref"],"envFrom":[{"secretRef":{"name":"v4"}}]}]}}'
  ```

  The same in `larppikuvat-v4`. Without an argument `db sign` signs the current contract, which
  is right only when no migration is pending on the database. Otherwise name the directory of the
  last migration it has applied (`db sign --no-advance-ref <migration directory>`), and the
  rollout applies the rest.

- Once both deployments have rolled out on rc.28, remove the guard from `deploy-migrate.sh`: left
  in place it does nothing, but it is one more thing to read.

Prisma states that the hash rules do not change again within Prisma 8, so later upgrades should
not need any of this.

## Mail

`mail.*` feeds the contact form: `smtpHostname`, `smtpPort`, `sender` (envelope sender) and `from`
(the From header). Both production values files point at the same relay the legacy stack uses,
`sr1.pahaip.fi:25`, which needs no credentials. A relay that does gets `SMTP_USERNAME` and
`SMTP_PASSWORD` added to the Secret; the containers load every key of it. With an empty hostname the
form tells visitors that sending is unavailable.

## Media in S3 (Garage)

New uploads go to an S3 bucket on the cluster's own Garage (`infrastructure/kubernetes/garage/README.md`):
browsers PUT originals straight to the bucket with presigned URLs and fetch every image through
presigned URLs, so nothing in the bucket is public. One bucket and key per site, created from a
Garage pod:

```sh
kubectl -n garage exec garage-0 -- /garage bucket create conikuvat
kubectl -n garage exec garage-0 -- /garage key create conikuvat        # prints key ID and secret
kubectl -n garage exec garage-0 -- /garage bucket allow --read --write --owner conikuvat --key conikuvat
```

Add the key to the site's out-of-band `v4` Secret as `S3_ACCESS_KEY_ID` and
`S3_SECRET_ACCESS_KEY`, then set the stage 1 values:

```yaml
s3:
  endpoint: http://garage.garage.svc.cluster.local:3900 # in-cluster, plain HTTP
  publicEndpoint: https://garage.con2.fi # what browsers reach
  region: garage
  bucket: conikuvat
  forcePathStyle: true
```

Once per bucket, allow browser uploads from the site's origin (CORS) by running `npm run s3:setup`
with the same `S3_*` settings and `AUTH_URL=https://<hostname>` in the environment, for example
from a shell in a `node` pod, or locally against `https://garage.con2.fi` as the endpoint.

With the bucket set, new originals and every regenerated preview land in S3 while rows still on
the export keep being served from it; `mediaNfs` stays enabled until the migration below has run.

## Migrating media to S3

`src/bin/migrate-media-to-s3.ts` copies every original still on the export to its canonical key
in the bucket, repoints the row and queues a media job so the worker renders fresh previews into
S3; legacy files are never changed or deleted. It runs through `mediaTask` with the export mounted
read-only:

1. Values: `mediaTask: { enabled: true, runId: 1, script: src/bin/migrate-media-to-s3.ts, args: [], nfs: true }`;
   push. Read the tally at the end of `kubectl -n <ns> logs job/media-task-1`.
2. Values: `runId: 2`, `args: ["--apply"]`; push. Watch the worker drain the queue:
   `select status, count(*) from v4_media_job group by 1`. Rerunning is safe: an original already
   in the bucket with the same size is skipped.
3. Verify `select backend, count(*) from v4_media group by 1` shows no `fs`, and spot-check album
   pages.
4. Values: `mediaNfs.enabled: false`, `mediaTask.enabled: false`; delete `mediaNfs.server`/
   `mediaNfs.path` from the site values file; push.

## Resources

`resources.*` in values sets requests and limits per container. The defaults were sized from
production usage with headroom for one 100 MB upload decoding at up to 100 megapixels in the web
process, and `workerConcurrency` such decodes in the worker.

## Worker

The `worker` DaemonSet (image tag `<sha>-worker`) generates previews for uploaded photos. It shares
the ConfigMap, Secret and NFS mount with the web Deployment. Each node runs one worker process with
`workerConcurrency` conversions; a node that is down means one worker fewer rather than two on
another node competing for its cores. Any number of workers is safe: jobs are claimed with
`SKIP LOCKED`, a job whose process died is requeued after 15 minutes (and failed once out of
attempts), and the album thumbnail choice tolerates two jobs of one album finishing together.
The worker also runs on a cordoned node, and `kubectl drain --ignore-daemonsets` leaves it there
until the node shuts down; a job the reboot interrupts waits out those 15 minutes.
Each conversion needs about one CPU for libvips plus libaom's threads for AVIF and up to 400 MB for
a 100 megapixel input, which is what `resources.worker` is sized for.

## Media tasks

`mediaTask` runs one of the `src/bin` media scripts once as a Job with the worker image:
`script` names the script, `args` its arguments (every script is a dry run without `--apply`),
`nfs` mounts the export read-only, and `runId` names the Job, so bump it for every run. Set
`enabled: false` afterwards. A Job's pod template is immutable, so a push that changes the image
while the task is enabled fails the Helm upgrade with "field is immutable": bump `runId` in the
same push. Helm then deletes the running Job and starts the new one, which is fine for every
script here because all of them are rerunnable.

### Media backfill

The legacy migration copied media rows from the Django tables without opening the files: no file
size, and for camera portrait shots the original's dimensions in stored-pixel (landscape) order,
with previews that were rendered without applying the EXIF orientation tag.
`src/bin/backfill-media.ts` (the default `script`) inspects every row still lacking a size; it
fills sizes and displayed dimensions and queues a media job for each photo whose original carries
an orientation tag, which the worker then re-renders.

1. Values: `mediaTask.enabled: true`, `runId: 1`, `args: []`; push. Read the tally at the end
   of `kubectl -n <ns> logs job/media-task-1`: rows scanned should be about the site's media
   row count and rotated originals a fraction of the photos.
2. Values: `runId: 2`, `args: ["--apply"]`; push. Then watch the worker drain the queue:
   `select status, count(*) from v4_media_job group by 1`.
3. Rerunning is safe: a row is inspected once, and only rows whose file was missing come back.

### Refreshing capture times

Uploads before October 2026 took the first timestamp in the EXIF blob, which for a photo saved
from an editor is the export time rather than the capture time, so capture-time order shuffled
edited photos. `src/bin/refresh-taken-at.ts` re-reads every original with the fixed parser and
rewrites `taken_at` where it differs, bumping the albums touched so their cached pages re-sort.
`--album=/path` limits the pass to one album subtree, which is enough when only one
photographer's albums are affected; without it every original on the site is read once.

1. Values: `mediaTask.script: src/bin/refresh-taken-at.ts`, `enabled: true`, bump `runId`,
   `args: ["--album=/nexus-2026"]` (or `[]` for the whole site); push. The log lists every photo
   whose time would change.
2. Bump `runId`, add `"--apply"` to `args`; push.
3. Rerunning is safe: a photo whose stored time already matches its original is left alone.

## Moving top-level photos

Larppikuvat.fi keeps one top-level album per larp, with each photographer's photos in a subalbum
named after them. Photos uploaded straight into a top-level album break that. `moveTopLevelPhotos`
runs `src/bin/move-top-level-photos.ts` as a Job: for every top-level album holding photos it
creates a subalbum titled after the album's credited photographers, moves the photos, credits and
terms there (leaving redirects from the old photo paths) and keeps the album's other fields. An
album crediting no photographer is only warned about, as is one whose photographer subalbum
already exists. The Job needs no media mount: files never move.

1. Values: `moveTopLevelPhotos.enabled: true`, `runId: 1`, `args: []`; push. Read the plan in
   `kubectl -n larppikuvat-v4 logs job/move-top-level-photos-1`.
2. Values: `runId: 2`, `args: ["--apply"]`; push.
3. Rerunning is safe: an emptied top-level album is skipped. Set `enabled: false` afterwards, or
   leave it enabled and bump `runId` whenever photos land in a top-level album again.

The TLS Secret has the fixed name `tls-v4`, so the certificate survives a `hostname` change.
cert-manager derives the certificate's names from the Gateway listeners, so a hostname needs a
listener to be covered.

## History: hostname cutover and legacy Django admin (done 2026-09)

Until the v2 decommission, this chart also routed `/admin` and `/static` on the site hostname to
the legacy Django admin's Service in its own namespace via `legacy.namespace`/`legacy.service`/
`legacy.port` values and a ReferenceGrant created by the legacy manifests. That routing, and the
hostname cutover from `uusi.*` to the apex domain that preceded it, are both done; see git history
for the values and HTTPRoute rules involved.

## Deploy

```sh
helm upgrade --install v4 chart -n conikuvat-v4 -f chart/values-conikuvat.yaml \
  --set image.tag=<short sha> --wait --timeout 300s
```

CI does this on every push to `main`.
