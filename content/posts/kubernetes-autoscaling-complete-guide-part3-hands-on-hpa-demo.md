---
title: "Kubernetes Autoscaling Complete Guide (Part 3): Hands-On HPA Demo with Apache-PHP"
date: 2025-11-09T16:00:00+08:00
draft: false
weight: 3
authors: ["yen"]
categories: ["all", "engineering", "infrastructure"]
tags: ["Kubernetes", "HPA", "Autoscaling", "AWS", "EKS", "CDK", "TypeScript", "DevOps"]
description: "Watch HPA scale a real Apache-PHP app on EKS: CDK in TypeScript provisions the cluster, YAML deploys the workload, then you load-test and observe 1 to 10 pods."
readTime: "25 min"
series: ["kubernetes-autoscaling-complete-guide"]
---

> Versions, APIs and prices in this guide are as of 2025-11 (the post date); Kubernetes, Karpenter, KEDA and the AWS services change frequently — verify against the current docs.

## Series Overview

This is **Part 3** of the Kubernetes Autoscaling Complete Guide series:

- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Application-level autoscaling theory and approaches
- **[Part 2: Cluster Autoscaling & Cloud Providers](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Infrastructure-level autoscaling strategies
- **Part 3 (This Post)**: Hands-On HPA Demo - Practical implementation with Apache-PHP application

---

After understanding the theory and strategies of Kubernetes autoscaling in Parts 1 and 2, it's time to get hands-on. This tutorial walks through a complete end-to-end implementation of Horizontal Pod Autoscaler using a simple Apache-PHP application, demonstrating CPU-based autoscaling in action.

We'll provision an EKS cluster using AWS CDK (TypeScript), deploy a sample PHP application with Kubernetes manifests, configure HPA, and observe the autoscaling behavior under load.

## What We'll Build

```
┌─────────────────────────────────────────────────────────────────┐
│                    DEMO ARCHITECTURE                           │
│                                                                 │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │              AWS Infrastructure (CDK)                    │  │
│  │                                                           │  │
│  │  VPC → EKS Cluster → Managed Node Group                 │  │
│  │   ↓        ↓               ↓                             │  │
│  │  3 AZs   v1.33      t3.medium (1-5 nodes)               │  │
│  └──────────────────────────────────────────────────────────┘  │
│                          ↓                                      │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │         Kubernetes Workload (YAML)                       │  │
│  │                                                           │  │
│  │  Deployment (apache-php) → Service → HPA                │  │
│  │       ↓                        ↓          ↓               │  │
│  │  Initial: 1 pod          ClusterIP    Min: 1, Max: 10   │  │
│  │  Image: registry.k8s.io/ Port: 80     Target: 50% CPU   │  │
│  │         hpa-example                                       │  │
│  └──────────────────────────────────────────────────────────┘  │
│                          ↓                                      │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │              Load Testing & Monitoring                   │  │
│  │                                                           │  │
│  │  Load Generator → Observability → Scaling Events        │  │
│  │       ↓                 ↓                ↓                │  │
│  │  BusyBox Pod      kubectl top      HPA Metrics          │  │
│  └──────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

## Prerequisites

Before starting, ensure you have:

```bash
# Required tools
- AWS CLI v2.x
- Node.js v18+ and npm
- kubectl within one minor version of the cluster
- AWS CDK v2.x
- Docker (optional, for local testing)

# AWS credentials configured
aws configure

# Verify installations
aws --version
node --version
kubectl version --client
cdk --version
```

## Project Structure

```
hpa-demo/
├── cdk/                          # AWS CDK Infrastructure
│   ├── bin/
│   │   └── eks-hpa-demo.ts      # CDK app entry point
│   ├── lib/
│   │   └── eks-hpa-demo-stack.ts # EKS cluster stack
│   ├── package.json
│   ├── tsconfig.json
│   └── cdk.json
└── k8s/                          # Kubernetes Manifests
    ├── deployment.yaml          # Apache-PHP deployment
    ├── service.yaml             # ClusterIP service
    ├── hpa.yaml                 # HorizontalPodAutoscaler
    └── load-generator.yaml      # Load testing pod
```

## Part 1: Infrastructure Setup with AWS CDK

### Step 1: Initialize CDK Project

```bash
# Create project directory
mkdir hpa-demo && cd hpa-demo
mkdir cdk && cd cdk

# Initialize CDK project
cdk init app --language=typescript

# cdk init names its files after the directory; replace them with the two created below
rm bin/cdk.ts lib/cdk-stack.ts test/cdk.test.ts

# Install dependencies
# `cdk init` already installs aws-cdk-lib (CDK v2) and constructs.
# Do NOT install the @aws-cdk/aws-* packages: those are CDK v1 (end-of-support June 2023).
# eks.Cluster needs a kubectl Lambda layer that matches the cluster version:
npm install @aws-cdk/lambda-layer-kubectl-v33
```

### Step 2: Create EKS Stack

Create `lib/eks-hpa-demo-stack.ts`:

```typescript
import * as cdk from 'aws-cdk-lib';
import * as eks from 'aws-cdk-lib/aws-eks';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { KubectlV33Layer } from '@aws-cdk/lambda-layer-kubectl-v33';

export class EksHpaDemoStack extends cdk.Stack {
  public readonly cluster: eks.Cluster;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Both are passed on the command line: cdk deploy -c adminArn=... -c adminCidr=...
    const adminArn: string = this.node.getContext('adminArn');   // IAM role/user that runs kubectl
    const adminCidr: string = this.node.getContext('adminCidr'); // e.g. 203.0.113.10/32

    // Create VPC for EKS cluster
    const vpc = new ec2.Vpc(this, 'EksHpaVpc', {
      maxAzs: 3,
      natGateways: 1, // Cost optimization: use 1 NAT gateway
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: 'public',
          subnetType: ec2.SubnetType.PUBLIC,
        },
        {
          cidrMask: 24,
          name: 'private',
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
        },
      ],
    });

    // IAM role for EKS cluster
    const clusterRole = new iam.Role(this, 'EksClusterRole', {
      assumedBy: new iam.ServicePrincipal('eks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonEKSClusterPolicy'),
      ],
    });

    // Create EKS cluster
    this.cluster = new eks.Cluster(this, 'EksHpaCluster', {
      // EKS versions leave standard support ~14 months after release (1.28 is no longer
      // creatable). Pick the newest version your aws-cdk-lib supports and bump the
      // matching @aws-cdk/lambda-layer-kubectl-vXX package together with it.
      version: eks.KubernetesVersion.V1_33,
      kubectlLayer: new KubectlV33Layer(this, 'KubectlLayer'),
      clusterName: 'hpa-demo-cluster',
      vpc: vpc,
      defaultCapacity: 0, // We'll add managed node group separately
      role: clusterRole,
      // Public API endpoint, reachable from your address only
      endpointAccess: eks.EndpointAccess.PUBLIC_AND_PRIVATE.onlyFrom(adminCidr),
      authenticationMode: eks.AuthenticationMode.API_AND_CONFIG_MAP,

      // Enable cluster logging
      clusterLogging: [
        eks.ClusterLoggingTypes.API,
        eks.ClusterLoggingTypes.AUDIT,
        eks.ClusterLoggingTypes.AUTHENTICATOR,
      ],
    });

    // CDK creates the cluster with its own role, so without this nobody else can use kubectl
    this.cluster.grantAccess('AdminAccess', adminArn, [
      eks.AccessPolicy.fromAccessPolicyName('AmazonEKSClusterAdminPolicy', {
        accessScopeType: eks.AccessScopeType.CLUSTER,
      }),
    ]);

    // Add managed node group
    const nodeGroup = this.cluster.addNodegroupCapacity('hpa-demo-nodes', {
      instanceTypes: [
        ec2.InstanceType.of(ec2.InstanceClass.T3, ec2.InstanceSize.MEDIUM),
      ],
      minSize: 1,
      maxSize: 5,
      desiredSize: 2,

      // SPOT is cheaper but nodes can disappear mid-demo
      capacityType: eks.CapacityType.ON_DEMAND,

      diskSize: 20,

      // Node labels
      labels: {
        'workload-type': 'general',
        'demo': 'hpa',
      },
    });

    // Install Metrics Server (required for HPA)
    // The chart's default arguments already suit EKS and it creates its own ServiceAccount
    this.cluster.addHelmChart('MetricsServer', {
      chart: 'metrics-server',
      repository: 'https://kubernetes-sigs.github.io/metrics-server/',
      namespace: 'kube-system',
      release: 'metrics-server',
    });

    // Output cluster details
    new cdk.CfnOutput(this, 'ClusterName', {
      value: this.cluster.clusterName,
      description: 'EKS Cluster Name',
    });

    new cdk.CfnOutput(this, 'ClusterArn', {
      value: this.cluster.clusterArn,
      description: 'EKS Cluster ARN',
    });

    new cdk.CfnOutput(this, 'ConfigCommand', {
      value: `aws eks update-kubeconfig --name ${this.cluster.clusterName} --region ${this.region}`,
      description: 'Command to configure kubectl',
    });

    // Output for accessing cluster
    new cdk.CfnOutput(this, 'NodeGroupName', {
      value: nodeGroup.nodegroupName,
      description: 'EKS Node Group Name',
    });
  }
}
```

### Step 3: CDK App Entry Point

Create `bin/eks-hpa-demo.ts`:

```typescript
#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { EksHpaDemoStack } from '../lib/eks-hpa-demo-stack';

