---
title: "Kubernetes Autoscaling Complete Guide (Part 7): Production Troubleshooting & War Stories"
date: 2025-11-10T00:00:00+08:00
draft: false
weight: 7
authors: ["yen"]
categories: ["all", "engineering", "infrastructure"]
tags: ["Kubernetes", "Troubleshooting", "Debugging", "Production", "Performance", "Autoscaling", "SRE", "DevOps"]
description: "Three autoscaling incidents replayed minute by minute: a Black Friday scale-up that came too late, a VPA OOMKill loop and a Spot cascade, with a debugging runbook."
readTime: "26 min"
series: ["kubernetes-autoscaling-complete-guide"]
---

> Versions, APIs and prices in this guide are as of 2025-11 (the post date); Kubernetes, Karpenter, KEDA and the AWS services change frequently — verify against the current docs.

## Series Overview

This is **Part 7** of the Kubernetes Autoscaling Complete Guide series:

- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Application-level autoscaling theory
- **[Part 2: Cluster Autoscaling & Cloud Providers](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Infrastructure-level autoscaling
- **[Part 3: Hands-On HPA Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)** - Practical implementation
- **[Part 4: Monitoring, Alerting & Threshold Tuning](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/)** - Production observability
- **[Part 5: VPA & Resource Optimization](/posts/kubernetes-autoscaling-complete-guide-part5-vpa-resource-optimization/)** - Right-sizing strategies
- **[Part 6: Advanced Autoscaling Patterns](/posts/kubernetes-autoscaling-complete-guide-part6-advanced-patterns/)** - Complex architectures
- **Part 7 (This Post)**: Production Troubleshooting & War Stories - Composite failure scenarios

---

Theory is important, but production teaches the hardest lessons. This guide walks through three autoscaling failures, how to debug them, and what to change so they do not repeat.

> **Note:** The three war stories below are **composite, illustrative scenarios** assembled from common autoscaling failure modes. They are not reports of specific incidents at a named company, and the dates, dollar figures and percentages are illustrative, not measured. The failure mechanics and fixes are the part to take away.

## War Story #1: The Black Friday Meltdown

### The Incident

**Scenario date (illustrative):** Black Friday
**Duration:** ~2.5 hours
**Impact (illustrative):** major revenue loss, most requests degraded
**Root Cause:** Purely reactive scaling against a 15x step in traffic, with no spare nodes and no readiness probe

### Timeline

```
08:45 UTC - Black Friday sale begins
08:46 UTC - Traffic increases from 10k to 150k req/min
08:47 UTC - HPA scales from 50 to 100 pods
08:48 UTC - New pods receive traffic but cannot serve yet (app startup: 2 min, no readiness probe)
08:49 UTC - Existing pods overloaded, CPU far above the 70% target
08:50 UTC - HPA sees high CPU, scales to 200 pods
08:51 UTC - Kubernetes scheduler cannot place pods (insufficient nodes)
08:52 UTC - Cluster Autoscaler adds nodes (provision time: 3 min)
08:53 UTC - metrics-server (sized for 50 pods) struggles to scrape 3x the pods
08:54 UTC - HPA metric fetches fail/stale; scaling decisions stall
08:55 UTC - Pods begin OOMKilling due to memory pressure
08:56 UTC - Service enters cascading failure mode
08:57 UTC - Manual intervention begins
09:15 UTC - Emergency scale-up of node pool
09:30 UTC - Services stabilize
11:22 UTC - Full recovery
```

### What Went Wrong

```
┌────────────────────────────────────────────────────────────────┐
│                        FAILURE CASCADE                         │
│                                                                │
│  Traffic Spike                                                 │
│       ↓                                                        │
│  Slow App Startup (2 min), No Readiness Probe                  │
│       ↓                                                        │
│  Existing Pods Overloaded                                      │
│       ↓                                                        │
│  HPA Asks for 200 Pods                                         │
│       ↓                                                        │
│  No Node Capacity                                              │
│       ↓                                                        │
│  Cluster Autoscaler Delay (3 min)                              │
│       ↓                                                        │
│  Pods Pending                                                  │
│       ↓                                                        │
│  metrics-server Overload (stale metrics)                       │
│       ↓                                                        │
│  HPA Metric Fetches Fail                                       │
│       ↓                                                        │
│  OOMKills Begin                                                │
│       ↓                                                        │
│  TOTAL SYSTEM FAILURE                                          │
└────────────────────────────────────────────────────────────────┘
```

### Configuration Issues

**Original HPA Configuration:**

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: api-server-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: api-server

  minReplicas: 50    # ❌ Same floor as a normal day, on a known peak
  maxReplicas: 500

  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70  # ❌ Little headroom, and CPU is the only signal

  behavior:  # Reacts fast, but new pods need nodes that do not exist yet
    scaleUp:
      stabilizationWindowSeconds: 0
      policies:
      - type: Percent
        value: 100                    # Doubles every 15s
        periodSeconds: 15
```

**Deployment Issues:**

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-server
spec:
  # selector and pod labels omitted
  template:
    spec:
      containers:
      - name: api
        image: api-server:v1.0

        # ❌ No readiness probe - pods receive traffic before ready
        # ❌ Slow startup time not accounted for

        resources:
          requests:
            cpu: 500m
            memory: 512Mi
          limits:
            cpu: 2          # ❌ 4x request: nodes are packed on 500m, then pods fight for CPU
            memory: 1Gi     # 2x request: fine
```

**Cluster Autoscaler Configuration:**

```yaml
# ❌ No node over-provisioning
# ❌ Single node pool type (no hot spare capacity)
# ❌ 3-minute node startup time not accounted for
```

### The Fix

**1. Improved HPA Configuration:**

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: api-server-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: api-server

  minReplicas: 100  # ✅ Higher baseline for Black Friday
  maxReplicas: 500

  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 60  # ✅ More headroom

  # ✅ Custom metric: actual request rate (more predictive)
  - type: Pods
    pods:
      metric:
        name: http_requests_per_second
      target:
        type: AverageValue
        averageValue: "20"  # From a load test; 150k req/min = 2,500 req/s ÷ 20 = 125 pods

  behavior:
    scaleUp:
      stabilizationWindowSeconds: 0    # ✅ Never delay scale-up: pending pods are what trigger new nodes
      policies:
      - type: Percent
        value: 100
        periodSeconds: 15

    scaleDown:
      stabilizationWindowSeconds: 300  # ✅ 5 min cooldown
      policies:
      - type: Pods
        value: 5
        periodSeconds: 60
```

**2. Application Optimization:**

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-server
spec:
  # selector and pod labels omitted
  template:
    spec:
      priorityClassName: production-high  # ✅ Can evict the placeholder pods in step 3
      containers:
      - name: api
        image: api-server:v2.0

        # ✅ Readiness probe
        readinessProbe:
          httpGet:
            path: /health/ready
            port: 8080
          initialDelaySeconds: 30
          periodSeconds: 5
          failureThreshold: 3

        # ✅ Startup probe for slow startup
        startupProbe:
          httpGet:
            path: /health/startup
            port: 8080
          initialDelaySeconds: 0
          periodSeconds: 10
          failureThreshold: 18  # Allow 3 minutes

        # ✅ Liveness probe
        livenessProbe:
          httpGet:
            path: /health/live
            port: 8080
          periodSeconds: 10
          failureThreshold: 3

        resources:
          requests:
            cpu: 500m
            memory: 512Mi
          limits:
            cpu: 1000m    # ✅ 2x request (reasonable burst)
            memory: 1Gi   # ✅ 2x request

        # ✅ Graceful shutdown
        lifecycle:
          preStop:
            exec:
              command: ["/bin/sh", "-c", "sleep 15"]
```

**3. Cluster Pre-warming:**

```yaml
# ✅ Node over-provisioning deployment
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cluster-overprovisioner
  namespace: kube-system
spec:
  replicas: 10  # Reserve capacity for 10 pods
  selector:
    matchLabels:
      app: cluster-overprovisioner
  template:
    metadata:
      labels:
        app: cluster-overprovisioner
    spec:
      priorityClassName: overprovisioning  # Low priority
      terminationGracePeriodSeconds: 0     # Make room immediately
      containers:
      - name: pause
        image: registry.k8s.io/pause:3.10
        resources:
          requests:
            cpu: 500m
            memory: 512Mi

---
# ✅ Priority class for overprovisioning
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: overprovisioning
value: -1  # Negative priority - first to evict
globalDefault: false
description: "Pods that reserve cluster capacity"

---
# ✅ Priority class for production workloads
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: production-high
value: 1000
globalDefault: false
description: "High priority production workloads"
```

**4. Scheduled Pre-scaling:**

```yaml
# ✅ CronJob to pre-scale before Black Friday
apiVersion: batch/v1
kind: CronJob
metadata:
  name: blackfriday-prescale
  namespace: production
spec:
  # 30 minutes before the 08:45 sale. The date moves: Nov 28 is Black Friday 2025
  schedule: "15 8 28 11 *"
  timeZone: "Etc/UTC"
  jobTemplate:
    spec:
      template:
        spec:
          serviceAccountName: autoscaler  # Needs get and patch on this HPA, nothing else
          containers:
          - name: prescale
            image: registry.k8s.io/kubectl:v1.33.4
            command:
            - kubectl
            - patch
            - hpa/api-server-hpa
            - -n
            - production
            - --patch={"spec":{"minReplicas":150}}
          restartPolicy: OnFailure
```

Raising `minReplicas` is enough. `kubectl scale` would be undone by the HPA at its next sync, and the extra pods go Pending, which makes the node autoscaler add nodes. Lower `minReplicas` again after the sale.

### Lessons Learned

1. **Slow startup kills autoscaling** - 2-minute app startup + 3-minute node provisioning = 5 minutes total lag
2. **Traffic spikes need pre-warming** - Reactive scaling is too slow for flash events
3. **HPA + CA delays compound** - Each layer adds latency; total delay can be fatal
4. **The metrics pipeline is a bottleneck** - an under-sized metrics-server returns stale or failed metrics exactly when pod counts spike (the HPA controller itself only syncs every 15s)
5. **Readiness probes are critical** - Without them, traffic hits non-ready pods

### Preventive Measures

```yaml
# ✅ Comprehensive monitoring
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: autoscaling-sla-alerts
  namespace: monitoring
  labels:
    release: prometheus  # Must match Prometheus release name
spec:
  groups:
  - name: autoscaling-sla
    rules:
    # Alert when scaling is too slow
    - alert: SlowAutoscaling
      expr: |
        (
          kube_deployment_spec_replicas
          - kube_deployment_status_replicas_available
        ) > 5
      for: 5m
      labels:
        severity: warning
      annotations:
        summary: "{{ $labels.namespace }}/{{ $labels.deployment }} is scaling slowly"
        description: "{{ $value }} requested replicas have been unavailable for 5 minutes"

    # Alert on pod startup time
    - alert: SlowPodStartup
      expr: |
        (time() - kube_pod_start_time) > 120
        and on (namespace, pod) kube_pod_status_phase{phase="Running"} == 1
        and on (namespace, pod) kube_pod_status_ready{condition="true"} == 0
      for: 1m
      labels:
        severity: warning
      annotations:
        summary: "Pod {{ $labels.pod }} is >2 min old and still not ready"

    # Alert on pending pods
    - alert: PodsPendingTooLong
      expr: |
        kube_pod_status_phase{phase="Pending"} == 1
      for: 3m
      labels:
        severity: critical
      annotations:
        summary: "Pod {{ $labels.pod }} pending for >3 minutes"
        description: "Likely node capacity issue"
```

## War Story #2: The VPA OOMKill Loop

### The Incident

**Duration (illustrative):** ~6 hours
**Impact (illustrative):** severely reduced cache availability
**Root Cause:** VPA moved the memory limit together with the request, leaving no headroom

### The Problem

```
VPA target: 4.0GB, applied to both request and limit
Normal Redis usage: 3.5GB (about 88% of the limit)

Pod starts with 4.0GB limit
↓
Redis loads its dataset into memory
↓
Memory usage: 3.5GB
↓
Background save forks; copy-on-write duplicates changed pages
↓
Memory peaks at 4.1GB
↓
OOMKilled by kernel
↓
Pod restarts
↓
REPEAT (CrashLoopBackOff)
```

### Root Cause Analysis

**VPA Configuration:**

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: cache-service-vpa
spec:
  targetRef:
    apiVersion: apps/v1
    kind: StatefulSet
    name: cache-service

  updatePolicy:
    updateMode: "Recreate"  # ❌ Evicts cache pods to apply each change

  resourcePolicy:
    containerPolicies:
    - containerName: redis
      minAllowed:
        memory: 1Gi
      maxAllowed:
        memory: 8Gi
      # ❌ controlledValues left at its default (RequestsAndLimits):
      #    the limit keeps its ratio to the request. That ratio was 1:1 here,
      #    so there was no headroom above the request
```

**What VPA Did** (the recommender targets the P90 and adds a 15% margin by default — `--recommendation-margin-fraction=0.15` — so the request itself was reasonable; the failure was that the limit followed the request 1:1):

```
Time 00:00 - VPA observes: avg 3.5GB, P90 ≈ 3.5GB → target ≈ 3.5GB × 1.15 ≈ 4.0GB
Time 00:15 - VPA sets: request=4.0GB; limit:request ratio was 1:1, so limit=4.0GB too
Time 00:30 - Pod restarted with new limits
Time 00:35 - Redis + fork/copy-on-write overhead peaks at 4.1GB
Time 00:36 - OOMKilled (limit: 4.0GB)
Time 00:37 - Pod restart #1
Time 00:42 - OOMKilled again
Time 00:43 - Pod restart #2
... (crash loop continues)
```

The recommender does react to an OOM: it records a sample 20% higher (`--oom-bump-up-ratio`, default 1.2). That is one sample in a decaying multi-day histogram, so the target can climb too slowly to end the loop.

### The Fix

**1. VPA with Safety Margin:**

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: cache-service-vpa
spec:
  targetRef:
    apiVersion: apps/v1
    kind: StatefulSet
    name: cache-service

  updatePolicy:
    updateMode: "Initial"  # ✅ Applied only when a pod is created anyway

  resourcePolicy:
    containerPolicies:
    - containerName: redis
      minAllowed:
        memory: 2Gi    # ✅ Higher minimum
      maxAllowed:
        memory: 8Gi    # ✅ Equal to the container limit below, never above it

      # ✅ Only control requests, not limits
      controlledValues: RequestsOnly

      mode: Auto
```

**2. Manual Limit with Buffer:**

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: cache-service
spec:
  # serviceName, selector and pod labels omitted
  template:
    spec:
      containers:
      - name: redis
        image: redis:7
        resources:
          requests:
            memory: 4Gi    # VPA will adjust this
          limits:
            memory: 8Gi    # ✅ Manual limit with 2x buffer
```

**3. Application-Level Memory Management:**

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: cache-service
spec:
  # serviceName, selector and pod labels omitted
  template:
    spec:
      containers:
      - name: redis
        image: redis:7
        command:
        - redis-server
        args:
        - --maxmemory
        - "3gb"              # ✅ App-level limit (75% of request)
        - --maxmemory-policy
        - "allkeys-lru"      # ✅ Evict keys when limit reached

        resources:
          requests:
            memory: 4Gi
          limits:
            memory: 8Gi
```

**4. OOMKill Loop Detection:**

Alert on the loop and let a person raise the limit. A job that patches limits on its own needs write access to every workload, and it hides memory leaks.

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: oomkill-loop-alerts
  namespace: monitoring
  labels:
    release: prometheus
spec:
  groups:
  - name: oomkill-loops
    rules:
    - alert: OOMKillLoop
      expr: |
        increase(kube_pod_container_status_restarts_total[30m]) > 2
        and on (namespace, pod, container)
          kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} == 1
      labels:
        severity: critical
      annotations:
        summary: "{{ $labels.namespace }}/{{ $labels.pod }} ({{ $labels.container }}) is in an OOMKill loop"
        description: "Set its VPA to updateMode Off, then raise the memory limit"
