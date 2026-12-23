---
title: "Kubernetes Autoscaling Complete Guide (Part 2): Cluster Autoscaling & Cloud Providers"
date: 2025-11-09T14:00:00+08:00
draft: false
weight: 2
authors: ["yen"]
categories: ["all", "engineering", "infrastructure"]
tags: ["Kubernetes", "Autoscaling", "EKS", "GKE", "Infrastructure", "Cost Optimization", "DevOps", "Cloud"]
description: "Scale nodes, not just pods: Cluster Autoscaler vs Karpenter, plus EKS, GKE and AKS native options, compared on provisioning speed, bin packing and Spot support."
readTime: "32 min"
series: ["kubernetes-autoscaling-complete-guide"]
---

> Versions, APIs and prices in this guide are as of 2025-11 (the post date); Kubernetes, Karpenter, KEDA and the AWS services change frequently — verify against the current docs.

## Series Overview

This is **Part 2** of the Kubernetes Autoscaling Complete Guide series:

- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Application-level autoscaling with HPA, custom metrics, and KEDA
- **Part 2 (This Post)**: Cluster Autoscaling & Cloud Providers - Infrastructure-level autoscaling with Cluster Autoscaler, Karpenter, and cloud-specific solutions

---

While Horizontal Pod Autoscaler (HPA) manages application-level scaling by adjusting pod replicas (covered in [Part 1](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)), production Kubernetes environments require intelligent cluster-level autoscaling that dynamically provisions and deprovisions compute resources. This comprehensive guide explores advanced autoscaling strategies across node management, cloud provider integrations, and cutting-edge autoscaling technologies.

## The Complete Autoscaling Picture

### Multi-Layer Autoscaling Architecture

Effective Kubernetes autoscaling operates across three interconnected layers:

```
┌─────────────────────────────────────────────────────────────────────────┐
│                   KUBERNETES AUTOSCALING LAYERS                        │
│                                                                         │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │  LAYER 3: APPLICATION AUTOSCALING                                │  │
│  │  • HPA (Horizontal Pod Autoscaler)                               │  │
│  │  • VPA (Vertical Pod Autoscaler)                                 │  │
│  │  • KEDA (Event-Driven Autoscaling)                              │  │
│  │  ↓ Scales pod replicas based on metrics                          │  │
│  └──────────────────────────────────────────────────────────────────┘  │
│                              ↓                                          │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │  LAYER 2: CLUSTER AUTOSCALING (This Guide's Focus)              │  │
│  │  • Cluster Autoscaler                                             │  │
│  │  • Karpenter                                                      │  │
│  │  • Cloud Provider Native Autoscaling                             │  │
│  │  ↓ Provisions/deprovisions nodes based on pod scheduling         │  │
│  └──────────────────────────────────────────────────────────────────┘  │
│                              ↓                                          │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │  LAYER 1: INFRASTRUCTURE AUTOSCALING                             │  │
│  │  • VM Instance Groups                                             │  │
│  │  • AWS Auto Scaling Groups                                        │  │
│  │  • Azure VM Scale Sets                                            │  │
│  │  ↓ Manages underlying compute infrastructure                      │  │
│  └──────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

### Why Cluster Autoscaling Matters

| Aspect | Without Cluster Autoscaling | With Cluster Autoscaling |
|--------|----------------------------|--------------------------|
| **Capacity** | Sized for peak, paid for 24/7 | Follows pod requests, within min/max bounds |
| **Incident Response** | Manual node provisioning | Automated capacity addition |
| **Scaling Time** | Hours (manual) | Minutes (automated) |
| **Operational Burden** | High (capacity planning) | Lower (limits, PDBs and requests still need care) |

## Approach 1: Kubernetes Cluster Autoscaler (CA)

### Overview and Architecture

The Cluster Autoscaler is the official Kubernetes project that automatically adjusts cluster size based on pod scheduling needs. It's the most mature and widely adopted cluster autoscaling solution.

**How Cluster Autoscaler Works:**

```
┌─────────────────────────────────────────────────────────────────────┐
│              CLUSTER AUTOSCALER DECISION FLOW                      │
│                                                                     │
│  Pod Created → Pending State → CA Detects → Check Node Groups      │
│       ↓             ↓              ↓               ↓                │
│  Scheduler     No Resources   Evaluation     Available Types       │
│  Attempts      Available      Logic          & Constraints         │
│       ↓             ↓              ↓               ↓                │
│  Fails to      Triggers CA    Simulates      Selects Best          │
│  Schedule      Scale-Up       Placement      Node Group            │
│       ↓             ↓              ↓               ↓                │
│  Remains       Provisions      Tests Fit      Expands Group        │
│  Pending       New Node       Scenarios       (Cloud API)          │
│                     ↓              ↓               ↓                │
│              Node Joins    Pod Scheduled    Pod Running            │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │            SCALE-DOWN LOGIC (Proactive)                     │   │
│  │                                                              │   │
│  │  Every 10s: Check node utilization                          │   │
│  │    ↓                                                         │   │
│  │  Node < 50% utilized for 10+ minutes?                       │   │
│  │    ↓                                                         │   │
│  │  Can all pods be rescheduled elsewhere?                     │   │
│  │    ↓                                                         │   │
│  │  Safe to drain? (PDBs, local storage, etc.)                 │   │
│  │    ↓                                                         │   │
│  │  Cordon → Drain → Terminate Node                            │   │
│  └─────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────┘
```

### Implementation: Cluster Autoscaler on Self-Managed Kubernetes

**Step 1: IAM Setup (AWS Example)**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "autoscaling:DescribeAutoScalingGroups",
        "autoscaling:DescribeAutoScalingInstances",
        "autoscaling:DescribeLaunchConfigurations",
        "autoscaling:DescribeScalingActivities",
        "autoscaling:DescribeTags",
        "ec2:DescribeImages",
        "ec2:DescribeInstanceTypes",
        "ec2:DescribeLaunchTemplateVersions",
        "ec2:GetInstanceTypesFromInstanceRequirements",
        "eks:DescribeNodegroup"
      ],
      "Resource": ["*"]
    },
    {
      "Effect": "Allow",
      "Action": [
        "autoscaling:SetDesiredCapacity",
        "autoscaling:TerminateInstanceInAutoScalingGroup"
      ],
      "Resource": ["*"],
      "Condition": {
        "StringEquals": {
          "aws:ResourceTag/k8s.io/cluster-autoscaler/enabled": "true",
          "aws:ResourceTag/k8s.io/cluster-autoscaler/my-cluster-name": "owned"
        }
      }
    }
  ]
}
```