const app = new cdk.App();

new EksHpaDemoStack(app, 'EksHpaDemoStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION || 'us-west-2',
  },
  description: 'EKS cluster for HPA demo with Apache-PHP application',
  tags: {
    Project: 'HPA-Demo',
    Environment: 'Development',
    ManagedBy: 'CDK',
  },
});
```

### Step 4: CDK Configuration

In the generated `cdk.json`, change only the `app` line and keep the feature flags that `cdk init` wrote for your CDK version:

```json
"app": "npx ts-node --prefer-ts-exts bin/eks-hpa-demo.ts"
```

### Step 5: Deploy Infrastructure

```bash
# IAM principal that will run kubectl. For an assumed role use the ROLE ARN
# (arn:aws:iam::<account>:role/<name>), not the sts::assumed-role ARN.
export ADMIN_ARN=arn:aws:iam::<account>:role/<name>
export ADMIN_CIDR="$(curl -s https://checkip.amazonaws.com)/32"

# Bootstrap CDK (first time only)
cdk bootstrap -c adminArn=$ADMIN_ARN -c adminCidr=$ADMIN_CIDR

# Review CloudFormation template
cdk synth -c adminArn=$ADMIN_ARN -c adminCidr=$ADMIN_CIDR

# Deploy the stack
cdk deploy -c adminArn=$ADMIN_ARN -c adminCidr=$ADMIN_CIDR