```

### Lessons Learned

1. **VPA's margin covers the request, not the peak** - Keep the limit above the request instead of letting VPA scale both together
2. **Requests ≠ Limits** - Use `controlledValues: RequestsOnly`
3. **Application-level limits** - Don't rely solely on Kubernetes limits
4. **Monitor OOMKills** - Alert on repeated OOMKills, then raise the limit deliberately
5. **Test VPA changes** - Start with `Off`, compare the recommendations, and only then let VPA evict pods

## War Story #3: The Spot Instance Cascade

### The Incident

**Duration (illustrative):** ~1.5 hours
**Impact (illustrative):** most pods evicted, service disruption
**Root Cause:** A spot-only NodePool limited to two instance families, with no on-demand fallback

### The Timeline

```
14:00 UTC - AWS starts reclaiming m5/c5 spot capacity in us-east-1a
14:01 UTC - 30% of spot instances interrupted (2-minute warning)
14:03 UTC - 50 pods evicted
14:04 UTC - Karpenter provisions new spot instances
14:05 UTC - New spot instances also interrupted (different AZ)
14:07 UTC - 100 more pods evicted
14:08 UTC - Service degradation begins
14:10 UTC - No spot capacity left in m5/c5, and no on-demand pool to fall back to
14:12 UTC - Evicted pods stay Pending; the remaining pods are overloaded
14:15 UTC - Cascading failure across all AZs
14:30 UTC - Manual intervention: forced on-demand scaling
15:23 UTC - Full recovery
```

### Root Cause

**Insufficient Instance Type Diversity:**

```yaml
# ❌ Original Karpenter NodePool
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: general-spot
spec:
  template:
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["spot"]

      # ❌ Limited to 2 instance families
      - key: karpenter.k8s.aws/instance-family
        operator: In
        values: ["m5", "c5"]

      # ❌ Single generation
      - key: karpenter.k8s.aws/instance-generation
        operator: In
        values: ["5"]

      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: default