The condition limits the two write actions to Auto Scaling groups that carry the tags from Step 2, so a compromised autoscaler cannot resize or terminate anything else in the account.

**Step 2: Auto Scaling Group Tags**

```bash
# Tag ASG for Cluster Autoscaler discovery
aws autoscaling create-or-update-tags \
  --tags \
    ResourceId=my-asg-name,ResourceType=auto-scaling-group,Key=k8s.io/cluster-autoscaler/enabled,Value=true,PropagateAtLaunch=false \
    ResourceId=my-asg-name,ResourceType=auto-scaling-group,Key=k8s.io/cluster-autoscaler/my-cluster-name,Value=owned,PropagateAtLaunch=false
```

**Step 3: Cluster Autoscaler Deployment**

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: cluster-autoscaler
  namespace: kube-system
  annotations:
    eks.amazonaws.com/role-arn: arn:aws:iam::123456789012:role/cluster-autoscaler-role

---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: cluster-autoscaler
rules:
- apiGroups: [""]
  resources: ["events", "endpoints"]
  verbs: ["create", "patch"]
- apiGroups: [""]
  resources: ["pods/eviction"]
  verbs: ["create"]
- apiGroups: [""]
  resources: ["pods/status"]
  verbs: ["update"]
- apiGroups: [""]
  resources: ["endpoints"]
  resourceNames: ["cluster-autoscaler"]
  verbs: ["get", "update"]
- apiGroups: [""]
  resources: ["nodes"]
  verbs: ["watch", "list", "get", "update"]
- apiGroups: [""]
  resources: ["namespaces", "pods", "services", "replicationcontrollers", "persistentvolumeclaims", "persistentvolumes"]
  verbs: ["watch", "list", "get"]
- apiGroups: ["extensions"]
  resources: ["replicasets", "daemonsets"]
  verbs: ["watch", "list", "get"]
- apiGroups: ["policy"]
  resources: ["poddisruptionbudgets"]
  verbs: ["watch", "list"]
- apiGroups: ["apps"]
  resources: ["statefulsets", "replicasets", "daemonsets"]
  verbs: ["watch", "list", "get"]
- apiGroups: ["storage.k8s.io"]
  resources: ["storageclasses", "csinodes", "csidrivers", "csistoragecapacities", "volumeattachments"]
  verbs: ["watch", "list", "get"]
- apiGroups: ["batch"]
  resources: ["jobs"]
  verbs: ["watch", "list", "get", "patch"]
- apiGroups: ["coordination.k8s.io"]
  resources: ["leases"]
  verbs: ["create"]
- apiGroups: ["coordination.k8s.io"]
  resourceNames: ["cluster-autoscaler"]
  resources: ["leases"]
  verbs: ["get", "update"]

---
# Status report and the priority-expander ConfigMap
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: cluster-autoscaler
  namespace: kube-system
rules:
- apiGroups: [""]
  resources: ["configmaps"]
  verbs: ["create", "list", "watch"]