# This will:
# 1. Create VPC with public/private subnets
# 2. Provision EKS cluster (takes ~15 minutes)
# 3. Create managed node group
# 4. Install Metrics Server
# 5. Output kubectl configuration command
```

### Step 6: Configure kubectl

```bash
# Update kubeconfig (use the output from CDK deploy)
aws eks update-kubeconfig --name hpa-demo-cluster --region us-west-2

# Verify cluster access
kubectl get nodes

# Expected output:
# NAME                                       STATUS   ROLES    AGE   VERSION
# ip-10-0-3-xxx.us-west-2.compute.internal   Ready    <none>   5m    v1.33.x
# ip-10-0-4-xxx.us-west-2.compute.internal   Ready    <none>   5m    v1.33.x

# Verify Metrics Server is running
kubectl get pods -n kube-system | grep metrics-server

# Expected output:
# metrics-server-xxx   1/1     Running   0          5m
```

## Part 2: Application Deployment with Kubernetes YAML

Now let's deploy the Apache-PHP application with HPA configuration.

### Step 1: Create Kubernetes Manifests Directory

```bash
cd ..
mkdir k8s
cd k8s
```

### Step 2: Deployment Manifest

Create `deployment.yaml`:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: php-apache
  namespace: default
  labels:
    app: php-apache
    demo: hpa
spec:
  # Initial replica count (HPA will manage this)
  replicas: 1

  selector:
    matchLabels:
      app: php-apache

  template:
    metadata:
      labels:
        app: php-apache
        demo: hpa
    spec:
      containers:
      - name: php-apache
        # Official HPA example image from Kubernetes
        image: registry.k8s.io/hpa-example:latest
        imagePullPolicy: Always

        ports:
        - containerPort: 80
          name: http
          protocol: TCP

        # Resource requests and limits (CRITICAL for HPA)
        resources:
          requests:
            # HPA calculates based on these requests
            cpu: 200m      # 200 millicores = 0.2 CPU
            memory: 128Mi
          limits:
            cpu: 500m      # Max 0.5 CPU
            memory: 256Mi

        # Liveness probe: TCP only. GET / runs the CPU-heavy page, so an HTTP check
        # would time out under load and restart the pods you are trying to scale.
        livenessProbe:
          tcpSocket:
            port: 80
          initialDelaySeconds: 15
          periodSeconds: 10
          timeoutSeconds: 5
          failureThreshold: 3

        # Readiness probe
        readinessProbe:
          httpGet:
            path: /
            port: 80
          initialDelaySeconds: 5
          periodSeconds: 5
          timeoutSeconds: 3
          failureThreshold: 3

        # Environment variables (optional)
        env:
        - name: APP_ENV
          value: "production"
        - name: LOG_LEVEL
          value: "info"

      # Termination grace period
      terminationGracePeriodSeconds: 30

      # Security context
      securityContext:
        runAsNonRoot: false  # Apache needs root
        fsGroup: 33          # www-data group
```