```

**No PodDisruptionBudgets:**

```yaml
# ❌ No PDB configured
# Karpenter can drain every replica of a service at the same time
```

**Inadequate Fallback Strategy:**

```yaml
# ❌ Single NodePool
# No prioritization between spot and on-demand
```

### The Fix

**1. Maximum Instance Diversity:**

```yaml
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: diversified-spot
spec:
  template:
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["spot"]

      # Without this, arm64 (Graviton) nodes are also allowed; add arm64 if your images support it
      - key: kubernetes.io/arch
        operator: In
        values: ["amd64"]

      # ✅ Three instance categories, which covers many families
      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["c", "m", "r"]

      # ✅ Multiple generations
      - key: karpenter.k8s.aws/instance-generation
        operator: Gt
        values: ["4"]  # Anything 5+

      # ✅ Multiple sizes
      - key: karpenter.k8s.aws/instance-size
        operator: In
        values: ["large", "xlarge", "2xlarge", "4xlarge", "8xlarge"]

      # ✅ Spread across all AZs
      - key: topology.kubernetes.io/zone
        operator: In
        values: ["us-east-1a", "us-east-1b", "us-east-1c", "us-east-1d"]

      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: diversified

      # Default lifetime. A short one does not avoid interruptions, it adds more
      expireAfter: 720h

  # ✅ Higher weight = preferred; Karpenter tries higher-weight pools first
  weight: 50

  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 1m

  limits:
    cpu: "500"
