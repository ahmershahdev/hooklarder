# HookLarder replay

The task starts a new run of a saved HookLarder webhook set and waits for actual handler outcomes. Empty sets,
expired or skipped events, unsuccessful handler attempts, and timeouts fail the TaskRun. A TaskRun UID is used
as the idempotency key so step retries reuse the run.

Install on Tekton Pipelines 1.19.0 or a compatible later version:

```sh
kubectl apply -f https://raw.githubusercontent.com/ahmershahdev/hooklarder/v1.0.1/tekton/hooklarder-replay/hooklarder-replay.yaml
```

Supply a `hooklarder-api` Secret containing the operator token under key `token` in the TaskRun namespace.
The `image`, `api-url`, and `saved-set-id` parameters are required. Choose an image from the signed release
or load the public release archive into kind. Optional parameters select an alternative Secret or key and the
maximum replay wait in seconds (default 1800). Use a TaskRun timeout longer than the replay wait.

See the [TaskRun example and API instructions](https://github.com/ahmershahdev/hooklarder#replay-a-saved-set).
The [changelog](https://github.com/ahmershahdev/hooklarder/blob/main/CHANGELOG.md) and
[release verification instructions](https://github.com/ahmershahdev/hooklarder#container-image-releases) describe
the compatible signed images and installation artifacts.