### Step 3: Service Manifest

Create `service.yaml`:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: php-apache
  namespace: default
  labels:
    app: php-apache
    demo: hpa
spec:
  type: ClusterIP  # Internal service only

  ports:
  - port: 80
    targetPort: 80
    protocol: TCP
    name: http

  selector:
    app: php-apache

  # Session affinity (optional)
  sessionAffinity: None
```

### Step 4: HorizontalPodAutoscaler Manifest

Create `hpa.yaml`:

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: php-apache-hpa
  namespace: default
  labels:
    app: php-apache
    demo: hpa
spec:
  # Target deployment
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: php-apache

  # Replica limits
  minReplicas: 1
  maxReplicas: 10

  # Scaling metrics
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 50  # Target 50% CPU utilization

  # Scaling behavior (optional but recommended)
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 300  # Wait 5 minutes before scaling down
      policies:
      - type: Percent
        value: 50          # Scale down max 50% of pods at a time
        periodSeconds: 60  # Every minute
      - type: Pods
        value: 2           # Or max 2 pods per minute
        periodSeconds: 60
      selectPolicy: Min    # Choose the more conservative policy

    scaleUp:
      stabilizationWindowSeconds: 0      # Immediate scale up
      policies:
      - type: Percent
        value: 100         # Double the pods
        periodSeconds: 15  # Every 15 seconds
      - type: Pods
        value: 4           # Or add max 4 pods
        periodSeconds: 15
      selectPolicy: Max    # Choose the more aggressive policy
```

### Step 5: Load Generator Manifest

Create `load-generator.yaml`:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: load-generator
  namespace: default
  labels:
    app: load-generator
    demo: hpa
spec:
  containers:
  - name: busybox
    image: busybox:1.36
    command:
    - /bin/sh
    - -c
    - |
      echo "Starting load generation..."
      echo "Target: http://php-apache.default.svc.cluster.local"
      echo "Press Ctrl+C to stop"
      while true; do
        wget -q -O- http://php-apache.default.svc.cluster.local
        sleep 0.01  # Sequential, so always below 100 requests per second
      done
    resources:
      requests:
        cpu: 100m
        memory: 64Mi
      limits:
        cpu: 200m
        memory: 128Mi
  restartPolicy: Never
```

### Step 6: Deploy to Kubernetes

```bash
# Deploy all resources
kubectl apply -f deployment.yaml
kubectl apply -f service.yaml
kubectl apply -f hpa.yaml

# Verify deployment
kubectl get deployments
kubectl get pods
kubectl get svc
kubectl get hpa

# Expected output:
# NAME         READY   UP-TO-DATE   AVAILABLE   AGE
# php-apache   1/1     1            1           30s

# NAME                          READY   STATUS    RESTARTS   AGE
# php-apache-xxxxxxxxxx-xxxxx   1/1     Running   0          30s

# NAME         TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
# php-apache   ClusterIP   10.100.xx.xx    <none>        80/TCP    30s

# NAME             REFERENCE               TARGETS   MINPODS   MAXPODS   REPLICAS   AGE
# php-apache-hpa   Deployment/php-apache   0%/50%    1         10        1          30s
```

## Part 3: Testing HPA in Action

### Step 1: Monitor Initial State

```bash
# Terminal 1: Watch HPA status
watch -n 1 kubectl get hpa php-apache-hpa