```

**2. On-Demand Fallback Pool:**

```yaml
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: on-demand-fallback
spec:
  template:
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["on-demand"]

      - key: kubernetes.io/arch
        operator: In
        values: ["amd64"]

      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["m", "c"]

      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: on-demand-fallback

  # ✅ Lower priority: Karpenter prefers the highest weight, so the
  # fallback must have a LOWER weight than the spot pool above
  weight: 10

  limits:
    cpu: "200"  # Upper bound on spend; a limit does not reserve capacity
```

**3. Critical Workload Isolation:**

```yaml
# ✅ On-demand pool for critical services
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: critical-on-demand
spec:
  template:
    metadata:
      labels:
        workload-type: critical
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["on-demand"]

      taints:
      - key: workload-type
        value: critical
        effect: NoSchedule

      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: critical

  limits:
    cpu: "100"

---
# Critical deployment on on-demand nodes
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payment-service
spec:
  # selector, pod labels and containers omitted
  template:
    spec:
      # ✅ Force on-demand nodes
      nodeSelector:
        workload-type: critical

      tolerations:
      - key: workload-type
        value: critical
        effect: NoSchedule
```

**4. Comprehensive PodDisruptionBudgets:**

A PDB paces the drain. It does not stop AWS from reclaiming the instance two minutes after the notice, so also spread replicas across zones and nodes with `topologySpreadConstraints`.

```yaml
# ✅ PDB for all production services
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: api-server-pdb
  namespace: production
