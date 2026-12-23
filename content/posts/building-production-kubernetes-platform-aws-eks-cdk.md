---
title: "Building Production Kubernetes Platform on AWS EKS"
date: 2025-08-30T15:19:09+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture", "infrastructure"]
tags: ["Kubernetes", "EKS", "AWS", "CDK", "Microservices", "kafka", "Monitoring", "Observability"]
description: "An EKS cluster in CDK that can host stateful workloads: node groups, autoscaling, EBS storage and access control, with a line-by-line monthly cost."
readTime: "10 min"
---

An EKS cluster is easy to create and easy to get wrong in ways that only show later: pods that cannot get storage, node groups that never scale, an API server open to the internet. This post builds a cluster with CDK that avoids those problems, looks honestly at the data platform a demo repository runs on it, and works out what it costs.

## EKS or Self-Managed Kubernetes?

| Aspect | AWS EKS | Self-Managed |
|--------|---------|--------------|
| **Control Plane Management** | Fully managed by AWS | Manual setup and maintenance |
| **Security Updates** | Automatic for the control plane; you still roll the nodes | Manual patching required |
| **High Availability** | Multi-AZ by default | Complex HA setup |
| **AWS Integration** | Native service integration | Custom integration work |
| **Compliance** | SOC, PCI DSS certified | DIY compliance |
| **Operational Overhead** | Minimal | Significant DevOps burden |

## What Runs on the Cluster

The demo repository deploys a data platform on top of the cluster with plain Kubernetes manifests:

```
┌──────────────────────────────────────────────────────────────┐
│ Workloads (kubectl apply -f k8s/...)                         │
│                                                              │
│  Kafka + Kafka UI     Spark master/worker    Airflow         │
│  MongoDB + Express    HDFS name/data node    Java Maze App   │
│  Prometheus + Grafana + node-exporter + kube-state-metrics   │
└───────────────────────────────┬──────────────────────────────┘
                                ▼
┌──────────────────────────────────────────────────────────────┐
│ EKS (CDK)                                                    │
│  Control plane    Managed node group    ALB controller       │
│                   Cluster Autoscaler    EBS CSI driver       │
└───────────────────────────────┬──────────────────────────────┘
                                ▼
┌──────────────────────────────────────────────────────────────┐
│ VPC (CDK): 3 AZs, public + private subnets, NAT gateways     │
└──────────────────────────────────────────────────────────────┘
```

Those manifests are for learning, not production. Every stateful service runs a single replica, and Kafka, MongoDB, HDFS, Prometheus and the Airflow DAG folder have no persistent volume (`emptyDir` or nothing at all). A pod restart on a different node loses the data. The rest of this post builds a cluster that could host production versions, and says what each workload would still need.

## Cluster in CDK