# Terminal 2: Watch pod status
watch -n 1 kubectl get pods -l app=php-apache

# Terminal 3: Monitor resource usage
watch -n 1 kubectl top pods -l app=php-apache
```

### Step 2: Generate Load

```bash
# Apply load generator
kubectl apply -f load-generator.yaml

# Monitor load generator logs
kubectl logs -f load-generator

# You should see continuous HTTP requests being made
```

### Step 3: Observe Autoscaling Behavior

**Timeline of Events** (illustrative; each step follows `desired = ceil(current × usage / 50%)`, see the formula at the end of this post):

```
Time    CPU Usage    Replicas    HPA Action
-----   ---------    --------    -----------
0:00    5%           1           Normal operation
1:00    65%          1           CPU exceeds target (50%) → ceil(1 × 1.3) = 2
1:30    80%          2           Scale up → ceil(2 × 1.6) = 4
2:00    60%          4           Scale up → ceil(4 × 1.2) = 5
2:30    45%          5           Stable (ratio 0.9, inside the 10% tolerance)
3:00    40%          5           Stable; scale-down waits for the stabilization window
```

**Watch HPA metrics:**

```bash
# Detailed HPA status
kubectl describe hpa php-apache-hpa

# Output shows:
# - Current CPU utilization
# - Desired replicas calculation
# - Scaling events
# - Conditions

# Example output:
# Name:                                                  php-apache-hpa
# Namespace:                                             default
# Reference:                                             Deployment/php-apache
# Metrics:                                               ( current / target )
#   resource cpu on pods  (as a percentage of request):  60% (120m) / 50%
# Min replicas:                                          1
# Max replicas:                                          10
# Deployment pods:                                       4 current / 5 desired
# Events:
#   Type     Reason             Age   From                       Message
#   ----     ------             ----  ----                       -------
#   Normal   SuccessfulRescale  2m    horizontal-pod-autoscaler  New size: 2; reason: cpu resource utilization (percentage of request) above target
#   Normal   SuccessfulRescale  1m    horizontal-pod-autoscaler  New size: 4; reason: cpu resource utilization (percentage of request) above target
```

### Step 4: Monitor Metrics

```bash
# View pod CPU/memory usage
kubectl top pods

# Expected output during load:
# NAME                          CPU(cores)   MEMORY(bytes)
# php-apache-xxxxxxxxxx-wwwww   122m         45Mi
# php-apache-xxxxxxxxxx-xxxxx   118m         43Mi
# php-apache-xxxxxxxxxx-yyyyy   121m         44Mi
# php-apache-xxxxxxxxxx-zzzzz   119m         44Mi

# View node resource usage
kubectl top nodes

# Check HPA metrics from API
kubectl get --raw "/apis/metrics.k8s.io/v1beta1/namespaces/default/pods" | jq .
```

### Step 5: Stop Load and Observe Scale-Down

```bash
# Delete load generator
kubectl delete pod load-generator

# Watch HPA scale down (takes 5 minutes due to stabilizationWindow)
watch kubectl get hpa php-apache-hpa

# Timeline:
# Time after load stops:
# 0:00    CPU drops to ~5%
# 5:00    HPA starts scale-down: 5 → 3 (Pods policy: at most 2 per minute)
# 6:00    3 → 1 (minReplicas)
```

## Part 4: Advanced Scenarios

### Scenario 1: Adjust HPA Target

```bash
# Edit HPA to change target utilization
kubectl edit hpa php-apache-hpa

# Change averageUtilization from 50% to 30%
# This will cause more aggressive scaling

# Or apply updated manifest (it omits `behavior`, so the HPA falls back to the defaults)
cat <<EOF | kubectl apply -f -
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: php-apache-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: php-apache
  minReplicas: 2      # Changed from 1
  maxReplicas: 15     # Changed from 10
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 30  # Changed from 50%
EOF
```

### Scenario 2: Memory-Based Autoscaling

Update `hpa.yaml` to include memory metrics:

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: php-apache-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: php-apache
  minReplicas: 1
  maxReplicas: 10

  metrics:
  # CPU-based scaling
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 50

  # Memory-based scaling
  - type: Resource
    resource:
      name: memory
      target:
        type: Utilization
        averageUtilization: 70

  behavior:
    scaleDown:
      stabilizationWindowSeconds: 300
      policies:
      - type: Pods
        value: 1
        periodSeconds: 60
    scaleUp:
      stabilizationWindowSeconds: 0
      policies:
      - type: Pods
        value: 2
        periodSeconds: 15
```

