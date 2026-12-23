---
title: "Kubernetes Autoscaling Complete Guide (Part 5): Vertical Pod Autoscaler & Resource Optimization"
date: 2025-11-09T20:00:00+08:00
draft: false
weight: 5
authors: ["yen"]
categories: ["all", "engineering", "infrastructure"]
tags: ["Kubernetes", "VPA", "Cost Optimization", "Performance", "FinOps", "DevOps", "Optimization"]
description: "Right-size pod requests with Vertical Pod Autoscaler: update modes, safe VPA + HPA combinations, production configs and the monthly cost of over-provisioning."
readTime: "35 min"
series: ["kubernetes-autoscaling-complete-guide"]
---

> Versions, APIs and prices in this guide are as of 2025-11 (the post date); Kubernetes, Karpenter, KEDA and the AWS services change frequently — verify against the current docs.

## Series Overview

This is **Part 5** of the Kubernetes Autoscaling Complete Guide series:

- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Application-level autoscaling theory
- **[Part 2: Cluster Autoscaling & Cloud Providers](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Infrastructure-level autoscaling
- **[Part 3: Hands-On HPA Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)** - Practical implementation with Apache-PHP
- **[Part 4: Monitoring, Alerting & Threshold Tuning](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/)** - Production observability
- **Part 5 (This Post)**: VPA & Resource Optimization - Right-sizing and cost optimization

---

While Horizontal Pod Autoscaler (HPA) scales the number of pod replicas, Vertical Pod Autoscaler (VPA) optimizes resource requests and limits for individual pods. This guide explores VPA architecture, implementation strategies, safe combination with HPA, and comprehensive resource optimization techniques.

## The Resource Management Challenge

### The Cost of Misconfigured Resources

The figures in this diagram are illustrative; they show the arithmetic, not a measurement.

```
OVER-PROVISIONED SCENARIO:
┌─────────────────────────────────────────────────────────────┐
│  Pod Resource Configuration                                 │
│                                                              │
│  Requested: 2 CPU, 4GB RAM                                  │
│  Actual Usage: 0.3 CPU (15%), 800MB RAM (20%)              │
│                                                              │
│  Waste: 1.7 CPU (85%), 3.2GB RAM (80%)                     │
│  Monthly Cost: $120                                          │
│  Wasted Cost: ~$100/month per pod (80-85%)                  │
│                                                              │
│  With 100 pods: ~$10,000/month wasted                       │
└─────────────────────────────────────────────────────────────┘

UNDER-PROVISIONED SCENARIO:
┌─────────────────────────────────────────────────────────────┐
│  Pod Resource Configuration                                 │
│                                                              │
│  Request = limit: 0.5 CPU, 512MB RAM                        │
│  Demand under load: 0.8 CPU, 1.2GB RAM                      │
│                                                              │
│  Problems:                                                   │
│  • CPU throttling → slow response times                     │
│  • OOMKilled → pod restarts                                 │
│  • Service degradation                                       │
│  • Customer impact → lost revenue                           │
└─────────────────────────────────────────────────────────────┘

VPA OPTIMIZED:
┌─────────────────────────────────────────────────────────────┐
│  Pod Resource Configuration                                 │
│                                                              │
│  Requested: 0.4 CPU, 1GB RAM                                │
│  Actual Usage: 0.35 CPU (87%), 900MB RAM (90%)             │
│                                                              │
│  Result:                                                     │
│  • Requests down 80% (CPU) and 75% (RAM)                    │
│  • No throttling or OOM issues                              │
│  • Optimal resource utilization                             │
└─────────────────────────────────────────────────────────────┘
```

### Business Impact

| Metric | Without VPA | With VPA | Impact |
|--------|-------------|----------|--------|
| **Resource Waste** | Requests set once and never revisited | Requests follow observed usage | Less idle capacity reserved |
| **OOMKilled Events** | Common | Rare | Better reliability |
| **CPU Throttling** | Frequent | Minimal | Improved performance |
| **Manual Tuning Time** | Hours/week | Automated | Operational efficiency |
| **Right-sizing Accuracy** | Guesswork | Data-driven | Precision optimization |

## Understanding Vertical Pod Autoscaler

### VPA Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                        VPA ARCHITECTURE                              │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │                   VPA ADMISSION CONTROLLER                     │ │
│  │                                                                 │ │
│  │  • Intercepts pod creation requests                            │ │
│  │  • Injects resource requests/limits                            │ │
│  │  • Works at pod admission time                                 │ │
│  └────────────────┬───────────────────────────────────────────────┘ │
│                   │                                                  │
│                   ↓                                                  │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │                   VPA RECOMMENDER                              │ │
│  │                                                                 │ │
│  │  • Monitors pod resource usage (from Metrics Server)           │ │
│  │  • Analyzes historical metrics                                 │ │
│  │  • Calculates optimal resource requests                        │ │
│  │  • Stores recommendations in VPA objects                       │ │
│  └────────────────┬───────────────────────────────────────────────┘ │
│                   │                                                  │
│                   ↓                                                  │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │                   VPA UPDATER                                  │ │
│  │                                                                 │ │
│  │  • Checks if pods need resource updates                        │ │
│  │  • Evicts (or resizes in place) pods with outdated configs     │ │
│  │  • Triggers pod recreation with new resources                  │ │
│  │  • Respects PodDisruptionBudgets                              │ │
│  └────────────────┬───────────────────────────────────────────────┘ │
│                   │                                                  │
│                   ↓                                                  │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │              KUBERNETES API & METRICS                          │ │
│  │                                                                 │ │
│  │  Metrics Server → VPA Recommender → VPA Object → Updater       │ │
│  └────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
```

### VPA vs HPA Comparison

| Aspect | VPA | HPA |
|--------|-----|-----|
| **Scaling Direction** | Vertical (resources per pod) | Horizontal (number of pods) |
| **What it Changes** | CPU/memory requests & limits | Replica count |
| **Pod Disruption** | Eviction in `Recreate`; `InPlaceOrRecreate` tries an in-place resize first | No (gradual) |
| **Best For** | Right-sizing, cost optimization | Traffic scaling, load handling |
| **Stateful Apps** | Suitable | Complex |
| **Response Time** | Minutes (pod restart, or faster in-place) | Seconds to minutes |
| **Use Case** | Unknown resource needs | Known scaling patterns |
| **Combine with Other** | Can combine with HPA (carefully) | Can combine with VPA |

## Part 1: Installing VPA

### Prerequisites

```bash
# Ensure Metrics Server is installed
kubectl get deployment metrics-server -n kube-system

# Verify metrics are available
kubectl top nodes
kubectl top pods -A
```

### Installation via Manifests

```bash
# Clone VPA repository
git clone https://github.com/kubernetes/autoscaler.git
cd autoscaler/vertical-pod-autoscaler

# Install VPA components
./hack/vpa-up.sh

# Verify installation
kubectl get pods -n kube-system | grep vpa

# Expected output:
# vpa-admission-controller-xxx   1/1     Running   0          2m
# vpa-recommender-xxx            1/1     Running   0          2m
# vpa-updater-xxx                1/1     Running   0          2m

# Verify CRDs
kubectl get crd | grep verticalpodautoscaler

# Expected:
# verticalpodautoscalercheckpoints.autoscaling.k8s.io
# verticalpodautoscalers.autoscaling.k8s.io
```

### Installation via Helm

```bash
# Add VPA Helm repository
helm repo add fairwinds-stable https://charts.fairwinds.com/stable
helm repo update

# Install VPA
helm install vpa fairwinds-stable/vpa \
  --namespace kube-system \
  --set recommender.enabled=true \
  --set updater.enabled=true \
  --set admissionController.enabled=true

# Verify installation
helm status vpa -n kube-system
kubectl get pods -n kube-system -l app.kubernetes.io/name=vpa
```

### Installation via AWS CDK (EKS Integration)

Add to the constructor of the Part 3 stack, after the node group:

```typescript
    // Install VPA using Helm
    this.cluster.addHelmChart('VPA', {
      chart: 'vpa',
      repository: 'https://charts.fairwinds.com/stable',
      namespace: 'kube-system',
      release: 'vpa',
      version: '4.12.5', // VPA 1.6.0; check for latest version

      values: {
        // Recommender configuration
        recommender: {
          enabled: true,
          extraArgs: {
            'v': '4', // Verbose logging
            'pod-recommendation-min-cpu-millicores': '25', // Minimum CPU recommendation
            'pod-recommendation-min-memory-mb': '100', // Minimum memory recommendation
            'recommendation-margin-fraction': '0.15', // 15% safety margin
            // History is kept in VerticalPodAutoscalerCheckpoint objects by default.
            // 'storage': 'prometheus' also needs 'prometheus-address' and label flags.
          },
          resources: {
            requests: {
              cpu: '200m',
              memory: '512Mi',
            },
            limits: {
              cpu: '500m',
              memory: '1Gi',
            },
          },
        },

        // Updater configuration
        updater: {
          enabled: true,
          extraArgs: {
            'min-replicas': '2', // Only update deployments with 2+ replicas
            'eviction-tolerance': '0.5', // Max 50% pods can be evicting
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

        // Admission Controller configuration
        admissionController: {
          enabled: true,
          generateCertificate: true,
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

        // Metrics Server is already installed by the Part 3 stack
        'metrics-server': {
          enabled: false,
        },
      },
    });

    // Output VPA status check command
    new cdk.CfnOutput(this, 'VPAStatusCommand', {
      value: 'kubectl get pods -n kube-system -l app.kubernetes.io/name=vpa',
      description: 'Command to check VPA pods status',
    });
```

## Part 2: VPA Update Modes

Four update modes control how VPA applies recommendations: `Off`, `Initial`, `Recreate` and `InPlaceOrRecreate`. A fifth value, `Auto`, is deprecated and behaves like `Recreate`; name the mode you want instead.

### Mode 1: Off (Recommendation Only)

**Use Case**: Testing VPA without impacting workloads

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa-off
  namespace: default
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  updatePolicy:
    updateMode: "Off"  # Only generate recommendations

# VPA will NOT modify pods, only provide recommendations
# Check recommendations:
# kubectl describe vpa my-app-vpa-off
```

**Benefits:**
- Safe exploration of VPA recommendations
- No disruption to running workloads
- Understand resource usage patterns
- Plan resource adjustments

**Example Output:**

```bash
kubectl describe vpa my-app-vpa-off

# Output shows recommendations:
Recommendation:
  Container Recommendations:
    Container Name: my-app
    Lower Bound:
      Cpu:     150m
      Memory:  256Mi
    Target:
      Cpu:     300m      # Recommended request
      Memory:  512Mi     # Recommended request
    Uncapped Target:
      Cpu:     300m
      Memory:  512Mi
    Upper Bound:
      Cpu:     1
      Memory:  2Gi
```

### Mode 2: Initial (Apply on Pod Creation Only)

**Use Case**: New deployments, gradual rollout

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa-initial
  namespace: default
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  updatePolicy:
    updateMode: "Initial"  # Apply only when pods are created

  resourcePolicy:
    containerPolicies:
    - containerName: my-app
      minAllowed:
        cpu: 100m
        memory: 128Mi
      maxAllowed:
        cpu: 2
        memory: 4Gi
```

**Behavior:**
- VPA sets resource requests when pods are **first created**
- No changes to existing running pods
- Useful for new deployments or scaling events
- Safe for production workloads

**When to Use:**
- Initial deployment with unknown resource needs
- Canary deployments
- Blue/green deployments
- When combined with HPA (pods recreated during scale events)

### Mode 3: Recreate (Apply by Restarting Pods)

**Use Case**: Production optimization with controlled disruption

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa-recreate
  namespace: default
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  updatePolicy:
    updateMode: "Recreate"  # VPA will evict and recreate pods

  resourcePolicy:
    containerPolicies:
    - containerName: my-app
      minAllowed:
        cpu: 100m
        memory: 128Mi
      maxAllowed:
        cpu: 2
        memory: 4Gi
      controlledResources: ["cpu", "memory"]
      mode: Auto  # VPA is active for this container (Off excludes it)

# PodDisruptionBudget to control eviction rate
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: my-app-pdb
  namespace: default
spec:
  minAvailable: 2  # At least 2 pods must remain available
  selector:
    matchLabels:
      app: my-app
```

**Behavior:**
- VPA evicts pods with outdated resource configuration
- Pods are recreated with new resource requests
- Respects PodDisruptionBudgets
- Gradual rollout to maintain availability

**Important Considerations:**
- **Disruption**: Pods will be restarted
- **Stateful Apps**: Handle with care (use PVCs, proper shutdown)
- **PDBs Required**: Prevent cascading failures
- **Monitoring**: Watch for elevated pod restart rates

### Mode 4: InPlaceOrRecreate (In-Place Resize)

Kubernetes in-place pod resize (KEP-1287) reached beta, enabled by default, in 1.33 and GA in 1.35. VPA exposes it as the `InPlaceOrRecreate` update mode: alpha in VPA 1.4 (behind a feature gate), beta in 1.5, GA in 1.6.

`updateMode: "Auto"` does **not** mean in-place: it evicts and recreates the pod.

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa-inplace
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  updatePolicy:
    # Try to resize the running pod in place; fall back to evict+recreate
    # when the node cannot fit the new size or the resize is infeasible
    updateMode: "InPlaceOrRecreate"
```

**Behavior:**
- Resizes pod resources without a restart when the node has room (subject to each container's `resizePolicy`)
- Falls back to eviction when an in-place resize is not possible
- Much less disruptive than `Recreate`, which matters for the VPA + HPA combination discussed below

## Part 3: VPA Configuration Deep Dive

### Basic VPA Configuration

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa
  namespace: default
spec:
  # Target workload
  targetRef:
    apiVersion: apps/v1
    kind: Deployment  # Can be: Deployment, StatefulSet, DaemonSet, ReplicaSet
    name: my-app

  # Update policy
  updatePolicy:
    updateMode: "Recreate"  # Off, Initial, Recreate, InPlaceOrRecreate

  # Resource policy (constraints and rules)
  resourcePolicy:
    containerPolicies:
    - containerName: '*'  # Apply to all containers, or specify name
      minAllowed:
        cpu: 100m
        memory: 128Mi
      maxAllowed:
        cpu: 2
        memory: 4Gi
      controlledResources: ["cpu", "memory"]  # What VPA should manage

      # Whether VPA is active for this container. Limits are governed by controlledValues.
      mode: Auto  # Auto or Off
```

### Advanced VPA Configuration

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: advanced-vpa
  namespace: production
  labels:
    app: my-app
    environment: production
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  updatePolicy:
    updateMode: "Recreate"

    # Minimum number of replicas required
    minReplicas: 2  # Don't update if less than 2 replicas

  resourcePolicy:
    containerPolicies:

    # Application container
    - containerName: app
      minAllowed:
        cpu: 200m
        memory: 256Mi
      maxAllowed:
        cpu: 4
        memory: 8Gi
      controlledResources: ["cpu", "memory"]
      mode: Auto

      # Resource scaling factors
      controlledValues: RequestsAndLimits  # or RequestsOnly

    # Sidecar container (different policy)
    - containerName: sidecar
      minAllowed:
        cpu: 50m
        memory: 64Mi
      maxAllowed:
        cpu: 500m
        memory: 512Mi
      controlledResources: ["cpu", "memory"]
      mode: Auto

  # Omit `recommenders` to use the default one. Name a custom recommender only if it is
  # actually deployed; otherwise this VPA never receives a recommendation.
  # recommenders:
  # - name: custom-recommender
```

### Resource Policy Options Explained

#### controlledResources

```yaml
# Option 1: Manage both CPU and memory
controlledResources: ["cpu", "memory"]

# Option 2: CPU only
controlledResources: ["cpu"]

# Option 3: Memory only
controlledResources: ["memory"]
```

#### controlledValues

```yaml
# Option 1: Manage both requests and limits (default)
controlledValues: RequestsAndLimits
# VPA sets both resource requests and limits
# Limit = Request * current limit/request ratio

# Option 2: Manage requests only
controlledValues: RequestsOnly
# VPA only sets resource requests
# Limits remain as defined in pod spec
```

**Example:**

```yaml
# Original pod spec:
resources:
  requests:
    cpu: 100m
    memory: 128Mi
  limits:
    cpu: 500m     # 5x request
    memory: 512Mi # 4x request

# With controlledValues: RequestsAndLimits
# VPA recommendation: 200m CPU, 256Mi memory
# VPA sets:
resources:
  requests:
    cpu: 200m
    memory: 256Mi
  limits:
    cpu: 1000m    # 5x request (ratio preserved)
    memory: 1Gi   # 4x request (ratio preserved)

# With controlledValues: RequestsOnly
# VPA sets:
resources:
  requests:
    cpu: 200m
    memory: 256Mi
  limits:
    cpu: 500m     # Original limit (unchanged)
    memory: 512Mi # Original limit (unchanged)
```

## Part 4: Combining VPA with HPA

### The Challenge

**VPA and HPA conflict when both act on the same resource**, because an HPA computes utilization as usage divided by the *request*, and VPA changes the request:

```
Conflict scenario: HPA targets 70% CPU, VPA controls CPU
┌────────────────────────────────────────────────────────────┐
│  Load rises: each pod uses 90m of a 100m request (90%)     │
│       ↓                                                    │
│  HPA: 90% > 70%, so scale out from 3 to 4 pods             │
│  VPA: usage is close to the request, so raise it to 200m   │
│       ↓                                                    │
│  Pods are evicted and come back with a 200m request        │
│  270m of load over 4 pods is 68m each, now 34% utilization │
│       ↓                                                    │
│  HPA: 34% < 70%, so scale in to 2 pods                     │
│       ↓                                                    │
│  Usage per pod rises again, VPA raises the request again   │
│                                                            │
│  Result: fewer, ever larger pods, with evictions each time │
└────────────────────────────────────────────────────────────┘
```

### Safe Combination Strategies

#### Strategy 1: VPA for CPU, HPA for Custom Metrics

Keep the two controllers on different signals:

```yaml
# VPA configuration
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  updatePolicy:
    updateMode: "Initial"  # Only apply on new pods (from HPA scaling)

  resourcePolicy:
    containerPolicies:
    - containerName: '*'
      minAllowed:
        cpu: 100m
        memory: 256Mi
      maxAllowed:
        cpu: 2
        memory: 4Gi
      # KEY: Only manage CPU
      controlledResources: ["cpu"]
      controlledValues: RequestsOnly

---
# HPA configuration
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: my-app-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  minReplicas: 2
  maxReplicas: 20

  # KEY: Use custom metrics, NOT CPU
  metrics:
  - type: Pods
    pods:
      metric:
        name: http_requests_per_second
      target:
        type: AverageValue
        averageValue: "1000"

  # Memory is safe too, because this VPA leaves the memory request alone
  - type: Resource
    resource:
      name: memory
      target:
        type: Utilization
        averageUtilization: 70
```

**Why This Works:**
- VPA optimizes CPU requests based on actual usage
- HPA scales replicas based on request rate or memory
- No conflict: they manage different dimensions

#### Strategy 2: VPA Off Mode + Manual Right-sizing

```yaml
# VPA in recommendation-only mode
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa-readonly
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  updatePolicy:
    updateMode: "Off"  # Recommendations only

---
# HPA manages scaling
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: my-app-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  minReplicas: 3
  maxReplicas: 50

  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70
```

**Process:**
1. VPA generates recommendations
2. Review recommendations weekly/monthly
3. Manually update deployment resource requests
4. HPA continues to scale horizontally

**Benefits:**
- Zero conflict
- Full control over resource changes
- Suitable for conservative environments

#### Strategy 3: Separate Workloads

**Best Practice:** Use VPA and HPA on different workloads

```yaml
# VPA for stateful workloads (vertical scaling)
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: database-vpa
spec:
  targetRef:
    apiVersion: apps/v1
    kind: StatefulSet
    name: postgres
  updatePolicy:
    updateMode: "Recreate"
  resourcePolicy:
    containerPolicies:
    - containerName: postgres
      minAllowed:
        cpu: 1
        memory: 2Gi
      maxAllowed:
        cpu: 8
        memory: 32Gi

---
# HPA for stateless workloads (horizontal scaling)
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: api-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: api-server
  minReplicas: 5
  maxReplicas: 100
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70
```

### Configuration Matrix

| VPA Mode | HPA Metric | Result | Recommendation |
|----------|------------|--------|----------------|
| **Off** | CPU | ✅ Safe | VPA provides insights, HPA scales |
| **Initial** | Custom (requests/sec) | ✅ Safe | VPA right-sizes on scale events |
| **Initial** | CPU | ❌ Conflict | New pods get a different request, which shifts utilization |
| **Initial** | Memory | ✅ Safe | Only with `controlledResources: ["cpu"]` |
| **Recreate** | CPU | ❌ Conflict | The feedback loop shown above |
| **Recreate** | Custom | ✅ Safe | VPA updates resources, HPA scales on different metric |
| **Recreate** | Memory | ✅ Safe | Only with `controlledResources: ["cpu"]` |

## Part 5: Production VPA Examples

### Example 1: Stateless Web Application

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-app
  namespace: production
spec:
  replicas: 5
  selector:
    matchLabels:
      app: web-app
  template:
    metadata:
      labels:
        app: web-app
    spec:
      containers:
      - name: nginx
        image: nginx:1.25
        resources:
          requests:
            cpu: 100m      # Initial guess
            memory: 128Mi  # Initial guess
          limits:
            cpu: 500m
            memory: 512Mi

---
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: web-app-vpa
  namespace: production
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: web-app

  updatePolicy:
    updateMode: "Recreate"

  resourcePolicy:
    containerPolicies:
    - containerName: nginx
      minAllowed:
        cpu: 50m
        memory: 64Mi
      maxAllowed:
        cpu: 1
        memory: 1Gi
      controlledResources: ["cpu", "memory"]
      controlledValues: RequestsAndLimits

---
# PDB to ensure availability during updates
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web-app-pdb
  namespace: production
spec:
  minAvailable: 3  # Keep at least 3 pods running
  selector:
    matchLabels:
      app: web-app
```

### Example 2: Stateful Database

Only the resource settings are shown; replication, credentials and probes are omitted.

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres
  namespace: databases
spec:
  serviceName: postgres
  replicas: 3
  selector:
    matchLabels:
      app: postgres
  template:
    metadata:
      labels:
        app: postgres
    spec:
      containers:
      - name: postgres
        image: postgres:15
        resources:
          requests:
            cpu: 2
            memory: 4Gi
          limits:
            cpu: 4
            memory: 16Gi
        volumeMounts:
        - name: data
          mountPath: /var/lib/postgresql/data

  volumeClaimTemplates:
  - metadata:
      name: data
    spec:
      accessModes: ["ReadWriteOnce"]
      resources:
        requests:
          storage: 100Gi

---
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: postgres-vpa
  namespace: databases
spec:
  targetRef:
    apiVersion: apps/v1
    kind: StatefulSet
    name: postgres

  updatePolicy:
    updateMode: "Initial"  # Safer for stateful apps

  resourcePolicy:
    containerPolicies:
    - containerName: postgres
      minAllowed:
        cpu: 1
        memory: 2Gi
      maxAllowed:
        cpu: 4           # Not above the limit: a request larger than its limit is invalid
        memory: 16Gi
      controlledResources: ["cpu", "memory"]
      controlledValues: RequestsOnly  # Keep original limits

---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: postgres-pdb
  namespace: databases
spec:
  maxUnavailable: 1  # Only 1 pod can be down at a time
  selector:
    matchLabels:
      app: postgres
```

### Example 3: Microservices with Different Profiles

```yaml
# CPU-intensive service
---
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: image-processor-vpa
  namespace: production
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: image-processor

  updatePolicy:
    updateMode: "Recreate"

  resourcePolicy:
    containerPolicies:
    - containerName: processor
      minAllowed:
        cpu: 500m      # Higher CPU baseline
        memory: 256Mi
      maxAllowed:
        cpu: 8         # Allow significant CPU growth
        memory: 2Gi
      controlledResources: ["cpu", "memory"]

---
# Memory-intensive service
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: cache-service-vpa
  namespace: production
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: cache-service

  updatePolicy:
    updateMode: "Initial"  # An eviction would empty the cache

  resourcePolicy:
    containerPolicies:
    - containerName: redis
      minAllowed:
        cpu: 100m
        memory: 1Gi       # Higher memory baseline
      maxAllowed:
        cpu: 2
        memory: 16Gi      # Allow significant memory growth
      controlledResources: ["cpu", "memory"]

---
# Balanced service
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: api-service-vpa
  namespace: production
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: api-service

  updatePolicy:
    updateMode: "Initial"  # Apply on scale events; its HPA must use request rate, not CPU/memory

  resourcePolicy:
    containerPolicies:
    - containerName: api
      minAllowed:
        cpu: 100m
        memory: 128Mi
      maxAllowed:
        cpu: 2
        memory: 2Gi
      controlledResources: ["cpu", "memory"]
```

## Part 6: Resource Optimization Strategies

### Strategy 1: Rightsizing Workflow

**Phase 1: Discovery (Week 1)**

```bash
# Step 1: Deploy VPA in "Off" mode for all deployments
for deployment in $(kubectl get deployments -n production -o name); do
  cat <<EOF | kubectl apply -f -
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: $(basename $deployment)-vpa
  namespace: production
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: $(basename $deployment)
  updatePolicy:
    updateMode: "Off"
EOF
done

# Step 2: Wait for 7 days to collect data

# Step 3: Collect recommendations
kubectl get vpa -n production -o yaml > vpa-recommendations.yaml

# Step 4: Analyze recommendations
for vpa in $(kubectl get vpa -n production -o name); do
  echo "=== $vpa ==="
  kubectl describe $vpa -n production | grep -A 20 "Target:"
done
```

**Phase 2: Analysis (Week 2)**

```bash
# Generate resource optimization report
cat > analyze-vpa.sh <<'EOF'
#!/bin/bash

echo "VPA Recommendations Analysis"
echo "============================="
echo ""

for vpa in $(kubectl get vpa -n production -o name); do
  deployment=$(kubectl get $vpa -n production -o jsonpath='{.spec.targetRef.name}')

  echo "Deployment: $deployment"

  # Current requests
  current_cpu=$(kubectl get deployment $deployment -n production -o jsonpath='{.spec.template.spec.containers[0].resources.requests.cpu}')
  current_mem=$(kubectl get deployment $deployment -n production -o jsonpath='{.spec.template.spec.containers[0].resources.requests.memory}')

  # VPA recommendations
  target_cpu=$(kubectl get $vpa -n production -o jsonpath='{.status.recommendation.containerRecommendations[0].target.cpu}')
  target_mem=$(kubectl get $vpa -n production -o jsonpath='{.status.recommendation.containerRecommendations[0].target.memory}')

  echo "  Current: CPU=$current_cpu, Memory=$current_mem"
  echo "  Target:  CPU=$target_cpu, Memory=$target_mem"
  echo ""
done
EOF

chmod +x analyze-vpa.sh
./analyze-vpa.sh
```

The script compares the first container only. For pods with sidecars, match on container name: the two lists are not guaranteed to be in the same order.

**Phase 3: Implementation (Week 3)**

```bash
# Apply recommendations gradually
# Start with non-critical services

# 1. Test environment first
kubectl patch deployment my-app -n staging -p '{
  "spec": {
    "template": {
      "spec": {
        "containers": [
          {
            "name": "my-app",
            "resources": {
              "requests": {
                "cpu": "300m",
                "memory": "512Mi"
              }
            }
          }
        ]
      }
    }
  }
}'

# 2. Monitor for issues
watch kubectl top pods -n staging -l app=my-app

# 3. If stable, proceed with production
```

### Strategy 2: Cluster-Wide Optimization

```bash
#!/bin/bash
# create-vpas.sh: one recommendation-only VPA per Deployment
NAMESPACES="production staging development"

for ns in $NAMESPACES; do
  for deployment in $(kubectl get deployments -n "$ns" -o name); do
    deployment_name=$(basename "$deployment")

    cat <<EOF | kubectl apply -f -
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: ${deployment_name}-vpa
  namespace: $ns
  labels:
    managed-by: vpa-automation
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: ${deployment_name}
  updatePolicy:
    updateMode: "Off"  # The only safe default: some of these Deployments have a CPU HPA
  resourcePolicy:
    containerPolicies:
    - containerName: '*'
      minAllowed:
        cpu: 50m
        memory: 64Mi
      maxAllowed:
        cpu: 4
        memory: 8Gi
EOF
  done
done
```

### Strategy 3: Cost Attribution & Showback

kube-state-metrics dropped its built-in VPA metrics in v2.9, so recommendations have to be exported through `customResourceState`. Add this to the kube-prometheus-stack values from Part 4:

```yaml
kube-state-metrics:
  rbac:
    extraRules:
    - apiGroups: ["autoscaling.k8s.io"]
      resources: ["verticalpodautoscalers"]
      verbs: ["list", "watch"]
  customResourceState:
    enabled: true
    config:
      kind: CustomResourceStateMetrics
      spec:
        resources:
        - groupVersionKind:
            group: autoscaling.k8s.io
            version: v1
            kind: VerticalPodAutoscaler
          metricNamePrefix: kube
          labelsFromPath:
            namespace: [metadata, namespace]
            verticalpodautoscaler: [metadata, name]
            target_kind: [spec, targetRef, kind]
            target_name: [spec, targetRef, name]
          metrics:
          - name: verticalpodautoscaler_spec_updatepolicy_updatemode
            help: Update mode of the VerticalPodAutoscaler
            each:
              type: StateSet
              stateSet:
                labelName: update_mode
                path: [spec, updatePolicy, updateMode]
                list: ["Off", "Initial", "Recreate", "InPlaceOrRecreate", "Auto"]
          - name: verticalpodautoscaler_status_recommendation_containerrecommendations_target
            help: Recommended CPU request
            commonLabels: {resource: cpu, unit: core}
            each:
              type: Gauge
              gauge:
                path: [status, recommendation, containerRecommendations]
                labelsFromPath:
                  container: [containerName]
                valueFrom: [target, cpu]
          - name: verticalpodautoscaler_status_recommendation_containerrecommendations_target
            help: Recommended memory request
            commonLabels: {resource: memory, unit: byte}
            each:
              type: Gauge
              gauge:
                path: [status, recommendation, containerRecommendations]
                labelsFromPath:
                  container: [containerName]
                valueFrom: [target, memory]
```

These series name the *target* (`target_name`), not the pod. To compare them with per-pod requests, the rules below join through `namespace_workload_pod:kube_pod_owner:relabel`, a recording rule that ships with kube-prometheus-stack and maps each pod to its workload. The unit prices are assumptions; replace them with your own.

```yaml
# Prometheus rules for cost tracking
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: resource-cost-tracking
  namespace: monitoring
  labels:
    release: prometheus  # Must match Prometheus release name
spec:
  groups:
  - name: resource-costs
    interval: 5m
    rules:

    # CPU cost per namespace
    - record: namespace:cpu_cost:sum
      expr: |
        sum(
          kube_pod_container_resource_requests{resource="cpu", unit="core"}
          * 0.04  # $0.04 per CPU hour
        ) by (namespace)

    # Memory cost per namespace
    - record: namespace:memory_cost:sum
      expr: |
        sum(
          kube_pod_container_resource_requests{resource="memory", unit="byte"}
          / (1024*1024*1024)  # Convert to GB
          * 0.005  # $0.005 per GB hour
        ) by (namespace)

    # Total cost per namespace
    - record: namespace:total_cost:sum
      expr: |
        namespace:cpu_cost:sum + namespace:memory_cost:sum

    # CPU request vs VPA target, per container. Above 1 = over-requested.
    - record: namespace_workload_pod_container:vpa_cpu_request_ratio
      expr: |
        (
          kube_pod_container_resource_requests{resource="cpu"}
          * on(namespace, pod) group_left(workload)
            max by (namespace, pod, workload) (
              namespace_workload_pod:kube_pod_owner:relabel{workload_type="deployment"}
            )
        )
        / on(namespace, workload, container) group_left()
        max by (namespace, workload, container) (
          label_replace(
            kube_verticalpodautoscaler_status_recommendation_containerrecommendations_target{resource="cpu", target_kind="Deployment"},
            "workload", "$1", "target_name", "(.+)"
          )
        )

    # Hourly saving if every CPU request were moved to the VPA target.
    # Negative where VPA wants more CPU than is requested today.
    - record: namespace:vpa_cpu_savings_potential:sum
      expr: |
        sum by (namespace) (
          (
            kube_pod_container_resource_requests{resource="cpu"}
            * on(namespace, pod) group_left(workload)
              max by (namespace, pod, workload) (
                namespace_workload_pod:kube_pod_owner:relabel{workload_type="deployment"}
              )
          )
          - on(namespace, workload, container) group_left()
          max by (namespace, workload, container) (
            label_replace(
              kube_verticalpodautoscaler_status_recommendation_containerrecommendations_target{resource="cpu", target_kind="Deployment"},
              "workload", "$1", "target_name", "(.+)"
            )
          )
        ) * 0.04  # CPU price per core-hour

---
# Grafana dashboard for cost tracking (ConfigMap)
apiVersion: v1
kind: ConfigMap
metadata:
  name: cost-dashboard
  namespace: monitoring
  labels:
    grafana_dashboard: "1"
data:
  cost-dashboard.json: |
    {
      "title": "Kubernetes Cost & VPA Savings",
      "uid": "k8s-cost-vpa",
      "schemaVersion": 39,
      "panels": [
        {
          "id": 1,
          "title": "Monthly Cost by Namespace",
          "type": "timeseries",
          "gridPos": {"h": 8, "w": 12, "x": 0, "y": 0},
          "targets": [
            {
              "refId": "A",
              "expr": "namespace:total_cost:sum * 730",
              "legendFormat": "{{ namespace }}"
            }
          ]
        },
        {
          "id": 2,
          "title": "VPA Potential CPU Savings (monthly)",
          "type": "timeseries",
          "gridPos": {"h": 8, "w": 12, "x": 12, "y": 0},
          "targets": [
            {
              "refId": "A",
              "expr": "namespace:vpa_cpu_savings_potential:sum * 730",
              "legendFormat": "{{ namespace }}"
            }
          ]
        }
      ]
    }
```

## Part 7: Monitoring VPA

### VPA Metrics

The health alerts use Deployment status, so they need no extra scraping. The other two rely on the `customResourceState` config and recording rule from Strategy 3. To scrape the components' own metrics (such as `vpa_updater_*`), set `recommender.podMonitor.enabled` and `updater.podMonitor.enabled` in the Helm chart.

```yaml
# PrometheusRule for VPA alerts
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: vpa-alerts
  namespace: monitoring
  labels:
    release: prometheus  # Must match Prometheus release name
spec:
  groups:
  - name: vpa-health
    interval: 30s
    rules:

    # VPA recommender not running
    - alert: VPARecommenderDown
      expr: kube_deployment_status_replicas_available{namespace="kube-system", deployment="vpa-recommender"} == 0
      for: 5m
      labels:
        severity: critical
      annotations:
        summary: "VPA Recommender is down"
        description: "VPA Recommender has been down for 5 minutes"

    # VPA updater not running
    - alert: VPAUpdaterDown
      expr: kube_deployment_status_replicas_available{namespace="kube-system", deployment="vpa-updater"} == 0
      for: 5m
      labels:
        severity: critical
      annotations:
        summary: "VPA Updater is down"
        description: "VPA Updater has been down for 5 minutes"

    # Large discrepancy between current and recommended
    - alert: VPARecommendationMismatch
      expr: |
        namespace_workload_pod_container:vpa_cpu_request_ratio > 2
        or
        namespace_workload_pod_container:vpa_cpu_request_ratio < 0.5
      for: 1h
      labels:
        severity: warning
      annotations:
        summary: "Pod resources deviate significantly from VPA recommendation"
        description: "Pod {{ $labels.pod }} in {{ $labels.namespace }} requests {{ $value }}x the CPU that VPA recommends"

    # OOMKilled pods that VPA should have prevented
    - alert: OOMKilledDespiteVPA
      expr: |
        (
          increase(kube_pod_container_status_restarts_total[1h]) > 0
          and on(namespace, pod, container)
          kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} == 1
        )
        * on(namespace, pod) group_left(workload)
          max by (namespace, pod, workload) (
            namespace_workload_pod:kube_pod_owner:relabel{workload_type="deployment"}
          )
        and on(namespace, workload)
        label_replace(
          kube_verticalpodautoscaler_spec_updatepolicy_updatemode{update_mode!="Off"} == 1,
          "workload", "$1", "target_name", "(.+)"
        )
      labels:
        severity: warning
      annotations:
        summary: "Pod OOMKilled despite VPA enabled"
        description: "Pod {{ $labels.pod }} was OOMKilled even though VPA is active. Review VPA maxAllowed settings."
```

### Grafana Dashboard for VPA

```bash
# Dashboard showing VPA effectiveness
kubectl apply -f - <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: vpa-dashboard
  namespace: monitoring
  labels:
    grafana_dashboard: "1"
data:
  vpa-overview.json: |
    {
      "title": "VPA Overview",
      "uid": "vpa-overview",
      "schemaVersion": 39,
      "panels": [
        {
          "id": 1,
          "title": "CPU Requests vs VPA Recommendation",
          "type": "timeseries",
          "gridPos": {"h": 8, "w": 24, "x": 0, "y": 0},
          "targets": [
            {
              "refId": "A",
              "expr": "kube_pod_container_resource_requests{resource='cpu'}",
              "legendFormat": "Request - {{ pod }}"
            },
            {
              "refId": "B",
              "expr": "kube_verticalpodautoscaler_status_recommendation_containerrecommendations_target{resource='cpu'}",
              "legendFormat": "VPA Target - {{ target_name }}/{{ container }}"
            }
          ]
        },
        {
          "id": 2,
          "title": "Potential Monthly CPU Savings",
          "type": "stat",
          "gridPos": {"h": 8, "w": 24, "x": 0, "y": 8},
          "targets": [
            {
              "refId": "A",
              "expr": "sum(namespace:vpa_cpu_savings_potential:sum) * 730"
            }
          ]
        }
      ]
    }
EOF
```

## Part 8: Troubleshooting VPA

### Common Issues

#### Issue 1: VPA Not Generating Recommendations

**Symptoms:**
```bash
kubectl describe vpa my-app-vpa

# Shows:
# Recommendation: <none>
```

**Diagnosis:**
```bash
# Check VPA recommender logs
kubectl logs -n kube-system deployment/vpa-recommender

# Check if Metrics Server is working
kubectl top pods -n default

# Verify VPA can access metrics
kubectl get --raw /apis/metrics.k8s.io/v1beta1/pods
```

**Solutions:**
```bash
# 1. Ensure Metrics Server is installed
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml

# 2. Wait a few minutes for the first recommendation. It is based on little data at
#    that point; let it cover at least one full traffic cycle before you act on it

# 3. Verify that targetRef names an existing workload with running pods
kubectl get vpa my-app-vpa -o jsonpath='{.spec.targetRef}'

# 4. Restart VPA recommender
kubectl rollout restart deployment/vpa-recommender -n kube-system
```

#### Issue 2: VPA Causing Excessive Pod Restarts

**Symptoms:**
- Frequent pod evictions
- Service disruption
- High pod restart counts

**Diagnosis:**
```bash
# Check pod restart events
kubectl get events --field-selector reason=EvictedByVPA -n production

# View VPA updater logs
kubectl logs -n kube-system deployment/vpa-updater

# Check PodDisruptionBudget
kubectl get pdb -n production
```

**Solutions:**
```yaml
# 1. Add/update PodDisruptionBudget
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: my-app-pdb
spec:
  minAvailable: 2  # Ensure minimum availability
  selector:
    matchLabels:
      app: my-app

---
# 2. Use a less disruptive update mode
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app
  updatePolicy:
    updateMode: "Initial"
    # If you keep Recreate, raise the bar instead:
    # minReplicas: 3  # Don't evict when fewer than 3 replicas are running
```

#### Issue 3: VPA and HPA Conflict

**Symptoms:**
- Thrashing (rapid scale up/down)
- Unexpected pod restarts
- Resource request fluctuations

**Diagnosis:**
```bash
# Check both VPA and HPA status
kubectl get vpa,hpa -n production

# View scaling events
kubectl get events --sort-by='.lastTimestamp' | grep -E 'SuccessfulRescale|EvictedByVPA'

# Check if both manage same resources
kubectl get vpa my-app-vpa -o jsonpath='{.spec.resourcePolicy}'
kubectl get hpa my-app-hpa -o jsonpath='{.spec.metrics}'
```

**Solutions** (only the fields that change):
```yaml
# Option 1: VPA for CPU, HPA for custom metrics
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa
spec:
  resourcePolicy:
    containerPolicies:
    - containerName: '*'
      controlledResources: ["cpu"]  # VPA manages CPU only

---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: my-app-hpa
spec:
  metrics:
  - type: Pods
    pods:
      metric:
        name: http_requests_per_second  # HPA uses custom metric
      target:
        type: AverageValue
        averageValue: "1000"

---
# Option 2: Use VPA in "Off" mode
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: my-app-vpa
spec:
  updatePolicy:
    updateMode: "Off"  # Recommendations only
```

## Part 9: Best Practices

### Production Checklist

✅ **Before Enabling VPA:**
- [ ] Metrics Server installed and verified
- [ ] Baseline metrics collected (minimum 7 days)
- [ ] PodDisruptionBudgets configured
- [ ] Resource limits defined in pod specs
- [ ] Monitoring and alerting in place

✅ **VPA Configuration:**
- [ ] Start with "Off" mode for analysis
- [ ] Set appropriate min/max bounds
- [ ] Use "Initial" mode for safety
- [ ] Configure PDBs for "Recreate" mode
- [ ] Test in non-production first

✅ **When Combining VPA + HPA:**
- [ ] VPA manages different resources than HPA
- [ ] Use "Initial" update mode
- [ ] Monitor for conflicts
- [ ] Document the strategy

✅ **Monitoring:**
- [ ] Track VPA recommendations vs actual
- [ ] Alert on excessive evictions
- [ ] Monitor OOMKilled events
- [ ] Track cost savings

### Deployment Patterns

**Pattern 1: Gradual Rollout**

```bash
# Week 1: Analysis only
kubectl apply -f vpa-off-mode.yaml

# Week 2: Apply to test environment
kubectl apply -f vpa-initial-mode-test.yaml

# Week 3: Apply to production (low-risk services)
kubectl apply -f vpa-initial-mode-prod.yaml

# Week 4: Expand to more services
kubectl apply -f vpa-recreate-mode-prod.yaml
```

**Pattern 2: Service Tiers**

```yaml
# Tier 1: Critical services - VPA Off mode
# (manual review required)

# Tier 2: Important services - VPA Initial mode
# (apply on scale events only)

# Tier 3: Standard services - VPA Recreate mode
# (automatic updates with PDB protection)
```

## Key Takeaways

### VPA Value Proposition

1. **Cost Optimization**: requests that match usage; the saving depends on how over-provisioned you are today
2. **Performance**: Right-sized pods perform better
3. **Automation**: Reduces manual resource tuning effort
4. **Reliability**: Fewer OOMKills caused by requests and limits set too low

### When to Use VPA

✅ **Good Fit:**
- Unknown resource requirements
- Variable workload patterns
- Stateful applications
- Long-running services
- Cost optimization initiatives

❌ **Not Recommended:**
- Short-lived jobs (insufficient data)
- Highly variable workloads (frequent restarts)
- Critical services without PDBs
- When combined with HPA on same metric

### VPA Mode Selection Guide

| Scenario | Recommended Mode | Rationale |
|----------|------------------|-----------|
| **Initial deployment** | Off → Initial | Learn first, then apply |
| **Stateless apps** | Recreate | Safe with PDBs |
| **Stateful apps** | Initial | Minimize disruption |
| **Critical services** | Off | Manual control |
| **With HPA** | Initial + Custom HPA metrics | Avoid conflicts |
| **Testing** | Off | No impact |

## Related Topics

### Autoscaling Series
- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - HPA theory and approaches
- **[Part 2: Cluster Autoscaling](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Node-level autoscaling
- **[Part 3: Hands-On HPA Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)** - Practical implementation
- **[Part 4: Monitoring & Alerting](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/)** - Observability

## Conclusion

Vertical Pod Autoscaler is a powerful tool for resource optimization in Kubernetes, enabling:

1. **Automated Right-Sizing**: Data-driven resource allocation
2. **Cost Reduction**: Eliminate over-provisioning waste
3. **Performance Improvement**: Prevent throttling and OOMKills
4. **Operational Efficiency**: Reduce manual tuning effort

### Next Steps

1. **Install VPA**: Follow installation guide for your platform
2. **Start Small**: Enable "Off" mode for a few deployments
3. **Analyze Data**: Review recommendations after 7 days
4. **Implement Gradually**: Move to "Initial" or "Recreate" mode
5. **Monitor & Iterate**: Track savings and adjust

VPA transforms resource management from guesswork to data-driven optimization, delivering significant cost savings while improving application reliability. Combined with HPA and Cluster Autoscaler, it completes the Kubernetes autoscaling toolkit.

Happy optimizing! 💰📊
