# Backup, restore and upgrades

Back up MongoDB and JetStream together at a quiescent point. MongoDB contains encrypted original bodies,
delivery leases, attempts, deduplication records, baselines, alerts and saved replay sets. JetStream contains
queued delivery IDs and durable consumer positions. Preserve the original encryption key and source IDs,
signing secrets, retention and redaction settings. Keep the credentials in a separate encrypted secret backup.
Keep backup storage access-controlled and verify that its retention matches your data-retention obligations.

## Back up a Compose installation

Use a POSIX shell (Linux or WSL) with binary-safe redirection. Run from the installed repository directory.
Stop application services before collecting the two stores, so the provider receives an error and retries new
webhooks during maintenance. The following commands use the default `hooklarder` database and service names.

```sh
umask 077
backup_dir="$HOME/hooklarder-backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$backup_dir"
docker compose stop -t 90 intake api web courier
docker compose stop -t 90 nats
docker compose exec -T mongo sh -c 'mongodump --username hooklarder --password "$MONGO_APP_PASSWORD" --authenticationDatabase hooklarder --db hooklarder --archive --gzip' > "$backup_dir/mongo.archive.gz"
docker compose run --rm -T --no-deps --entrypoint tar nats -czf - -C /data . > "$backup_dir/nats.tar.gz"
(cd "$backup_dir" && sha256sum mongo.archive.gz nats.tar.gz > checksums.sha256)
docker compose up -d --wait
```

The MongoDB dump uses the existing application database user. The NATS archive is a cold copy of the
single-server Compose JetStream store. Store the matching pair, checksums and application/dependency version
information together. Archive the secret configuration separately. Do not copy an active JetStream volume.

## Restore into fresh storage

Choose an empty project name and install the same application, MongoDB major/feature compatibility version,
and NATS version. Verify the checksums. Supply the original encryption key and source configuration through
the environment or `.env` file, plus appropriate database and NATS credentials. For a rehearsal, point source
destinations at an isolated fixture handler before bringing up the courier, and keep the rehearsal ingress private.

```sh
backup_dir=/path/to/selected-backup
(cd "$backup_dir" && sha256sum -c checksums.sha256)
export INTAKE_HOST_PORT=13001 API_HOST_PORT=13002 WEB_HOST_PORT=13000
export HOOKLARDER_WEB_ORIGIN=http://localhost:13000
docker compose -p hooklarder-restore up -d --wait mongo
docker compose -p hooklarder-restore exec -T mongo sh -c 'mongorestore --username hooklarder --password "$MONGO_APP_PASSWORD" --authenticationDatabase hooklarder --nsInclude "hooklarder.*" --archive --gzip' < "$backup_dir/mongo.archive.gz"
docker compose -p hooklarder-restore run --rm -T --no-deps --entrypoint tar nats -xzf - -C /data < "$backup_dir/nats.tar.gz"
docker compose -p hooklarder-restore up -d --wait
```

Restore into empty volumes before starting NATS or the courier. Open the console on port 13000, verify
retained events and format history, and replay a retained event to your rehearsal handler to validate its
exact bytes. The courier resumes queued deliveries and expired delivery leases automatically. A handler may
receive a repeat after interruption, so deduplicate by the stable event ID.

The isolated `npm run test:backup` integration test rehearses this procedure with fresh Compose projects and
checks encrypted history, baseline and alert records, duplicate detection, in-flight JetStream work, unpublished
MongoDB events and byte-for-byte replay in the restored instance.

## Kubernetes

For externally managed MongoDB and JetStream, quiesce the application before taking coordinated store snapshots.
With KEDA, pause the courier ScaledObject at zero replicas using `autoscaling.keda.sh/paused-replicas: "0"`.
Scale intake, API and web deployments to zero and confirm that the application pods have terminated. Preserve
chart values and Secrets separately. Use [MongoDB backup tools](https://www.mongodb.com/docs/database-tools/mongodump/)
and [JetStream stream snapshots with consumer state](https://docs.nats.io/learn/backup-recovery/disaster-recovery)
or your storage provider's consistent backup facilities. Restore both stores before restarting HookLarder.
Remove the KEDA pause annotation and restore the original replica counts when verification succeeds.

## Upgrades and rollback

1. Record the current image digest, chart values, dependency versions and secret configuration.
2. Take and verify a coordinated backup using the procedure above. Rehearse on a separate instance.
3. Review release notes and dependency upgrade compatibility before changing versions. Upgrade the application
   and data stores in separate maintenance steps so that you can identify any failed migration.
4. For Compose, build the selected release version or pull its verified image, then start the services with
   `docker compose up -d --wait`. For Helm, install the selected chart and image digest using
   `helm upgrade --install hooklarder <chart> -f values.yaml --wait --timeout 5m` in the existing namespace.
5. Verify webhook acknowledgement, retained history, format alerts and a controlled replay. Resume ingress
   and autoscaling after the target instance is healthy.
6. If an upgrade fails after changing stored data, stop the application, restore the coordinated backup into
   fresh storage using the previous version, and verify the restored instance before switching traffic.