```typescript
// lib/eks-platform-stack.ts
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as eks from 'aws-cdk-lib/aws-eks';
import * as iam from 'aws-cdk-lib/aws-iam';
import { KubectlV36Layer } from '@aws-cdk/lambda-layer-kubectl-v36';

export interface EksPlatformStackProps extends cdk.StackProps {
  adminRoleArn: string;        // IAM role your operators assume
  apiAllowedCidrs: string[];   // e.g. your office or VPN range
}

export class EksPlatformStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: EksPlatformStackProps) {
    super(scope, id, props);

    const vpc = new ec2.Vpc(this, 'EksVpc', {
      maxAzs: 3,
      natGateways: 3, // one per AZ; use 1 for a development cluster
      subnetConfiguration: [
        { cidrMask: 24, name: 'public', subnetType: ec2.SubnetType.PUBLIC },
        // Pods take VPC addresses, so private subnets need far more room
        { cidrMask: 19, name: 'private', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      ],
    });

    const cluster = new eks.Cluster(this, 'EksCluster', {
      version: eks.KubernetesVersion.V1_36,
      kubectlLayer: new KubectlV36Layer(this, 'KubectlLayer'), // must match version
      vpc,
      vpcSubnets: [{ subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS }],
      endpointAccess: eks.EndpointAccess.PUBLIC_AND_PRIVATE.onlyFrom(...props.apiAllowedCidrs),
      authenticationMode: eks.AuthenticationMode.API_AND_CONFIG_MAP,
      defaultCapacity: 0, // the node group below replaces it
      clusterLogging: [
        eks.ClusterLoggingTypes.API,
        eks.ClusterLoggingTypes.AUDIT,
        eks.ClusterLoggingTypes.AUTHENTICATOR,
      ],
      albController: { version: eks.AlbControllerVersion.V2_17_1 },
    });

    // Access entries replace hand-edited aws-auth mappings
    cluster.grantAccess('Admins', props.adminRoleArn, [
      eks.AccessPolicy.fromAccessPolicyName('AmazonEKSClusterAdminPolicy', {
        accessScopeType: eks.AccessScopeType.CLUSTER,
      }),
    ]);

    cluster.addNodegroupCapacity('PrimaryNodes', {
      instanceTypes: [ec2.InstanceType.of(ec2.InstanceClass.M5, ec2.InstanceSize.LARGE)],
      amiType: eks.NodegroupAmiType.AL2023_X86_64_STANDARD,
      capacityType: eks.CapacityType.ON_DEMAND,
      minSize: 3,
      desiredSize: 3,
      maxSize: 6,
      diskSize: 50,
      subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
    });

    this.addEbsCsiDriver(cluster);
    this.addClusterAutoscaler(cluster);

    new cdk.CfnOutput(this, 'KubeconfigCommand', {
      value: `aws eks update-kubeconfig --region ${this.region} --name ${cluster.clusterName}`,
    });
  }

  /** Without this driver, PersistentVolumeClaims stay Pending. */
  private addEbsCsiDriver(cluster: eks.Cluster) {
    const role = new iam.Role(this, 'EbsCsiRole', {
      assumedBy: new iam.ServicePrincipal('pods.eks.amazonaws.com').withSessionTags(),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonEBSCSIDriverPolicy'),
      ],
    });
    const podIdentity = new eks.CfnAddon(this, 'PodIdentityAgent', {
      clusterName: cluster.clusterName,
      addonName: 'eks-pod-identity-agent',
    });
    const ebsCsi = new eks.CfnAddon(this, 'EbsCsiAddon', {
      clusterName: cluster.clusterName,
      addonName: 'aws-ebs-csi-driver',
      podIdentityAssociations: [
        { serviceAccount: 'ebs-csi-controller-sa', roleArn: role.roleArn },
      ],
    });
    ebsCsi.node.addDependency(podIdentity);
  }

  /** Managed node groups do not scale on their own; something must resize them. */
  private addClusterAutoscaler(cluster: eks.Cluster) {
    const serviceAccount = cluster.addServiceAccount('AutoscalerSA', {
      name: 'cluster-autoscaler',
      namespace: 'kube-system',
    });
    serviceAccount.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: [
        'autoscaling:DescribeAutoScalingGroups',
        'autoscaling:DescribeAutoScalingInstances',
        'autoscaling:DescribeLaunchConfigurations',
        'autoscaling:DescribeScalingActivities',
        'autoscaling:DescribeTags',
        'ec2:DescribeImages',
        'ec2:DescribeInstanceTypes',
        'ec2:DescribeLaunchTemplateVersions',
        'ec2:GetInstanceTypesFromInstanceRequirements',
        'eks:DescribeNodegroup',
      ],
      resources: ['*'],
    }));
    serviceAccount.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: [
        'autoscaling:SetDesiredCapacity',
        'autoscaling:TerminateInstanceInAutoScalingGroup',
      ],
      resources: ['*'],
      conditions: {
        StringEquals: { 'aws:ResourceTag/k8s.io/cluster-autoscaler/enabled': 'true' },
      },
    }));

    const chart = cluster.addHelmChart('ClusterAutoscaler', {
      chart: 'cluster-autoscaler',
      repository: 'https://kubernetes.github.io/autoscaler',
      namespace: 'kube-system',
      values: {
        awsRegion: this.region,
        autoDiscovery: { clusterName: cluster.clusterName },
        rbac: { serviceAccount: { create: false, name: 'cluster-autoscaler' } },
      },
    });
    chart.node.addDependency(serviceAccount);
  }
}
```

**Decisions worth explaining:**

- **Kubernetes version.** Each version gets about 14 months of standard support, then 12 months of extended support at $0.60 instead of $0.10 per cluster-hour. The demo repository pins 1.31, which has already left both. Pick a version in [standard support](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html) and plan one upgrade a year.
- **`addNodegroupCapacity`** is the CDK method for managed node groups. AWS provisions and drains the nodes, but it does not scale them; that is the Cluster Autoscaler's job. It reacts to pods that cannot be scheduled, not to CPU or memory percentages, so accurate resource requests matter more than any threshold.
- **Restricted public endpoint.** `PUBLIC_AND_PRIVATE` without `onlyFrom` exposes the API server to the whole internet, protected only by IAM.
- **Large private subnets.** The default VPC CNI gives every pod a VPC address. A `/24` holds 251, shared between nodes, pods and load balancers.

The [Kubernetes autoscaling series](/posts/kubernetes-autoscaling-complete-guide-part2-cluster-autoscaling/) compares the Cluster Autoscaler with Karpenter in more depth.

## Capacity: Add Up the Requests

The demo repository uses two `t3.medium` nodes (2 vCPU and 4 GiB each). That is enough to try one or two services, not the whole list: the Airflow manifests alone request several GiB of memory.

Size the node group from requests, not from service names:

```yaml
# Every container needs this block, or the scheduler is guessing
resources:
  requests:
    memory: "512Mi"
    cpu: "250m"
  limits:
    memory: "1Gi"
```

Sum the requests of all pods, add the DaemonSets that run on every node, and leave room for losing one node. If the total does not fit in N-1 nodes, a single node failure leaves pods Pending. Data services usually belong in their own node group with a taint, so a Spark job cannot starve Kafka.

## Managed or Self-Hosted?

Running a stateful service in the cluster means owning its backups, upgrades and failover. For most of this list a managed service is the better default:

| Service | Managed alternative | Self-host when |
|---------|---------------------|----------------|
| **Kafka** | Amazon MSK | You need a version or plugin MSK lacks, or already run an operator such as Strimzi |
| **Airflow** | Amazon MWAA | You need the Kubernetes executor or custom images |
| **MongoDB** | MongoDB Atlas, or Amazon DocumentDB if its API subset is enough | Data must stay in your own account and team |
| **Spark + HDFS** | EMR on EKS with S3 | HDFS is rarely worth running next to S3 |
| **Prometheus + Grafana** | Amazon Managed Prometheus and Grafana | Metric volume makes per-sample pricing unattractive |

If you do self-host, each service needs at least a StatefulSet (or an operator), persistent volumes, a PodDisruptionBudget and a tested restore. For Kafka, skip ZooKeeper: Kafka 4.0 removed it in favour of KRaft.

## Deploying the Demo Workloads

```bash
aws eks update-kubeconfig --region us-east-1 --name <cluster-name>

# From the demo repository, eks-stack-2/
kubectl apply -f k8s/prometheus/
kubectl apply -f k8s/kafka-zk-kafkaUI-deployment.yaml
kubectl apply -f k8s/mongo-deployment.yaml
kubectl apply -f k8s/spark_hadoop/
kubectl apply -f k8s/airflow/airflow-deployment.yaml
```

Several of the demo Services are of type `LoadBalancer`, which creates a public load balancer for a UI that may have no login. Change them to `ClusterIP` and use port forwarding instead:

| Service | Local Port | Purpose |
|---------|------------|---------|
| **Kafka UI** | 8082 | Topic management and monitoring |
| **Grafana** | 4000 | Metrics visualization |
| **Airflow** | 9999 | Workflow management |
| **Spark Master** | 8080 | Job monitoring |
| **MongoDB Express** | 8081 | Database administration |

Two security settings are cheap to add from the start:

```yaml
# Pod level
securityContext:
  runAsNonRoot: true
  runAsUser: 1000
  fsGroup: 2000
containers:
  - name: app
    # Container level: capabilities are not a pod-level field
    securityContext:
      allowPrivilegeEscalation: false
      capabilities:
        drop: ["ALL"]
```

## Monitoring

Prometheus must scrape an endpoint that speaks its format. Kafka, Spark, MongoDB and Airflow do not expose one on their service ports, so pointing a scrape target at `kafka-broker:9092` or `mongodb:27017` only produces a target that is always down. Each needs an exporter: the JMX exporter for Kafka and Spark, `mongodb_exporter`, and a StatsD exporter for Airflow. [Part 4 of the autoscaling series](/posts/kubernetes-autoscaling-complete-guide-part4-monitoring-alerting/) covers the in-cluster Prometheus setup.

Start with four signals:

- **Pods Pending for more than 5 minutes**: the cluster is out of capacity or at `maxSize`.
- **Kafka consumer lag**: rising lag means processing is falling behind.
- **Persistent volume usage**: a full volume stops Kafka, MongoDB and Prometheus outright.
- **Node memory pressure**: evictions usually follow missing or wrong requests.

## Cost

On-demand list prices for us-east-1 from the AWS price list, December 2026, at 730 hours per month:

| Component | Demo repository | Stack in this post |
|-----------|-----------------|--------------------|
| **Control plane** ($0.10/h) | 1 → $73.00 | 1 → $73.00 |
| **Nodes** | 2 × t3.medium × $0.0416/h → $60.74 | 3 × m5.large × $0.096/h → $210.24 |
| **Node disks** (gp3, $0.08/GB) | 2 × 30 GB → $4.80 | 3 × 50 GB → $12.00 |
| **NAT gateways** ($0.045/h) | 1 → $32.85 | 3 → $98.55 |
| **One ALB** ($0.0225/h, before LCUs) | $16.43 | $16.43 |
| **Public IPv4** ($0.005/h each) | 1 NAT + 3 ALB → $14.60 | 3 NAT + 3 ALB → $21.90 |
| **Total per month** | **$202.42** | **$432.12** |

Not included: NAT data processing ($0.045 per GB), load balancer capacity units, persistent volumes, CloudWatch logs and cross-AZ traffic. The ALB rows assume a load balancer spanning three AZs.

Two observations. NAT gateways cost more than the control plane once you run one per AZ, so development clusters should use one. And the fixed part of this bill exists before any workload runs, which is the main reason a small application is cheaper on ECS Fargate.

## When Not to Build This

- **One or two stateless services**: ECS Fargate has no control-plane fee and no nodes to patch.
- **Only the data services**: MSK, MWAA and EMR Serverless need no cluster at all.
- **No one to own upgrades**: a yearly Kubernetes upgrade is not optional, and neither are the add-on upgrades that go with it.

EKS pays off when several teams share one platform, or when you already depend on Kubernetes-native tooling.

The demo code and manifests are in the [CDK playground repository](https://github.com/yennanliu/cdk-playground/tree/fe6a02dfb5bd7f4bb8a8e703c9ad0e280f0394f2/eks-stack-2). It differs from this post: one NAT gateway, two `t3.medium` nodes, Kubernetes 1.31, an API endpoint open to `0.0.0.0/0`, and no EBS CSI driver.