spec:
  minAvailable: 75%  # Keep 75% pods running
  selector:
    matchLabels:
      app: api-server

---
# ✅ PDB for critical services
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: payment-service-pdb
  namespace: production
spec:
  maxUnavailable: 1  # Only 1 pod can be down
  selector:
    matchLabels:
      app: payment-service
```

**5. Spot Interruption Handling:**

Give Karpenter its SQS interruption queue (`settings.interruptionQueue`, set up in Part 2). It then drains the node and starts a replacement as soon as the two-minute notice arrives. Do **not** add aws-node-termination-handler next to it: the AWS EKS best-practices guide advises against running both. That tool is for clusters that use Cluster Autoscaler with self-managed node groups.

```yaml
# Monitor spot interruptions
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: spot-interruption-alerts
  namespace: monitoring
  labels:
    release: prometheus
spec:
  groups:
  - name: spot-interruptions
    rules:
    - alert: HighSpotInterruptionRate
      expr: |
        sum(increase(karpenter_interruption_received_messages_total{message_type="spot_interrupted"}[10m])) > 5
      labels:
        severity: warning
      annotations:
        summary: "High spot interruption rate"
        description: "{{ $value | humanize }} spot interruption notices in 10 minutes"

    - alert: SpotCapacityShortage
      expr: |
        sum(increase(karpenter_nodeclaims_disrupted_total{reason="insufficient_capacity", nodepool="diversified-spot"}[10m])) > 0
        and on () sum(kube_pod_status_phase{phase="Pending"}) > 10
      for: 5m
      labels:
        severity: critical
      annotations:
        summary: "Unable to provision spot instances"
        description: "AWS has no spot capacity for this pool and pods are pending. Check that on-demand-fallback is below its CPU limit"
```

### Lessons Learned

1. **Diversity is survival** - More instance types = better spot availability
2. **PDBs plus zone spread** - A PDB paces the drain; the spread keeps replicas alive when a zone loses its capacity
3. **Layered fallback** - Spot → Different spot family → On-demand
4. **Critical services need on-demand** - Don't run payment systems on spot
5. **Monitor interruption patterns** - The AWS Spot Instance Advisor publishes interruption frequency per instance type

## Debugging Workflow: The Systematic Approach

### Step 1: Quick Health Check

```bash
#!/bin/bash
# autoscaling-health-check.sh

echo "=== Kubernetes Autoscaling Health Check ==="
echo ""

# 1. HPA Status
echo "1. HPA Status:"
kubectl get hpa -A
echo ""

# 2. Check for unknown metrics
echo "2. HPAs with unknown metrics:"
kubectl get hpa -A -o json | jq -r '
  .items[] |
  select(.status.conditions[] | select(.type == "ScalingActive" and .status == "False")) |
  "\(.metadata.namespace)/\(.metadata.name): \(.status.conditions[] | select(.type == "ScalingActive").message)"
