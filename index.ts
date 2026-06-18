// Copyright 2016-2025, Pulumi Corporation.  All rights reserved.

import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";

// Minikube does not implement services of type `LoadBalancer`; require the user to specify if we're
// running on minikube, and if so, create only services of type ClusterIP.
const config = new pulumi.Config();
const isMinikube = config.getBoolean("isMinikube");

//
// REDIS LEADER.
//

const redisLeaderLabels = { app: "redis-leader" };
const redisLeaderDeployment = new k8s.apps.v1.Deployment("redis-leader", {
    spec: {
        selector: { matchLabels: redisLeaderLabels },
        template: {
            metadata: { labels: redisLeaderLabels },
            spec: {
                containers: [
                    {
                        name: "redis-leader",
                        image: "redis",
                        resources: { requests: { cpu: "100m", memory: "100Mi" } },
                        ports: [{ containerPort: 6379, name: "redis" }],
                    },
                    {
                        name: "redis-exporter",
                        image: "oliver006/redis_exporter:v1.45.0",
                        args: ["--redis.addr=127.0.0.1:6379"],
                        ports: [{ containerPort: 9121, name: "metrics" }],
                    },
                ],
            },
        },
    },
});
const redisLeaderService = new k8s.core.v1.Service("redis-leader", {
    metadata: {
        name: "redis-leader",
        labels: redisLeaderLabels,
    },
    spec: {
        ports: [
            { name: "redis", port: 6379, targetPort: 6379 },
            { name: "metrics", port: 9121, targetPort: 9121 },
        ],
        selector: redisLeaderLabels,
    },
});

//
// REDIS REPLICA.
//

const redisReplicaLabels = { app: "redis-replica" };
const redisReplicaDeployment = new k8s.apps.v1.Deployment("redis-replica", {
    spec: {
        selector: { matchLabels: redisReplicaLabels },
        template: {
            metadata: { labels: redisReplicaLabels },
            spec: {
                containers: [
                    {
                        name: "replica",
                        image: "pulumi/guestbook-redis-replica",
                        resources: { requests: { cpu: "100m", memory: "100Mi" } },
                        // If your cluster config does not include a dns service, then to instead access an environment
                        // variable to find the leader's host, change `value: "dns"` to read `value: "env"`.
                        env: [{ name: "GET_HOSTS_FROM", value: "dns" }],
                        ports: [{ containerPort: 6379, name: "redis" }],
                    },
                    {
                        name: "redis-exporter",
                        image: "oliver006/redis_exporter:v1.45.0",
                        args: ["--redis.addr=127.0.0.1:6379"],
                        ports: [{ containerPort: 9121, name: "metrics" }],
                    },
                ],
            },
        },
    },
});
const redisReplicaService = new k8s.core.v1.Service("redis-replica", {
    metadata: {
        name: "redis-replica",
        labels: redisReplicaLabels,
    },
    spec: {
        ports: [
            { name: "redis", port: 6379, targetPort: 6379 },
            { name: "metrics", port: 9121, targetPort: 9121 },
        ],
        selector: redisReplicaLabels,
    },
});

//
// FRONTEND
//

const frontendLabels = { app: "frontend" };
const frontendDeployment = new k8s.apps.v1.Deployment("frontend", {
    spec: {
        selector: { matchLabels: frontendLabels },
        replicas: 3,
        template: {
            metadata: { labels: frontendLabels },
            spec: {
                containers: [
                    {
                        name: "frontend",
                        image: "pulumi/guestbook-php-redis",
                        resources: { requests: { cpu: "100m", memory: "100Mi" } },
                        // If your cluster config does not include a dns service, then to instead access an environment
                        // variable to find the master service's host, change `value: "dns"` to read `value: "env"`.
                        env: [{ name: "GET_HOSTS_FROM", value: "dns" /* value: "env"*/ }],
                        ports: [{ containerPort: 80, name: "http" }],
                    },
                ],
            },
        },
    },
});
const frontendService = new k8s.core.v1.Service("frontend", {
    metadata: {
        labels: frontendLabels,
        name: "frontend",
    },
    spec: {
        type: isMinikube ? "ClusterIP" : "LoadBalancer",
        ports: [
            { name: "http", port: 80, targetPort: 80 },
        ],
        selector: frontendLabels,
    },
});

const prometheusStack = new k8s.helm.v3.Release("kube-prometheus-stack", {
    chart: "kube-prometheus-stack",
    version: "45.6.0",
    repositoryOpts: { repo: "https://prometheus-community.github.io/helm-charts" },
    timeout: 300,
    values: {
        grafana: {
            enabled: true,
            adminUser: "admin",
            adminPassword: "admin",
            service: {
                type: isMinikube ? "NodePort" : "LoadBalancer",
                nodePort: isMinikube ? 30080 : undefined,
            },
            ingress: { enabled: false },
        },
        prometheus: {
            prometheusSpec: {
                serviceMonitorSelector: { matchLabels: { app: "guestbook-monitoring" } },
                serviceMonitorSelectorNilUsesHelmValues: false,
            },
        },
    },
});

const serviceMonitorLabels = { app: "guestbook-monitoring" };

new k8s.apiextensions.CustomResource("redis-leader-servicemonitor", {
    apiVersion: "monitoring.coreos.com/v1",
    kind: "ServiceMonitor",
    metadata: { name: "redis-leader-servicemonitor", labels: serviceMonitorLabels },
    spec: {
        selector: { matchLabels: redisLeaderLabels },
        endpoints: [{ port: "metrics", interval: "30s", path: "/metrics" }],
    },
}, { dependsOn: prometheusStack });

new k8s.apiextensions.CustomResource("redis-replica-servicemonitor", {
    apiVersion: "monitoring.coreos.com/v1",
    kind: "ServiceMonitor",
    metadata: { name: "redis-replica-servicemonitor", labels: serviceMonitorLabels },
    spec: {
        selector: { matchLabels: redisReplicaLabels },
        endpoints: [{ port: "metrics", interval: "30s", path: "/metrics" }],
    },
}, { dependsOn: prometheusStack });

const grafanaService = k8s.core.v1.Service.get(
    "grafana-service",
    pulumi.interpolate`${prometheusStack.status.namespace}/${prometheusStack.status.name}-grafana`,
    { dependsOn: prometheusStack },
);

const grafanaUrl = pulumi.all([grafanaService.status.loadBalancer.ingress, grafanaService.spec.ports]).apply(([ingress, ports]) => {
    const port = isMinikube ? ports[0].nodePort : ports[0].port;
    const host = isMinikube ? "localhost" : ingress?.[0]?.ip || ingress?.[0]?.hostname || "pending";
    return `http://${host}:${port}`;
});

export const frontendIp: pulumi.Output<string> = isMinikube
    ? frontendService.spec.clusterIP
    : frontendService.status.loadBalancer.ingress[0].ip;

export const grafanaAccessUrl = grafanaUrl;
export const grafanaAdminUsername = "admin";
export const grafanaAdminPassword = "admin";