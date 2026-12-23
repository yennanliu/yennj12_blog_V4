---
title: "Kubernetes Autoscaling Complete Guide (Part 8): Security, Compliance & Governance"
date: 2025-11-10T02:00:00+08:00
draft: false
weight: 8
authors: ["yen"]
categories: ["all", "engineering", "infrastructure"]
tags: ["Kubernetes", "Security", "RBAC", "Compliance", "Governance", "Multi-tenancy", "OPA", "DevOps"]
description: "Keep autoscaling from becoming a cost or security hole: RBAC scopes, OPA Gatekeeper limits on maxReplicas, multi-tenant quotas, compliance and audit logs."
readTime: "24 min"
series: ["kubernetes-autoscaling-complete-guide"]
---

> Versions, APIs and prices in this guide are as of 2025-11 (the post date); Kubernetes, Karpenter, KEDA and the AWS services change frequently — verify against the current docs.

## Series Overview

This is **Part 8** (Final) of the Kubernetes Autoscaling Complete Guide series:

- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Application-level autoscaling theory
- **[Part 2: Cluster Autoscaling & Cloud Providers](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Infrastructure-level autoscaling
- **[Part 3: Hands-On HPA Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)** - Practical implementation
- **[Part 4: Monitoring, Alerting & Threshold Tuning](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/)** - Production observability
- **[Part 5: VPA & Resource Optimization](/posts/kubernetes-autoscaling-complete-guide-part5-vpa-resource-optimization/)** - Right-sizing strategies
- **[Part 6: Advanced Autoscaling Patterns](/posts/kubernetes-autoscaling-complete-guide-part6-advanced-patterns/)** - Complex architectures
- **[Part 7: Production Troubleshooting & War Stories](/posts/kubernetes-autoscaling-complete-guide-part7-troubleshooting-war-stories/)** - Composite failure scenarios
- **Part 8 (This Post)**: Security, Compliance & Governance - Enterprise-grade security

---

Autoscaling without proper security and governance is a vulnerability multiplier. A misconfigured HPA can scale to thousands of pods, exhausting budgets. Unauthorized VPA modifications can crash production. This final part covers RBAC, admission policies, tenant isolation, compliance controls and audit queries for the EKS cluster built in Part 3.

## The Security Challenge

```
┌────────────────────────────────────────────────────────────────┐
│              AUTOSCALING SECURITY ATTACK SURFACE               │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  THREATS                                                 │  │
│  │                                                          │  │
│  │  1. Unauthorized Scaling                                 │  │
│  │     • Developer raises production maxReplicas to 1000    │  │
│  │     • The node bill grows with it                        │  │
│  │                                                          │  │
│  │  2. Resource Exhaustion Attack                           │  │
│  │     • Malicious HPA maxReplicas: 10000                   │  │
│  │     • Cluster overwhelmed, legitimate workloads starve   │  │
│  │                                                          │  │
│  │  3. Resource Limits Changed via VPA                      │  │
│  │     • VPA raises requests and limits after review        │  │
│  │     • Without maxAllowed there is no ceiling             │  │
│  │                                                          │  │
│  │  4. Compliance Violations                                │  │
│  │     • PCI workload scales onto out-of-scope nodes        │  │
│  │     • Audit logs missing autoscaling decisions           │  │
│  │                                                          │  │
│  │  5. Data Exposure                                        │  │
│  │     • Every scaled pod carries the same ServiceAccount   │  │
│  │     • Every new node carries the same instance role      │  │
│  └──────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────┘
```

## Part 1: RBAC for Autoscaling

### Principle of Least Privilege

```
┌────────────────────────────────────────────────────────────┐
│                 RBAC HIERARCHY                             │
│                                                             │
│  Cluster Admin                                             │
│       ↓                                                     │
│  Platform Team (manage autoscaling infrastructure)         │
│       ↓                                                     │
│  SRE Team (modify HPAs, view VPA/KEDA, all namespaces)     │
│       ↓                                                     │
│  Team Lead (modify autoscaling in team namespace)          │
│       ↓                                                     │
│  Developer (view autoscaling in team namespace)            │
│       ↓                                                     │
│  Application (ServiceAccount with minimal permissions)     │
└────────────────────────────────────────────────────────────┘
```

### Role Definitions

#### 1. Cluster Admin (Full Control)

Bind this role explicitly. Do not add an `aggregate-to-admin` label: that would fold cluster-wide `*` on NodePools into the built-in `admin` role that namespace admins hold.

```yaml
# Cluster-wide autoscaling admin
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: autoscaling-admin
rules:
# HPA permissions
- apiGroups: ["autoscaling"]
  resources: ["horizontalpodautoscalers"]
  verbs: ["*"]

# VPA permissions
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalers"]
  verbs: ["*"]

# KEDA permissions
- apiGroups: ["keda.sh"]
  resources: ["scaledobjects", "scaledjobs", "triggerauthentications", "clustertriggerauthentications"]
  verbs: ["*"]

# Cluster Autoscaler config
- apiGroups: [""]
  resources: ["configmaps"]
  resourceNames: ["cluster-autoscaler-status"]
  verbs: ["get", "list", "watch", "update"]

# Karpenter permissions
- apiGroups: ["karpenter.sh"]
  resources: ["nodepools", "nodeclaims"]
  verbs: ["*"]

- apiGroups: ["karpenter.k8s.aws"]
  resources: ["ec2nodeclasses"]
  verbs: ["*"]

# Metrics (for debugging)
- apiGroups: ["metrics.k8s.io"]
  resources: ["pods", "nodes"]
  verbs: ["get", "list"]

---
# Bind to platform team
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: platform-team-autoscaling-admin
subjects:
- kind: Group
  name: platform-team
  apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: ClusterRole
  name: autoscaling-admin
  apiGroup: rbac.authorization.k8s.io
```

#### 2. SRE Team (Modify HPAs, View the Rest)

```yaml
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: autoscaling-operator
rules:
# HPA management
- apiGroups: ["autoscaling"]
  resources: ["horizontalpodautoscalers"]
  verbs: ["get", "list", "watch", "update", "patch"]

# VPA view-only (modifications require approval)
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalers"]
  verbs: ["get", "list", "watch"]

# KEDA view
- apiGroups: ["keda.sh"]
  resources: ["scaledobjects", "scaledjobs"]
  verbs: ["get", "list", "watch"]

# View deployments/statefulsets (for context)
- apiGroups: ["apps"]
  resources: ["deployments", "statefulsets", "replicasets"]
  verbs: ["get", "list", "watch"]

# View pods and nodes
- apiGroups: [""]
  resources: ["pods", "nodes"]
  verbs: ["get", "list", "watch"]

# Metrics access
- apiGroups: ["metrics.k8s.io"]
  resources: ["pods", "nodes"]
  verbs: ["get", "list"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: sre-team-autoscaling-operator
subjects:
- kind: Group
  name: sre-team
  apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: ClusterRole
  name: autoscaling-operator
  apiGroup: rbac.authorization.k8s.io
```

#### 3. Team Lead (Namespace-Scoped)

```yaml
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: autoscaling-manager
  namespace: team-a
rules:
# HPA management within namespace
- apiGroups: ["autoscaling"]
  resources: ["horizontalpodautoscalers"]
  verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]

# VPA management with restrictions (via admission webhook)
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalers"]
  verbs: ["get", "list", "watch", "create", "update", "patch"]

# KEDA management
- apiGroups: ["keda.sh"]
  resources: ["scaledobjects", "triggerauthentications"]
  verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]

# View workloads
- apiGroups: ["apps"]
  resources: ["deployments", "statefulsets"]
  verbs: ["get", "list", "watch"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: team-lead-autoscaling-manager
  namespace: team-a
subjects:
- kind: User
  name: alice@example.com
  apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: Role
  name: autoscaling-manager
  apiGroup: rbac.authorization.k8s.io
```

#### 4. Developer (View-Only)

```yaml
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: autoscaling-viewer
  namespace: team-a
rules:
# View HPA
- apiGroups: ["autoscaling"]
  resources: ["horizontalpodautoscalers"]
  verbs: ["get", "list", "watch"]

# View VPA
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalers"]
  verbs: ["get", "list", "watch"]

# View KEDA
- apiGroups: ["keda.sh"]
  resources: ["scaledobjects", "scaledjobs"]
  verbs: ["get", "list", "watch"]

# View metrics
- apiGroups: ["metrics.k8s.io"]
  resources: ["pods"]
  verbs: ["get", "list"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: developers-autoscaling-viewer
  namespace: team-a
subjects:
- kind: Group
  name: developers
  apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: Role
  name: autoscaling-viewer
  apiGroup: rbac.authorization.k8s.io
```

#### 5. Service Account (Application)

```yaml
---
# The application never calls the Kubernetes API, so it gets no token and no Role.
# Applications should NOT modify their own autoscaling
apiVersion: v1
kind: ServiceAccount
metadata:
  name: my-app
  namespace: production
automountServiceAccountToken: false
```

If an application does need the API, give it its own Role. RBAC cannot express "only its own pod": a Role that allows `get` and `list` on `pods` covers every pod in the namespace.

### Special Use Case: CI/CD Pipeline

```yaml
---
# ServiceAccount for CI/CD to update HPA during deployments
apiVersion: v1
kind: ServiceAccount
metadata:
  name: cicd-deployer
  namespace: production

---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: cicd-autoscaling-deployer
  namespace: production
rules:
# Allow creating/updating HPA during deployment
- apiGroups: ["autoscaling"]
  resources: ["horizontalpodautoscalers"]
  verbs: ["get", "list", "create", "update", "patch"]

# Allow updating VPA (but not deleting)
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalers"]
  verbs: ["get", "list", "create", "update", "patch"]

# Manage deployments
- apiGroups: ["apps"]
  resources: ["deployments"]
  verbs: ["get", "list", "update", "patch"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: cicd-autoscaling-deployer-binding
  namespace: production
subjects:
- kind: ServiceAccount
  name: cicd-deployer
  namespace: production
roleRef:
  kind: Role
  name: cicd-autoscaling-deployer
  apiGroup: rbac.authorization.k8s.io
```

## Part 2: Policy Enforcement with OPA/Gatekeeper

### Install Gatekeeper

```bash
# Install Gatekeeper
kubectl apply -f https://raw.githubusercontent.com/open-policy-agent/gatekeeper/release-3.20/deploy/gatekeeper.yaml

# Verify installation
kubectl get pods -n gatekeeper-system

# Check CRDs
kubectl get crd | grep gatekeeper
```

### Policy 1: Enforce HPA Replica Limits

**Constraint Template:**

```yaml
apiVersion: templates.gatekeeper.sh/v1
kind: ConstraintTemplate
metadata:
  name: k8shpareplicalimits
  annotations:
    description: "Enforces minimum and maximum replica limits for HPAs"
spec:
  crd:
    spec:
      names:
        kind: K8sHpaReplicaLimits
      validation:
        openAPIV3Schema:
          type: object
          properties:
            minReplicas:
              type: integer
              description: "Minimum allowed minReplicas"
            maxReplicas:
              type: integer
              description: "Maximum allowed maxReplicas"

  targets:
    - target: admission.k8s.gatekeeper.sh
      rego: |
        package k8shpareplicalimits

        violation[{"msg": msg}] {
          input.review.kind.kind == "HorizontalPodAutoscaler"
          hpa := input.review.object.spec

          # Check minReplicas
          hpa.minReplicas < input.parameters.minReplicas
          msg := sprintf("HPA minReplicas (%v) is below the allowed minimum (%v)", [hpa.minReplicas, input.parameters.minReplicas])
        }

        violation[{"msg": msg}] {
          input.review.kind.kind == "HorizontalPodAutoscaler"
          hpa := input.review.object.spec

          # Check maxReplicas
          hpa.maxReplicas > input.parameters.maxReplicas
          msg := sprintf("HPA maxReplicas (%v) exceeds the allowed maximum (%v)", [hpa.maxReplicas, input.parameters.maxReplicas])
        }

        violation[{"msg": msg}] {
          input.review.kind.kind == "HorizontalPodAutoscaler"
          hpa := input.review.object.spec

          # Check ratio (minReplicas can be 0 with the HPAScaleToZero feature gate)
          ratio := hpa.maxReplicas / max([hpa.minReplicas, 1])
          ratio > 10
          msg := sprintf("HPA maxReplicas/minReplicas ratio (%v) exceeds 10x", [ratio])
        }
```

**Constraint Instance:**

```yaml
---
# Apply limits to production namespace
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: K8sHpaReplicaLimits
metadata:
  name: production-hpa-limits
spec:
  match:
    kinds:
      - apiGroups: ["autoscaling"]
        kinds: ["HorizontalPodAutoscaler"]
    namespaces:
      - production
  parameters:
    minReplicas: 2      # At least 2 replicas
    maxReplicas: 100    # Max 100 replicas

---
# More permissive for staging
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: K8sHpaReplicaLimits
metadata:
  name: staging-hpa-limits
spec:
  match:
    kinds:
      - apiGroups: ["autoscaling"]
        kinds: ["HorizontalPodAutoscaler"]
    namespaces:
      - staging
  parameters:
    minReplicas: 1
    maxReplicas: 50
```

This checks one HPA at a time. The total for a namespace is capped by the `pods` quota in Policy 4.

### Policy 2: Enforce VPA Resource Boundaries

```yaml
apiVersion: templates.gatekeeper.sh/v1
kind: ConstraintTemplate
metadata:
  name: k8svparesourcelimits
spec:
  crd:
    spec:
      names:
        kind: K8sVpaResourceLimits
      validation:
        openAPIV3Schema:
          type: object
          properties:
            maxCpu:
              type: string
            maxMemory:
              type: string

  targets:
    - target: admission.k8s.gatekeeper.sh
      rego: |
        package k8svparesourcelimits

        # A VPA without maxAllowed has no ceiling at all
        violation[{"msg": msg}] {
          vpa := input.review.object.spec
          not has_max_allowed(vpa)
          msg := "VPA must set resourcePolicy.containerPolicies[].maxAllowed"
        }

        violation[{"msg": msg}] {
          vpa := input.review.object.spec
          container := vpa.resourcePolicy.containerPolicies[_]

          to_number_of(container.maxAllowed.cpu) > to_number_of(input.parameters.maxCpu)
          msg := sprintf("VPA maxAllowed CPU (%v) exceeds limit (%v)", [container.maxAllowed.cpu, input.parameters.maxCpu])
        }

        violation[{"msg": msg}] {
          vpa := input.review.object.spec
          container := vpa.resourcePolicy.containerPolicies[_]

          to_number_of(container.maxAllowed.memory) > to_number_of(input.parameters.maxMemory)
          msg := sprintf("VPA maxAllowed memory (%v) exceeds limit (%v)", [container.maxAllowed.memory, input.parameters.maxMemory])
        }

        has_max_allowed(vpa) {
          vpa.resourcePolicy.containerPolicies[_].maxAllowed
        }

        # units.parse understands Kubernetes quantities: "500m", "2", "64Gi", "1G"
        to_number_of(quantity) = value {
          value := units.parse(sprintf("%v", [quantity]))
        }

---
# Apply VPA limits
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: K8sVpaResourceLimits
metadata:
  name: vpa-resource-limits
spec:
  match:
    kinds:
      - apiGroups: ["autoscaling.k8s.io"]
        kinds: ["VerticalPodAutoscaler"]
  parameters:
    maxCpu: "16"      # Max 16 cores
    maxMemory: "64Gi" # Max 64 GiB
```

### Policy 3: Require Resource Requests for HPA

An admission request contains only the HPA. To see the workload it targets, the policy reads Gatekeeper's inventory, so Deployments and StatefulSets must be synced first. If the HPA is created before its workload, admission lets it through and Gatekeeper's periodic audit reports it.

```yaml
# Copy these kinds into data.inventory
apiVersion: config.gatekeeper.sh/v1alpha1
kind: Config
metadata:
  name: config
  namespace: gatekeeper-system
spec:
  sync:
    syncOnly:
      - group: "apps"
        version: "v1"
        kind: "Deployment"
      - group: "apps"
        version: "v1"
        kind: "StatefulSet"

---
apiVersion: templates.gatekeeper.sh/v1
kind: ConstraintTemplate
metadata:
  name: k8shparequiresresourcerequests
spec:
  crd:
    spec:
      names:
        kind: K8sHpaRequiresResourceRequests

  targets:
    - target: admission.k8s.gatekeeper.sh
      rego: |
        package k8shparequiresresourcerequests

        violation[{"msg": msg}] {
          hpa := input.review.object

          # Only CPU utilization targets need a request to divide by
          metric := hpa.spec.metrics[_]
          metric.type == "Resource"
          metric.resource.name == "cpu"
          metric.resource.target.type == "Utilization"

          # Look up the target workload
          ref := hpa.spec.scaleTargetRef
          workload := data.inventory.namespace[input.review.namespace][ref.apiVersion][ref.kind][ref.name]
          container := workload.spec.template.spec.containers[_]
          not has_cpu(container)

          msg := sprintf("HPA %v scales on CPU utilization, but container %v in %v/%v has no CPU request", [hpa.metadata.name, container.name, ref.kind, ref.name])
        }

        has_cpu(container) { container.resources.requests.cpu }

        # A limit without a request is used as the request
        has_cpu(container) { container.resources.limits.cpu }

---
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: K8sHpaRequiresResourceRequests
metadata:
  name: hpa-requires-requests
spec:
  match:
    kinds:
      - apiGroups: ["autoscaling"]
        kinds: ["HorizontalPodAutoscaler"]
```

### Policy 4: Enforce Namespace Quotas

```yaml
# ResourceQuota for autoscaling
---
apiVersion: v1
kind: ResourceQuota
metadata:
  name: autoscaling-quota
  namespace: team-a
spec:
  hard:
    # Limit number of autoscaling objects
    count/horizontalpodautoscalers.autoscaling: "20"
    count/verticalpodautoscalers.autoscaling.k8s.io: "10"

    # Total resource limits across all pods
    limits.cpu: "100"
    limits.memory: "200Gi"
    requests.cpu: "50"
    requests.memory: "100Gi"

    # Pod count limits (affects HPA max)
    pods: "500"

---
# LimitRange to set defaults
apiVersion: v1
kind: LimitRange
metadata:
  name: autoscaling-limits
  namespace: team-a
spec:
  limits:
  - default:           # Limit for containers that set none. Without it, "max" becomes the default
      cpu: "1"
      memory: "1Gi"
    defaultRequest:
      cpu: "250m"
      memory: "256Mi"
    max:
      cpu: "8"
      memory: "16Gi"
    min:
      cpu: "100m"
      memory: "128Mi"
    type: Container

  - max:
      cpu: "16"
      memory: "32Gi"
    type: Pod
```

## Part 3: Multi-Tenancy Patterns

### Pattern 1: Namespace Isolation

```yaml
# Namespace with strict boundaries
---
apiVersion: v1
kind: Namespace
metadata:
  name: tenant-a
  labels:
    tenant: tenant-a
    environment: production
    compliance: pci-dss
    # Pod Security Standards
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/audit: restricted
    pod-security.kubernetes.io/warn: restricted

---
# Network Policy: isolate namespace. On EKS, enable network policy support in the
# VPC CNI add-on first; without it these objects are accepted but do nothing
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-all
  namespace: tenant-a
spec:
  podSelector: {}
  policyTypes:
  - Ingress
  - Egress

---
# Denying all egress also blocks DNS, so allow it explicitly
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns
  namespace: tenant-a
spec:
  podSelector: {}
  policyTypes:
  - Egress
  egress:
  - to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
    ports:
    - protocol: UDP
      port: 53
    - protocol: TCP
      port: 53

---
# ResourceQuota per tenant
apiVersion: v1
kind: ResourceQuota
metadata:
  name: tenant-a-quota
  namespace: tenant-a
spec:
  hard:
    requests.cpu: "50"
    requests.memory: "100Gi"
    limits.cpu: "100"
    limits.memory: "200Gi"
    pods: "500"
    count/horizontalpodautoscalers.autoscaling: "20"
```

### Pattern 2: Node Isolation

```yaml
# Karpenter NodePool for tenant: its nodes get the label and the taint
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: tenant-a-pool
spec:
  template:
    metadata:
      labels:
        tenant: tenant-a
    spec:
      requirements:
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["on-demand"]

      taints:
      - key: tenant
        value: tenant-a
        effect: NoSchedule

      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: tenant-a-nodes

  limits:
    cpu: "100"
    memory: "200Gi"

---
# Tenant workload with affinity
apiVersion: apps/v1
kind: Deployment
metadata:
  name: tenant-a-app
  namespace: tenant-a
spec:
  selector:
    matchLabels:
      app: tenant-a-app
  template:
    metadata:
      labels:
        app: tenant-a-app
    spec:
      # containers omitted
      # Force scheduling on tenant nodes
      nodeSelector:
        tenant: tenant-a

      tolerations:
      - key: tenant
        value: tenant-a
        effect: NoSchedule

      # Anti-affinity to spread across nodes
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
          - labelSelector:
              matchExpressions:
              - key: app
                operator: In
                values: ["tenant-a-app"]
            topologyKey: kubernetes.io/hostname
```

The toleration only lets tenant-a pods onto these nodes. Nothing here stops another namespace from adding the same toleration, so pair it with an admission policy that restricts who may use it.

### Shared Policy Across a Tenant's Namespaces

The Hierarchical Namespace Controller (HNC) used to propagate RoleBindings from a parent namespace to its children, but the project is archived. Keep the shared RoleBindings, quotas and network policies in a Kustomize base or Helm chart, and let GitOps apply it to each of the tenant's namespaces.

## Part 4: Compliance Frameworks

### PCI-DSS Compliance

These manifests support a few PCI DSS requirements. They do not make a cluster compliant on their own; confirm scope and controls with your assessor.

```yaml
# 1. Requirement 2.2: Secure configurations. The replica rule is an internal policy, not a PCI DSS requirement
---
apiVersion: templates.gatekeeper.sh/v1
kind: ConstraintTemplate
metadata:
  name: pcidssautoscalingsecurity
spec:
  crd:
    spec:
      names:
        kind: PciDssAutoscalingSecurity

  targets:
    - target: admission.k8s.gatekeeper.sh
      rego: |
        package pcidssautoscalingsecurity

        violation[{"msg": msg}] {
          input.review.kind.kind == "HorizontalPodAutoscaler"
          hpa := input.review.object

          # Internal policy: at least 2 replicas
          hpa.spec.minReplicas < 2
          msg := "pci-workloads policy: minReplicas must be at least 2"
        }

        violation[{"msg": msg}] {
          input.review.kind.kind == "Deployment"
          deployment := input.review.object

          # Keep cardholder-data workloads on the nodes that are in PCI scope
          not deployment.spec.template.spec.nodeSelector["compliance-zone"] == "certified"
          msg := "PCI-DSS: Workloads must set nodeSelector compliance-zone=certified"
        }

---
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: PciDssAutoscalingSecurity
metadata:
  name: pci-autoscaling-security
spec:
  match:
    kinds:
      - apiGroups: ["autoscaling"]
        kinds: ["HorizontalPodAutoscaler"]
      - apiGroups: ["apps"]
        kinds: ["Deployment"]
    namespaces:
      - pci-workloads

---
# 2. Requirement 7: Access control
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: pci-autoscaling-restricted
  namespace: pci-workloads
rules:
# Read-only for most users
- apiGroups: ["autoscaling"]
  resources: ["horizontalpodautoscalers"]
  verbs: ["get", "list", "watch"]

# No VPA modifications in PCI namespace
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalers"]
  verbs: ["get", "list", "watch"]

---
# 3. Namespace for PCI workloads
apiVersion: v1
kind: Namespace
metadata:
  name: pci-workloads
  labels:
    compliance: pci-dss
    security-level: high
```

Requirement 10 (logging) is covered by the EKS audit log; see Part 5 below.

### HIPAA Compliance

```yaml
# Autoscaling controls for workloads that handle PHI
---
# 1. Encryption in transit and at rest
apiVersion: v1
kind: Namespace
metadata:
  name: hipaa-workloads
  labels:
    compliance: hipaa
    encryption: required
  annotations:
    # mTLS between meshed pods. Does nothing unless Linkerd is installed
    linkerd.io/inject: enabled

---
# 2. Node pool with encryption
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: hipaa-nodes
spec:
  template:
    spec:
      requirements:
      - key: compliance
        operator: In
        values: ["hipaa"]

      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: hipaa-encrypted

---
apiVersion: karpenter.k8s.aws/v1
kind: EC2NodeClass
metadata:
  name: hipaa-encrypted
spec:
  # v1: amiSelectorTerms is required
  amiSelectorTerms:
  - alias: al2023@latest
  role: KarpenterNodeRole-hipaa
  subnetSelectorTerms:
  - tags:
      karpenter.sh/discovery: hpa-demo-cluster
  securityGroupSelectorTerms:
  - tags:
      karpenter.sh/discovery: hpa-demo-cluster

  blockDeviceMappings:
  - deviceName: /dev/xvda
    ebs:
      volumeSize: 100Gi
      volumeType: gp3
      encrypted: true      # HIPAA: Encryption at rest
      kmsKeyID: "arn:aws:kms:us-west-2:111122223333:key/<key-id>"
      deleteOnTermination: true

  metadataOptions:
    httpTokens: required  # IMDSv2 only
    httpPutResponseHopLimit: 1  # Pods cannot reach the node role's credentials

---
# 3. HPA policy for HIPAA workloads
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: K8sHpaReplicaLimits
metadata:
  name: hipaa-hpa-limits
spec:
  match:
    kinds:
      - apiGroups: ["autoscaling"]
        kinds: ["HorizontalPodAutoscaler"]
    namespaces:
      - hipaa-workloads
  parameters:
    minReplicas: 3      # Internal availability policy, not a HIPAA rule
    maxReplicas: 50

---
# 4. Data residency. HIPAA sets no location rule; contracts or state law may
apiVersion: templates.gatekeeper.sh/v1
kind: ConstraintTemplate
metadata:
  name: hipaadataresidency
spec:
  crd:
    spec:
      names:
        kind: HipaaDataResidency
      validation:
        openAPIV3Schema:
          type: object
          properties:
            allowedRegions:
              type: array
              items:
                type: string

  targets:
    - target: admission.k8s.gatekeeper.sh
      rego: |
        package hipaadataresidency

        violation[{"msg": msg}] {
          # The namespace and kinds are selected by the constraint below
          not region_allowed
          msg := sprintf("Workloads must set nodeSelector topology.kubernetes.io/region to one of %v", [input.parameters.allowedRegions])
        }

        region_allowed {
          region := input.review.object.spec.template.spec.nodeSelector["topology.kubernetes.io/region"]
          region == input.parameters.allowedRegions[_]
        }

---
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: HipaaDataResidency
metadata:
  name: hipaa-data-residency
spec:
  match:
    kinds:
      - apiGroups: ["apps"]
        kinds: ["Deployment", "StatefulSet"]
    namespaces:
      - hipaa-workloads
  parameters:
    allowedRegions: ["us-west-2"]
```

### SOC 2 Compliance

SOC 2 asks for evidence that changes are reviewed, logged and monitored. For autoscaling that means:

- **Change management and separation of duties:** autoscaling manifests live in Git, where branch protection enforces peer review and team-lead approval. People get the read-only roles from Part 1; only the `cicd-deployer` ServiceAccount writes. RBAC has no "approve" verb, so approval cannot be modelled inside the cluster.
- **Audit logging:** the EKS audit log in CloudWatch, plus the alarm on unapproved changes (Part 5 below).
- **Monitoring:** an alert on unusual scaling activity:

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: soc2-autoscaling-compliance
  namespace: monitoring
  labels:
    release: prometheus  # Must match Prometheus release name
spec:
  groups:
  - name: soc2-compliance
    interval: 1m
    rules:
    # Alert on excessive scaling
    - alert: ExcessiveScaling
      expr: |
        changes(kube_horizontalpodautoscaler_status_current_replicas[15m]) > 6
      labels:
        severity: warning
        compliance: soc2
      annotations:
        summary: "Excessive autoscaling activity detected"
```

## Part 5: Audit Logging and Forensics

### What EKS Records

On EKS, AWS runs the control plane. You cannot install an `audit.k8s.io` Policy, there is no `kube-apiserver` pod to read logs from, and nodes hold no audit file. Part 3 enabled the `audit` log type, which sends the audit log to CloudWatch Logs, in the group `/aws/eks/hpa-demo-cluster/cluster` under streams named `kube-apiserver-audit-*`.

AWS fixes the audit policy. The version published in the EKS best-practices guide records:

| Objects | Level for writes | What you get |
|---|---|---|
| HPAs, Deployments, RBAC (built-in APIs) | `RequestResponse` | Who, when, and the full object |
| VPAs, KEDA ScaledObjects, Karpenter NodePools (custom resources) | `Metadata` | Who and when, but **not** the new values |

For the new values of a custom resource, use the Git history or the Gatekeeper audit.

### Retention, Export and Alerting

```bash
#!/bin/bash
# audit-setup.sh
LOG_GROUP=/aws/eks/hpa-demo-cluster/cluster

# 1. Retention. PCI DSS 10.5.1 asks for 12 months, with 3 months immediately available.
#    Other frameworks differ, so agree the period with your auditor
aws logs put-retention-policy --log-group-name $LOG_GROUP --retention-in-days 400

# 2. Copy audit events to S3 or a SIEM through Firehose (stream and role must exist)
aws logs put-subscription-filter --log-group-name $LOG_GROUP \
  --filter-name autoscaling-audit-export \
  --filter-pattern '{ $.kind = "Event" && $.objectRef.resource = "*" }' \
  --destination-arn arn:aws:firehose:us-west-2:111122223333:deliverystream/k8s-audit \
  --role-arn arn:aws:iam::111122223333:role/cwlogs-to-firehose

# 3. Count writes to autoscaling objects by anyone except the CI/CD deployer.
#    Controllers write to the /status subresource, which has its own objectRef.subresource
aws logs put-metric-filter --log-group-name $LOG_GROUP \
  --filter-name unapproved-autoscaling-change \
  --filter-pattern '{ ($.objectRef.resource = "horizontalpodautoscalers" || $.objectRef.resource = "verticalpodautoscalers" || $.objectRef.resource = "nodepools") && ($.verb = "create" || $.verb = "update" || $.verb = "patch" || $.verb = "delete") && ($.objectRef.subresource NOT EXISTS) && ($.user.username != "system:serviceaccount:production:cicd-deployer") }' \
  --metric-transformations metricName=UnapprovedAutoscalingChange,metricNamespace=EKS/Audit,metricValue=1,defaultValue=0

# 4. Alarm on the first one
aws cloudwatch put-metric-alarm --alarm-name UnauthorizedAutoscalingChange \
  --namespace EKS/Audit --metric-name UnapprovedAutoscalingChange \
  --statistic Sum --period 300 --evaluation-periods 1 \
  --threshold 0 --comparison-operator GreaterThanThreshold \
  --treat-missing-data notBreaching \
  --alarm-actions arn:aws:sns:us-west-2:111122223333:security-alerts
```

If KEDA or a cluster add-on also creates HPAs or NodePools, add its ServiceAccount to the exclusions.

### Forensics Queries

```bash
#!/bin/bash
# forensics-queries.sh - Audit queries with CloudWatch Logs Insights
LOG_GROUP=/aws/eks/hpa-demo-cluster/cluster

# query <hours back> <Logs Insights query>
query() {
  local id
  id=$(aws logs start-query --log-group-name "$LOG_GROUP" \
    --start-time $(( $(date +%s) - $1 * 3600 )) --end-time "$(date +%s)" \
    --query-string "filter @logStream like /kube-apiserver-audit/ | $2" \
    --query queryId --output text)
  while [ "$(aws logs get-query-results --query-id "$id" --query status --output text)" = "Running" ] ||
        [ "$(aws logs get-query-results --query-id "$id" --query status --output text)" = "Scheduled" ]; do
    sleep 2
  done
  aws logs get-query-results --query-id "$id" \
    --query "results[*].join(' | ', [?field!='@ptr'].value)" --output text | tr '\t' '\n'
}

WRITES='verb in ["create","update","patch","delete"] and not ispresent(objectRef.subresource)'

# 1. Who changed which HPA, and when?
query 24 "filter objectRef.resource = 'horizontalpodautoscalers' and $WRITES
  | fields @timestamp, user.username, verb, objectRef.namespace, objectRef.name
  | sort @timestamp desc"

# 2. Rejected attempts (403 from RBAC, or denied by an admission webhook)
query 24 "filter objectRef.resource = 'horizontalpodautoscalers' and responseStatus.code >= 400
  | fields @timestamp, user.username, verb, objectRef.name, responseStatus.code, responseStatus.message
  | sort @timestamp desc"

# 3. VPA changes (who and when; the audit level for custom resources has no body)
query 24 "filter objectRef.resource = 'verticalpodautoscalers' and $WRITES
  | fields @timestamp, user.username, verb, objectRef.namespace, objectRef.name
  | sort @timestamp desc"

# 4. HPAs raised above 100 replicas (responseObject holds the resulting object)
query 168 "filter objectRef.resource = 'horizontalpodautoscalers' and $WRITES
  | filter responseObject.spec.maxReplicas > 100
  | fields @timestamp, user.username, objectRef.name, responseObject.spec.maxReplicas
  | sort @timestamp desc"

# 5. Report: all autoscaling changes in the last 24 hours
query 24 "filter objectRef.resource in ['horizontalpodautoscalers','verticalpodautoscalers','nodepools'] and $WRITES
  | fields @timestamp, user.username, verb, objectRef.resource, objectRef.namespace, objectRef.name, responseStatus.code
  | sort @timestamp desc | limit 10000" > autoscaling-changes.txt
```

## Part 6: Security Best Practices Checklist

### Pre-Production Checklist

**RBAC**

- [ ] Principle of least privilege applied
- [ ] ServiceAccounts for applications have minimal permissions
- [ ] CI/CD pipelines use dedicated ServiceAccounts
- [ ] Regular RBAC audits scheduled

**Policy Enforcement**

- [ ] Gatekeeper installed and configured
- [ ] HPA replica limits enforced
- [ ] VPA resource boundaries enforced
- [ ] Namespace quotas configured
- [ ] PodDisruptionBudgets required

**Multi-Tenancy**

- [ ] Namespace isolation configured
- [ ] Network policies implemented
- [ ] Node isolation (if required)
- [ ] Resource quotas per tenant

**Compliance**

- [ ] Audit logging enabled
- [ ] Audit logs shipped to external system
- [ ] Retention period agreed with the auditor and configured
- [ ] Compliance-specific policies enforced (PCI/HIPAA/SOC2)
- [ ] Regular compliance audits scheduled

**Monitoring**

- [ ] Autoscaling metrics collected
- [ ] Alerts configured for unauthorized changes
- [ ] Dashboard for compliance team
- [ ] Incident response runbook documented

**Cost Control**

- [ ] Budget alerts configured
- [ ] Cost attribution labels required
- [ ] FinOps dashboard deployed
- [ ] Regular cost reviews scheduled

**Disaster Recovery**

- [ ] Autoscaling configs backed up
- [ ] Restore procedure tested
- [ ] Failover tested
- [ ] RTO/RPO documented

### Security Scanning

Gatekeeper checks objects at admission. The `gator` CLI runs the same templates and constraints against manifests in CI, before anything reaches the cluster:

```bash
gator test --filename=policies/ --filename=manifests/
```

For objects that are already running, list the risky combinations directly:

```bash
#!/bin/bash
# Constraint violations that Gatekeeper's audit has found
kubectl get constraints

# VPAs that evict pods, and the PDBs in the same namespaces to compare against
kubectl get vpa -A -o json | jq -r '
  .items[] |
  select((.spec.updatePolicy.updateMode // "Recreate") as $m | ["Auto", "Recreate"] | index($m)) |
  "\(.metadata.namespace)/\(.metadata.name) evicts pods of \(.spec.targetRef.kind)/\(.spec.targetRef.name)"'
kubectl get pdb -A
```

## Part 7: Incident Response

### Autoscaling Security Incident Runbook

#### Scenario 1: Unauthorized Scaling Detected

**Detection**

- Alert: "UnauthorizedAutoscalingChange"
- Source: CloudWatch alarm on the EKS audit log

**Immediate Actions**

1. **Identify the change and the user**

   Run query 1 (HPAs) or query 3 (VPAs) from `forensics-queries.sh`.

2. **Compare with Git**

   ```bash
   # Shows what differs from the reviewed manifests
   kubectl diff -f manifests/
   ```

3. **Assess impact**
   - Check current replica count
   - Check cost impact
   - Check service availability

4. **Contain the incident**
   ```bash
   # Revert HPA to safe state. Set both: maxReplicas below minReplicas is rejected
   kubectl patch hpa <name> -n <namespace> -p '{"spec":{"minReplicas":2,"maxReplicas":10}}'

   # Temporarily disable user access
   kubectl delete rolebinding <user-binding> -n <namespace>
   ```

5. **Notify stakeholders**
   - Security team
   - Engineering team lead
   - Compliance officer (if applicable)

**Investigation**

1. Review audit logs for full timeline
2. Check if credentials were compromised
3. Identify any other affected resources
4. Determine if malicious or accidental

**Remediation**

1. Restore proper HPA configuration
2. Implement additional controls
3. Update RBAC if needed
4. Rotate credentials if compromised

**Post-Incident**

1. Document findings
2. Update runbook
3. Conduct post-mortem
4. Implement preventive measures

#### Scenario 2: Resource Exhaustion Attack

**Detection**

- Alert: "ClusterCPUPressure"
- Symptoms: Pods pending, slow scaling

**Immediate Actions**

1. **Check cluster capacity**
   ```bash
   kubectl top nodes
   kubectl get pods -A --field-selector=status.phase=Pending --no-headers | wc -l
   ```

2. **Identify runaway autoscaler**
   ```bash
   kubectl get hpa -A --sort-by=.status.currentReplicas  # Largest last
   ```

3. **Emergency scale-down**
   ```bash
   kubectl patch hpa <name> -n <namespace> -p '{"spec":{"minReplicas":2,"maxReplicas":5}}'
   ```

4. **Check that node autoscaling is back under control**

   Karpenter or Cluster Autoscaler removes the extra nodes once the pods are gone. If legitimate pods are still Pending, check the NodePool `limits` or the node group maximum before raising them.

**Recovery**

1. Analyze what triggered excessive scaling
2. Review HPA configuration
3. Add `behavior.scaleUp` policies to limit the scaling rate
4. Update monitoring

#### Scenario 3: Compliance Violation

**Detection**

- Alert: PCI pod found on a node outside the certified pool
- Source: Gatekeeper audit, or a scheduled check of the two commands below

**Immediate Actions**

1. **Identify affected workloads**
   ```bash
   kubectl get pods -n pci-workloads -o wide
   ```

2. **Check node compliance status**
   ```bash
   kubectl get nodes -l 'compliance-zone!=certified'
   ```

3. **Drain non-compliant nodes**
   ```bash
   kubectl drain <node> --ignore-daemonsets --delete-emptydir-data
   ```

4. **Fix the workload**

   Draining only helps if the pod template has the `compliance-zone: certified` nodeSelector. Add it, or the replacement pods can land on another non-compliant node.

**Reporting**

1. Document violation for audit
2. Report to compliance officer
3. Update compliance report
4. Implement additional safeguards

## Key Takeaways

### Security Principles

1. **Principle of Least Privilege**: Users and applications get minimum required permissions
2. **Defense in Depth**: Multiple layers of security controls
3. **Zero Trust**: Verify everything, trust nothing
4. **Audit Everything**: Comprehensive logging for forensics
5. **Automate Compliance**: Policy-as-code with Gatekeeper

### Compliance Requirements

| Framework | Key Requirements | Implementation |
|-----------|------------------|----------------|
| **PCI-DSS** | Secure configuration, audit logging, access control | Gatekeeper policies, EKS audit log in CloudWatch, strict RBAC |
| **HIPAA** | Encryption, audit controls, access control | Encrypted volumes, mTLS, audit log export |
| **SOC 2** | Change management, monitoring, access reviews | GitOps, alerts, quarterly RBAC audits |

### Best Practices

✅ **RBAC**: Implement least privilege for all users and ServiceAccounts
✅ **Policies**: Enforce limits with Gatekeeper/OPA
✅ **Multi-Tenancy**: Isolate tenants with namespaces, network policies, and node pools
✅ **Audit**: Export logs from CloudWatch, with a retention period your auditor has agreed
✅ **Compliance**: Implement framework-specific controls
✅ **Monitoring**: Alert on unauthorized changes and violations
✅ **Testing**: Regular security audits and penetration testing

## Related Topics

### Autoscaling Series (Complete)
- **[Part 1: HPA Fundamentals](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)**
- **[Part 2: Cluster Autoscaling](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)**
- **[Part 3: Hands-On Demo](/posts/kubernetes-autoscaling-complete-guide-part3-hands-on-hpa-demo/)**
- **[Part 4: Monitoring & Alerting](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/)**
- **[Part 5: VPA & Resource Optimization](/posts/kubernetes-autoscaling-complete-guide-part5-vpa-resource-optimization/)**
- **[Part 6: Advanced Patterns](/posts/kubernetes-autoscaling-complete-guide-part6-advanced-patterns/)**
- **[Part 7: Troubleshooting & War Stories](/posts/kubernetes-autoscaling-complete-guide-part7-troubleshooting-war-stories/)**

## Conclusion

Security and governance are not afterthoughts—they're foundational to production Kubernetes autoscaling. This guide established:

1. **RBAC Framework**: Hierarchical access control for all stakeholders
2. **Policy Enforcement**: Automated guardrails with Gatekeeper/OPA
3. **Multi-Tenancy**: Secure isolation patterns for shared clusters
4. **Compliance**: PCI-DSS, HIPAA and SOC 2 controls
5. **Audit**: Comprehensive logging and forensics capabilities
6. **Incident Response**: Runbooks for security incidents

### The Complete Journey

You've now completed the **8-part Kubernetes Autoscaling Complete Guide**:

1. ✅ **Theory**: HPA fundamentals and approaches
2. ✅ **Infrastructure**: Cluster autoscaling strategies
3. ✅ **Practice**: Hands-on implementation
4. ✅ **Observability**: Monitoring and alerting
5. ✅ **Optimization**: VPA and cost reduction
6. ✅ **Advanced**: Complex patterns and architectures
7. ✅ **Operations**: Troubleshooting production issues
8. ✅ **Governance**: Security and compliance

**Stay secure!** 🔒🛡️

---

*This concludes the Kubernetes Autoscaling Complete Guide series. Thank you for reading!*