### Scenario 3: Multiple Load Generators

Create heavier load with multiple generators:

```bash
# Generate 3 load generators
for i in {1..3}; do
  kubectl run load-generator-$i --image=busybox:1.36 --restart=Never -- /bin/sh -c "while true; do wget -q -O- http://php-apache; done"
done

# Watch rapid scaling
kubectl get hpa -w

# Clean up
kubectl delete pod load-generator-1 load-generator-2 load-generator-3
```

### Scenario 4: Test HPA Limits

```bash
# Set very high load to test maxReplicas
kubectl run mega-load --image=busybox:1.36 --restart=Never -- /bin/sh -c 'for i in $(seq 1 100); do (while true; do wget -q -O- http://php-apache; done) & done; wait'

# HPA will scale up to maxReplicas: 10
kubectl get pods -l app=php-apache

# Verify HPA hits the ceiling
# (condition ScalingLimited=True, reason TooManyReplicas)
kubectl describe hpa php-apache-hpa | grep TooManyReplicas

# Clean up
kubectl delete pod mega-load
```

## Part 5: Monitoring and Troubleshooting

### View HPA Events

```bash
# Get scaling events
kubectl get events --field-selector involvedObject.name=php-apache-hpa --sort-by='.lastTimestamp'

# Example events:
# 5m   Normal  SuccessfulRescale  HPA  New size: 3; reason: cpu resource utilization above target
# 2m   Normal  SuccessfulRescale  HPA  New size: 5; reason: cpu resource utilization above target
# 1m   Normal  SuccessfulRescale  HPA  New size: 4; reason: All metrics below target
```

### Check HPA Conditions

```bash
# View HPA conditions
kubectl get hpa php-apache-hpa -o yaml | grep -A 10 conditions

# Healthy HPA shows:
# - AbleToScale: True
# - ScalingActive: True
# - ScalingLimited: False (unless at min/max)
```

### Troubleshooting Common Issues

**Issue 1: HPA shows `<unknown>` for targets**

```bash
# Check if Metrics Server is running
kubectl get pods -n kube-system | grep metrics-server

# Check Metrics Server logs
kubectl logs -n kube-system deployment/metrics-server

# Verify metrics are available
kubectl top pods

# If Metrics Server not installed:
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
```

**Issue 2: HPA not scaling despite high CPU**

```bash
# Verify resource requests are set
kubectl get deployment php-apache -o yaml | grep -A 5 resources

# Resource requests MUST be defined for HPA to work
# If missing, add them to deployment.yaml and reapply

# Check HPA calculation
kubectl describe hpa php-apache-hpa
# Look for: "unable to compute replica count"
```

**Issue 3: Pods not starting (Insufficient resources)**

```bash
# Check node resources
kubectl describe nodes | grep -A 5 "Allocated resources"

# Check pending pods
kubectl get pods | grep Pending

# Describe pending pod
kubectl describe pod <pod-name>
# Look for: "0/2 nodes are available: insufficient cpu"

# Solution: this demo has no node autoscaler (see Part 2), so the group stays at 2 nodes.
# Raise desiredSize in the CDK stack and redeploy
```

## Part 6: Cleanup

### Delete Kubernetes Resources

```bash
# Delete HPA
kubectl delete hpa php-apache-hpa

# Delete service
kubectl delete svc php-apache

# Delete deployment
kubectl delete deployment php-apache

# Delete load generator (if still running)
kubectl delete pod load-generator --ignore-not-found

# Or delete all at once (from hpa-demo/)
kubectl delete -f k8s/ --ignore-not-found
```

### Destroy CDK Infrastructure

```bash
cd cdk

# Destroy the stack
cdk destroy -c adminArn=$ADMIN_ARN -c adminCidr=$ADMIN_CIDR

# Confirm when prompted
# This will:
# - Delete EKS cluster
# - Remove node group
# - Delete VPC and subnets
#
# The control-plane log group is created by EKS, not by the stack, so remove it yourself:
aws logs delete-log-group --log-group-name /aws/eks/hpa-demo-cluster/cluster --region us-west-2

# Note: Cluster deletion takes ~10 minutes
```