- apiGroups: [""]
  resources: ["configmaps"]
  resourceNames: ["cluster-autoscaler-status", "cluster-autoscaler-priority-expander"]
  verbs: ["delete", "get", "update", "watch"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: cluster-autoscaler
  namespace: kube-system
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: cluster-autoscaler
subjects:
- kind: ServiceAccount
  name: cluster-autoscaler
  namespace: kube-system

---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: cluster-autoscaler
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: cluster-autoscaler
subjects:
- kind: ServiceAccount
  name: cluster-autoscaler
  namespace: kube-system

---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cluster-autoscaler
  namespace: kube-system
  labels:
    app: cluster-autoscaler
spec:
  replicas: 1
  selector:
    matchLabels:
      app: cluster-autoscaler
  template:
    metadata:
      labels:
        app: cluster-autoscaler
      annotations:
        prometheus.io/scrape: "true"
        prometheus.io/port: "8085"
    spec:
      priorityClassName: system-cluster-critical
      serviceAccountName: cluster-autoscaler
      containers:
      # The CA minor version must match the cluster minor version (v1.33.x for the EKS 1.33 cluster in Part 3)
      - image: registry.k8s.io/autoscaling/cluster-autoscaler:v1.33.0
        name: cluster-autoscaler
        resources:
          limits:
            cpu: 100m
            memory: 600Mi
          requests:
            cpu: 100m
            memory: 600Mi
        command:
        - ./cluster-autoscaler
        - --v=4
        - --stderrthreshold=info
        - --cloud-provider=aws
        - --skip-nodes-with-local-storage=false
        - --expander=least-waste
        - --node-group-auto-discovery=asg:tag=k8s.io/cluster-autoscaler/enabled,k8s.io/cluster-autoscaler/my-cluster-name
        - --balance-similar-node-groups
        - --skip-nodes-with-system-pods=false
        # Scale-down configuration
        - --scale-down-enabled=true
        - --scale-down-delay-after-add=10m
        - --scale-down-unneeded-time=10m
        - --scale-down-utilization-threshold=0.5
        # Advanced options
        - --max-node-provision-time=15m
        - --max-graceful-termination-sec=600
        - --max-scale-down-parallelism=10
        - --max-total-unready-percentage=45
        - --ok-total-unready-count=3
        - --new-pod-scale-up-delay=0s
        env:
        - name: AWS_REGION
          value: us-west-2
        volumeMounts:
        - name: ssl-certs
          mountPath: /etc/ssl/certs/ca-certificates.crt
          readOnly: true
      volumes:
      - name: ssl-certs
        hostPath:
          path: /etc/ssl/certs/ca-bundle.crt
```

### Configuration Options Explained

**Expander Strategies:**

| Expander | Selection Logic | Use Case |
|----------|----------------|----------|
| **least-waste** | Minimize unused resources | Cost optimization |
| **most-pods** | Fit most pending pods | High pod density |
| **priority** | User-defined priorities | Multi-tier workloads |
| **random** | Random selection | Testing/development |
| **price** | Lowest cost nodes | Only on providers that implement pricing (GCE, not AWS) |

**Scale-Down Configuration:**

```yaml
# Conservative scale-down (production)
--scale-down-delay-after-add=15m        # Wait 15 min after scale-up
--scale-down-unneeded-time=20m          # Node idle for 20 min
--scale-down-utilization-threshold=0.5  # Below 50% utilization

# Aggressive scale-down (dev/staging)
--scale-down-delay-after-add=5m
--scale-down-unneeded-time=5m
--scale-down-utilization-threshold=0.7  # Below 70%: a HIGHER threshold makes more nodes removable
```

### Advanced: Multi-Node Group Configuration

```yaml
# Multiple node groups with different characteristics
command:
- ./cluster-autoscaler
- --cloud-provider=aws
# Priority first; least-waste breaks ties inside one priority level
- --expander=priority,least-waste

# Explicit node groups (use these or --node-group-auto-discovery, not both for the same ASG)
- --nodes=1:10:my-cluster-general-asg      # General purpose
- --nodes=0:20:my-cluster-spot-asg         # Spot instances
- --nodes=0:5:my-cluster-gpu-asg           # GPU nodes
- --nodes=2:8:my-cluster-memory-asg        # Memory-optimized
```

The `priority` expander reads the ConfigMap below. The **highest** number wins, and only node groups that can actually fit the pending pod are compared, so a GPU pod still gets a GPU node. The name and namespace are fixed: the autoscaler looks for exactly this ConfigMap.

```yaml
# Priority-based expander configuration: prefer spot, GPU last
apiVersion: v1
kind: ConfigMap
metadata:
  name: cluster-autoscaler-priority-expander
  namespace: kube-system
data:
  priorities: |
    100:
      - .*-spot-.*
    50:
      - .*-general-.*
    20:
      - .*-memory-.*
    10:
      - .*-gpu-.*
```

### Preventing Unwanted Scale-Down

**Node Annotations:**

```bash
# Prevent node from being scaled down
kubectl annotate node ip-10-0-1-234.ec2.internal \
  cluster-autoscaler.kubernetes.io/scale-down-disabled=true

# Allow scale-down again
kubectl annotate node ip-10-0-1-234.ec2.internal \
  cluster-autoscaler.kubernetes.io/scale-down-disabled-
```

**Pod Annotations:**

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: critical-pod
  annotations:
    # Prevent node with this pod from scaling down
    cluster-autoscaler.kubernetes.io/safe-to-evict: "false"
spec:
  containers:
  - name: app
    image: myapp:v1.0
```

### Pros and Cons

**Advantages:**

| Benefit | Description | Value |
|---------|-------------|-------|
| **Mature & Stable** | 5+ years production use | Battle-tested reliability |
| **Cloud-Agnostic** | Works on all major clouds | Portability across providers |
| **Active Community** | Official CNCF project | Regular updates, wide support |
| **Cost Optimization** | Automatic scale-down | Depends on how idle the cluster was before |
| **PDB Awareness** | Respects disruption budgets | Safe scaling operations |

**Limitations:**

| Challenge | Impact | Mitigation |
|-----------|--------|------------|
| **Slow Provisioning** | 2-5 min node startup | Use warm pools, overprovisioning |
| **ASG-Based** | Rigid node group structure | Use Karpenter for flexibility |
| **Limited Intelligence** | Basic bin-packing | Priority expander for multi-tier |
| **Scale-Down Delays** | Capacity retained longer | Tune thresholds for workload |
| **Node Group Fragmentation** | Many ASGs to manage | Consolidate where possible |

### When to Use Cluster Autoscaler

**Ideal Scenarios:**

1. **Traditional Kubernetes Clusters** (self-managed or early EKS/GKE)
2. **Regulated Environments** requiring stable, proven technology
3. **Multi-Cloud Deployments** needing consistent behavior
4. **Existing ASG Infrastructure** already in place

**Not Recommended For:**

1. **Highly Dynamic Workloads** → Use Karpenter
2. **Spot-Heavy Strategies** → Karpenter better handles interruptions
3. **Complex Scheduling Requirements** → Karpenter's just-in-time provisioning

### Monitoring Cluster Autoscaler

```yaml
# Prometheus metrics scraping
apiVersion: v1
kind: Service
metadata:
  name: cluster-autoscaler
  namespace: kube-system
  labels:
    app: cluster-autoscaler
spec:
  ports:
  - port: 8085
    protocol: TCP
    targetPort: 8085
    name: metrics
  selector:
    app: cluster-autoscaler

---
# ServiceMonitor for Prometheus Operator
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: cluster-autoscaler
  namespace: kube-system
spec:
  selector:
    matchLabels:
      app: cluster-autoscaler
  endpoints:
  - port: metrics
    interval: 30s
```

**Key Metrics:**

```promql
# Cluster Autoscaler specific metrics
cluster_autoscaler_scaled_up_nodes_total
cluster_autoscaler_scaled_down_nodes_total
cluster_autoscaler_unschedulable_pods_count
cluster_autoscaler_nodes_count
cluster_autoscaler_failed_scale_ups_total

# Alert examples
- alert: ClusterAutoscalerErrors
  expr: rate(cluster_autoscaler_errors_total[15m]) > 0
  for: 15m
  annotations:
    summary: "Cluster Autoscaler experiencing errors"

- alert: UnschedulablePods
  expr: cluster_autoscaler_unschedulable_pods_count > 0
  for: 10m
  annotations:
    summary: "{{ $value }} pods unable to schedule"
```

## Approach 2: Karpenter (Next-Generation Cluster Autoscaling)

### Overview and Architecture

Karpenter is a modern, high-performance Kubernetes cluster autoscaler created by AWS that provisions just-in-time compute resources directly without relying on node groups. It represents a paradigm shift in cluster autoscaling.

**Karpenter vs Cluster Autoscaler:**

```
CLUSTER AUTOSCALER APPROACH:
┌─────────────────────────────────────────────────────┐
│  Pending Pod → Check ASGs → Select ASG → Scale ASG │
│      ↓             ↓            ↓           ↓       │
│  Fixed      Pre-defined    Limited     ASG launches │
│  Node Types   Configs      Choices     the instance │
└─────────────────────────────────────────────────────┘

KARPENTER APPROACH:
┌─────────────────────────────────────────────────────┐
│  Pending Pod → Analyze Needs → Provision Exactly    │
│      ↓              ↓               ↓                │
│  Dynamic      Pod Requests    Right-sized           │
│  Selection    Constraints     Node via EC2 Fleet    │
└─────────────────────────────────────────────────────┘
```

**Key Innovations:**

1. **Just-in-Time Provisioning**: Creates nodes tailored to pending pods
2. **No Node Groups**: Direct EC2 API interaction
3. **Bin-Packing Optimization**: Intelligent consolidation
4. **Fast Provisioning**: Launches instances directly instead of waiting for an ASG to react
5. **Spot Optimization**: Intelligent diversification

### Architecture Overview

```
┌──────────────────────────────────────────────────────────────────┐
│                    KARPENTER ARCHITECTURE                       │
│                                                                  │
│  ┌────────────────┐        ┌────────────────┐                  │
│  │  KARPENTER     │        │  PROVISIONER   │                  │
│  │  CONTROLLER    │───────▶│  RESOURCES     │                  │
│  │                │        │  (CRDs)        │                  │
│  │ • Watch Pods   │        │                │                  │
│  │ • Scheduling   │        │ • NodePool     │                  │
│  │ • Bin-packing  │        │ • EC2NodeClass │                  │
│  └────────────────┘        └────────────────┘                  │
│         ↓                          ↓                            │
│  ┌────────────────────────────────────────┐                    │
│  │     DECISION ENGINE                     │                    │
│  │                                         │                    │
│  │  1. Analyze pending pod requirements   │                    │
│  │  2. Calculate optimal instance types   │                    │
│  │  3. Check spot/on-demand availability  │                    │
│  │  4. Provision via EC2 API              │                    │
│  │  5. Register node to cluster           │                    │
│  └────────────────────────────────────────┘                    │
│         ↓                                                       │
│  ┌────────────────────────────────────────┐                    │
│  │     CONSOLIDATION ENGINE                │                    │
│  │                                         │                    │
│  │  • Continuously analyze utilization    │                    │
│  │  • Replace with cheaper instances      │                    │
│  │  • Bin-pack to fewer nodes             │                    │
│  │  • Handle spot interruptions           │                    │
│  └────────────────────────────────────────┘                    │
└──────────────────────────────────────────────────────────────────┘
```

### Implementation: Karpenter on EKS

**Step 1: Prerequisites and IAM Setup**

```bash
# Set environment variables
export CLUSTER_NAME=my-eks-cluster
export AWS_REGION=us-west-2
export AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
# Karpenter v1 API (GA since Aug 2024). Pin the latest 1.x release from
# https://github.com/aws/karpenter-provider-aws/releases
export KARPENTER_VERSION="<latest-1.x-release>"

# 1. The project's CloudFormation template creates the node role
#    (KarpenterNodeRole-<cluster>), the least-privilege controller policies, and the
#    SQS interruption queue (named after the cluster) with its EventBridge rules
curl -fsSL "https://raw.githubusercontent.com/aws/karpenter-provider-aws/v${KARPENTER_VERSION}/website/content/en/preview/getting-started/getting-started-with-karpenter/cloudformation.yaml" \
  -o karpenter-cfn.yaml
aws cloudformation deploy \
  --stack-name "Karpenter-${CLUSTER_NAME}" \
  --template-file karpenter-cfn.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides "ClusterName=${CLUSTER_NAME}"

# 2. Controller role, assumable only by the karpenter ServiceAccount (IRSA).
#    The cluster needs an IAM OIDC provider (CDK creates one; otherwise use
#    `eksctl utils associate-iam-oidc-provider`)
export OIDC_PROVIDER=$(aws eks describe-cluster --name ${CLUSTER_NAME} \
  --query "cluster.identity.oidc.issuer" --output text | sed 's|https://||')

cat <<EOF > karpenter-controller-trust-policy.json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::${AWS_ACCOUNT_ID}:oidc-provider/${OIDC_PROVIDER}"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "${OIDC_PROVIDER}:aud": "sts.amazonaws.com",
          "${OIDC_PROVIDER}:sub": "system:serviceaccount:karpenter:karpenter"
        }
      }
    }
  ]
}
EOF

aws iam create-role \
  --role-name KarpenterControllerRole-${CLUSTER_NAME} \
  --assume-role-policy-document file://karpenter-controller-trust-policy.json

# Attach every managed policy the stack created (newer releases split them into several)
for policy_arn in $(aws cloudformation describe-stack-resources \
    --stack-name "Karpenter-${CLUSTER_NAME}" \
    --query "StackResources[?ResourceType=='AWS::IAM::ManagedPolicy'].PhysicalResourceId" \
    --output text | tr '\t' '\n'); do
  aws iam attach-role-policy \
    --role-name KarpenterControllerRole-${CLUSTER_NAME} \
    --policy-arn "$policy_arn"
done

# 3. Let nodes that use the node role join the cluster
aws eks create-access-entry \
  --cluster-name ${CLUSTER_NAME} \
  --principal-arn arn:aws:iam::${AWS_ACCOUNT_ID}:role/KarpenterNodeRole-${CLUSTER_NAME} \
  --type EC2_LINUX

# 4. Tag the private subnets and the node security group so the EC2NodeClass can find them
aws ec2 create-tags \
  --resources <private-subnet-ids> <node-security-group-id> \
  --tags Key=karpenter.sh/discovery,Value=${CLUSTER_NAME}
```

**Step 2: Install Karpenter via Helm**

```bash
# Karpenter v1 charts are published to the public ECR OCI registry
# (the old https://charts.karpenter.sh repo only hosts pre-v0.17 charts)
helm upgrade --install karpenter oci://public.ecr.aws/karpenter/karpenter \
  --namespace karpenter \
  --create-namespace \
  --version ${KARPENTER_VERSION} \
  --set serviceAccount.annotations."eks\.amazonaws\.com/role-arn"=arn:aws:iam::${AWS_ACCOUNT_ID}:role/KarpenterControllerRole-${CLUSTER_NAME} \
  --set settings.clusterName=${CLUSTER_NAME} \
  --set settings.interruptionQueue=${CLUSTER_NAME} \
  --set controller.resources.requests.cpu=1 \
  --set controller.resources.requests.memory=1Gi \
  --set controller.resources.limits.cpu=1 \
  --set controller.resources.limits.memory=1Gi \
  --wait
```

**Step 3: Create NodePool Configuration**

Replace `${CLUSTER_NAME}` before applying, for example with `envsubst < nodepool.yaml | kubectl apply -f -`.

```yaml
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: default
spec:
  # Template for nodes
  template:
    metadata:
      labels:
        workload-type: general
    spec:
      # Requirements for node selection
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["spot", "on-demand"]
      - key: kubernetes.io/arch
        operator: In
        values: ["amd64"]
      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["c", "m", "r"]
      - key: karpenter.k8s.aws/instance-generation
        operator: Gt
        values: ["5"]

      # Node configuration (v1: group/kind/name are all required)
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: default

      # Taints for specialized workloads
      taints: []

      # v1: expireAfter moved from spec.disruption to spec.template.spec
      expireAfter: 720h  # 30 days

  # Limits for this NodePool
  limits:
    cpu: "1000"
    memory: 1000Gi

  # Disruption budget (v1 renamed WhenUnderutilized -> WhenEmptyOrUnderutilized)
  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 1m

---
apiVersion: karpenter.k8s.aws/v1
kind: EC2NodeClass
metadata:
  name: default
spec:
  # AMI selection (v1: amiSelectorTerms is required; an alias pins the AMI family)
  amiSelectorTerms:
  - alias: al2023@latest

  # v1: kubelet settings moved from the NodePool to the EC2NodeClass (spec.kubelet).
  # The defaults are right for most clusters: Karpenter discovers the cluster DNS IP, and
  # raising maxPods to 110 needs VPC CNI prefix delegation or pods run out of IPs.

  # Subnet discovery
  subnetSelectorTerms:
  - tags:
      karpenter.sh/discovery: ${CLUSTER_NAME}

  # Security group discovery
  securityGroupSelectorTerms:
  - tags:
      karpenter.sh/discovery: ${CLUSTER_NAME}

  # Node role from the CloudFormation stack; Karpenter manages the instance profile
  role: KarpenterNodeRole-${CLUSTER_NAME}

  # No custom userData needed: Karpenter generates the AL2023 (nodeadm)
  # bootstrap config itself. /etc/eks/bootstrap.sh only exists on AL2 AMIs.

  # Block device mappings
  blockDeviceMappings:
  - deviceName: /dev/xvda
    ebs:
      volumeSize: 50Gi
      volumeType: gp3
      encrypted: true
      deleteOnTermination: true

  # Metadata options
  metadataOptions:
    httpEndpoint: enabled
    httpProtocolIPv6: disabled
    httpPutResponseHopLimit: 1   # Pods cannot reach the node role's credentials
    httpTokens: required

  # Tags applied to EC2 instances
  tags:
    Team: platform
    Environment: production
    ManagedBy: karpenter
```

### Advanced: Multi-NodePool Strategy

**Multi-Tier Configuration** (the `general` and `gpu` EC2NodeClasses follow the `default` one above):

```yaml
# General purpose workloads (spot-optimized)
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: general-spot
spec:
  template:
    metadata:
      labels:
        workload-type: general
        capacity-type: spot
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["spot"]
      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["c", "m", "r"]
      - key: karpenter.k8s.aws/instance-cpu
        operator: In
        values: ["4", "8", "16"]
      - key: karpenter.k8s.aws/instance-generation
        operator: Gt
        values: ["5"]
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: general

  limits:
    cpu: "500"
    memory: 500Gi

  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 30s

---
# On-demand for critical workloads
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: critical-ondemand
spec:
  template:
    metadata:
      labels:
        workload-type: critical
        capacity-type: on-demand
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["on-demand"]
      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["c", "m"]
      - key: karpenter.k8s.aws/instance-size
        operator: In
        values: ["large", "xlarge", "2xlarge"]
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: general
      taints:
      - key: workload
        value: critical
        effect: NoSchedule

  weight: 50  # Higher priority than spot

  limits:
    cpu: "200"

  disruption:
    consolidationPolicy: WhenEmpty
    consolidateAfter: 300s

---
# GPU workloads
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: gpu
spec:
  template:
    metadata:
      labels:
        workload-type: gpu
        nvidia.com/gpu: "true"
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["on-demand", "spot"]
      - key: karpenter.k8s.aws/instance-family
        operator: In
        values: ["g5", "g6"]
      - key: karpenter.k8s.aws/instance-size
        operator: In
        values: ["xlarge", "2xlarge"]
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: gpu
      taints:
      - key: nvidia.com/gpu
        value: "true"
        effect: NoSchedule
      # v1: maxPods now lives in the "gpu" EC2NodeClass (spec.kubelet.maxPods: 50)

  limits:
    cpu: "100"
    nvidia.com/gpu: "16"

  disruption:
    consolidationPolicy: WhenEmpty
    consolidateAfter: 600s

---
# Memory-optimized for caching/databases
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: memory-optimized
spec:
  template:
    metadata:
      labels:
        workload-type: memory-intensive
    spec:
      requirements:
      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["r", "x"]
      - key: karpenter.k8s.aws/instance-memory
        operator: Gt
        values: ["32768"]  # > 32GB RAM
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: general
      taints:
      - key: workload
        value: memory-intensive
        effect: NoSchedule

  limits:
    memory: 1000Gi

  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 300s
```

### Pod Configuration for Karpenter

**Using NodePools Effectively:**

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-app
spec:
  replicas: 10
  selector:
    matchLabels:
      app: web-app
  template:
    metadata:
      labels:
        app: web-app
    spec:
      # Select spot nodes
      nodeSelector:
        karpenter.sh/capacity-type: spot
        workload-type: general

      # No toleration needed for spot interruptions: Karpenter taints the node
      # (karpenter.sh/disrupted:NoSchedule in v1) and drains it gracefully.
      # Do NOT tolerate that taint, or pods get rescheduled onto nodes being removed.

      containers:
      - name: app
        image: myapp:v1.0
        resources:
          requests:
            cpu: "500m"
            memory: "512Mi"
          limits:
            cpu: "1000m"
            memory: "1Gi"

---
# Critical database workload (storage and replication omitted)
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: database
spec:
  serviceName: database
  replicas: 3
  selector:
    matchLabels:
      app: database
  template:
    metadata:
      labels:
        app: database
    spec:
      # Force on-demand nodes
      nodeSelector:
        karpenter.sh/capacity-type: on-demand
        workload-type: critical

      # Require critical node pool
      tolerations:
      - key: workload
        value: critical
        effect: NoSchedule

      affinity:
        # Spread across availability zones
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
          - labelSelector:
              matchExpressions:
              - key: app
                operator: In
                values: ["database"]
            topologyKey: topology.kubernetes.io/zone

      containers:
      - name: postgres
        image: postgres:14
        resources:
          requests:
            cpu: "4000m"
            memory: "16Gi"
```

### Karpenter Best Practices

**1. Consolidation Configuration** (pick one):

```yaml
# Aggressive consolidation (cost-optimized)
disruption:
  consolidationPolicy: WhenEmptyOrUnderutilized
  consolidateAfter: 30s

# Conservative consolidation (stability-focused)
disruption:
  consolidationPolicy: WhenEmpty
  consolidateAfter: 600s

# Disabled consolidation (manual control)
disruption:
  consolidationPolicy: WhenEmpty
  consolidateAfter: Never
```

**2. Spot Interruption Handling:**

```yaml
# Karpenter automatically handles spot interruptions once it is pointed at
# an SQS interruption queue. Since v0.32 the karpenter-global-settings
# ConfigMap is gone; settings are Helm values / env vars on the controller.
# Drift detection is always on in v1 (no feature gate).
settings:
  clusterName: ${CLUSTER_NAME}
  # AWS SQS queue for spot interruption notifications
  interruptionQueue: ${CLUSTER_NAME}
```

**3. Instance Diversification:**

```yaml
requirements:
# Allow many instance types for better spot availability
- key: karpenter.k8s.aws/instance-category
  operator: In
  values: ["c", "m", "r"]
- key: karpenter.k8s.aws/instance-generation
  operator: Gt
  values: ["5"]  # Only use generation 6+
- key: karpenter.k8s.aws/instance-size
  operator: In
  values: ["large", "xlarge", "2xlarge", "4xlarge"]
```

### Pros and Cons

**Advantages:**

| Benefit | Description | Impact |
|---------|-------------|--------|
| **Fast Provisioning** | No ASG in the path; time is EC2 launch plus node bootstrap | Faster scale-out |
| **Cost Optimization** | Right-sized nodes | Less unused capacity per node |
| **No Node Groups** | Direct EC2 API | Simplified management |
| **Intelligent Consolidation** | Automatic bin-packing | Continuous optimization |
| **Spot Optimization** | Diversification + handling | Up to 90% off On-Demand (AWS list claim; varies by type and AZ) |
| **Just-in-Time** | Provisions exact needs | Eliminates waste |

**Limitations:**

| Challenge | Impact | Consideration |
|-----------|--------|---------------|
| **Provider-Specific** | Originated on AWS; an Azure provider (AKS node auto-provisioning) also exists | Not a drop-in across every cloud |
| **Newer Technology** | Less battle-tested | Thorough testing required |
| **Complexity** | More configuration options | Learning curve |
| **Breaking Changes** | Rapid API evolution | Stay updated on versions |

### When to Use Karpenter

**Ideal Scenarios:**

1. **AWS EKS Clusters** (native integration)
2. **Highly Dynamic Workloads** with variable requirements
3. **Spot-Heavy Strategies** needing intelligent diversification
4. **Cost Optimization Focus** as primary driver
5. **Modern Architectures** embracing latest technologies

**Migration Path from Cluster Autoscaler:**

Both controllers react to unschedulable pods, so running them against the same workloads provisions capacity twice. Keep the overlap short:

```bash
# 1. Install Karpenter (steps above) and create the NodePools

# 2. Stop Cluster Autoscaler before relying on Karpenter
kubectl scale deployment cluster-autoscaler -n kube-system --replicas=0

# 3. Shrink the old node group in steps; evicted pods become pending and Karpenter
#    provisions for them. Keep enough managed nodes to run Karpenter itself.
aws eks update-nodegroup-config \
  --cluster-name ${CLUSTER_NAME} \
  --nodegroup-name old-ng \
  --scaling-config minSize=2,maxSize=2,desiredSize=2

# 4. Once stable, remove Cluster Autoscaler
kubectl delete deployment cluster-autoscaler -n kube-system
```

### Monitoring Karpenter

The chart already creates the metrics Service. Turn on its ServiceMonitor instead of writing one:

```bash
helm upgrade karpenter oci://public.ecr.aws/karpenter/karpenter \
  --namespace karpenter --version ${KARPENTER_VERSION} --reuse-values \
  --set serviceMonitor.enabled=true \
  --set serviceMonitor.additionalLabels.release=prometheus
```

Key metrics (v1 names, from the [Karpenter metrics reference](https://karpenter.sh/docs/reference/metrics/)):

```
karpenter_nodeclaims_created_total
karpenter_nodeclaims_terminated_total
karpenter_pods_state
karpenter_voluntary_disruption_decisions_total
karpenter_interruption_received_messages_total
karpenter_cloudprovider_instance_type_offering_available
```

## Approach 3: AWS EKS-Specific Autoscaling

### Managed Node Groups Autoscaling

**Native EKS Integration:**

```typescript
// AWS CDK example
import * as eks from 'aws-cdk-lib/aws-eks';
import * as ec2 from 'aws-cdk-lib/aws-ec2';

// The group only defines the bounds. Nothing scales it until Cluster Autoscaler
// (or an equivalent) runs in the cluster.
const nodeGroup = cluster.addNodegroupCapacity('standard-nodes', {
  instanceTypes: [
    ec2.InstanceType.of(ec2.InstanceClass.M5, ec2.InstanceSize.LARGE),
    ec2.InstanceType.of(ec2.InstanceClass.M5, ec2.InstanceSize.XLARGE),
  ],
  minSize: 2,
  maxSize: 20,
  desiredSize: 5,

  // Spot instances
  capacityType: eks.CapacityType.SPOT,

  // Scaling configuration
  amiType: eks.NodegroupAmiType.AL2023_X86_64_STANDARD, // No AL2 AMIs for EKS 1.33+
  diskSize: 50,

  // Labels and taints
  labels: {
    'workload-type': 'general',
  },

  // No remoteAccess: a key without source security groups opens SSH to 0.0.0.0/0.
  // Use SSM Session Manager instead.
});
```

### EKS Auto Mode

> EKS Auto Mode has been generally available since December 2024 (it was in preview when this section was first drafted). It runs a managed Karpenter for you, so treat it as a first-class alternative to self-managed Cluster Autoscaler or Karpenter.

**Fully Managed Compute:**

AWS runs node provisioning, scaling, patching and consolidation. Compute, block storage and load balancing must be enabled together, and the cluster and node roles must already exist with the Auto Mode managed policies attached.

```bash
aws eks create-cluster \
  --name my-cluster \
  --role-arn arn:aws:iam::<ACCOUNT_ID>:role/<auto-mode-cluster-role> \
  --resources-vpc-config subnetIds=<subnet-a>,<subnet-b> \
  --access-config authenticationMode=API \
  --no-bootstrap-self-managed-addons \
  --compute-config '{"enabled":true,"nodePools":["general-purpose","system"],"nodeRoleArn":"arn:aws:iam::<ACCOUNT_ID>:role/<auto-mode-node-role>"}' \
  --kubernetes-network-config '{"elasticLoadBalancing":{"enabled":true}}' \
  --storage-config '{"blockStorage":{"enabled":true}}'
```

```yaml
# Workload specifications drive capacity
apiVersion: apps/v1
kind: Deployment
metadata:
  name: app
spec:
  replicas: 10
  selector:
    matchLabels:
      app: app
  template:
    metadata:
      labels:
        app: app
    spec:
      containers:
      - name: app
        image: myapp:v1.0
        resources:
          requests:
            cpu: "1000m"
            memory: "2Gi"
      # EKS Auto Mode handles the rest
```

### AWS Fargate for EKS

**Serverless Kubernetes:**

A Fargate profile is an EKS API object, not a Kubernetes resource. Pods that match its selectors run on Fargate (private subnets only):

```bash
aws eks create-fargate-profile \
  --cluster-name my-cluster \
  --fargate-profile-name serverless-apps \
  --pod-execution-role-arn arn:aws:iam::<ACCOUNT_ID>:role/<fargate-pod-execution-role> \
  --subnets <private-subnet-a> <private-subnet-b> \
  --selectors 'namespace=serverless,labels={compute-type=fargate}'
```

```yaml
# Pods automatically run on Fargate
apiVersion: v1
kind: Pod
metadata:
  name: serverless-app
  namespace: serverless
  labels:
    compute-type: fargate
spec:
  containers:
  - name: app
    image: myapp:v1.0
    resources:
      requests:
        cpu: "500m"
        memory: "1Gi"
# No node management needed!
```

**Fargate Pricing Model** (us-east-1 Linux/x86 list price, checked 2026-12):

```
Cost = (vCPU × $0.04048/hour) + (GB RAM × $0.004445/hour)

Example:
2 vCPU + 4GB RAM = (2 × $0.04048) + (4 × $0.004445)
                 = $0.08096 + $0.01778
                 = $0.09874 per hour
                 = $71/month (24/7)

vs EC2 t3.medium (2vCPU, 4GB) = $0.0416/hour = $30/month (720 hours)

EKS adds 256 MB to each pod's memory request and rounds up to the next Fargate size,
so a pod that requests exactly 4 GB is billed for 5 GB.

Fargate Cost-Effective When:
- Intermittent workloads (not 24/7)
- Need zero operational overhead
- Compliance/isolation requirements
```

## Approach 4: GKE-Specific Autoscaling

### GKE Cluster Autoscaler

**Native GKE Integration:**

```bash
# GKE cluster with autoscaling
gcloud container clusters create my-cluster \
  --enable-autoscaling \
  --min-nodes=1 \
  --max-nodes=10 \
  --zone=us-central1-a \
  --machine-type=n1-standard-4 \
  --enable-autoprovisioning \
  --min-cpu=1 \
  --max-cpu=100 \
  --min-memory=1 \
  --max-memory=1000 \
  --autoprovisioning-scopes=https://www.googleapis.com/auth/compute
```

### Node Auto-Provisioning (NAP)

**Intelligent Node Pool Creation:**

```bash
# GKE automatically creates node pools based on workload needs
gcloud container clusters update my-cluster \
  --enable-autoprovisioning \
  --autoprovisioning-config-file=config.yaml

# The scale-down profile is a cluster flag, not part of config.yaml
gcloud container clusters update my-cluster \
  --autoscaling-profile=optimize-utilization   # or balanced
```

```yaml
# config.yaml
resourceLimits:
- resourceType: cpu
  minimum: 1
  maximum: 100
- resourceType: memory
  minimum: 1
  maximum: 1000
- resourceType: nvidia-l4
  minimum: 0
  maximum: 4

management:
  autoUpgrade: true
  autoRepair: true
```

**How NAP Works:**

```
Pod with GPU → No suitable node → NAP creates GPU node pool → Pod schedules
     ↓                ↓                     ↓                      ↓
Specific     Analyze pod        Choose optimal          Auto-scale
Requirements  requirements      instance type           as needed
```

### GKE Autopilot

**Fully Managed GKE:**

```bash
# Create Autopilot cluster
gcloud container clusters create-auto my-autopilot-cluster \
  --region=us-central1

# Autopilot handles:
# - Node provisioning
# - Auto-scaling
# - Security hardening
# - Capacity optimization
# - Networking configuration

# You only manage workloads
kubectl apply -f deployment.yaml

# Autopilot automatically:
# - Provisions right-sized nodes
# - Scales based on pod needs
# - Optimizes cost and performance
# - Handles node upgrades
```

**Autopilot Pricing:** general-purpose Autopilot pods are billed on the CPU, memory and ephemeral storage they *request*, whether or not they use it, plus the per-cluster management fee and egress. Right-sizing requests (Part 5) therefore cuts the bill directly. Unit prices vary by region and compute class; see the [GKE pricing page](https://cloud.google.com/kubernetes-engine/pricing).

### Pros and Cons

**GKE Autoscaling Advantages:**

| Feature | Benefit |
|---------|---------|
| **Node Auto-Provisioning** | Creates optimal node pools automatically |
| **Autopilot Mode** | Zero node management |
| **Integrated Monitoring** | Built-in Cloud Monitoring |
| **Fast Provisioning** | GCE startup optimization |
| **Spot VM Support** | Discounted capacity that can be reclaimed at any time |

**Limitations:**

| Challenge | Impact |
|-----------|--------|
| **GCP Lock-in** | Not portable |
| **Autopilot Constraints** | Limited customization |
| **Cost** | Premium pricing for convenience |

## Approach 5: Azure AKS-Specific Autoscaling

### AKS Cluster Autoscaler

```bash
# Enable cluster autoscaler
az aks update \
  --resource-group myResourceGroup \
  --name myAKSCluster \
  --enable-cluster-autoscaler \
  --min-count 1 \
  --max-count 10

# Multiple node pools
az aks nodepool add \
  --resource-group myResourceGroup \
  --cluster-name myAKSCluster \
  --name spotpool \
  --enable-cluster-autoscaler \
  --min-count 0 \
  --max-count 20 \
  --priority Spot \
  --eviction-policy Delete \
  --spot-max-price -1 \
  --node-vm-size Standard_DS2_v2
```

### Azure Container Instances (ACI) Integration

**Virtual Nodes (Serverless):**

```bash
# Enable virtual nodes
az aks enable-addons \
  --resource-group myResourceGroup \
  --name myAKSCluster \
  --addons virtual-node \
  --subnet-name VirtualNodeSubnet

# Pods with virtual-kubelet toleration run on ACI
apiVersion: v1
kind: Pod
metadata:
  name: serverless-pod
spec:
  containers:
  - name: app
    image: myapp:v1.0
  tolerations:
  - key: virtual-kubelet.io/provider
    operator: Equal
    value: azure
    effect: NoSchedule
  nodeSelector:
    type: virtual-kubelet
```

## Comparison: Cloud Provider Autoscaling Solutions

| Feature | EKS | GKE | AKS |
|---------|-----|-----|-----|
| **Cluster Autoscaler** | ✅ Standard | ✅ Standard | ✅ Standard |
| **Advanced Autoscaler** | Karpenter | Node auto-provisioning (NAP) | Node auto-provisioning (Karpenter-based) |
| **Serverless Pods** | Fargate | Autopilot | ACI Virtual Nodes |
| **Fully Managed** | EKS Auto Mode | Autopilot | AKS Automatic |
| **Spot Instance Support** | ✅ Excellent | ✅ Spot VMs | ✅ Spot VMs |
| **Multi-Architecture** | ✅ ARM64 support | ✅ ARM64 support | ✅ ARM64 support |

## Testing Without Real Nodes: KWOK

[KWOK](https://kwok.sigs.k8s.io/) (Kubernetes WithOut Kubelet) simulates nodes, so you can exercise scheduling and autoscaling logic at large node counts without paying for instances:

```bash
kwok \
  --kubeconfig=~/.kube/config \
  --manage-all-nodes=false \
  --manage-nodes-with-annotation-selector=kwok.x-k8s.io/node=fake
```

## Production Best Practices

### 1. Hybrid Autoscaling Strategy

| Tier | Capacity | Scaled by |
|------|----------|-----------|
| **Critical** | On-demand nodes | Fixed-size managed node group, or an on-demand NodePool |
| **Standard** | Mixed spot / on-demand | Karpenter |
| **Batch** | Spot only | Karpenter with aggressive consolidation |
| **Burst** | Fargate / Autopilot | One pod, one unit of capacity |

### 2. Cost Optimization Tactics

In the order most clusters should try them:

1. Right-size requests (Part 5); every later step multiplies this one
2. Consolidate during low traffic
3. Move interruption-tolerant workloads to spot
4. Cover the remaining steady baseline with Savings Plans or Reserved Instances

### 3. Monitoring and Alerting

```yaml
# Comprehensive autoscaling observability
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: autoscaling-alerts
spec:
  groups:
  - name: cluster-autoscaling
    rules:
    - alert: ClusterFullCapacity
      expr: |
        sum(kube_node_status_allocatable{resource="cpu"})
        - sum(kube_pod_container_resource_requests{resource="cpu"})
        < 10
      for: 5m
      annotations:
        summary: "Cluster near full capacity"

    - alert: HighSpotInterruptionRate
      expr: |
        sum(increase(karpenter_interruption_received_messages_total{message_type="spot_interrupted"}[15m])) > 5
      annotations:
        summary: "High spot interruption rate"

    - alert: AutoscalingDisabled
      expr: up{job="cluster-autoscaler"} == 0 or absent(up{job="cluster-autoscaler"})
      for: 5m
      annotations:
        summary: "Cluster autoscaler is down"

    - alert: NodeProvisioningDelayed
      # kube_pod_status_unschedulable comes from kube-state-metrics
      expr: |
        sum(kube_pod_status_unschedulable) > 10
        and
        sum(increase(karpenter_nodeclaims_created_total[10m])) == 0
      for: 10m
      annotations:
        summary: "Nodes not provisioning despite pending pods"
```

### 4. Testing Autoscaling

```bash
# Test scale-up
kubectl run load-generator-1 --image=busybox:1.28 \
  --restart=Never -- /bin/sh -c \
  "while true; do wget -q -O- http://test-service; sleep 0.01; done"

# Monitor scaling
watch -n 5 'kubectl get nodes; kubectl get hpa; kubectl top nodes'

# Test scale-down
kubectl delete pod load-generator-1   # then observe consolidation

# Test spot interruption (Karpenter)
# terminate-instances skips the two-minute notice, so it does not test the interruption
# queue. Use an AWS FIS experiment with the aws:ec2:send-spot-instance-interruptions action
aws fis start-experiment --experiment-template-id <template-id>

# Verify:
# - New node provisions
# - Pods reschedule
# - No downtime
```

## Related Topics

For comprehensive Kubernetes knowledge, explore these related posts:

### Horizontal Pod Autoscaling
- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Deep dive into HPA, KEDA, custom metrics, and event-driven autoscaling

### Kubernetes Fundamentals
- **[Kubernetes Complete Guide (Part 1): Introduction](/posts/kubernetes-complete-guide-part1-introduction-zh/)** - Architecture, concepts, installation (Traditional Chinese)
- **[Kubernetes Complete Guide (Part 3): Advanced Features](/posts/kubernetes-complete-guide-part3-advanced-zh/)** - RBAC, monitoring, production practices (Traditional Chinese)

### Production Kubernetes
- **[Building Production Kubernetes Platform on AWS EKS](/posts/building-production-kubernetes-platform-aws-eks-cdk/)** - Complete EKS architecture with CDK implementation

## Conclusion

Cluster-level autoscaling has evolved significantly, offering multiple approaches for different needs:

### Decision Framework

**Choose Cluster Autoscaler when:**
- Running on any cloud or on-premises
- Need stable, proven technology
- Existing ASG/node group infrastructure
- Regulatory requirements for specific tech

**Choose Karpenter when:**
- On AWS EKS
- Cost optimization is critical
- Dynamic, unpredictable workloads
- Want latest autoscaling capabilities

**Choose Cloud Provider Solutions when:**
- Deep cloud integration needed
- Minimal operational overhead desired
- Willing to accept vendor lock-in
- Budget allows premium pricing

### Key Takeaways

1. **Layer Your Autoscaling**: Combine pod (HPA) and cluster autoscaling
2. **Start Simple**: Begin with Cluster Autoscaler, evolve to Karpenter/cloud solutions
3. **Embrace Spot**: the largest unit-price discount, for workloads that tolerate interruption
4. **Monitor Comprehensively**: Autoscaling health is critical
5. **Test Under Load**: Validate behavior before production

### Future of Kubernetes Autoscaling

The autoscaling landscape continues evolving:

- **AI-Driven Autoscaling**: Predictive scaling using ML models
- **Multi-Cluster Autoscaling**: Federated capacity management
- **Sustainability-Aware**: Carbon-optimized instance selection
- **FinOps Integration**: Real-time cost optimization
- **Edge Computing**: Autoscaling for edge Kubernetes

By understanding the full spectrum of autoscaling approaches—from traditional Cluster Autoscaler to cutting-edge Karpenter and cloud-native solutions—you can architect Kubernetes platforms that automatically adapt to demand while optimizing costs and maintaining reliability.

The future belongs to intelligent, multi-layered autoscaling strategies that combine the best of opensource innovation with cloud provider capabilities, delivering both operational excellence and cost efficiency at scale.