'
echo ""

# 3. Metrics Server
echo "3. Metrics Server:"
kubectl get deployment metrics-server -n kube-system
kubectl top nodes | head -5
echo ""

# 4. VPA Status
echo "4. VPA Status:"
kubectl get vpa -A
echo ""

# 5. Cluster Autoscaler
echo "5. Cluster Autoscaler/Karpenter:"
kubectl get pods -n kube-system -l app=cluster-autoscaler  # Label from the Part 2 manifest
kubectl get pods -n karpenter
echo ""

# 6. Pending Pods
echo "6. Pending Pods:"
PENDING=$(kubectl get pods -A --field-selector=status.phase=Pending --no-headers | wc -l)
echo "Total pending pods: $PENDING"
if [ $PENDING -gt 0 ]; then
  kubectl get pods -A --field-selector=status.phase=Pending
fi
echo ""

# 7. Recent Events
echo "7. Recent Autoscaling Events (last 10):"
kubectl get events -A --sort-by='.lastTimestamp' | grep -iE 'rescale|scaleup|scaledown|evict' | tail -10
echo ""

# 8. Node Pressure
echo "8. Node Resource Pressure:"
kubectl describe nodes | grep -A 5 "Allocated resources"
echo ""

# 9. Failed to Schedule
echo "9. Pods Failed to Schedule:"
kubectl get events -A --field-selector reason=FailedScheduling | tail -10
```

### Step 2: Deep Dive - HPA Not Scaling

```bash
#!/bin/bash
# debug-hpa.sh

HPA_NAME=$1
NAMESPACE=${2:-default}
CLUSTER=${3:-hpa-demo-cluster}
TARGET=$(kubectl get hpa $HPA_NAME -n $NAMESPACE -o jsonpath='{.spec.scaleTargetRef.name}')

echo "=== Debugging HPA: $HPA_NAME in $NAMESPACE ==="
echo ""

# 1. HPA Configuration
echo "1. HPA Configuration:"
kubectl get hpa $HPA_NAME -n $NAMESPACE -o yaml
echo ""

# 2. HPA Status
echo "2. HPA Status:"
kubectl describe hpa $HPA_NAME -n $NAMESPACE
echo ""

# 3. Current Metrics
echo "3. Current Metrics:"
kubectl top pods -n $NAMESPACE -l app=$TARGET --containers  # Assumes pods are labelled app=<deployment>
echo ""

# 4. Target Deployment
echo "4. Target Deployment:"
kubectl get deployment $TARGET -n $NAMESPACE
echo ""

# 5. Pod Resource Requests
echo "5. Pod Resource Requests:"
kubectl get deployment $TARGET -n $NAMESPACE -o jsonpath='{.spec.template.spec.containers[*].resources}'
echo ""

# 6. Scaling Events
echo "6. Recent Scaling Events:"
kubectl get events -n $NAMESPACE --field-selector involvedObject.name=$HPA_NAME --sort-by='.lastTimestamp' | tail -20
echo ""

# 7. HPA Controller Logs
# EKS runs the control plane, so kubectl cannot reach these logs. They are in
# CloudWatch if controllerManager logging is enabled (Part 3 enables it)
echo "7. HPA Controller Logs (last 30 minutes):"
aws logs tail /aws/eks/$CLUSTER/cluster --since 30m \
  --log-stream-name-prefix kube-controller-manager | grep -i horizontal | tail -50
echo ""

# 8. Check if metrics are available
echo "8. Metrics Availability:"
if kubectl get --raw /apis/custom.metrics.k8s.io/v1beta1 &>/dev/null; then
  echo "✅ Custom metrics API available"
  kubectl get --raw /apis/custom.metrics.k8s.io/v1beta1 | jq -r '.resources[].name' | head -10
else
  echo "❌ Custom metrics API not available"
fi
echo ""

# 9. Prometheus Metrics (if using custom metrics)
echo "9. Prometheus Metrics (metrics port 9090, as in Part 1):"
POD=$(kubectl get pods -n $NAMESPACE -l app=$TARGET -o jsonpath='{.items[0].metadata.name}')
kubectl get --raw "/api/v1/namespaces/$NAMESPACE/pods/$POD:9090/proxy/metrics" | grep -E "cpu|memory|requests" | head -10
```

### Step 3: Deep Dive - Cluster Autoscaler Issues

```bash
#!/bin/bash
# debug-cluster-autoscaler.sh

echo "=== Debugging Cluster Autoscaler ==="
echo ""

# 1. Cluster Autoscaler Status
echo "1. Cluster Autoscaler Status:"
kubectl get pods -n kube-system -l app=cluster-autoscaler
echo ""