### Verify Cleanup

```bash
# Verify no EKS clusters
aws eks list-clusters --region us-west-2

# Verify no running EC2 instances
aws ec2 describe-instances --region us-west-2 \
  --filters "Name=tag:eks:cluster-name,Values=hpa-demo-cluster" "Name=instance-state-name,Values=running" \
  --query "Reservations[].Instances[].InstanceId"

# Check CloudFormation stacks
aws cloudformation list-stacks --stack-status-filter DELETE_IN_PROGRESS DELETE_COMPLETE
```

## Key Takeaways

### HPA Formula

The HPA controller uses this formula to calculate desired replicas:

```
desiredReplicas = ceil[currentReplicas * (currentMetricValue / targetMetricValue)]

Example:
- Current replicas: 2
- Current CPU: 120m per pod (60% of 200m request)
- Target CPU: 50%

desiredReplicas = ceil[2 * (60% / 50%)] = ceil[2 * 1.2] = ceil[2.4] = 3
```

### Best Practices Demonstrated

1. **Resource Requests are Mandatory**
   - HPA calculates based on percentage of requested resources
   - Without requests, HPA cannot function

2. **Conservative Scale-Down**
   - 5-minute stabilization window prevents flapping
   - Gradual scale-down (50% or 2 pods max per minute)

3. **Aggressive Scale-Up**
   - Immediate response to load spikes (0s stabilization)
   - Fast scale-up (100% or 4 pods per 15 seconds)

4. **Realistic Limits**
   - minReplicas: 1 (for demo; use 2+ in production)
   - maxReplicas: 10 (adjust based on cluster capacity)

5. **Combined with Readiness Probes**
   - New pods only receive traffic when ready
   - Prevents cascading failures during scale-up

### Monitoring Checklist

```bash
# Essential commands for HPA monitoring
kubectl get hpa                    # Quick status
kubectl describe hpa <name>        # Detailed info
kubectl top pods                   # Resource usage
kubectl get events --watch         # Real-time events
kubectl logs -f deployment/<name>  # Application logs
```

## Related Topics

For more autoscaling knowledge, explore the series:

### Autoscaling Series
- **[Part 1: Horizontal Pod Autoscaler](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)** - Theory and approaches
- **[Part 2: Cluster Autoscaling](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/)** - Node-level autoscaling

### Kubernetes Fundamentals
- **[Kubernetes Complete Guide (Part 1): Introduction](/posts/kubernetes-complete-guide-part1-introduction-zh/)** - Architecture and concepts
- **[Kubernetes Complete Guide (Part 3): Advanced Features](/posts/kubernetes-complete-guide-part3-advanced-zh/)** - Production practices

### Production Kubernetes
- **[Building Production Kubernetes Platform on AWS EKS](/posts/building-production-kubernetes-platform-aws-eks-cdk/)** - Full platform architecture

## Conclusion

This hands-on tutorial demonstrated a complete end-to-end HPA implementation:

1. **Infrastructure as Code**: Provisioned EKS cluster with AWS CDK in TypeScript
2. **Application Deployment**: Used Kubernetes YAML manifests for declarative deployment
3. **HPA Configuration**: Configured CPU-based autoscaling with behavioral controls
4. **Load Testing**: Observed real-time scaling under load
5. **Production Patterns**: Demonstrated best practices for stable autoscaling

### What You Learned

- ✅ Setting up EKS cluster with CDK
- ✅ Deploying applications with resource requests
- ✅ Configuring HPA with scaling behaviors
- ✅ Load testing autoscaling behavior
- ✅ Monitoring and troubleshooting HPA
- ✅ Cleanup and cost management

### Next Steps

1. **Experiment with different targets**: Try 30%, 70% CPU utilization
2. **Add memory metrics**: Implement multi-metric autoscaling
3. **Integrate custom metrics**: Use Prometheus Adapter for application-specific metrics
4. **Deploy to production**: Apply these patterns to real applications
5. **Combine with a node autoscaler**: See Part 2 for Cluster Autoscaler and Karpenter

The patterns demonstrated here form the foundation for production-grade Kubernetes autoscaling. Start simple with CPU-based HPA, then progressively adopt advanced techniques as your needs grow.

Happy autoscaling! 🚀
