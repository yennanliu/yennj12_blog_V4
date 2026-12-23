---
title: "Kubernetes Autoscaling Complete Guide (Part 4): Monitoring, Alerting & Threshold Tuning"
date: 2025-11-09T18:00:00+08:00
draft: false
weight: 4
authors: ["yen"]
categories: ["all", "engineering", "infrastructure"]
tags: ["Kubernetes", "Monitoring", "Prometheus", "Grafana", "EKS", "Observability", "Metrics", "DevOps"]
description: "See and tune autoscaling on EKS: Prometheus and Grafana via CDK, HPA-specific dashboards, AlertManager rules for thrashing and capacity, and threshold tuning."
readTime: "30 min"
series: ["kubernetes-autoscaling-complete-guide"]
---

> Versions, APIs and prices in this guide are as of 2025-11 (the post date); Kubernetes, Karpenter, KEDA and the AWS services change frequently — verify against the current docs.

## Series Overview

This is **Part 4** of the Kubernetes Autoscaling Complete Guide series:

- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Application-level autoscaling theory
- **[Part 2: Cluster Autoscaling & Cloud Providers](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Infrastructure-level autoscaling
- **[Part 3: Hands-On HPA Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)** - Practical implementation with Apache-PHP
- **Part 4 (This Post)**: Monitoring, Alerting & Threshold Tuning - Production observability

---

Building on the HPA demo from Part 3, this guide implements a complete monitoring and alerting stack for your EKS cluster. We'll deploy Prometheus for metrics collection, Grafana for visualization, AlertManager for notifications, and establish best practices for threshold tuning.

## What We'll Build

```
┌──────────────────────────────────────────────────────────────────────┐
│                  MONITORING ARCHITECTURE                            │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │                    DATA COLLECTION LAYER                       │ │
│  │                                                                 │ │
│  │  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐      │ │
│  │  │  Metrics │  │   Node   │  │   kube   │  │   HPA    │      │ │
│  │  │  Server  │  │ Exporter │  │  state   │  │  metrics │      │ │
│  │  │          │  │          │  │  metrics │  │          │      │ │
│  │  └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘      │ │
│  │       │             │             │             │             │ │
│  │       └─────────────┴─────────────┴─────────────┘             │ │
│  │                            ↓                                   │ │
│  └────────────────────────────────────────────────────────────────┘ │
│                               ↓                                      │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │                  PROMETHEUS (Storage & Queries)                │ │
│  │                                                                 │ │
│  │  • Time-series database                                        │ │
│  │  • PromQL query engine                                         │ │
│  │  • Service discovery                                            │ │
│  │  • Recording rules                                              │ │
│  └────────────┬───────────────────────┬──────────────────────────┘ │
│               │                       │                             │
│               ↓                       ↓                             │
│  ┌────────────────────────┐  ┌──────────────────────────────────┐ │
│  │    ALERTMANAGER        │  │          GRAFANA                 │ │
│  │                        │  │                                   │ │
│  │  • Alert routing       │  │  • Dashboards                    │ │
│  │  • Grouping            │  │  • Data sources                  │ │
│  │  • Deduplication       │  │  • Annotations                   │ │
│  │  • Silencing           │  │  • Variables                     │ │
│  └────┬───────────────────┘  └──────────────────────────────────┘ │
│       │                                                             │
│       ↓                                                             │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │               NOTIFICATION CHANNELS                            │ │
│  │                                                                 │ │
│  │  Email  │  Slack  │  PagerDuty  │  OpsGenie  │  Webhook       │ │
│  └────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
```

## Prerequisites

Starting from the Part 3 setup, ensure you have:

```bash
# EKS cluster from Part 3 running
kubectl get nodes

# Helm installed
helm version

# kubectl configured
kubectl config current-context

# Part 3 application deployed
kubectl get deployment php-apache
kubectl get hpa php-apache-hpa
```

## Part 1: Prometheus Stack Setup

### Option A: Using kube-prometheus-stack (Recommended)

The `kube-prometheus-stack` includes Prometheus, Grafana, AlertManager, and exporters in one package.

#### Step 1: Update CDK Stack

First create the namespace and a Grafana admin secret, so no password ends up in the CDK code or the CloudFormation template:

```bash
kubectl create namespace monitoring
kubectl create secret generic grafana-admin -n monitoring \
  --from-literal=admin-user=admin \
  --from-literal=admin-password="$(openssl rand -base64 24)"
```

Then add the Prometheus stack to `lib/eks-hpa-demo-stack.ts`. The Part 3 cluster has no storage driver, so the EBS CSI add-on and a `gp3` StorageClass come first:

```typescript
import * as cdk from 'aws-cdk-lib';
import * as eks from 'aws-cdk-lib/aws-eks';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

export class EksHpaDemoStack extends cdk.Stack {
  public readonly cluster: eks.Cluster;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ... existing VPC, cluster and nodeGroup code from Part 3 ...

    // EBS CSI driver, with its IAM role supplied through EKS Pod Identity
    const podIdentityAgent = new eks.CfnAddon(this, 'PodIdentityAgent', {
      clusterName: this.cluster.clusterName,
      addonName: 'eks-pod-identity-agent',
    });

    const ebsCsiRole = new iam.Role(this, 'EbsCsiRole', {
      assumedBy: new iam.SessionTagsPrincipal(
        new iam.ServicePrincipal('pods.eks.amazonaws.com'),
      ),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonEBSCSIDriverPolicy'),
      ],
    });

    const ebsCsiAddon = new eks.CfnAddon(this, 'EbsCsiDriver', {
      clusterName: this.cluster.clusterName,
      addonName: 'aws-ebs-csi-driver',
      podIdentityAssociations: [
        { serviceAccount: 'ebs-csi-controller-sa', roleArn: ebsCsiRole.roleArn },
      ],
    });
    ebsCsiAddon.node.addDependency(nodeGroup, podIdentityAgent);

    const gp3StorageClass = this.cluster.addManifest('gp3-storage-class', {
      apiVersion: 'storage.k8s.io/v1',
      kind: 'StorageClass',
      metadata: { name: 'gp3' },
      provisioner: 'ebs.csi.aws.com',
      parameters: { type: 'gp3', encrypted: 'true' },
      volumeBindingMode: 'WaitForFirstConsumer', // Create the volume in the pod's AZ
      allowVolumeExpansion: true,
    });

    // Install kube-prometheus-stack using Helm
    const prometheusStack = this.cluster.addHelmChart('PrometheusStack', {
      chart: 'kube-prometheus-stack',
      repository: 'https://prometheus-community.github.io/helm-charts',
      namespace: 'monitoring',
      release: 'prometheus',
      version: '79.12.0', // Check for latest version
      wait: true,
      timeout: cdk.Duration.minutes(15),

      values: {
        // Prometheus configuration
        prometheus: {
          prometheusSpec: {
            // Retention period
            retention: '30d',
            retentionSize: '40GB', // Below the 50Gi volume: the WAL needs room too

            // Storage
            storageSpec: {
              volumeClaimTemplate: {
                spec: {
                  accessModes: ['ReadWriteOnce'],
                  resources: {
                    requests: {
                      storage: '50Gi',
                    },
                  },
                  storageClassName: 'gp3', // AWS EBS gp3
                },
              },
            },

            // Resource limits
            resources: {
              requests: {
                cpu: '500m',
                memory: '2Gi',
              },
              limits: {
                cpu: '2000m',
                memory: '4Gi',
              },
            },

            // Service monitors to scrape
            serviceMonitorSelectorNilUsesHelmValues: false,
            podMonitorSelectorNilUsesHelmValues: false,

            // Additional scrape configs
            additionalScrapeConfigs: [
              {
                job_name: 'kubernetes-pods',
                kubernetes_sd_configs: [
                  {
                    role: 'pod',
                  },
                ],
                relabel_configs: [
                  {
                    source_labels: ['__meta_kubernetes_pod_annotation_prometheus_io_scrape'],
                    action: 'keep',
                    regex: 'true',
                  },
                  {
                    source_labels: ['__meta_kubernetes_pod_annotation_prometheus_io_path'],
                    action: 'replace',
                    target_label: '__metrics_path__',
                    regex: '(.+)',
                  },
                  {
                    source_labels: ['__address__', '__meta_kubernetes_pod_annotation_prometheus_io_port'],
                    action: 'replace',
                    regex: '([^:]+)(?::\\d+)?;(\\d+)',
                    replacement: '$1:$2',
                    target_label: '__address__',
                  },
                  {
                    source_labels: ['__meta_kubernetes_namespace'],
                    action: 'replace',
                    target_label: 'namespace',
                  },
                  {
                    source_labels: ['__meta_kubernetes_pod_name'],
                    action: 'replace',
                    target_label: 'pod',
                  },
                ],
              },
            ],
          },

          // Service configuration
          service: {
            type: 'ClusterIP', // Prometheus has no authentication; use port-forward
          },
        },

        // Grafana configuration
        grafana: {
          enabled: true,
          admin: {
            existingSecret: 'grafana-admin',
            userKey: 'admin-user',
            passwordKey: 'admin-password',
          },

          persistence: {
            enabled: true,
            storageClassName: 'gp3',
            size: '10Gi',
          },

          resources: {
            requests: {
              cpu: '250m',
              memory: '512Mi',
            },
            limits: {
              cpu: '500m',
              memory: '1Gi',
            },
          },

          service: {
            type: 'ClusterIP', // Expose through an ingress with TLS and SSO if needed
          },

          // The chart already provisions the Prometheus data source as the default.
          // Declaring a second default data source here stops Grafana from starting.

          // Default dashboards
          defaultDashboardsEnabled: true,
          defaultDashboardsTimezone: 'UTC',
        },

        // AlertManager configuration
        alertmanager: {
          enabled: true,

          alertmanagerSpec: {
            storage: {
              volumeClaimTemplate: {
                spec: {
                  accessModes: ['ReadWriteOnce'],
                  resources: {
                    requests: {
                      storage: '10Gi',
                    },
                  },
                  storageClassName: 'gp3',
                },
              },
            },

            resources: {
              requests: {
                cpu: '100m',
                memory: '256Mi',
              },
              limits: {
                cpu: '200m',
                memory: '512Mi',
              },
            },
          },

          config: {
            global: {
              resolve_timeout: '5m',
            },
            route: {
              group_by: ['alertname', 'cluster', 'service'],
              group_wait: '10s',
              group_interval: '5m',
              repeat_interval: '12h',
              receiver: 'default',
              routes: [
                {
                  match: {
                    alertname: 'Watchdog',
                  },
                  receiver: 'null',
                },
                {
                  match: {
                    severity: 'critical',
                  },
                  receiver: 'critical',
                },
                {
                  match: {
                    severity: 'warning',
                  },
                  receiver: 'warning',
                },
              ],
            },
            receivers: [
              {
                name: 'null',
              },
              {
                name: 'default',
                // Configure in next section
              },
              {
                name: 'critical',
                // Configure in next section
              },
              {
                name: 'warning',
                // Configure in next section
              },
            ],
          },
        },

        // Node exporter (collects node metrics)
        nodeExporter: {
          enabled: true,
        },

        // Kube-state-metrics (K8s object metrics)
        kubeStateMetrics: {
          enabled: true,
        },

        // EKS does not expose these control-plane targets; scraping them only creates false alerts
        kubeControllerManager: { enabled: false },
        kubeScheduler: { enabled: false },
        kubeEtcd: { enabled: false },

        // Prometheus operator
        prometheusOperator: {
          resources: {
            requests: {
              cpu: '200m',
              memory: '256Mi',
            },
            limits: {
              cpu: '500m',
              memory: '512Mi',
            },
          },
        },
      },
    });

    prometheusStack.node.addDependency(ebsCsiAddon, gp3StorageClass);

    // Output monitoring URLs
    new cdk.CfnOutput(this, 'PrometheusURL', {
      value: 'http://prometheus-kube-prometheus-prometheus.monitoring:9090',
      description: 'Prometheus internal URL',
    });

    new cdk.CfnOutput(this, 'GrafanaURL', {
      value: 'Access via: kubectl port-forward -n monitoring svc/prometheus-grafana 3000:80',
      description: 'Grafana port-forward command',
    });

    new cdk.CfnOutput(this, 'AlertManagerURL', {
      value: 'http://prometheus-kube-prometheus-alertmanager.monitoring:9093',
      description: 'AlertManager internal URL',
    });
  }
}
```

#### Step 2: Deploy Updated Stack

```bash
cd cdk

# Deploy monitoring stack (same context values as in Part 3)
cdk deploy -c adminArn=$ADMIN_ARN -c adminCidr=$ADMIN_CIDR

# Wait for Helm chart installation (takes 5-10 minutes)

# Verify installation
kubectl get pods -n monitoring

# Expected output:
# NAME                                                     READY   STATUS    RESTARTS   AGE
# alertmanager-prometheus-kube-prometheus-alertmanager-0   2/2     Running   0          5m
# prometheus-grafana-xxx                                   3/3     Running   0          5m
# prometheus-kube-prometheus-operator-xxx                  1/1     Running   0          5m
# prometheus-kube-state-metrics-xxx                        1/1     Running   0          5m
# prometheus-prometheus-node-exporter-xxx                  1/1     Running   0          5m
# prometheus-prometheus-kube-prometheus-prometheus-0       2/2     Running   0          5m
```

### Option B: Manual Helm Installation

If you prefer manual installation (the cluster still needs a default StorageClass backed by a CSI driver):

```bash
# Add Prometheus community Helm repository
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update

# Create the monitoring namespace and the grafana-admin secret as in Option A, then
# install kube-prometheus-stack
helm install prometheus prometheus-community/kube-prometheus-stack \
  --namespace monitoring \
  --set prometheus.prometheusSpec.retention=30d \
  --set prometheus.prometheusSpec.storageSpec.volumeClaimTemplate.spec.resources.requests.storage=50Gi \
  --set grafana.admin.existingSecret=grafana-admin \
  --set grafana.persistence.enabled=true \
  --set grafana.persistence.size=10Gi \
  --wait

# Verify installation
kubectl get pods -n monitoring
kubectl get svc -n monitoring
```

## Part 2: Accessing Monitoring Tools

### Access Grafana

```bash
# Method 1: Port forwarding (recommended for testing)
kubectl port-forward -n monitoring svc/prometheus-grafana 3000:80

# Access at: http://localhost:3000
# Username: admin
# Password:
kubectl get secret grafana-admin -n monitoring -o jsonpath='{.data.admin-password}' | base64 -d
```

### Access Prometheus

```bash
# Port forward Prometheus
kubectl port-forward -n monitoring svc/prometheus-kube-prometheus-prometheus 9090:9090

# Access at: http://localhost:9090

# Query examples:
# - up{job="kubelet"}
# - kube_pod_container_resource_requests{resource="cpu"}  (the _cpu_cores metric was removed in kube-state-metrics v2.0)
# - rate(container_cpu_usage_seconds_total[5m])
```

### Access AlertManager

```bash
# Port forward AlertManager
kubectl port-forward -n monitoring svc/prometheus-kube-prometheus-alertmanager 9093:9093

# Access at: http://localhost:9093
```

## Part 3: HPA-Specific Monitoring

### Create ServiceMonitor for PHP-Apache

This applies to applications that expose Prometheus metrics. The `hpa-example` image does not, so skip it for the demo: its target would show as down. HPA replicas, CPU and memory come from kube-state-metrics and cAdvisor and need no ServiceMonitor.

Create `k8s/servicemonitor.yaml`:

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: php-apache-monitor
  namespace: default
  labels:
    app: php-apache
    release: prometheus  # Must match Prometheus release name
spec:
  selector:
    matchLabels:
      app: php-apache
  endpoints:
  - port: http
    interval: 15s
    path: /metrics

  namespaceSelector:
    matchNames:
    - default
```

### Create PrometheusRule for HPA Alerts

Create `k8s/prometheus-rules.yaml`:

`ScalingLimited=true` is deliberately not alerted on: it is the normal state whenever an HPA sits at `minReplicas` or `maxReplicas`. `HPAMaxedOut` covers the case that matters.

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: hpa-alerts
  namespace: monitoring
  labels:
    release: prometheus  # Must match Prometheus release name
spec:
  groups:
  - name: hpa-autoscaling
    interval: 30s
    rules:
    # Alert when HPA is at maximum replicas
    - alert: HPAMaxedOut
      expr: |
        kube_horizontalpodautoscaler_status_current_replicas{namespace="default"}
        >=
        kube_horizontalpodautoscaler_spec_max_replicas{namespace="default"}
      for: 5m
      labels:
        severity: warning
        component: hpa
      annotations:
        summary: "HPA {{ $labels.horizontalpodautoscaler }} at maximum capacity"
        description: "HPA {{ $labels.horizontalpodautoscaler }} in namespace {{ $labels.namespace }} has been at maximum replicas ({{ $value }}) for more than 5 minutes. Consider increasing maxReplicas or adding more nodes."

    # Alert when HPA cannot scale
    - alert: HPAUnableToScale
      expr: |
        kube_horizontalpodautoscaler_status_condition{condition="AbleToScale",status="false"} == 1
      for: 10m
      labels:
        severity: warning
        component: hpa
      annotations:
        summary: "HPA {{ $labels.horizontalpodautoscaler }} unable to scale"
        description: "HPA {{ $labels.horizontalpodautoscaler }} has been unable to scale for 10 minutes. The controller cannot read or update the target's scale; check that scaleTargetRef exists."

    # Alert when HPA cannot fetch metrics
    - alert: HPAMetricsUnavailable
      expr: |
        kube_horizontalpodautoscaler_status_condition{condition="ScalingActive",status="false"} == 1
      for: 5m
      labels:
        severity: critical
        component: hpa
      annotations:
        summary: "HPA {{ $labels.horizontalpodautoscaler }} metrics unavailable"
        description: "HPA {{ $labels.horizontalpodautoscaler }} cannot fetch metrics. Check Metrics Server status."

    # Alert on rapid scaling activity (thrashing)
    - alert: HPAScalingThrashing
      expr: |
        changes(kube_horizontalpodautoscaler_status_current_replicas[15m]) > 6
      for: 30m
      labels:
        severity: warning
        component: hpa
      annotations:
        summary: "HPA {{ $labels.horizontalpodautoscaler }} scaling too frequently"
        description: "HPA is scaling up/down frequently ({{ $value }} changes in 15 minutes), indicating possible threshold misconfiguration or unstable load."

    # Alert when CPU usage is consistently high
    - alert: HighCPUUsageBeforeScaling
      expr: |
        (
          sum(rate(container_cpu_usage_seconds_total{namespace="default",pod=~"php-apache.*",container!=""}[5m])) by (pod)
          /
          sum(kube_pod_container_resource_requests{namespace="default",pod=~"php-apache.*",resource="cpu"}) by (pod)
        ) > 0.9
      for: 3m
      labels:
        severity: warning
        component: application
      annotations:
        summary: "Pod {{ $labels.pod }} CPU usage very high"
        description: "CPU usage is at {{ $value | humanizePercentage }} of requested resources. Scaling may be delayed."

    # Alert when memory usage is high
    - alert: HighMemoryUsage
      expr: |
        (
          sum(container_memory_working_set_bytes{namespace="default",pod=~"php-apache.*",container!=""}) by (pod)
          /
          sum(kube_pod_container_resource_limits{namespace="default",pod=~"php-apache.*",resource="memory"}) by (pod)
        ) > 0.9
      for: 5m
      labels:
        severity: warning
        component: application
      annotations:
        summary: "Pod {{ $labels.pod }} memory usage critical"
        description: "Memory usage is at {{ $value | humanizePercentage }} of limits. Pod may be OOMKilled."

    # Alert when pods are pending (cannot be scheduled)
    - alert: PodsPendingScheduling
      expr: |
        sum(kube_pod_status_phase{namespace="default",pod=~"php-apache.*",phase="Pending"}) > 0
      for: 10m
      labels:
        severity: critical
        component: scheduler
      annotations:
        summary: "{{ $value }} php-apache pods pending scheduling"
        description: "Pods cannot be scheduled. Check node resources and node autoscaler status."

  - name: cluster-resources
    interval: 30s
    rules:
    # Alert when cluster CPU is near capacity
    - alert: ClusterCPUPressure
      expr: |
        sum(kube_pod_container_resource_requests{resource="cpu"})
        /
        sum(kube_node_status_allocatable{resource="cpu"})
        > 0.85
      for: 5m
      labels:
        severity: warning
        component: cluster
      annotations:
        summary: "Cluster CPU capacity low"
        description: "{{ $value | humanizePercentage }} of allocatable CPU is already requested. Consider adding nodes or a node autoscaler."

    # Alert when cluster memory is near capacity
    - alert: ClusterMemoryPressure
      expr: |
        sum(kube_pod_container_resource_requests{resource="memory"})
        /
        sum(kube_node_status_allocatable{resource="memory"})
        > 0.85
      for: 5m
      labels:
        severity: warning
        component: cluster
      annotations:
        summary: "Cluster memory capacity low"
        description: "{{ $value | humanizePercentage }} of allocatable memory is already requested."

    # Alert on node not ready
    - alert: NodeNotReady
      expr: |
        kube_node_status_condition{condition="Ready",status="true"} == 0
      for: 5m
      labels:
        severity: critical
        component: node
      annotations:
        summary: "Node {{ $labels.node }} not ready"
        description: "Node has been not ready for 5 minutes."
```

Apply the monitoring configurations:

```bash
kubectl apply -f k8s/prometheus-rules.yaml

# Verify PrometheusRule is loaded
kubectl get prometheusrule -n monitoring

# Check if rules are active in Prometheus
# Port forward and visit: http://localhost:9090/rules
```

## Part 4: Custom Grafana Dashboards

### Dashboard 1: HPA Overview

Create `grafana-dashboards/hpa-overview.json`. The outer `dashboard` key is the format of Grafana's HTTP API (`POST /api/dashboards/db`); drop it if you paste the JSON into the import dialog.

```json
{
  "dashboard": {
    "title": "HPA Autoscaling Overview",
    "tags": ["kubernetes", "hpa", "autoscaling"],
    "timezone": "browser",
    "panels": [
      {
        "title": "Current vs Desired Replicas",
        "type": "timeseries",
        "gridPos": {"h": 8, "w": 12, "x": 0, "y": 0},
        "targets": [
          {
            "expr": "kube_horizontalpodautoscaler_status_current_replicas{namespace=\"default\",horizontalpodautoscaler=\"php-apache-hpa\"}",
            "legendFormat": "Current Replicas",
            "refId": "A"
          },
          {
            "expr": "kube_horizontalpodautoscaler_status_desired_replicas{namespace=\"default\",horizontalpodautoscaler=\"php-apache-hpa\"}",
            "legendFormat": "Desired Replicas",
            "refId": "B"
          },
          {
            "expr": "kube_horizontalpodautoscaler_spec_min_replicas{namespace=\"default\",horizontalpodautoscaler=\"php-apache-hpa\"}",
            "legendFormat": "Min Replicas",
            "refId": "C"
          },
          {
            "expr": "kube_horizontalpodautoscaler_spec_max_replicas{namespace=\"default\",horizontalpodautoscaler=\"php-apache-hpa\"}",
            "legendFormat": "Max Replicas",
            "refId": "D"
          }
        ],
        "fieldConfig": {
          "defaults": {
            "unit": "short",
            "min": 0
          }
        }
      },
      {
        "title": "CPU Utilization vs Target",
        "type": "timeseries",
        "gridPos": {"h": 8, "w": 12, "x": 12, "y": 0},
        "targets": [
          {
            "expr": "sum(rate(container_cpu_usage_seconds_total{namespace=\"default\",pod=~\"php-apache.*\",container!=\"\"}[5m])) by (pod) / sum(kube_pod_container_resource_requests{namespace=\"default\",pod=~\"php-apache.*\",resource=\"cpu\"}) by (pod) * 100",
            "legendFormat": "{{ pod }} CPU %",
            "refId": "A"
          },
          {
            "expr": "kube_horizontalpodautoscaler_spec_target_metric{namespace=\"default\",horizontalpodautoscaler=\"php-apache-hpa\"}",
            "legendFormat": "HPA Target (%)",
            "refId": "B"
          }
        ],
        "fieldConfig": {
          "defaults": {
            "unit": "percent",
            "min": 0
          }
        }
      },
      {
        "title": "Scaling Events Timeline",
        "type": "table",
        "gridPos": {"h": 8, "w": 24, "x": 0, "y": 8},
        "targets": [
          {
            "expr": "changes(kube_horizontalpodautoscaler_status_current_replicas{namespace=\"default\",horizontalpodautoscaler=\"php-apache-hpa\"}[1h]) > 0",
            "format": "table",
            "instant": true
          }
        ]
      },
      {
        "title": "Pod Count by Status",
        "type": "stat",
        "gridPos": {"h": 4, "w": 6, "x": 0, "y": 16},
        "targets": [
          {
            "expr": "count(kube_pod_info{namespace=\"default\",pod=~\"php-apache.*\"})",
            "legendFormat": "Total Pods"
          }
        ],
        "fieldConfig": {
          "defaults": {
            "color": {"mode": "thresholds"},
            "thresholds": {
              "mode": "absolute",
              "steps": [
                {"value": null, "color": "green"},
                {"value": 8, "color": "yellow"},
                {"value": 10, "color": "red"}
              ]
            }
          }
        }
      }
    ],
    "refresh": "30s",
    "time": {
      "from": "now-1h",
      "to": "now"
    }
  }
}
```

### Dashboard 2: Resource Utilization

Create comprehensive resource monitoring dashboard:

```bash
# Download pre-built Kubernetes dashboards
# Dashboard ID 15757 - Kubernetes / Views / Global
# Dashboard ID 15760 - Kubernetes / Views / Pods

# Import via Grafana UI:
# 1. Go to Dashboards → Import
# 2. Enter dashboard ID
# 3. Select Prometheus data source
# 4. Click Import
```

### Import Dashboards via ConfigMap

Create `k8s/grafana-dashboards.yaml`:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: hpa-dashboard
  namespace: monitoring
  labels:
    grafana_dashboard: "1"
data:
  hpa-dashboard.json: |
    {
      "annotations": {
        "list": [
          {
            "builtIn": 1,
            "datasource": "-- Grafana --",
            "enable": true,
            "hide": true,
            "iconColor": "rgba(0, 211, 255, 1)",
            "name": "Annotations & Alerts",
            "type": "dashboard"
          }
        ]
      },
      "editable": true,
      "gnetId": null,
      "graphTooltip": 0,
      "id": null,
      "links": [],
      "panels": [
        {
          "datasource": "Prometheus",
          "fieldConfig": {
            "defaults": {
              "color": {
                "mode": "palette-classic"
              },
              "custom": {
                "axisLabel": "",
                "axisPlacement": "auto",
                "barAlignment": 0,
                "drawStyle": "line",
                "fillOpacity": 10,
                "gradientMode": "none",
                "hideFrom": {
                  "tooltip": false,
                  "viz": false,
                  "legend": false
                },
                "lineInterpolation": "linear",
                "lineWidth": 1,
                "pointSize": 5,
                "scaleDistribution": {
                  "type": "linear"
                },
                "showPoints": "never",
                "spanNulls": true
              },
              "mappings": [],
              "thresholds": {
                "mode": "absolute",
                "steps": [
                  {
                    "color": "green",
                    "value": null
                  }
                ]
              },
              "unit": "short"
            },
            "overrides": []
          },
          "gridPos": {
            "h": 9,
            "w": 12,
            "x": 0,
            "y": 0
          },
          "id": 2,
          "options": {
            "legend": {
              "calcs": [],
              "displayMode": "list",
              "placement": "bottom"
            },
            "tooltip": {
              "mode": "single"
            }
          },
          "pluginVersion": "8.0.0",
          "targets": [
            {
              "expr": "kube_horizontalpodautoscaler_status_current_replicas{namespace=\"default\"}",
              "interval": "",
              "legendFormat": "{{ horizontalpodautoscaler }} - Current",
              "refId": "A"
            },
            {
              "expr": "kube_horizontalpodautoscaler_status_desired_replicas{namespace=\"default\"}",
              "interval": "",
              "legendFormat": "{{ horizontalpodautoscaler }} - Desired",
              "refId": "B"
            }
          ],
          "title": "HPA Replica Count",
          "type": "timeseries"
        }
      ],
      "refresh": "30s",
      "schemaVersion": 27,
      "style": "dark",
      "tags": ["kubernetes", "hpa"],
      "templating": {
        "list": []
      },
      "time": {
        "from": "now-6h",
        "to": "now"
      },
      "timepicker": {},
      "timezone": "",
      "title": "HPA Monitoring",
      "uid": "hpa-monitoring",
      "version": 1
    }
```

Apply dashboard:

```bash
# Grafana's sidecar watches for the grafana_dashboard label and loads it; no restart needed
kubectl apply -f k8s/grafana-dashboards.yaml
```

## Part 5: AlertManager Configuration

### Configure Notification Channels

#### Slack Integration

Put the whole configuration in a Secret, since it contains credentials. Create `k8s/alertmanager-secret.yaml`:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: alertmanager-config
  namespace: monitoring
type: Opaque
stringData:
  alertmanager.yaml: |
    global:
      resolve_timeout: 5m
      slack_api_url: 'https://hooks.slack.com/services/YOUR/SLACK/WEBHOOK'

    route:
      group_by: ['alertname', 'cluster', 'service']
      group_wait: 10s
      group_interval: 5m
      repeat_interval: 12h
      receiver: 'slack-notifications'
      routes:
      - match:
          alertname: Watchdog
        receiver: 'null'
      - match:
          severity: critical
        receiver: 'slack-critical'
      - match:
          severity: warning
        receiver: 'slack-warnings'

    receivers:
    - name: 'null'

    - name: 'slack-notifications'
      slack_configs:
      - channel: '#kubernetes-alerts'
        title: 'Kubernetes Alert'
        text: "{{ range .Alerts }}{{ .Annotations.summary }}\n{{ .Annotations.description }}\n{{ end }}"
        send_resolved: true

    - name: 'slack-critical'
      slack_configs:
      - channel: '#kubernetes-critical'
        title: ':fire: CRITICAL Alert'
        text: "{{ range .Alerts }}*{{ .Labels.alertname }}*\n{{ .Annotations.summary }}\n{{ .Annotations.description }}\n{{ end }}"
        send_resolved: true
        color: 'danger'

    - name: 'slack-warnings'
      slack_configs:
      - channel: '#kubernetes-warnings'
        title: ':warning: Warning Alert'
        text: "{{ range .Alerts }}*{{ .Labels.alertname }}*\n{{ .Annotations.summary }}\n{{ end }}"
        send_resolved: true
        color: 'warning'

    inhibit_rules:
    - source_match:
        severity: 'critical'
      target_match:
        severity: 'warning'
      equal: ['alertname', 'cluster', 'service']
```

#### Email Notifications

```yaml
global:
  smtp_smarthost: 'smtp.gmail.com:587'
  smtp_from: 'alerts@example.com'
  smtp_auth_username: 'alerts@example.com'
  smtp_auth_password: 'your-app-password'

receivers:
- name: 'email-notifications'
  email_configs:
  - to: 'team@example.com'
    headers:
      Subject: '[{{ .Status }}] {{ .GroupLabels.alertname }}'
    html: |
      <h2>Alert: {{ .GroupLabels.alertname }}</h2>
      {{ range .Alerts }}
      <h3>{{ .Annotations.summary }}</h3>
      <p>{{ .Annotations.description }}</p>
      <p><strong>Severity:</strong> {{ .Labels.severity }}</p>
      <p><strong>Started:</strong> {{ .StartsAt }}</p>
      {{ end }}
```

#### PagerDuty Integration

```yaml
receivers:
- name: 'pagerduty'
  pagerduty_configs:
  - routing_key: 'YOUR_EVENTS_API_V2_KEY'
    description: '{{ .CommonLabels.alertname }}: {{ .CommonAnnotations.summary }}'
    severity: '{{ .CommonLabels.severity }}'
```

The email and PagerDuty snippets are fragments: add each receiver to the same Secret and point a route at it.

### Apply AlertManager Configuration

```bash
# Apply the secret
kubectl apply -f k8s/alertmanager-secret.yaml
```

The operator reads this Secret only when told to. In the CDK values, replace the `alertmanager.config` block with a reference to it and run `cdk deploy` again. Do not run `helm upgrade` against a release that CDK manages; the next deploy would revert it.

```typescript
alertmanager: {
  enabled: true,
  alertmanagerSpec: {
    useExistingSecret: true,
    configSecret: 'alertmanager-config', // must contain the key alertmanager.yaml
    // ... storage and resources as before ...
  },
},
```

Later edits to the Secret are picked up by the config-reloader sidecar without a restart.

## Part 6: Threshold Tuning Strategies

### Understanding the HPA Formula

```
desiredReplicas = ceil[currentReplicas * (currentMetricValue / targetMetricValue)]

currentMetricValue (Utilization) = (Sum of Pod Resource Usage) / (Sum of Pod Resource Requests)
```

### Step 1: Baseline Measurement

```bash
# Run application under normal load for 1 hour
kubectl run baseline-load --image=busybox:1.36 --restart=Never -- /bin/sh -c "while true; do wget -q -O- http://php-apache; sleep 0.1; done"

# Then query Prometheus for average CPU usage per pod
# PromQL: avg(sum by (pod) (rate(container_cpu_usage_seconds_total{pod=~"php-apache.*",container!=""}[1h])))

# Example result: 150m (0.15 cores)
```

### Step 2: Load Testing

```bash
# Install hey (HTTP load generator)
# macOS: brew install hey
# Linux: wget https://hey-release.s3.us-east-2.amazonaws.com/hey_linux_amd64

# A ClusterIP is not reachable from your laptop. Port-forward for a quick test,
# but note port-forward pins all traffic to ONE pod, so new replicas get no load.
# For a real HPA test, run hey from a pod inside the cluster against http://php-apache/
kubectl port-forward svc/php-apache 8080:80 &

# Note: hey's -q is a rate limit PER WORKER, and -c defaults to 50 workers.
# Total rate = c x q, so pin -c explicitly.
# Baseline: 10 req/s  (1 worker x 10 QPS)
hey -z 5m -c 1 -q 10 http://localhost:8080/

# Light load: 50 req/s  (5 workers x 10 QPS)
hey -z 5m -c 5 -q 10 http://localhost:8080/

# Medium load: 100 req/s  (10 workers x 10 QPS)
hey -z 5m -c 10 -q 10 http://localhost:8080/

# Heavy load: 200 req/s  (20 workers x 10 QPS)
hey -z 5m -c 20 -q 10 http://localhost:8080/

# Record CPU usage at each level
kubectl top pods -l app=php-apache
```

### Step 3: Calculate Optimal Thresholds

**Example Data** (illustrative numbers; the replica count is held fixed at each level so the HPA does not move the measurement):

| Load Level | Requests/sec | Avg CPU per Pod | Replicas | CPU % of Request (200m) |
|------------|--------------|-----------------|----------|-------------------------|
| Baseline   | 10           | 50m             | 1        | 25%                     |
| Light      | 50           | 120m            | 1        | 60%                     |
| Medium     | 100          | 180m            | 1        | 90%                     |
| Heavy      | 200          | 180m            | 2        | 90%                     |

**Analysis:**

```
# Current target: 50% CPU utilization (100m of 200m request)

# At 50 req/s:
# - CPU usage: 120m (60%)
# - HPA triggers scale-up: ceil(1 x 60/50) = 2 pods
# - New CPU per pod: about 60m (30%) if CPU scales linearly with load
# - ceil(2 x 30/50) = 2, so the system is stable

# Conclusion: 50% target is appropriate

# If we used 70% target:
# - At 50 req/s, CPU would be 120m (60% < 70%)
# - No scale-up
# - At 100 req/s, the single pod hits 180m (90%) before a second one starts
# - Late scale-up, potential latency spike
```

### Step 4: Recommended Thresholds by Application Type

#### CPU-Bound Applications

```yaml
# Conservative (prioritize availability)
metrics:
- type: Resource
  resource:
    name: cpu
    target:
      type: Utilization
      averageUtilization: 50  # Scale at 50%

# Balanced (cost + performance)
metrics:
- type: Resource
  resource:
    name: cpu
    target:
      type: Utilization
      averageUtilization: 70  # Scale at 70%

# Aggressive (cost-optimized)
metrics:
- type: Resource
  resource:
    name: cpu
    target:
      type: Utilization
      averageUtilization: 80  # Scale at 80%
```

#### Memory-Bound Applications

```yaml
metrics:
- type: Resource
  resource:
    name: memory
    target:
      type: Utilization
      averageUtilization: 75  # Memory typically more stable

# Note: Memory scaling is tricky because:
# 1. Memory doesn't "free up" like CPU
# 2. Pods must be restarted to reduce memory
# 3. Consider VPA for memory optimization
```

#### Latency-Sensitive Applications

```yaml
# Use custom metrics for response time
metrics:
- type: Pods
  pods:
    metric:
      name: http_request_duration_p99_seconds
    target:
      type: AverageValue
      averageValue: "0.2"  # 200ms P99 latency

# Or request rate
- type: Pods
  pods:
    metric:
      name: http_requests_per_second
    target:
      type: AverageValue
      averageValue: "100"  # 100 req/s per pod
```

### Step 5: Tuning Scaling Behavior

#### Fast-Scaling Workloads (E-commerce, APIs)

```yaml
behavior:
  scaleUp:
    stabilizationWindowSeconds: 0    # Immediate
    policies:
    - type: Percent
      value: 100                      # Double capacity
      periodSeconds: 15               # Every 15s
    selectPolicy: Max

  scaleDown:
    stabilizationWindowSeconds: 300  # 5 minutes
    policies:
    - type: Percent
      value: 25                       # Max 25% reduction
      periodSeconds: 60
    selectPolicy: Min
```

#### Batch Processing Workloads

```yaml
behavior:
  scaleUp:
    stabilizationWindowSeconds: 60   # Wait 1 min
    policies:
    - type: Pods
      value: 2                        # Add 2 pods at a time
      periodSeconds: 60
    selectPolicy: Max

  scaleDown:
    stabilizationWindowSeconds: 600  # 10 minutes
    policies:
    - type: Pods
      value: 1                        # Remove 1 pod at a time
      periodSeconds: 120              # Every 2 minutes
    selectPolicy: Min
```

### Step 6: Continuous Optimization

Create a monitoring query dashboard:

```promql
# 1. CPU utilization as the HPA sees it
sum(rate(container_cpu_usage_seconds_total{pod=~"php-apache.*",container!=""}[5m]))
  /
sum(kube_pod_container_resource_requests{pod=~"php-apache.*",resource="cpu"})

# 2. HPA scaling frequency
changes(kube_horizontalpodautoscaler_status_current_replicas[1h])

# 3. Fraction of the last 24h spent at maxReplicas
avg_over_time(
  (
    kube_horizontalpodautoscaler_status_current_replicas
    >= bool
    kube_horizontalpodautoscaler_spec_max_replicas
  )[24h:1m]
)

# 4. CPU cost per request, assuming $0.04 per core-hour
# (needs an app that exports http_requests_total; php-apache does not)
(
  sum(kube_pod_container_resource_requests{pod=~"my-app.*",resource="cpu"}) * 0.04 / 3600
)
/
sum(rate(http_requests_total{pod=~"my-app.*"}[5m]))
```

## Part 7: Testing the Complete Setup

### Scenario 1: Normal Traffic Pattern

```bash
# Generate steady load
kubectl run load-test-normal --image=busybox:1.36 --restart=Never -- /bin/sh -c "while true; do wget -q -O- http://php-apache; sleep 0.05; done"

# Monitor in Grafana
# - HPA dashboard shows gradual scale-up
# - CPU settles near the target (50%)
# - No alerts triggered

# Clean up
kubectl delete pod load-test-normal
```

### Scenario 2: Traffic Spike

```bash
# Generate sudden spike
for i in {1..10}; do
  kubectl run load-spike-$i --image=busybox:1.36 --restart=Never -- /bin/sh -c "while true; do wget -q -O- http://php-apache; done"
done

# Expected behavior: replicas climb in steps (at most +100% or +4 pods per 15s, Part 3)
# until CPU returns to the target or maxReplicas (10) is reached

# Alerts that can fire:
# - HighCPUUsageBeforeScaling (over 90% for 3 minutes)
# - HPAMaxedOut (at 10 replicas for 5 minutes)

# Stop spike
for i in {1..10}; do kubectl delete pod load-spike-$i; done
```

### Scenario 3: Cluster Capacity Test

```bash
# Scale up beyond cluster capacity. Move the HPA bounds: `kubectl scale` alone would be
# overwritten by the HPA at its next sync
kubectl patch hpa php-apache-hpa -p '{"spec":{"minReplicas":20,"maxReplicas":20}}'

# Expected:
# - Pods go to Pending state
# - PodsPendingScheduling fires after 10 minutes
# - ClusterCPUPressure fires after 5 minutes
# - A node autoscaler, if you installed one (Part 2), adds nodes and both alerts clear

# Check pending pods
kubectl get pods | grep Pending

# Restore the original bounds
kubectl patch hpa php-apache-hpa -p '{"spec":{"minReplicas":1,"maxReplicas":10}}'
```

## Part 8: Cleanup

### Remove Monitoring Stack

```bash
# Delete PrometheusRules
kubectl delete prometheusrule -n monitoring hpa-alerts

# Option A (CDK): remove the Helm chart from the stack and redeploy
cdk deploy -c adminArn=$ADMIN_ARN -c adminCidr=$ADMIN_CIDR

# Option B (manual Helm install) only
helm uninstall prometheus -n monitoring

# The PVCs, and their EBS volumes, survive the uninstall
kubectl delete pvc --all -n monitoring

# Delete monitoring namespace
kubectl delete namespace monitoring
```

## Key Takeaways

### Monitoring Checklist

✅ **Metrics Collection**
- [ ] Metrics Server installed and healthy
- [ ] Node Exporter running on all nodes
- [ ] kube-state-metrics deployed
- [ ] Application metrics exposed (if using custom metrics)

✅ **Storage & Retention**
- [ ] Prometheus storage sized for your series count, with `retentionSize` below the volume size
- [ ] Retention period set
- [ ] Grafana dashboards backed up

✅ **Alerting**
- [ ] PrometheusRules deployed and active
- [ ] AlertManager configured with notification channels
- [ ] Alert routing rules tested
- [ ] Runbooks documented

✅ **Dashboards**
- [ ] HPA overview dashboard imported
- [ ] Resource utilization dashboard configured
- [ ] Cluster health dashboard available
- [ ] Application-specific dashboards created

✅ **Threshold Tuning**
- [ ] Baseline metrics collected
- [ ] Load testing performed
- [ ] Thresholds calculated and documented
- [ ] Scaling behavior tuned for workload type

### Recommended Alert Thresholds

| Alert | Threshold | Rationale |
|-------|-----------|-----------|
| **HPAMaxedOut** | current replicas = maxReplicas for 5 min | The HPA can no longer react |
| **HighCPUUsage** | >90% of requests for 3 min | Indicates scaling may be delayed |
| **HighMemoryUsage** | >90% of limits for 5 min | Prevent OOMKills |
| **PodsPending** | Any pods pending for 10 min | Capacity issue |
| **ClusterCPUPressure** | >85% of allocatable CPU requested for 5 min | Proactive capacity planning |
| **HPAScalingThrashing** | >6 changes in 15 min, for 30 min | Configuration issue |

### Cost Optimization via Monitoring

```promql
# Query to identify over-provisioned resources
# (Requested but not used)

# CPU waste
sum(kube_pod_container_resource_requests{resource="cpu"})
-
sum(rate(container_cpu_usage_seconds_total{container!=""}[1d]))

# Memory waste
sum(kube_pod_container_resource_requests{resource="memory"})
-
sum(container_memory_working_set_bytes{container!=""})

# Right-sizing recommendation:
# Set requests to P95 usage + 20% buffer
```

## Related Topics

### Autoscaling Series
- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Theory and approaches
- **[Part 2: Cluster Autoscaling](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Node-level autoscaling
- **[Part 3: Hands-On HPA Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)** - Implementation guide

### Kubernetes Monitoring
- **[Kubernetes Complete Guide (Part 3): Advanced Features](/posts/kubernetes-complete-guide-part3-advanced-zh/)** - Includes monitoring setup (Traditional Chinese)
- **[Building Production Kubernetes Platform on AWS EKS](/posts/building-production-kubernetes-platform-aws-eks-cdk/)** - Production observability patterns

## Conclusion

This guide established production-grade monitoring for Kubernetes autoscaling:

1. **Metrics Collection**: Deployed complete Prometheus stack with exporters
2. **Visualization**: Created Grafana dashboards for real-time visibility
3. **Alerting**: Configured AlertManager with multi-channel notifications
4. **Threshold Tuning**: Established data-driven approach to optimization
5. **Testing**: Validated monitoring under various load scenarios

### Next Steps

1. **Integrate with CI/CD**: Automatic threshold updates based on load tests
2. **Add Custom Metrics**: Application-specific business metrics
3. **Implement SLOs**: Service Level Objectives with error budgets
4. **Cost Optimization**: Continuous right-sizing based on actual usage
5. **ML-Based Autoscaling**: Predictive scaling using historical patterns

With comprehensive monitoring in place, you can confidently operate Kubernetes autoscaling in production, quickly identify issues, and continuously optimize for performance and cost.

Happy monitoring! 📊