# 2. CA Logs (errors only)
echo "2. Recent Errors:"
CA_POD=$(kubectl get pods -n kube-system -l app=cluster-autoscaler -o jsonpath='{.items[0].metadata.name}')
kubectl logs -n kube-system $CA_POD --tail=100 | grep -i error
echo ""

# 3. Node Groups
echo "3. Node Groups Status:"
kubectl logs -n kube-system $CA_POD --tail=50 | grep -i "node group"
echo ""

# 4. Scale Up Events
echo "4. Recent Scale Up Attempts:"
kubectl logs -n kube-system $CA_POD --tail=100 | grep -i "scale up"
echo ""

# 5. Scale Down Events
echo "5. Recent Scale Down Attempts:"
kubectl logs -n kube-system $CA_POD --tail=100 | grep -i "scale down"
echo ""

# 6. Unschedulable Pods
echo "6. Unschedulable Pods:"
kubectl logs -n kube-system $CA_POD --tail=50 | grep -i "unschedulable"
echo ""

# 7. Node Group Sizes (AWS)
echo "7. AWS ASG Sizes:"
aws autoscaling describe-auto-scaling-groups \
  --query "AutoScalingGroups[?Tags[?Key=='k8s.io/cluster-autoscaler/enabled' && Value=='true']].{Name:AutoScalingGroupName,Desired:DesiredCapacity,Min:MinSize,Max:MaxSize,Current:length(Instances)}" \
  --output table
echo ""

# 8. Node Capacity
echo "8. Current Node Capacity:"
kubectl get nodes -o custom-columns=NAME:.metadata.name,CPU:.status.capacity.cpu,MEMORY:.status.capacity.memory,PODS:.status.capacity.pods
echo ""

# 9. ConfigMap
echo "9. Cluster Autoscaler ConfigMap:"
kubectl get configmap cluster-autoscaler-status -n kube-system -o yaml
```

## Common Failure Patterns

### Pattern 1: The Thundering Herd

**Symptom:** Many pods restart at the same time

**Cause:**
- VPA in `Recreate` mode with no PDB
- All pods get new resource recommendations at once
- The VPA updater may evict up to half of the replicas at once (`--eviction-tolerance`, default 0.5)

**Detection:**
```bash
# Check for mass pod restarts
kubectl get events -A | grep -E "Killing|Evicted" | wc -l
```

**Fix:**
```yaml
# Add PDB
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: my-app-pdb
spec:
  minAvailable: 70%
  selector:
    matchLabels:
      app: my-app
```

### Pattern 2: The Resource Starvation

**Symptom:** HPA scales up but pods remain pending

**Cause:**
- No cluster autoscaler
- Node resources exhausted
- Pod resource requests too large

**Detection:**
```bash
# Check pending pods
kubectl get pods -A --field-selector=status.phase=Pending

# Check node allocatable resources
kubectl describe nodes | grep -A 10 "Allocated resources"
```

**Fix:**
```yaml
# Enable Cluster Autoscaler or add nodes manually
# Or reduce resource requests
```

### Pattern 3: The Metric Lag

**Symptom:** HPA scales late, after traffic spike already passed

**Cause:**
- metrics-server collection interval (15s by default)
- HPA sync interval (15s by default)
- Total lag: 30-60 seconds

**Detection:**
```bash
# Check Metrics Server update frequency
kubectl get --raw /apis/metrics.k8s.io/v1beta1/nodes | jq -r '.items[0].timestamp'
sleep 20  # Longer than one collection interval
kubectl get --raw /apis/metrics.k8s.io/v1beta1/nodes | jq -r '.items[0].timestamp'
# Compare timestamps
```

**Fix:**
```yaml
# Scale on a leading signal (request rate, queue depth) instead of CPU
# Raise minReplicas before known peaks (Part 6)
```

## Emergency Runbook

### Scenario: HPA Not Scaling

```bash
# 1. Check HPA status
kubectl describe hpa <name> -n <namespace>

# 2. Verify Metrics Server
kubectl top pods -n <namespace>

# 3. Check resource requests are set
kubectl get deployment <name> -n <namespace> -o yaml | grep -A 10 resources

# 4. Manual scale if urgent. Raise the HPA floor: the HPA enforces minReplicas
#    even when it has no metrics, and it would undo a plain `kubectl scale`
kubectl patch hpa <name> -n <namespace> -p '{"spec":{"minReplicas":<N>}}'

# 5. Check HPA controller logs (EKS: CloudWatch, not kubectl)
aws logs tail /aws/eks/<cluster>/cluster --since 30m \
  --log-stream-name-prefix kube-controller-manager | grep -i horizontal
