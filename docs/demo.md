# Format-change demo in kind

The demo creates a dedicated `hooklarder-demo` kind cluster and installs the four services from the Helm chart.
It uses local, disposable MongoDB, JetStream and handler fixtures, plus randomly generated signing, encryption
and API credentials. No provider account or registry credentials are needed.

## Run

Install Docker, kind 0.33, Helm 4, kubectl, jq and OpenSSL. Use a POSIX shell from the repository root.
The script refuses to reuse an existing cluster named `hooklarder-demo` and uses its own kubeconfig file.

```sh
bash scripts/demo-kind.sh
```

It sends two signed events from the demonstration checkout provider. The first uses a numeric `amount`.
The second changes `amount` to a string. HookLarder first learns the original shape, then reports the
breaking field change with both values. Finally, the script queues a replay of the original event and
checks the handler received the identical body and stable event ID.

## Inspect

The script prints commands to use the dedicated kubeconfig, retrieve the generated operator token and port-forward
the web service. Open `http://127.0.0.1:31000/app/`, enter the token, and inspect the two retained events and the
format history. The replay appears in the original event's delivery timeline.

The temporary cluster remains available for inspection. When finished, remove the demo cluster with:

```sh
kind delete cluster --name hooklarder-demo
```

The Helm CI workflow runs the same demonstration against a separate namespace in its isolated kind cluster and
checks the breaking alert and replay automatically.
