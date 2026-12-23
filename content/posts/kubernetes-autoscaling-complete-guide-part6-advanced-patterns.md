---
title: "Kubernetes Autoscaling Complete Guide (Part 6): Advanced Autoscaling Patterns"
date: 2025-11-09T22:00:00+08:00
draft: false
weight: 6
authors: ["yen"]
categories: ["all", "engineering", "architecture", "infrastructure"]
tags: ["Kubernetes", "Autoscaling", "Cost Optimization", "FinOps", "DevOps"]
description: "Autoscale the hard cases: StatefulSets with persistent volumes, multi-cluster and multi-region, Spot-based cost cutting and queue-driven batch jobs."
readTime: "24 min"
series: ["kubernetes-autoscaling-complete-guide"]
---

> Versions, APIs and prices in this guide are as of 2025-11 (the post date); Kubernetes, Karpenter, KEDA and the AWS services change frequently — verify against the current docs.

## Series Overview

This is **Part 6** of the Kubernetes Autoscaling Complete Guide series:

- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Application-level autoscaling theory
- **[Part 2: Cluster Autoscaling & Cloud Providers](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Infrastructure-level autoscaling
- **[Part 3: Hands-On HPA Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)** - Practical implementation
- **[Part 4: Monitoring, Alerting & Threshold Tuning](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/)** - Production observability
- **[Part 5: VPA & Resource Optimization](/posts/kubernetes-autoscaling-complete-guide-part5-vpa-resource-optimization/)** - Right-sizing strategies
- **Part 6 (This Post)**: Advanced Autoscaling Patterns - Stateful apps, multi-cluster, cost optimization

---

Beyond basic HPA and cluster autoscaling, production Kubernetes deployments require sophisticated patterns for stateful workloads, multi-cluster architectures, aggressive cost optimization, and specialized workload types. This guide covers those patterns and where each one stops working.

## Pattern 1: Stateful Application Autoscaling

### The StatefulSet Challenge

```
Traditional HPA with StatefulSets:
┌────────────────────────────────────────────────────────────┐
│  CHALLENGES                                                │
│                                                             │
│  1. Ordered Pod Creation/Deletion                          │
│     • pod-0 must exist before pod-1                        │
│     • Slow scale-up during traffic spikes                  │
│                                                             │
│  2. Persistent Volumes                                      │
│     • Each pod has unique PVC                              │
│     • Storage costs accumulate                             │
│     • PVCs remain after scale-down                         │
│                                                             │
│  3. State Synchronization                                   │
│     • New pods must sync state (databases, caches)         │
│     • Sync time adds to scale-up latency                   │
│     • Potential data consistency issues                    │
│                                                             │
│  4. Service Discovery                                       │
│     • Clients must discover new pods                       │
│     • DNS updates take time                                │
│     • Connection draining needed on scale-down             │
└────────────────────────────────────────────────────────────┘
```

### Pattern 1A: Database Scaling with StatefulSet

**Scenario:** PostgreSQL cluster with read replicas that scale based on read query load.

An HPA only changes a replica count. It does not set up replication, promote a standby or move connections. The pattern below therefore covers **read replicas only**: the primary is a separate workload the HPA never touches, and each new pod clones itself from that primary before it serves reads.

Replication lag is not in the HPA on purpose. Extra replicas do not reduce lag; each one adds a WAL sender to the primary. Scale on connections and CPU, and alert on lag.

In production, prefer an operator (CloudNativePG, Zalando postgres-operator, Crunchy PGO) for the primary, failover and backups.

```yaml
# PostgreSQL read replicas. The primary (Service: postgres-primary) is a separate
# StatefulSet with a `replication` user and a pg_hba.conf entry for it.
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres-replicas
  namespace: databases
spec:
  serviceName: postgres-replicas
  replicas: 2

  # Delete the PVC of a replica that is scaled away: its data is a copy, and a
  # stale volume would need WAL the primary no longer has
  persistentVolumeClaimRetentionPolicy:
    whenScaled: Delete
    whenDeleted: Retain

  selector:
    matchLabels:
      app: postgres
      role: replica

  template:
    metadata:
      labels:
        app: postgres
        role: replica
      annotations:
        prometheus.io/scrape: "true"
        prometheus.io/port: "9187"  # postgres_exporter
    spec:
      securityContext:
        runAsUser: 999    # postgres user in the Debian image
        runAsGroup: 999
        fsGroup: 999

      initContainers:
      # Clone the primary on first start
      - name: init-replica
        image: postgres:15
        command:
        - bash
        - -c
        - |
          set -euo pipefail
          if [ ! -s "$PGDATA/PG_VERSION" ]; then
            rm -rf "$PGDATA.tmp"
            # -R writes standby.signal and primary_conninfo, which make this a standby
            pg_basebackup -h postgres-primary -U replication -D "$PGDATA.tmp" -X stream -R -v
            chmod 0700 "$PGDATA.tmp"
            mv "$PGDATA.tmp" "$PGDATA"
          fi
        env:
        - name: PGDATA
          value: /var/lib/postgresql/data/pgdata
        - name: PGPASSWORD
          valueFrom:
            secretKeyRef:
              name: postgres-secret
              key: replication-password
        volumeMounts:
        - name: data
          mountPath: /var/lib/postgresql/data

      containers:
      # PostgreSQL replica (starts as a standby because PGDATA is already populated)
      - name: postgres
        image: postgres:15
        env:
        - name: PGDATA
          value: /var/lib/postgresql/data/pgdata
        ports:
        - containerPort: 5432
          name: postgres
        # Not ready, so not in the read Service, until recovery accepts connections
        readinessProbe:
          exec:
            command: ["pg_isready", "-U", "postgres"]
          periodSeconds: 5
        resources:
          requests:
            cpu: 1
            memory: 2Gi
          limits:
            cpu: 4
            memory: 8Gi
        volumeMounts:
        - name: data
          mountPath: /var/lib/postgresql/data

      # Postgres Exporter for metrics
      - name: postgres-exporter
        image: quay.io/prometheuscommunity/postgres-exporter:v0.17.1
        env:
        - name: DATA_SOURCE_URI
          value: "localhost:5432/postgres?sslmode=disable"  # Same pod, loopback only
        - name: DATA_SOURCE_USER
          value: postgres
        - name: DATA_SOURCE_PASS
          valueFrom:
            secretKeyRef:
              name: postgres-secret
              key: password
        ports:
        - containerPort: 9187
          name: metrics
        resources:
          requests:
            cpu: 100m
            memory: 128Mi

  volumeClaimTemplates:
  - metadata:
      name: data
    spec:
      accessModes: ["ReadWriteOnce"]
      storageClassName: gp3
      resources:
        requests:
          storage: 100Gi

---
# Headless service for StatefulSet
apiVersion: v1
kind: Service
metadata:
  name: postgres-replicas
  namespace: databases
spec:
  clusterIP: None
  selector:
    app: postgres
    role: replica
  ports:
  - port: 5432
    name: postgres

---
# Regular service for read traffic (load balanced per connection)
apiVersion: v1
kind: Service
metadata:
  name: postgres-read
  namespace: databases
spec:
  type: ClusterIP
  selector:
    app: postgres
    role: replica
  ports:
  - port: 5432
    name: postgres

---
# HPA for read replicas
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: postgres-replicas-hpa
  namespace: databases
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: StatefulSet
    name: postgres-replicas

  minReplicas: 2   # Read replicas only; the primary is not counted
  maxReplicas: 10

  metrics:
  # CPU of the database container, ignoring the exporter sidecar
  - type: ContainerResource
    containerResource:
      name: cpu
      container: postgres
      target:
        type: Utilization
        averageUtilization: 70

  # Client connections per replica (adapter rule below)
  - type: Pods
    pods:
      metric:
        name: postgres_connections
      target:
        type: AverageValue
        averageValue: "50"  # 50 connections per replica

  behavior:
    scaleUp:
      stabilizationWindowSeconds: 60  # Wait 1 min before scale-up
      policies:
      - type: Pods
        value: 1                       # Add 1 replica at a time
        periodSeconds: 60

    scaleDown:
      stabilizationWindowSeconds: 600  # Wait 10 min before scale-down
      policies:
      - type: Pods
        value: 1                        # Remove 1 replica at a time
        periodSeconds: 300              # Every 5 minutes

---
# PrometheusRule for PostgreSQL monitoring
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: postgres-autoscaling-rules
  namespace: monitoring
  labels:
    release: prometheus  # Must match Prometheus release name
spec:
  groups:
  - name: postgres-alerts
    rules:
    # Alert when replicas are at max
    - alert: PostgresReplicasMaxedOut
      expr: |
        kube_horizontalpodautoscaler_status_current_replicas{horizontalpodautoscaler="postgres-replicas-hpa"}
        >=
        kube_horizontalpodautoscaler_spec_max_replicas{horizontalpodautoscaler="postgres-replicas-hpa"}
      for: 10m
      labels:
        severity: warning
      annotations:
        summary: "PostgreSQL read replicas at maximum"
        description: "Consider increasing maxReplicas or optimizing queries"

    # Alert on high replication lag
    - alert: PostgresHighReplicationLag
      expr: pg_replication_lag_seconds > 30
      for: 5m
      labels:
        severity: critical
      annotations:
        summary: "PostgreSQL replication lag is high"
        description: "Replication lag is {{ $value }}s, may impact read consistency"
```

The connection metric needs a Prometheus Adapter rule (values file from Part 1):

```yaml
rules:
  custom:
  - seriesQuery: 'pg_stat_database_numbackends{namespace!="",pod!=""}'
    resources:
      overrides:
        namespace: {resource: "namespace"}
        pod: {resource: "pod"}
    name:
      as: "postgres_connections"
    metricsQuery: 'sum(<<.Series>>{<<.LabelMatchers>>,datname!~"template.*"}) by (<<.GroupBy>>)'
```

Two limits remain. A new replica attracts only *new* connections, so clients with long-lived pools must recycle them before the load spreads. And the clone time grows with the database, so this handles slow shifts in read load, not spikes.

### Pattern 1B: Redis Read Replicas

Do not attach an HPA to a **Redis Cluster** StatefulSet. A pod added to a cluster owns no hash slots until something reshards, and a pod removed takes its slots with it. Changing the number of shards is a job for an operator or a managed service.

What an HPA can scale safely is **read replicas of one primary**. Every replica holds the full dataset, so this adds read throughput, not memory; memory usage is the wrong signal here.

```yaml
# Redis read replicas; the primary (Service: redis-primary) is a separate workload
apiVersion: apps/v1
kind: Deployment
metadata:
  name: redis-read
  namespace: caching
spec:
  replicas: 2
  selector:
    matchLabels:
      app: redis-read
  template:
    metadata:
      labels:
        app: redis-read
      annotations:
        prometheus.io/scrape: "true"
        prometheus.io/port: "9121"  # redis_exporter
    spec:
      containers:
      - name: redis
        image: redis:7-alpine
        args:
        - redis-server
        - --replicaof
        - redis-primary
        - "6379"
        ports:
        - containerPort: 6379
          name: client
        # Take reads only after the initial sync with the primary has finished
        readinessProbe:
          exec:
            command:
            - sh
            - -c
            - redis-cli info replication | grep -q master_link_status:up
          periodSeconds: 5
        resources:
          requests:
            cpu: 500m
            memory: 3Gi    # Dataset size plus replication buffers
          limits:
            memory: 4Gi

      # Redis Exporter sidecar
      - name: redis-exporter
        image: oliver006/redis_exporter:v1.62.0
        ports:
        - containerPort: 9121
          name: metrics
        resources:
          requests:
            cpu: 100m
            memory: 128Mi

---
apiVersion: v1
kind: Service
metadata:
  name: redis-read
  namespace: caching
spec:
  selector:
    app: redis-read
  ports:
  - port: 6379
    name: client

---
# HPA on commands per second
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: redis-read-hpa
  namespace: caching
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: redis-read

  minReplicas: 2
  maxReplicas: 8

  metrics:
  - type: Pods
    pods:
      metric:
        name: redis_ops_per_second
      target:
        type: AverageValue
        averageValue: "10000"  # Illustrative; measure what one replica sustains

  behavior:
    scaleUp:
      stabilizationWindowSeconds: 120
      policies:
      - type: Pods
        value: 1  # Each new replica triggers a full sync on the primary
        periodSeconds: 120

    scaleDown:
      stabilizationWindowSeconds: 600
      policies:
      - type: Pods
        value: 1
        periodSeconds: 300
```

The matching Prometheus Adapter rule:

```yaml
rules:
  custom:
  - seriesQuery: 'redis_commands_processed_total{namespace!="",pod!=""}'
    resources:
      overrides:
        namespace: {resource: "namespace"}
        pod: {resource: "pod"}
    name:
      as: "redis_ops_per_second"
    metricsQuery: 'sum(rate(<<.Series>>{<<.LabelMatchers>>}[2m])) by (<<.GroupBy>>)'
```

### Key Considerations for Stateful Autoscaling

1. **Data Synchronization Time**: Account for data replication delays
2. **Ordered Scaling**: StatefulSets scale sequentially, slower than Deployments
3. **Storage Management**: Set `persistentVolumeClaimRetentionPolicy`; by default PVCs outlive the pods that used them
4. **State Warmup**: Consider warm-up time for caches/databases
5. **Split Read/Write**: Scale read replicas independently from write nodes

## Pattern 2: Multi-Cluster & Multi-Region Autoscaling

### Architecture Overview

```
┌──────────────────────────────────────────────────────────────────────┐
│              MULTI-CLUSTER AUTOSCALING ARCHITECTURE                 │
│                                                                      │
│  ┌────────────────┐     ┌────────────────┐     ┌────────────────┐  │
│  │   REGION 1     │     │   REGION 2     │     │   REGION 3     │  │
│  │   (US-EAST)    │     │   (EU-WEST)    │     │   (AP-SOUTH)   │  │
│  │                │     │                │     │                │  │
│  │  EKS Cluster 1 │     │  EKS Cluster 2 │     │  EKS Cluster 3 │  │
│  │  • HPA         │     │  • HPA         │     │  • HPA         │  │
│  │  • Karpenter   │     │  • Karpenter   │     │  • Karpenter   │  │
│  │  • Local LB    │     │  • Local LB    │     │  • Local LB    │  │
│  └───────┬────────┘     └───────┬────────┘     └───────┬────────┘  │
│          │                      │                      │            │
│          └──────────────────────┴──────────────────────┘            │
│                               ↓                                     │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │               GLOBAL LOAD BALANCER                             │ │
│  │                                                                 │ │
│  │  • Route 53 / CloudFlare / Global Accelerator                 │ │
│  │  • Geographic routing                                          │ │
│  │  • Latency-based routing                                       │ │
│  │  • Weighted routing (for gradual shifts)                      │ │
│  └────────────────────────────────────────────────────────────────┘ │
│                               ↓                                     │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │            CENTRALIZED AUTOSCALING CONTROLLER                  │ │
│  │                                                                 │ │
│  │  • Aggregate metrics from all clusters                         │ │
│  │  • Intelligent workload distribution                           │ │
│  │  • Cost-aware cluster selection                               │ │
│  │  • Capacity prediction                                         │ │
│  └────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
```

### Pattern 2A: Federated HPA with Karmada

KubeFed, the project older guides use for this, is archived. [Karmada](https://karmada.io/) offers the same idea with a maintained API: a `FederatedHPA` decides the total replica count from metrics merged across member clusters, and a `PropagationPolicy` divides that total between them. It needs `karmada-metrics-adapter` installed on the Karmada control plane.

```yaml
# Applied to the Karmada API server, next to an ordinary Deployment named my-app
apiVersion: policy.karmada.io/v1alpha1
kind: PropagationPolicy
metadata:
  name: my-app
  namespace: production
spec:
  resourceSelectors:
  - apiVersion: apps/v1
    kind: Deployment
    name: my-app
  placement:
    clusterAffinity:
      clusterNames:
      - us-east-1-cluster
      - eu-west-1-cluster
      - ap-south-1-cluster
    replicaScheduling:
      replicaSchedulingType: Divided
      replicaDivisionPreference: Weighted
      weightPreference:
        staticWeightList:
        - targetCluster:
            clusterNames: ["us-east-1-cluster"]
          weight: 4
        - targetCluster:
            clusterNames: ["eu-west-1-cluster"]
          weight: 3
        - targetCluster:
            clusterNames: ["ap-south-1-cluster"]
          weight: 3

---
apiVersion: autoscaling.karmada.io/v1alpha1
kind: FederatedHPA
metadata:
  name: my-app
  namespace: production
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  minReplicas: 10   # Totals across all clusters, not per cluster
  maxReplicas: 100

  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70
```

### Pattern 2B: Independent HPAs per Cluster

Most multi-region setups do not need a federation layer. Give each cluster its own HPA on its own local traffic, and let the global load balancer decide where that traffic goes. Clusters then keep scaling when the control plane of another region is down. Bounds that differ by region belong in a Kustomize or Helm overlay:

```yaml
# overlays/us-east-1/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
- ../../base        # Deployment + HPA with minReplicas 3, maxReplicas 20
patches:
- target:
    kind: HorizontalPodAutoscaler
    name: my-app
  patch: |-
    - op: replace
      path: /spec/minReplicas
      value: 5      # Higher baseline in the primary region
    - op: replace
      path: /spec/maxReplicas
      value: 50     # Room to absorb another region's failover traffic
```

### Pattern 2C: Global Metrics Aggregation with Thanos

With the Part 4 stack, the operator runs the Thanos sidecar for you. Give every cluster a distinct external label, or Thanos cannot tell their series apart:

```yaml
# kube-prometheus-stack values, one variant per cluster
prometheus:
  thanosService:
    enabled: true
  prometheusSpec:
    externalLabels:
      cluster: us-east-1
    thanos:
      objectStorageConfig:
        existingSecret:
          name: thanos-objstore
          key: objstore.yaml
```

```yaml
# Thanos Query (global query layer)
apiVersion: apps/v1
kind: Deployment
metadata:
  name: thanos-query
  namespace: monitoring
spec:
  replicas: 2
  selector:
    matchLabels:
      app: thanos-query
  template:
    metadata:
      labels:
        app: thanos-query
    spec:
      containers:
      - name: thanos-query
        image: quay.io/thanos/thanos:v0.37.2
        args:
        - query
        - --http-address=0.0.0.0:9090
        - --grpc-address=0.0.0.0:10901
        # One endpoint per cluster. These are private DNS names of internal load balancers:
        # another cluster's *.svc.cluster.local names do not resolve here.
        - --endpoint=thanos-us-east-1.internal.example.com:10901
        - --endpoint=thanos-eu-west-1.internal.example.com:10901
        - --endpoint=thanos-ap-south-1.internal.example.com:10901
        - --query.replica-label=prometheus_replica
        ports:
        - containerPort: 9090
          name: http
        - containerPort: 10901
          name: grpc
```

Use the global view for dashboards and capacity planning. Do not feed a global request rate to each cluster's HPA: every cluster would then provision for the traffic of all three.

## Pattern 3: Aggressive Cost Optimization

### Spot Instance Strategy with Multiple Fallbacks

Karpenter tries the highest-weight NodePool that can satisfy a pod, so the spot pool gets the higher weight and the on-demand pool is the fallback. Interruptions are handled by Karpenter's SQS queue (Part 2). The workload needs no toleration for them; tolerating Karpenter's `karpenter.sh/disrupted` taint would schedule pods onto nodes that are being drained.

```yaml
# Karpenter NodePool with spot + on-demand mix
---
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: cost-optimized-spot
spec:
  template:
    metadata:
      labels:
        workload-type: spot-eligible
        cost-optimized: "true"
    spec:
      requirements:
      # Maximize spot instance types for availability
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["spot"]

      # Allow wide range of instance types
      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["c", "m", "r"]  # Compute, general, memory

      - key: karpenter.k8s.aws/instance-generation
        operator: Gt
        values: ["4"]  # Generation 5+

      # Size flexibility
      - key: karpenter.k8s.aws/instance-size
        operator: In
        values: ["large", "xlarge", "2xlarge", "4xlarge"]

      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: cost-optimized

      # v1: expireAfter lives under spec.template.spec
      expireAfter: 12h  # Refresh nodes every 12 hours

  # Higher weight = tried first (Karpenter picks the highest-weight matching pool)
  weight: 50

  # Aggressive consolidation
  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 30s

  limits:
    cpu: "500"
    memory: 1000Gi

---
# On-demand fallback NodePool
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: on-demand-fallback
spec:
  template:
    metadata:
      labels:
        workload-type: on-demand-fallback
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["on-demand"]

      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["m", "c"]

      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: cost-optimized

  weight: 10  # Lower priority, used when spot unavailable

  limits:
    cpu: "200"

---
# Application deployment that prefers spot
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cost-sensitive-app
  namespace: production
spec:
  replicas: 10
  selector:
    matchLabels:
      app: cost-sensitive-app
  template:
    metadata:
      labels:
        app: cost-sensitive-app
    spec:
      # Prefer spot nodes; on-demand is used only when no spot node can be launched
      affinity:
        nodeAffinity:
          preferredDuringSchedulingIgnoredDuringExecution:
          - weight: 100
            preference:
              matchExpressions:
              - key: karpenter.sh/capacity-type
                operator: In
                values: ["spot"]

      # Topology spread for availability
      topologySpreadConstraints:
      - maxSkew: 1
        topologyKey: topology.kubernetes.io/zone
        whenUnsatisfiable: DoNotSchedule
        labelSelector:
          matchLabels:
            app: cost-sensitive-app

      containers:
      - name: app
        image: myapp:v1.0
        resources:
          requests:
            cpu: 500m
            memory: 512Mi

---
# PDB: limits consolidation and drift, and paces a spot drain. It cannot stop an
# interruption: the instance is reclaimed two minutes after the notice either way.
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: cost-sensitive-app-pdb
  namespace: production
spec:
  minAvailable: 70%
  selector:
    matchLabels:
      app: cost-sensitive-app
```

### Where Cost Decisions Are Made

The scheduler places pods on nodes you already pay for, so scoring nodes by price there saves nothing. Two other places matter:

- **Provisioning:** Karpenter launches from the cheapest instance types that satisfy the pending pods, and consolidation later replaces or removes nodes that became too expensive for what runs on them.
- **Bin packing:** the `NodeResourcesFit` plugin with the `MostAllocated` scoring strategy fills nodes before spreading, which leaves empty ones to remove. EKS does not let you reconfigure the default scheduler, so this means running a second scheduler; try consolidation first.

### FinOps Dashboard and Automation

`kube_node_labels` carries the capacity type only if kube-state-metrics may export that label. In the Part 4 Helm values, set `kube-state-metrics.metricLabelsAllowlist` to `["nodes=[karpenter.sh/capacity-type]"]`. The $0.04 per core-hour, $0.005 per GB-hour and $1,000 daily budget below are placeholders.

```yaml
# CronJob for daily cost optimization report
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: cost-optimization-report
  namespace: finops
spec:
  schedule: "0 9 * * *"  # Daily at 9 AM
  jobTemplate:
    spec:
      template:
        spec:
          serviceAccountName: finops-reporter
          containers:
          - name: reporter
            image: finops-reporter:v1.0  # Your image: bash, curl, jq and awk
            env:
            - name: PROMETHEUS_URL
              value: "http://prometheus-kube-prometheus-prometheus.monitoring:9090"
            - name: SLACK_WEBHOOK
              valueFrom:
                secretKeyRef:
                  name: slack-webhook
                  key: url
            command:
            - /bin/bash
            - -c
            - |
              set -euo pipefail

              # Assumed unit prices; replace with your own blended rates
              CPU_HOUR=0.04
              GB_HOUR=0.005

              # First value of an instant query, or 0 when the result is empty
              query() {
                curl -sfG "$PROMETHEUS_URL/api/v1/query" --data-urlencode "query=$1"
              }
              value() {
                query "$1" | jq -r '.data.result[0].value[1] // "0"'
              }

              TOTAL_CPU=$(value 'sum(kube_pod_container_resource_requests{resource="cpu"})')
              TOTAL_MEM=$(value 'sum(kube_pod_container_resource_requests{resource="memory"})')
              DAILY_COST=$(awk -v c="$TOTAL_CPU" -v m="$TOTAL_MEM" -v pc="$CPU_HOUR" -v pm="$GB_HOUR" \
                'BEGIN { printf "%.2f", (c * pc + m / 1073741824 * pm) * 24 }')

              echo "=== Daily Cost Optimization Report ==="
              echo "Daily cost of requested resources: \$${DAILY_COST}"

              echo ""
              echo "=== Containers requesting more than 2x their VPA target ==="
              # Recording rule from Part 5, Strategy 3
              query 'namespace_workload_pod_container:vpa_cpu_request_ratio > 2' \
                | jq -r '.data.result[] | "\(.metric.namespace)/\(.metric.pod)/\(.metric.container): \(.value[1])x"'

              ONDEMAND_COUNT=$(value 'count(kube_node_labels{label_karpenter_sh_capacity_type="on-demand"})')
              echo ""
              echo "On-demand nodes: $ONDEMAND_COUNT (check which workloads could run on spot)"

              # Send to Slack
              jq -n --arg text "Daily cost of requested resources: \$${DAILY_COST}" '{text: $text}' \
                | curl -sf -X POST "$SLACK_WEBHOOK" -H 'Content-Type: application/json' -d @-

          restartPolicy: OnFailure

---
# PrometheusRule for cost alerts
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: cost-alerts
  namespace: monitoring
  labels:
    release: prometheus  # Must match Prometheus release name
spec:
  groups:
  - name: cost-optimization
    interval: 5m
    rules:
    # Alert when daily cost exceeds budget
    - alert: DailyCostExceedsBudget
      expr: |
        (
          sum(kube_pod_container_resource_requests{resource="cpu"}) * 0.04 +
          sum(kube_pod_container_resource_requests{resource="memory"}) / 1073741824 * 0.005
        ) * 24 > 1000
      labels:
        severity: warning
        team: finops
      annotations:
        summary: "Daily infrastructure cost exceeds $1000"
        description: "Current daily cost: ${{ $value }}"

    # Alert on underutilized nodes
    - alert: UnderutilizedNodes
      expr: |
        (
          sum(kube_node_status_allocatable{resource="cpu"}) -
          sum(kube_pod_container_resource_requests{resource="cpu"})
        ) / sum(kube_node_status_allocatable{resource="cpu"}) > 0.5
      for: 2h
      labels:
        severity: info
        team: platform
      annotations:
        summary: "Cluster has >50% unused CPU capacity"
        description: "Consider scaling down or consolidating workloads"

    # Spot savings opportunity
    - alert: SpotSavingsOpportunity
      expr: |
        count(kube_node_labels{label_karpenter_sh_capacity_type="on-demand"})
        /
        count(kube_node_labels)
        > 0.3
      for: 4h
      labels:
        severity: info
        team: finops
      annotations:
        summary: ">30% on-demand nodes detected"
        description: "Evaluate workloads for spot instance eligibility"
```

## Pattern 4: Batch Job & Queue-Based Autoscaling

### Pattern 4A: Kubernetes Job Autoscaling with KEDA

```yaml
# KEDA ScaledJob for queue-driven batch processing
---
# No static keys: KEDA uses the IAM role of its operator ServiceAccount, which needs
# sqs:GetQueueAttributes on the queue
apiVersion: keda.sh/v1alpha1
kind: TriggerAuthentication
metadata:
  name: aws-sqs-auth
  namespace: batch-processing
spec:
  podIdentity:
    provider: aws

---
# ScaledJob (not Deployment) for batch processing
apiVersion: keda.sh/v1alpha1
kind: ScaledJob
metadata:
  name: image-processing-job
  namespace: batch-processing
spec:
  # Job template
  jobTargetRef:
    template:
      spec:
        serviceAccountName: image-processor  # IAM role: receive and delete messages
        containers:
        - name: processor
          image: image-processor:v1.0
          env:
          - name: SQS_QUEUE_URL
            value: "https://sqs.us-west-2.amazonaws.com/<ACCOUNT_ID>/image-queue"
          - name: AWS_REGION
            value: "us-west-2"
          resources:
            requests:
              cpu: 2
              memory: 4Gi
            limits:
              cpu: 4
              memory: 8Gi
        restartPolicy: OnFailure

  # Polling interval
  pollingInterval: 10  # Check queue every 10 seconds

  # Max parallel jobs. There is no cooldownPeriod: jobs end on their own.
  maxReplicaCount: 100

  # Successful job retention
  successfulJobsHistoryLimit: 5
  failedJobsHistoryLimit: 5

  # Scaling strategy
  scalingStrategy:
    strategy: "accurate"
    # "default"  = wanted jobs minus RUNNING jobs; use it when the queue length
    #              still counts messages that are being processed
    # "accurate" = wanted jobs minus PENDING jobs; use it when the queue length
    #              excludes them (see scaleOnInFlight below)

  triggers:
  - type: aws-sqs-queue
    authenticationRef:
      name: aws-sqs-auth
    metadata:
      queueURL: "https://sqs.us-west-2.amazonaws.com/<ACCOUNT_ID>/image-queue"
      queueLength: "5"     # Wanted jobs = messages / 5
      scaleOnInFlight: "false"  # Count only messages no job has received yet
      awsRegion: "us-west-2"

---
# Alternative: Kafka-based job scaling
apiVersion: keda.sh/v1alpha1
kind: ScaledJob
metadata:
  name: kafka-consumer-job
  namespace: batch-processing
spec:
  jobTargetRef:
    template:
      spec:
        containers:
        - name: consumer
          image: kafka-consumer:v1.0
          env:
          - name: KAFKA_BROKERS
            value: "kafka:9092"
          - name: KAFKA_TOPIC
            value: "events"
          - name: KAFKA_CONSUMER_GROUP
            value: "batch-processors"
        restartPolicy: OnFailure

  pollingInterval: 15
  maxReplicaCount: 50

  triggers:
  - type: kafka
    metadata:
      bootstrapServers: "kafka:9092"
      consumerGroup: "batch-processors"
      topic: "events"
      lagThreshold: "100"  # One job per 100 messages of lag
      offsetResetPolicy: "latest"
```

### Pattern 4B: Elastic ML Training Jobs with Volcano

Distributed training needs gang scheduling: either enough pods start together or none do. An HPA cannot help here, because a Volcano `Job` has no `/scale` subresource. Elasticity comes from the job itself: it starts once `minAvailable` pods fit and grows towards `replicas` as Karpenter or Cluster Autoscaler adds GPU nodes. The training code must support workers joining and leaving.

```yaml
# Requires the Volcano scheduler and controllers (see volcano.sh for installation)
---
# ML Training job with gang scheduling
apiVersion: batch.volcano.sh/v1alpha1
kind: Job
metadata:
  name: distributed-training
  namespace: ml-training
spec:
  # Minimum pods required to start job
  minAvailable: 6  # 1 master + 3 workers + 2 parameter servers

  schedulerName: volcano

  # Queue for resource management
  queue: ml-training-queue

  # Plugins
  plugins:
    ssh: []        # Enable SSH between pods
    svc: []        # Create service for pod communication
    env: []        # Environment variable injection

  # Policies
  policies:
  - event: PodEvicted
    action: RestartJob
  - event: PodFailed
    action: RestartJob

  # Task groups
  tasks:
  # Master task
  - name: master
    replicas: 1
    minAvailable: 1
    template:
      spec:
        containers:
        - name: tensorflow
          image: tensorflow/tensorflow:latest-gpu
          command:
          - python
          - train.py
          - --role=master
          resources:
            requests:
              cpu: 4
              memory: 16Gi
              nvidia.com/gpu: 1
            limits:
              cpu: 8
              memory: 32Gi
              nvidia.com/gpu: 1

  # Worker tasks (elastic: 3 to start, up to 8 when capacity allows)
  - name: worker
    replicas: 8
    minAvailable: 3
    template:
      spec:
        containers:
        - name: tensorflow
          image: tensorflow/tensorflow:latest-gpu
          command:
          - python
          - train.py
          - --role=worker
          resources:
            requests:
              cpu: 8
              memory: 32Gi
              nvidia.com/gpu: 2
            limits:
              cpu: 16
              memory: 64Gi
              nvidia.com/gpu: 2

  # Parameter server tasks
  - name: ps
    replicas: 2
    minAvailable: 2
    template:
      spec:
        containers:
        - name: tensorflow
          image: tensorflow/tensorflow:latest
          command:
          - python
          - train.py
          - --role=ps
          resources:
            requests:
              cpu: 2
              memory: 8Gi
            limits:
              cpu: 4
              memory: 16Gi

---
# Queue with capacity limits
apiVersion: scheduling.volcano.sh/v1beta1
kind: Queue
metadata:
  name: ml-training-queue
spec:
  weight: 1
  capability:
    cpu: "100"
    memory: "500Gi"
    nvidia.com/gpu: "20"
```

### Pattern 4C: Scheduled Autoscaling (Predictive)

Point the schedule at the HPA's floor, not at the Deployment. If an HPA also manages the Deployment, it overwrites a scheduled `replicas` value at its next sync. (KEDA's `cron` trigger from Part 1 does the same job without an extra controller.)

```yaml
# kubernetes-cronhpa-controller: schedules have SIX fields, starting with seconds
---
apiVersion: autoscaling.alibabacloud.com/v1beta1
kind: CronHorizontalPodAutoscaler
metadata:
  name: business-hours-scaling
  namespace: production
spec:
  scaleTargetRef:
    apiVersion: autoscaling/v2
    kind: HorizontalPodAutoscaler
    name: api-server-hpa

  # Business hours scaling schedule
  jobs:
  # Scale up for morning traffic (8 AM)
  - name: morning-scale-up
    schedule: "0 0 8 * * 1-5"  # Weekdays at 8 AM
    targetSize: 20

  # Scale up for lunch traffic (12 PM)
  - name: lunch-scale-up
    schedule: "0 0 12 * * 1-5"
    targetSize: 30

  # Scale down for evening (6 PM)
  - name: evening-scale-down
    schedule: "0 0 18 * * 1-5"
    targetSize: 15

  # Scale down for night (10 PM)
  - name: night-scale-down
    schedule: "0 0 22 * * *"
    targetSize: 5

  # Weekend minimal scaling
  - name: weekend-minimal
    schedule: "0 0 0 * * 0,6"  # Midnight on Sat/Sun
    targetSize: 3

---
# Alternative: native CronJob that raises the HPA floor
apiVersion: batch/v1
kind: CronJob
metadata:
  name: morning-scale-up
  namespace: production
spec:
  schedule: "0 8 * * 1-5"
  timeZone: "America/New_York"  # Default is the controller's time zone, UTC on EKS
  jobTemplate:
    spec:
      template:
        spec:
          serviceAccountName: autoscaler
          containers:
          - name: kubectl
            image: registry.k8s.io/kubectl:v1.33.4
            command:
            - kubectl
            - patch
            - hpa/api-server-hpa
            - -n
            - production
            - --patch={"spec":{"minReplicas":20}}
          restartPolicy: OnFailure
```

## Pattern 5: Emerging Technologies & Future Patterns

### Pattern 5A: Predictive Autoscaling with Machine Learning

A model that forecasts load from hour, weekday and recent traffic can be as simple as a regression on Prometheus history. How its output is applied matters more than which model you pick:

- **Write the forecast to `minReplicas`, never to the Deployment's `replicas`.** The HPA owns `replicas` and would revert it. Raising the floor pre-warms capacity and leaves the reactive path in charge of whatever the model missed.
- **Bound it.** Clamp the forecast between a safe minimum and a budgeted maximum, so a bad prediction costs money rather than an outage.
- **Fail to the static floor.** If the forecast job errors or its data is stale, restore the default `minReplicas`.

The CronJob in Pattern 4C is already this design with a fixed schedule as the "model". Replace the constant with a prediction only once a backtest on your own history beats the schedule.

### Pattern 5B: Serverless Kubernetes with Knative

```yaml
# Knative Service with autoscaling
---
apiVersion: serving.knative.dev/v1
kind: Service
metadata:
  name: knative-app
  namespace: serverless
spec:
  template:
    metadata:
      annotations:
        # Autoscaling configuration
        autoscaling.knative.dev/class: "kpa.autoscaling.knative.dev"
        autoscaling.knative.dev/metric: "concurrency"
        autoscaling.knative.dev/target: "10"  # Target 10 concurrent requests
        autoscaling.knative.dev/min-scale: "0"  # Scale to zero
        autoscaling.knative.dev/max-scale: "100"
        autoscaling.knative.dev/scale-down-delay: "30s"
        autoscaling.knative.dev/window: "60s"  # Evaluation window

    spec:
      containers:
      - image: myapp:v1.0
        ports:
        - containerPort: 8080
        resources:
          requests:
            cpu: 100m
            memory: 128Mi
          limits:
            cpu: 1000m
            memory: 512Mi

---
# Advanced: RPS-based autoscaling
apiVersion: serving.knative.dev/v1
kind: Service
metadata:
  name: rps-based-app
  namespace: serverless
spec:
  template:
    metadata:
      annotations:
        autoscaling.knative.dev/metric: "rps"  # Requests per second
        autoscaling.knative.dev/target: "100"   # Target 100 RPS per pod
        autoscaling.knative.dev/target-utilization-percentage: "70"
    spec:
      containers:
      - image: myapp:v1.0
        resources:
          requests:
            cpu: 200m
            memory: 256Mi
```

### Pattern 5C: Service Mesh Integration (Istio)

```yaml
# Istio VirtualService with traffic-based autoscaling
---
apiVersion: networking.istio.io/v1beta1
kind: VirtualService
metadata:
  name: my-app
  namespace: production
spec:
  hosts:
  - my-app.example.com
  http:
  - match:
    - headers:
        x-version:
          exact: canary
    route:
    - destination:
        host: my-app
        subset: canary   # Requests with the header always go to the canary
  - route:
    - destination:
        host: my-app
        subset: stable
      weight: 90
    - destination:
        host: my-app
        subset: canary
      weight: 10  # 10% of all other traffic

---
# DestinationRule
apiVersion: networking.istio.io/v1beta1
kind: DestinationRule
metadata:
  name: my-app
  namespace: production
spec:
  host: my-app
  subsets:
  - name: stable
    labels:
      version: stable
  - name: canary
    labels:
      version: canary

---
# HPA using Istio metrics
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: my-app-istio-hpa
  namespace: production
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-app

  minReplicas: 2
  maxReplicas: 50

  metrics:
  # Istio request rate
  - type: Pods
    pods:
      metric:
        name: istio_requests_per_second
      target:
        type: AverageValue
        averageValue: "100"

  # Istio P99 latency
  - type: Pods
    pods:
      metric:
        name: istio_request_duration_p99_seconds
      target:
        type: AverageValue
        averageValue: "200m"  # 0.2 seconds = 200ms

---
# Prometheus rules for Istio metrics
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: istio-custom-metrics
  namespace: monitoring
  labels:
    release: prometheus  # Must match Prometheus release name
spec:
  groups:
  - name: istio-autoscaling
    interval: 15s
    rules:
    - record: istio_requests_per_second
      expr: |
        sum(rate(istio_requests_total{reporter="destination",destination_workload="my-app"}[2m])) by (namespace, pod)

    # Istio reports milliseconds; the HPA target is in seconds
    - record: istio_request_duration_p99_seconds
      expr: |
        histogram_quantile(0.99,
          sum(rate(istio_request_duration_milliseconds_bucket{reporter="destination",destination_workload="my-app"}[2m])) by (namespace, pod, le)
        ) / 1000
```

Both recorded series keep `namespace` and `pod`, which Prometheus Adapter's default rules need to map them to pods. `reporter="destination"` stops each request from being counted twice, once by the client's proxy and once by the server's.

## Best Practices Summary

### Stateful Applications
✅ Use conservative scaling policies (slower scale-up/down)
✅ Implement proper health checks and readiness probes
✅ Plan for data synchronization time
✅ Use PVCs with appropriate storage classes
✅ Consider split architectures (read/write separation)

### Multi-Cluster
✅ Centralize metrics with Thanos or Prometheus federation
✅ Implement intelligent routing with global load balancers
✅ Scale each cluster on its own local traffic
✅ Plan for cross-cluster failover
✅ Monitor inter-cluster latency

### Cost Optimization
✅ Maximize spot usage for workloads that tolerate interruption
✅ Implement aggressive consolidation
✅ Use FinOps dashboards for visibility
✅ Set up cost alerts and budgets
✅ Regular right-sizing reviews

### Batch Jobs
✅ Use KEDA ScaledJobs for queue-driven processing
✅ Implement proper job cleanup policies
✅ Set resource limits to prevent runaway costs
✅ Use gang scheduling for distributed jobs
✅ Monitor job success rates

## Key Takeaways

1. **Stateful Scaling**: Requires careful planning, slower policies, and split read/write architectures
2. **Multi-Cluster**: Centralized metrics and intelligent distribution critical for success
3. **Cost Optimization**: Right-sizing first, then consolidation, then spot; each step multiplies the previous one
4. **Batch Processing**: Queue-based autoscaling with KEDA scales jobs efficiently
5. **Future**: ML-based prediction, serverless K8s, and service mesh integration emerging

## Related Topics

### Autoscaling Series
- **[Part 1: HPA Fundamentals](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)**
- **[Part 2: Cluster Autoscaling](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)**
- **[Part 3: Hands-On Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)**
- **[Part 4: Monitoring & Alerting](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/)**
- **[Part 5: VPA & Resource Optimization](/posts/kubernetes-autoscaling-complete-guide-part5-vpa-resource-optimization/)**

## Conclusion

Advanced autoscaling patterns unlock significant value:

- **Stateful applications** can scale their read replicas; primaries and shards need an operator
- **Multi-cluster deployments** enable global scale and resilience
- **Cost optimization** depends on right-sized requests before anything else
- **Batch processing** scales efficiently with queue-based triggers
- **Emerging technologies** push boundaries of what's possible

These patterns, combined with foundational HPA and VPA, create comprehensive autoscaling architectures that balance performance, cost, and reliability at scale.

Next up: **Part 7 - Production Troubleshooting & War Stories** 🔧

Happy scaling! 🚀
