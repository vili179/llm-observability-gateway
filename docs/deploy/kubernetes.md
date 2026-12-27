# Local Kubernetes

Runs two backends, MongoDB and Redis in a [kind](https://kind.sigs.k8s.io) cluster on one machine, with mock providers. It shows how the gateway behaves with several instances, during a rollout and after a crash. It is not a production setup: there is one node, MongoDB and Redis have one copy each and no password, and the dashboard is not included.

For one instance on one machine, the [Compose file](../../docker-compose.yml) is simpler and does the same. Kubernetes pays off when several copies have to be replaced without downtime.

## Run

You need Docker, `kind`, `kubectl` and `jq`.

```bash
deploy/k8s/up.sh
deploy/test/k8s-test.sh
```

The API is at <http://127.0.0.1:8081>. Its keys are in the Secret `backend-keys`. After a code change, run `up.sh` again. Delete everything:

```bash
kind delete cluster --name llm-obs
```

## What the test breaks

Three clients send requests all the time. The test fails if a single one gets no answer.

| Failure | What Kubernetes does | What to look at |
|---|---|---|
| A provider is down | Nothing. The pod that finds out tells the other one through Redis | `GET /api/providers` |
| A pod is deleted | Starts a new one | `kubectl get pods` |
| All pods are replaced | Starts a new pod before it stops an old one | `kubectl rollout status deployment/backend` |
| A new version crashes at startup | Restarts it, and keeps both old pods | `kubectl logs <pod>` names the wrong setting |
| A new version never becomes ready | Sends it no traffic, and does not restart it | `kubectl describe pod <pod>` shows the failed probe |
| MongoDB stops | Restarts nothing. Answers carry `persisted: false` and take about 2 seconds longer | `GET /api/ready` answers 503 |

The two broken versions are fixed with `kubectl rollout undo deployment/backend`. Add `--context kind-llm-obs --namespace llm-obs` to every command.

## Decisions

**Readiness does not check MongoDB.** The pods share one database. If readiness depended on it, an outage would remove every pod from the Service, although the gateway can still answer without it. With the probe on `/api/ready`, the last step of the test got no answers.

**A pod waits 5 seconds before it stops.** Kubernetes removes a pod from the Service and stops it at the same time, so new connections can still arrive for a moment. Without the wait, the test lost requests.

**Settings are part of the Deployment, not a ConfigMap.** A changed value then starts a rollout, and `rollout undo` brings the old value back.

**Redis runs without a volume and with one copy.** Its state is worthless after about a minute. The pods work alone while it restarts.

Files: [manifests and script](../../deploy/k8s), [test](../../deploy/test/k8s-test.sh).
