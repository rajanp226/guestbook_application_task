[![Deploy this example with Pulumi](https://www.pulumi.com/images/deploy-with-pulumi/dark.svg)](https://app.pulumi.com/new?template=https://github.com/pulumi/examples/blob/master/kubernetes-ts-guestbook/simple/README.md#gh-light-mode-only)
[![Deploy this example with Pulumi](https://get.pulumi.com/new/button-light.svg)](https://app.pulumi.com/new?template=https://github.com/pulumi/examples/blob/master/kubernetes-ts-guestbook/simple/README.md#gh-dark-mode-only)

# Kubernetes Guestbook (Simple Variant)

A version of the [Kubernetes Guestbook](https://kubernetes.io/docs/tutorials/stateless-application/guestbook/)
application using Pulumi.

This is a straight port of the original YAML, and doesn't highlight advantages of using real languages. For an example
using abstraction to cut down on boilerplate, please see the [variant using components](../components),
also in this repo. It provisions the same set of resources.

## Running the App

Follow the steps in [Pulumi Installation](https://www.pulumi.com/docs/get-started/install/) and [Kubernetes Setup](https://www.pulumi.com/docs/intro/cloud-providers/kubernetes/setup/) to get Pulumi working with Kubernetes.

Install dependencies:

```sh
npm install
```

Create a new stack:

```sh
$ pulumi stack init
Enter a stack name: testbook
```

This example will attempt to expose the Guestbook application to the Internet with a `Service` of
type `LoadBalancer`. Since minikube does not support `LoadBalancer`, the Guestbook application
already knows to use type `ClusterIP` instead; all you need to do is to tell it whether you're
deploying to minikube:

```sh
pulumi config set isMinikube <value>
```

Perform the deployment:

```sh
$ pulumi up
Updating stack 'testbook'
Performing changes:

     Type                                                   Name                          Status
 +   pulumi:pulumi:Stack                                    guestbook-testbook            created
 +   ├─ kubernetes:helm.sh/v3:Release                       kube-prometheus-stack         created
 +   ├─ kubernetes:apps/v1:Deployment                       redis-leader                  created
 +   ├─ kubernetes:apps/v1:Deployment                       frontend                      created
 +   ├─ kubernetes:apps/v1:Deployment                       redis-replica                 created
 +   ├─ kubernetes:monitoring.coreos.com/v1:ServiceMonitor  redis-leader-servicemonitor   created
 +   ├─ kubernetes:monitoring.coreos.com/v1:ServiceMonitor  redis-replica-servicemonitor  created
 +   ├─ kubernetes:core/v1:Service                          redis-leader                  created
 +   ├─ kubernetes:core/v1:Service                          redis-replica                 created
 +   └─ kubernetes:core/v1:Service                          frontend                      created

---outputs:---
frontendIp          : "10.100.200.198"
grafanaAccessUrl     : "http://localhost:30080"
grafanaAdminUsername : "admin"
grafanaAdminPassword : "admin"

info: 10 changes performed:
    + 10 resources created
Update duration: 2m15s
```

And finally - open the application in your browser to see the running application. If you're running
macOS you can simply run:

```sh
open $(pulumi stack output frontendIp)
```

On minikube, `frontendIp` is a cluster-internal `ClusterIP`, not reachable directly from your
browser — see the port-forward note at the bottom of this section.

## Monitoring

This example deploys Prometheus and Grafana (via the `kube-prometheus-stack` Helm chart) alongside
the Guestbook app.

- Prometheus scrapes Redis metrics from `redis-leader` and `redis-replica` via a `redis_exporter`
  sidecar on each pod, discovered through a `ServiceMonitor` per Service.
- The frontend (`pulumi/guestbook-php-redis`) does not expose a native Prometheus `/metrics`
  endpoint, so it is **not** scraped directly. Its pod health, CPU, and memory are covered by
  `kube-state-metrics` and cAdvisor, both bundled in the chart, with no extra ServiceMonitor needed.
- Grafana is exposed as a `LoadBalancer` service by default, or as a `NodePort` (`30080`) on
  Minikube.

**Important:** each Redis `Service` is given explicit `metadata.labels` that match the
`ServiceMonitor`'s `selector.matchLabels`. Without this, the Prometheus Operator cannot match the
`ServiceMonitor` to its target `Service`, silently falls back to a broader match, and ends up
scraping every Service in the namespace under the wrong job name. If you rename or restructure the
Redis Services, make sure their labels and the corresponding `ServiceMonitor` selectors stay in
sync.

### Accessing Grafana

After `pulumi up`, view the Grafana access details from stack outputs:

```sh
pulumi stack output grafanaAccessUrl
pulumi stack output grafanaAdminUsername
pulumi stack output grafanaAdminPassword
```

Default Grafana credentials:

- Username: `admin`
- Password: `admin`

If you deploy to Minikube, Grafana is reachable on NodePort `30080`. In practice, hitting
`http://<minikube-ip>:30080` directly from a host browser does not always work depending on your
minikube driver and OS networking (this is a known rough edge with Docker-driver minikube on
Windows/macOS). The reliable option is to port-forward instead:

```sh
kubectl get svc -A | grep grafana   # find the exact Service name/namespace
kubectl port-forward -n <namespace> svc/<grafana-service-name> 3000:80
```

Then open `http://localhost:3000` and log in with the credentials above.

### Verify Prometheus scraping

First confirm the `ServiceMonitor` resources exist:

```sh
kubectl get servicemonitors
```

Then port-forward to the Prometheus server itself and check the Targets page:

```sh
kubectl get svc -A | grep prometheus   # find the Prometheus server Service
kubectl port-forward -n <namespace> svc/<prometheus-service-name> 9090:9090
```

Open `http://localhost:9090/targets` and look for:

- `serviceMonitor/<namespace>/redis-leader-servicemonitor/0` — should show **1/1 up**
- `serviceMonitor/<namespace>/redis-replica-servicemonitor/0` — should show **1/1 up**

Each pool should contain exactly one target (the corresponding Redis pod's exporter on port
`9121`), with `State: UP` and no `Error`. If a pool instead shows many unrelated targets bucketed
under it, that's the label-mismatch failure mode described above — check that the Service's
labels match the ServiceMonitor's `selector.matchLabels`.

To confirm metric data is actually flowing (not just that the scrape succeeded), run the following
in the Prometheus Graph tab or Grafana's Explore view:

```
redis_connected_clients
```

You should see one time series per Redis pod with non-zero values.

> _Note_: minikube does not support type `LoadBalancer`; if you are deploying to minikube, make sure
> to run `kubectl port-forward svc/frontend 8080:80` to forward the cluster port to the local
> machine and access the service via `localhost:8080`.

![Guestbook in browser](./imgs/guestbook.png)