```

### Scenario: Mass OOMKills

```bash
# 1. Identify OOMKilled pods
kubectl get pods -A -o json | jq -r '
  .items[] | . as $p | .status.containerStatuses[]? |
  select(.lastState.terminated.reason == "OOMKilled") |
  "\($p.metadata.namespace)/\($p.metadata.name) \(.name) restarts=\(.restartCount)"'

# 2. Check memory usage patterns
kubectl top pods -A --sort-by=memory

# 3. Disable VPA first, or it will rewrite the limit you set next
kubectl patch vpa <name> -n <namespace> -p '
{"spec":{"updatePolicy":{"updateMode":"Off"}}}'

# 4. Emergency memory increase
kubectl patch deployment <name> -n <namespace> -p '
{
  "spec": {
    "template": {
      "spec": {
        "containers": [{
          "name": "<container>",
          "resources": {
            "limits": {"memory": "4Gi"}
          }
        }]
      }
    }
  }
}'
```

### Scenario: Spot Instance Cascade

```bash
# 1. Check node status
kubectl get nodes -o wide

# 2. Check Karpenter/CA logs
kubectl logs -n karpenter -l app.kubernetes.io/name=karpenter --tail=100

# 3. Force on-demand capacity
# Karpenter: stop launching spot nodes and raise the fallback pool's limit
kubectl patch nodepool diversified-spot --type merge -p '{"spec":{"limits":{"cpu":"0"}}}'
kubectl patch nodepool on-demand-fallback --type merge -p '{"spec":{"limits":{"cpu":"500"}}}'
# Cluster Autoscaler: grow a node group whose capacity type is ON_DEMAND
aws eks update-nodegroup-config --cluster-name <cluster> --nodegroup-name <on-demand-group> \
  --scaling-config minSize=<N>,maxSize=<MAX>,desiredSize=<N>

# 4. Emergency pod rescheduling
kubectl drain <spot-node> --ignore-daemonsets --delete-emptydir-data
```

## Lessons from the Trenches

### Top 10 Production Lessons

1. **Always set readiness probes** - Traffic to non-ready pods kills performance
2. **HPA + CA delays compound** - Plan for 5-minute worst-case scaling time
3. **Keep headroom between limit and request** - `controlledValues: RequestsOnly`; don't let VPA move the limit 1:1 with the request
4. **PDBs are not optional** - Without them, a node drain can take every replica at once
5. **Spot needs diversity** - With a single instance type, one capacity shortage takes every node
6. **Monitor metric lag** - a 60-second lag is a long time for an overloaded service
7. **Pre-warm for known events** - Black Friday and similar peaks need scheduled pre-scaling
8. **Test failover paths** - Spot → On-demand fallback must be tested
9. **Metrics pipeline capacity matters** - size metrics-server / Prometheus Adapter for peak pod count
10. **OOMKills propagate** - One OOM can cascade to entire service

### Recommended SLOs

These are illustrative targets, not measured benchmarks — set yours from your own scaling-latency histograms.

```yaml
# SLO Targets
HPA Scaling Latency: P95 < 60 seconds
Cluster Autoscaler Provisioning: P95 < 5 minutes
Pod Startup Time: P95 < 90 seconds
OOMKill Rate: < 0.1% of pod starts
Spot Interruption Handling: 100% graceful (no dropped requests)
Autoscaling Accuracy: ±10% of optimal replica count
```

## Key Takeaways

1. **Production is different** - Theory works until 2 AM on Black Friday
2. **Layered defenses** - Multiple fallback strategies save the day
3. **Monitor everything** - You can't fix what you can't see
4. **Test failure modes** - Chaos engineering finds issues before customers do
5. **Document incidents** - Today's postmortem is tomorrow's runbook

## Related Topics

### Autoscaling Series
- **[Part 1: HPA Fundamentals](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)**
- **[Part 2: Cluster Autoscaling](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)**
- **[Part 3: Hands-On Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)**
- **[Part 4: Monitoring & Alerting](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/)**
- **[Part 5: VPA & Resource Optimization](/posts/kubernetes-autoscaling-complete-guide-part5-vpa-resource-optimization/)**
- **[Part 6: Advanced Patterns](/posts/kubernetes-autoscaling-complete-guide-part6-advanced-patterns/)**

## Conclusion

Production Kubernetes autoscaling teaches lessons that can't be learned from documentation:

- **Black Friday taught us**: Pre-warming and readiness probes are critical
- **The OOMKill loop taught us**: VPA's 1:1 limit scaling needs headroom (`RequestsOnly`)
- **The spot cascade taught us**: Instance diversity saves the day

The best SRE teams learn from failures, document thoroughly, and build systems that fail gracefully. Every 2 AM page makes the system more resilient.

Remember: The goal isn't to eliminate failures—it's to learn from them and ensure they don't happen twice.

Next up: **Part 8 - Security, Compliance & Governance** 🔒

Stay resilient! 🛡️
