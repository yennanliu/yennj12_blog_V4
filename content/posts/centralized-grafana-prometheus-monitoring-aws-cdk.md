---
title: "Building Centralized Grafana + Prometheus Monitoring with AWS CDK: Multi-Service Observability Platform"
date: 2026-01-17T11:00:00+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture"]
tags: ["Prometheus", "AWS", "CDK", "Monitoring", "Observability", "Metrics", "Kubernetes", "EKS"]
description: "A CDK-deployed central Prometheus and Grafana for EKS, ECS and Lambda metrics, with Amazon Managed Prometheus for storage, grouped alerts and a cost breakdown."
readTime: "22 min"
---

In modern distributed systems running on AWS, monitoring individual services in isolation creates operational blind spots. A centralized Prometheus + Grafana platform provides unified visibility across all infrastructure, enabling correlation analysis, efficient troubleshooting, and proactive alerting. This post builds a monitoring hub with AWS CDK that aggregates metrics from EKS clusters, ECS services and Lambda functions. Central Prometheus keeps only a few hours of data on its own disk and forwards everything to Amazon Managed Service for Prometheus (AMP), so losing the task does not lose history.

## The Challenge: Fragmented Observability

Organizations running microservices across AWS face critical monitoring challenges:

- **Isolated Metrics**: Each service/cluster has its own Prometheus instance, preventing holistic analysis
- **Data Silos**: No centralized view of system-wide performance and health
- **Scaling Complexity**: Managing dozens of Prometheus instances becomes operationally expensive
- **Correlation Difficulty**: Cross-service debugging requires manual metric aggregation
- **Storage Management**: Each Prometheus instance handles its own long-term storage
- **Alerting Chaos**: Duplicate alerts from multiple Prometheus instances
- **Query Performance**: Complex cross-cluster queries are slow or impossible

## Why Centralized Prometheus + Grafana Architecture?

Before diving into implementation, let's understand the architectural benefits:

### **Centralized vs Distributed Monitoring**

```
Traditional Distributed Approach:
┌──────────────┐    ┌──────────────┐    ┌──────────────┐
│ EKS Cluster  │    │ ECS Service  │    │  Lambda      │
│              │    │              │    │  Functions   │
│ Prometheus   │    │ Prometheus   │    │  CloudWatch  │
│ Grafana      │    │ Grafana      │    │  Metrics     │
└──────────────┘    └──────────────┘    └──────────────┘
      ↓                    ↓                    ↓
   Isolated          No Correlation        Manual Export

Centralized Approach:
┌──────────────┐    ┌──────────────┐    ┌──────────────┐
│ EKS Cluster  │    │ ECS Service  │    │  Lambda      │
│              │    │              │    │  Functions   │
│ Prometheus   │    │ Prometheus   │    │ CloudWatch   │
│ (Scraper)    │    │ (Scraper)    │    │ Exporter     │
└──────────────┘    └──────────────┘    └──────────────┘
      │                    │                    │
      └────────────────────┴────────────────────┘
                           │
                           ▼
              ┌─────────────────────────┐
              │  Central Prometheus     │
              │  (Federation/Remote)    │
              └────────────┬────────────┘
                           │
                           ▼
              ┌─────────────────────────┐
              │   Centralized Grafana   │
              │   (Unified Dashboards)  │
              └─────────────────────────┘
```

### **Key Benefits**

| Capability | Distributed | Centralized |
|-----------|------------|-------------|
| **Cross-Service Queries** | Manual aggregation | Native support |
| **Unified Dashboards** | Multiple logins | Single pane of glass |
| **Alert Grouping** | Each instance alerts on its own | One Alertmanager groups across clusters |
| **Long-term Storage** | Per-instance management | One AMP workspace |
| **Dashboards to maintain** | One Grafana per cluster | One Grafana |
| **Blast radius** | One cluster loses monitoring | A central outage affects all clusters |

## Architecture Overview: Multi-Tier Monitoring Platform

Remote metrics arrive in two ways: central Prometheus pulls from a cluster's `/federate` endpoint, or the remote Prometheus pushes with `remote_write`. Use **one of the two per source**, otherwise the same series arrives twice.

```
┌─────────────────────────────────────────────────────────────────┐
│ METRIC SOURCES (peered VPCs)                                    │
│  ┌──────────────────┐ ┌──────────────────┐ ┌─────────────────┐  │
│  │ EKS cluster      │ │ ECS services     │ │ Lambda          │  │
│  │ local Prometheus │ │ local Prometheus │ │ CloudWatch      │  │
│  └────────┬─────────┘ └────────┬─────────┘ └────────┬────────┘  │
└───────────┼────────────────────┼────────────────────┼───────────┘
            │ /federate (pull)   │ remote_write (push)│ CloudWatch
            ▼                    ▼                    ▼ API
┌─────────────────────────────────────────────────────────────────┐
│ CENTRAL PROMETHEUS: 1 ECS Fargate task, internal ALB :9090      │
│  ┌─────────────────────┐ ┌──────────────┐ ┌──────────────────┐  │
│  │ prometheus          │ │ alertmanager │ │ cloudwatch-      │  │
│  │ rules, hours of     │ │ group and    │ │ exporter         │  │
│  │ data on task disk   │ │ route alerts │ │                  │  │
│  └───┬─────────────────┘ └──────┬───────┘ └──────────────────┘  │
└──────┼──────────────────────────┼───────────────────────────────┘
       │ remote_write (SigV4)     └──────────▶ Slack
       ▼
┌───────────────────────────────┐
│ AMAZON MANAGED PROMETHEUS     │
│ long-term storage             │
└──────────────┬────────────────┘
               │ query (SigV4)
               ▼
┌─────────────────────────────────────────────────────────────────┐
│ GRAFANA: 1 ECS Fargate task, public ALB (HTTPS)                 │
│  • data sources: central Prometheus (recent), AMP (history)     │
│  • data sources and dashboards baked into the image             │
│  • EFS for the SQLite database (users, preferences)             │
└─────────────────────────────────────────────────────────────────┘
```

### **Data Flow Architecture**

```
┌──────────────────────────────────────────────────────────────┐
│ 1. METRIC COLLECTION (Distributed Sources)                   │
│    • Kubernetes pods expose /metrics endpoints               │
│    • Node exporters scrape system metrics                    │
│    • Custom applications export business metrics             │
└──────────────────────┬───────────────────────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────────────────────┐
│ 2. LOCAL PROMETHEUS (Per Cluster/Service)                    │
│    • Scrape metrics every 15-30 seconds                      │
│    • Apply initial relabeling rules                          │
│    • Store metrics locally (1-7 days)                        │
│    • Evaluate local alerts                                   │
└──────────────────────┬───────────────────────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────────────────────┐
│ 3. METRIC AGGREGATION (Federation/Remote Write)              │
│    • Federation: Central pulls from /federate endpoints      │
│    • Remote Write: Local pushes to central receiver          │
│    • Compression and batching for efficiency                 │
└──────────────────────┬───────────────────────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────────────────────┐
│ 4. CENTRAL PROMETHEUS (ECS Fargate)                          │
│    • Receive remote_write, pull /federate                    │
│    • Apply global recording rules                            │
│    • Keep hours locally, forward everything to AMP           │
│    • Evaluate global alerts                                  │
│    • Expose unified query API                                │
└──────────────────────┬───────────────────────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────────────────────┐
│ 5. VISUALIZATION (Grafana)                                   │
│    • Query central Prometheus (recent) and AMP (history)     │
│    • Cross-cluster analysis                                  │
│    • Render unified dashboards                               │
│    • Display alerts and annotations                          │
└──────────────────────┬───────────────────────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────────────────────┐
│ 6. ALERTING (Alert Manager)                                  │
│    • Receive alerts from Prometheus                          │
│    • Deduplicate and group alerts                            │
│    • Route to notification channels                          │
│    • Track alert states and silences                         │
└──────────────────────────────────────────────────────────────┘
```

## CDK Implementation: Infrastructure as Code

Let's build the complete monitoring platform using AWS CDK with TypeScript.

### **Project Structure**

```
centralized-monitoring-cdk/
├── bin/
│   └── monitoring-platform.ts       # CDK app entry
├── lib/
│   ├── config/monitoring-config.ts  # Per-environment settings
│   └── stacks/
│       ├── vpc-stack.ts
│       ├── prometheus-stack.ts      # Prometheus, Alertmanager, exporter, AMP
│       └── grafana-stack.ts
├── prometheus/                      # Each of these directories is
│   ├── Dockerfile                   # built into a container image
│   ├── prometheus.yml
│   ├── recording-rules.yml
│   └── alerting-rules.yml
├── alertmanager/
│   ├── Dockerfile
│   └── alertmanager.yml
├── cloudwatch-exporter/
│   ├── Dockerfile
│   └── config.yml
└── grafana/
    ├── Dockerfile
    ├── provisioning/                # Data sources, dashboard provider
    └── dashboards/cross-cluster.json
```

The configuration files are copied into small images built from the official ones. ECS has no equivalent of a Kubernetes ConfigMap, and a config file that exists only in the repository has no effect on the running container.

### **Configuration Management**

```typescript
// lib/config/monitoring-config.ts
export interface MonitoringConfig {
  vpcCidr: string;
  maxAzs: number;
  natGateways: number;
  metricSourceCidrs: string[];    // VPCs allowed to remote_write to central Prometheus
  prometheus: { cpu: number; memory: number; localRetention: string; ephemeralStorageGiB: number };
  grafana: { cpu: number; memory: number; domain?: string; certificateArn?: string };
}

export const monitoringConfigs: Record<string, MonitoringConfig> = {
  dev: {
    vpcCidr: '10.0.0.0/16',
    maxAzs: 2,
    natGateways: 1,
    metricSourceCidrs: ['10.0.0.0/16'],
    prometheus: { cpu: 1024, memory: 4096, localRetention: '6h', ephemeralStorageGiB: 30 },
    grafana: { cpu: 512, memory: 1024 },
  },
  production: {
    vpcCidr: '10.0.0.0/16',
    maxAzs: 2,
    natGateways: 2,
    // The monitoring VPC plus the peered EKS and ECS VPCs
    metricSourceCidrs: ['10.0.0.0/16', '10.1.0.0/16', '10.2.0.0/16'],
    prometheus: { cpu: 2048, memory: 8192, localRetention: '24h', ephemeralStorageGiB: 100 },
    grafana: {
      cpu: 512,
      memory: 1024,
      domain: 'monitoring.company.com',
      certificateArn: process.env.GRAFANA_CERTIFICATE_ARN,
    },
  },
};
```

### **VPC Stack - Network Foundation**

```typescript
// lib/stacks/vpc-stack.ts
import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';
import { MonitoringConfig } from '../config/monitoring-config';

export interface VpcStackProps extends cdk.StackProps {
  config: MonitoringConfig;
}

export class VpcStack extends cdk.Stack {
  public readonly vpc: ec2.Vpc;

  constructor(scope: Construct, id: string, props: VpcStackProps) {
    super(scope, id, props);

    this.vpc = new ec2.Vpc(this, 'MonitoringVpc', {
      ipAddresses: ec2.IpAddresses.cidr(props.config.vpcCidr),
      maxAzs: props.config.maxAzs,
      natGateways: props.config.natGateways,
    });
  }
}
```

The load-balancer construct in each stack creates its own security groups. Sharing them from the VPC stack tends to create circular references between stacks.

### **Prometheus Stack - Central Metrics Server**

> **Do not put the Prometheus TSDB on EFS.** The Prometheus docs state that non-POSIX and NFS filesystems (EFS is NFS) are not supported and can corrupt the TSDB unrecoverably. Two replicas on the same directory make it worse. This stack uses the task's own disk for recent data and AMP for history. If you want to keep long history in Prometheus itself, run it on EC2 or EKS with one EBS volume per replica.

```typescript
// lib/stacks/prometheus-stack.ts
import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import * as aps from 'aws-cdk-lib/aws-aps';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecs_patterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { MonitoringConfig } from '../config/monitoring-config';

export interface PrometheusStackProps extends cdk.StackProps {
  vpc: ec2.Vpc;
  config: MonitoringConfig;
}

// Each directory holds a Dockerfile plus the config files it copies in
const image = (dir: string) =>
  ecs.ContainerImage.fromAsset(path.join(__dirname, '../../', dir), {
    platform: Platform.LINUX_AMD64, // also correct when building on an Arm laptop
  });

export class PrometheusStack extends cdk.Stack {
  public readonly prometheusUrl: string;
  public readonly workspace: aps.CfnWorkspace;

  constructor(scope: Construct, id: string, props: PrometheusStackProps) {
    super(scope, id, props);
    const { vpc, config } = props;

    // Durable storage: central Prometheus forwards every sample here
    this.workspace = new aps.CfnWorkspace(this, 'Workspace', { alias: 'central-monitoring' });

    const cluster = new ecs.Cluster(this, 'Cluster', { vpc });

    const task = new ecs.FargateTaskDefinition(this, 'PrometheusTask', {
      cpu: config.prometheus.cpu,
      memoryLimitMiB: config.prometheus.memory,
      ephemeralStorageGiB: config.prometheus.ephemeralStorageGiB,
    });
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['aps:RemoteWrite'],
      resources: [this.workspace.attrArn],
    }));
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['cloudwatch:ListMetrics', 'cloudwatch:GetMetricStatistics', 'cloudwatch:GetMetricData'],
      resources: ['*'], // these actions have no resource-level permissions
    }));

    // Added first, so it is the default container behind the load balancer
    task.addContainer('prometheus', {
      image: image('prometheus'),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'prometheus' }),
      environment: {
        AMP_ENDPOINT: this.workspace.attrPrometheusEndpoint,
        LOCAL_RETENTION: config.prometheus.localRetention,
      },
      portMappings: [{ containerPort: 9090 }],
    });

    // Sidecars share the task's network, so Prometheus reaches them on localhost
    const slackWebhook = secretsmanager.Secret.fromSecretNameV2(
      this, 'SlackWebhook', 'monitoring/slack-webhook');
    task.addContainer('alertmanager', {
      image: image('alertmanager'),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'alertmanager' }),
      secrets: { SLACK_WEBHOOK_URL: ecs.Secret.fromSecretsManager(slackWebhook) },
    });
    task.addContainer('cloudwatch-exporter', {
      image: image('cloudwatch-exporter'),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'cloudwatch-exporter' }),
      environment: { AWS_REGION: this.region },
    });

    const service = new ecs_patterns.ApplicationLoadBalancedFargateService(this, 'Prometheus', {
      cluster,
      taskDefinition: task,
      desiredCount: 1, // see "High availability" below before raising this
      minHealthyPercent: 100,
      publicLoadBalancer: false,
      listenerPort: 9090,
      openListener: false,
    });
    config.metricSourceCidrs.forEach((cidr) =>
      service.loadBalancer.connections.allowFrom(ec2.Peer.ipv4(cidr), ec2.Port.tcp(9090)));
    service.targetGroup.configureHealthCheck({ path: '/-/healthy' });

    // Prometheus cannot alert on its own death, so CloudWatch watches it
    new cloudwatch.Alarm(this, 'PrometheusDown', {
      metric: service.targetGroup.metrics.healthyHostCount({
        statistic: 'Minimum',
        period: cdk.Duration.minutes(1),
      }),
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });

    this.prometheusUrl = `http://${service.loadBalancer.loadBalancerDnsName}:9090`;
    new cdk.CfnOutput(this, 'PrometheusUrl', { value: this.prometheusUrl });
  }
}
```

Prometheus gets an internal load balancer because the clusters need a stable address to push to, and so does Grafana. The endpoint has no authentication: anything inside `metricSourceCidrs` can write metrics, so keep that list narrow.

### **Grafana Stack - Visualization Platform**

```typescript
// lib/stacks/grafana-stack.ts
import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import * as aps from 'aws-cdk-lib/aws-aps';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecs_patterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { MonitoringConfig } from '../config/monitoring-config';

export interface GrafanaStackProps extends cdk.StackProps {
  vpc: ec2.Vpc;
  config: MonitoringConfig;
  prometheusUrl: string;
  workspace: aps.CfnWorkspace;
}

export class GrafanaStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: GrafanaStackProps) {
    super(scope, id, props);
    const { vpc, config, prometheusUrl, workspace } = props;

    // EFS holds Grafana's SQLite database (users, preferences, UI-made dashboards)
    const fileSystem = new efs.FileSystem(this, 'GrafanaEfs', {
      vpc,
      encrypted: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    // The Grafana image runs as uid 472; without this it cannot write to EFS
    const accessPoint = fileSystem.addAccessPoint('GrafanaAccessPoint', {
      path: '/grafana',
      createAcl: { ownerGid: '472', ownerUid: '472', permissions: '755' },
      posixUser: { gid: '472', uid: '472' },
    });

    const adminSecret = new secretsmanager.Secret(this, 'GrafanaAdmin', {
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: 'admin' }),
        generateStringKey: 'password',
        excludePunctuation: true,
      },
    });

    const task = new ecs.FargateTaskDefinition(this, 'GrafanaTask', {
      cpu: config.grafana.cpu,
      memoryLimitMiB: config.grafana.memory,
    });
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['aps:QueryMetrics', 'aps:GetSeries', 'aps:GetLabels', 'aps:GetMetricMetadata'],
      resources: [workspace.attrArn],
    }));
    task.addVolume({
      name: 'grafana-storage',
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
        transitEncryption: 'ENABLED',
        authorizationConfig: { accessPointId: accessPoint.accessPointId, iam: 'ENABLED' },
      },
    });
    fileSystem.grantReadWrite(task.taskRole);

    const container = task.addContainer('grafana', {
      image: ecs.ContainerImage.fromAsset(path.join(__dirname, '../../grafana'), {
        platform: Platform.LINUX_AMD64,
      }),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'grafana' }),
      environment: {
        ...(config.grafana.domain && { GF_SERVER_ROOT_URL: `https://${config.grafana.domain}` }),
        GF_AUTH_SIGV4_AUTH_ENABLED: 'true',
        GF_PLUGINS_PREINSTALL_SYNC: 'grafana-amazonprometheus-datasource',
        // Read by grafana/provisioning/datasources/prometheus.yaml
        PROMETHEUS_URL: prometheusUrl,
        AMP_ENDPOINT: workspace.attrPrometheusEndpoint,
        AMP_REGION: this.region,
      },
      secrets: {
        GF_SECURITY_ADMIN_PASSWORD: ecs.Secret.fromSecretsManager(adminSecret, 'password'),
      },
      portMappings: [{ containerPort: 3000 }],
    });
    container.addMountPoints({
      sourceVolume: 'grafana-storage',
      containerPath: '/var/lib/grafana',
      readOnly: false,
    });

    const { certificateArn } = config.grafana;
    const service = new ecs_patterns.ApplicationLoadBalancedFargateService(this, 'Grafana', {
      cluster: new ecs.Cluster(this, 'Cluster', { vpc }),
      taskDefinition: task,
      publicLoadBalancer: true,
      ...(certificateArn && {
        certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', certificateArn),
        redirectHTTP: true,
      }),
      // One writer at a time: stop the old task before starting the new one,
      // because SQLite cannot be shared between two Grafana processes
      desiredCount: 1,
      minHealthyPercent: 0,
      maxHealthyPercent: 100,
      healthCheckGracePeriod: cdk.Duration.minutes(2),
    });
    service.targetGroup.configureHealthCheck({ path: '/api/health' });
    fileSystem.connections.allowDefaultPortFrom(service.service);

    new cdk.CfnOutput(this, 'GrafanaAlbDns', { value: service.loadBalancer.loadBalancerDnsName });
    new cdk.CfnOutput(this, 'GrafanaAdminSecretArn', { value: adminSecret.secretArn });
  }
}
```

Without a certificate the load balancer serves plain HTTP, which is acceptable only for a short-lived dev environment. With one, point a DNS record for `domain` at the load balancer.

### **CDK App**

```typescript
// bin/monitoring-platform.ts
import * as cdk from 'aws-cdk-lib';
import { monitoringConfigs } from '../lib/config/monitoring-config';
import { VpcStack } from '../lib/stacks/vpc-stack';
import { PrometheusStack } from '../lib/stacks/prometheus-stack';
import { GrafanaStack } from '../lib/stacks/grafana-stack';

const app = new cdk.App();
const envName = app.node.tryGetContext('env') ?? 'dev';
const config = monitoringConfigs[envName];
if (!config) throw new Error(`Unknown env: ${envName}`);

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION,
};

const { vpc } = new VpcStack(app, 'MonitoringVpcStack', { env, config });
const prometheus = new PrometheusStack(app, 'PrometheusStack', { env, config, vpc });
new GrafanaStack(app, 'GrafanaStack', {
  env,
  config,
  vpc,
  prometheusUrl: prometheus.prometheusUrl,
  workspace: prometheus.workspace,
});
```

## Prometheus Configuration Files

### **Container Images**

```dockerfile
# prometheus/Dockerfile
FROM prom/prometheus:v3.17.0
COPY prometheus.yml recording-rules.yml alerting-rules.yml /etc/prometheus/

# Prometheus does not expand environment variables in URLs, so fill in the
# AMP endpoint at start-up. $AWS_REGION is set by Fargate.
ENTRYPOINT ["/bin/sh", "-c"]
CMD ["sed -e \"s|AMP_ENDPOINT|$AMP_ENDPOINT|\" -e \"s|AMP_REGION|$AWS_REGION|\" /etc/prometheus/prometheus.yml > /prometheus/prometheus.yml && exec /bin/prometheus --config.file=/prometheus/prometheus.yml --storage.tsdb.path=/prometheus/data --storage.tsdb.retention.time=$LOCAL_RETENTION --web.enable-remote-write-receiver"]
```

```dockerfile
# alertmanager/Dockerfile
FROM prom/alertmanager:v0.35.1
COPY alertmanager.yml /etc/alertmanager/alertmanager.yml

# The webhook arrives as an environment variable from Secrets Manager;
# Alertmanager reads it from a file.
ENTRYPOINT ["/bin/sh", "-c"]
CMD ["umask 077 && printf '%s' \"$SLACK_WEBHOOK_URL\" > /alertmanager/slack-url && exec /bin/alertmanager --config.file=/etc/alertmanager/alertmanager.yml --storage.path=/alertmanager"]
```

The other two only copy files:

```dockerfile
# cloudwatch-exporter/Dockerfile
FROM prom/cloudwatch-exporter:v0.19.0
COPY config.yml /config/config.yml

# grafana/Dockerfile
FROM grafana/grafana:13.4.1
COPY provisioning /etc/grafana/provisioning
# Not under /var/lib/grafana: the EFS mount would hide anything copied there
COPY dashboards /etc/grafana/dashboards
```

### **Main Prometheus Configuration**

```yaml
# prometheus/prometheus.yml
global:
  scrape_interval: 30s
  evaluation_interval: 30s
  external_labels:
    cluster: 'central'    # applied only to series that have no cluster label

alerting:
  alertmanagers:
    - static_configs:
        - targets: ['localhost:9093']

rule_files:
  - '/etc/prometheus/recording-rules.yml'
  - '/etc/prometheus/alerting-rules.yml'

scrape_configs:
  - job_name: 'prometheus'
    static_configs:
      - targets: ['localhost:9090']

  # Pull from an EKS cluster's Prometheus. One job per cluster; the name must
  # resolve from this VPC (peering or Transit Gateway plus private DNS).
  - job_name: 'federate-eks-us-east-1'
    honor_labels: true
    metrics_path: '/federate'
    params:
      'match[]':
        - '{__name__=~"kube_.*"}'
        - '{__name__=~"node_memory_Mem(Total|Available)_bytes"}'
        - 'container_cpu_usage_seconds_total{container!=""}'
        - 'container_memory_working_set_bytes{container!=""}'
        - '{__name__=~"http_request.*"}'
    static_configs:
      - targets: ['prometheus.eks-us-east-1.internal:9090']
        labels:
          cluster: 'eks-us-east-1'

  # Lambda and other AWS metrics, through the CloudWatch exporter sidecar.
  # Every scrape makes billed CloudWatch API calls, so keep this slow.
  - job_name: 'cloudwatch'
    scrape_interval: 5m
    scrape_timeout: 1m
    static_configs:
      - targets: ['localhost:9106']

# Long-term storage. The endpoint already ends with a slash.
remote_write:
  - url: 'AMP_ENDPOINTapi/v1/remote_write'
    sigv4:
      region: 'AMP_REGION'
```

The `match[]` list decides both what your rules can see and what you pay for. Every metric a rule uses must be in it. The Prometheus docs recommend federation for a limited set of series; if you need most of a cluster's metrics, use `remote_write` for that cluster instead.

ECS on Fargate is not scraped from here. Fargate tasks are not EC2 instances, so `ec2_sd_configs` never finds them. Run a small Prometheus next to the services and have it push, as shown under "Configure Remote Prometheus Instances".

### **CloudWatch Exporter**

```yaml
# cloudwatch-exporter/config.yml
region: us-east-1
metrics:
  - aws_namespace: AWS/Lambda
    aws_metric_name: Invocations
    aws_dimensions: [FunctionName]
    aws_statistics: [Sum]
  - aws_namespace: AWS/Lambda
    aws_metric_name: Errors
    aws_dimensions: [FunctionName]
    aws_statistics: [Sum]
```

### **Recording Rules**

```yaml
# prometheus/recording-rules.yml
groups:
  - name: aggregation_rules
    interval: 30s
    rules:
      # CPU cores in use, by cluster. container!="" skips the pod-level
      # cgroup totals, which would otherwise be counted twice.
      - record: cluster:cpu_usage_cores:rate5m
        expr: sum by (cluster) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))

      - record: cluster:node_capacity_cpu_cores:sum
        expr: sum by (cluster) (kube_node_status_capacity{resource="cpu"})

      - record: cluster:memory_working_set_bytes:sum
        expr: sum by (cluster) (container_memory_working_set_bytes{container!=""})

      - record: cluster:node_memory_available:ratio
        expr: |
          sum by (cluster) (node_memory_MemAvailable_bytes)
            / sum by (cluster) (node_memory_MemTotal_bytes)

      - record: service:http_requests:rate5m
        expr: sum by (service, cluster) (rate(http_requests_total[5m]))

      - record: service:http_errors:rate5m
        expr: sum by (service, cluster) (rate(http_requests_total{status=~"5.."}[5m]))

      - record: service:http_request_duration_seconds:p95_5m
        expr: |
          histogram_quantile(0.95,
            sum by (service, cluster, le) (rate(http_request_duration_seconds_bucket[5m])))
```

### **Alerting Rules**

```yaml
# prometheus/alerting-rules.yml
groups:
  - name: infrastructure_alerts
    rules:
      - alert: HighClusterCPUUsage
        expr: cluster:cpu_usage_cores:rate5m / cluster:node_capacity_cpu_cores:sum > 0.8
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "High CPU usage in cluster {{ $labels.cluster }}"
          description: "{{ $value | humanizePercentage }} of node CPU capacity is in use"

      - alert: LowClusterMemory
        expr: cluster:node_memory_available:ratio < 0.1
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "Low available memory in cluster {{ $labels.cluster }}"
          description: "Only {{ $value | humanizePercentage }} of node memory is available"

      - alert: PodRestartingOften
        expr: increase(kube_pod_container_status_restarts_total[15m]) > 2
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Pod {{ $labels.namespace }}/{{ $labels.pod }} is restarting"
          description: "About {{ $value | humanize }} restarts in the last 15 minutes"

  - name: application_alerts
    rules:
      - alert: HighErrorRate
        expr: service:http_errors:rate5m / service:http_requests:rate5m > 0.05
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "High error rate in {{ $labels.service }} ({{ $labels.cluster }})"
          description: "Error rate is {{ $value | humanizePercentage }}"

      - alert: HighLatency
        expr: service:http_request_duration_seconds:p95_5m > 1
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: "High P95 latency in {{ $labels.service }} ({{ $labels.cluster }})"
          description: "P95 latency is {{ $value | humanizeDuration }}"

  - name: pipeline_alerts
    rules:
      # Covers the federation jobs and the CloudWatch exporter
      - alert: ScrapeTargetDown
        expr: up == 0
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "{{ $labels.job }} is unreachable from central Prometheus"

      - alert: RemoteWriteFailing
        expr: rate(prometheus_remote_storage_samples_failed_total[5m]) > 0
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Samples are not reaching Amazon Managed Prometheus"
```

### **Alertmanager**

```yaml
# alertmanager/alertmanager.yml
global:
  slack_api_url_file: /alertmanager/slack-url

route:
  receiver: slack-warnings
  group_by: ['alertname', 'cluster']   # one message per alert per cluster
  group_wait: 30s
  repeat_interval: 4h
  routes:
    - matchers: ['severity="critical"']
      receiver: slack-critical
      repeat_interval: 1h

receivers:
  - name: slack-warnings
    slack_configs:
      - channel: '#alerts'
        send_resolved: true
  - name: slack-critical
    slack_configs:
      - channel: '#oncall'
        send_resolved: true
```

Silences live on the task's disk and are lost when the task is replaced.

## Grafana Dashboard Provisioning

### **Data Sources**

```yaml
# grafana/provisioning/datasources/prometheus.yaml
apiVersion: 1

datasources:
  - name: Central Prometheus        # last few hours, lowest latency
    uid: central-prometheus
    type: prometheus
    access: proxy
    url: $PROMETHEUS_URL
    isDefault: true
    jsonData:
      timeInterval: 30s
      httpMethod: POST

  - name: Long-term (AMP)
    uid: amp
    type: grafana-amazonprometheus-datasource
    access: proxy
    url: $AMP_ENDPOINT
    jsonData:
      timeInterval: 30s
      httpMethod: POST
      sigV4Auth: true
      sigV4AuthType: default        # use the ECS task role
      sigV4Region: $AMP_REGION
```

Grafana substitutes the `$VARIABLES` from the container environment. AMP requires SigV4-signed requests, which Grafana 13 handles through the separate Amazon Managed Service for Prometheus plugin, installed by `GF_PLUGINS_PREINSTALL_SYNC` in the stack.

### **Dashboards**

```yaml
# grafana/provisioning/dashboards/default.yaml
apiVersion: 1

providers:
  - name: 'default'
    type: file
    options:
      path: /etc/grafana/dashboards
```

A provisioned dashboard file holds the dashboard object itself. The `{"dashboard": {...}}` wrapper belongs to the HTTP API and does not work here.

```json
{
  "uid": "cross-cluster",
  "title": "Cross-Cluster Overview",
  "tags": ["kubernetes", "cross-cluster"],
  "schemaVersion": 39,
  "time": { "from": "now-6h", "to": "now" },
  "panels": [
    {
      "id": 1,
      "title": "CPU Cores Used by Cluster",
      "type": "timeseries",
      "datasource": { "type": "prometheus", "uid": "central-prometheus" },
      "targets": [
        { "refId": "A", "expr": "cluster:cpu_usage_cores:rate5m", "legendFormat": "{{cluster}}" }
      ],
      "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 }
    },
    {
      "id": 2,
      "title": "Error Rate by Service",
      "type": "timeseries",
      "datasource": { "type": "prometheus", "uid": "central-prometheus" },
      "fieldConfig": { "defaults": { "unit": "percentunit" }, "overrides": [] },
      "targets": [
        {
          "refId": "A",
          "expr": "service:http_errors:rate5m / service:http_requests:rate5m",
          "legendFormat": "{{service}} @ {{cluster}}"
        }
      ],
      "gridPos": { "x": 12, "y": 0, "w": 12, "h": 8 }
    }
  ]
}
```

## Deployment and Operations

### **Deploy the Complete Stack**

Docker must be running, because CDK builds the four images during deployment.

```bash
export CDK_DEFAULT_REGION=us-east-1
export CDK_DEFAULT_ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

npm install
cdk bootstrap aws://$CDK_DEFAULT_ACCOUNT/$CDK_DEFAULT_REGION   # first time only

# The Prometheus stack expects this secret to exist
aws secretsmanager create-secret --name monitoring/slack-webhook \
  --secret-string "$SLACK_WEBHOOK_URL"

cdk deploy --all --context env=production

# Load balancer address and the ARN of the admin password secret
aws cloudformation describe-stacks --stack-name GrafanaStack \
  --query 'Stacks[0].Outputs' --output table
```

### **Configure Remote Prometheus Instances**

On each remote Prometheus that pushes (for example, the one beside your ECS services):

```yaml
global:
  external_labels:
    cluster: 'ecs-us-east-1'    # tells the sources apart; must be unique

remote_write:
  - url: http://<prometheus-alb-dns>:9090/api/v1/write
    write_relabel_configs:
      - source_labels: [__name__]
        regex: 'up|http_request.*'
        action: keep
```

Do not also list this instance as a federation target.

### **Verify the Pipeline**

Run these from inside the VPC, with the `PrometheusUrl` output as `$PROM`:

```bash
# Federation and exporter targets: 1 means the last scrape worked
curl -G "$PROM/api/v1/query" --data-urlencode 'query=up'

# Pushes received from remote instances, by response code
curl -G "$PROM/api/v1/query" \
  --data-urlencode 'query=prometheus_http_requests_total{handler="/api/v1/write"}'

# Samples forwarded to AMP
curl -G "$PROM/api/v1/query" \
  --data-urlencode 'query=prometheus_remote_storage_samples_total'
```

## Production Considerations

### **1. High Availability**

This design runs one Prometheus task. If it dies, ECS starts another; you lose the scrapes in between and the local data, while AMP keeps the history. Pushing instances buffer and retry through a short gap.

Raising `desiredCount` does **not** make it highly available. The load balancer would send each push to one of the tasks, so each would hold part of the data. For real HA, run two separate Prometheus services with the same configuration, give each a different `__replica__` external label and the same `cluster` label, and have sources push to both. AMP deduplicates samples from such pairs. That mode requires `cluster` to name the Prometheus pair, so carry the source cluster in a different label.

Grafana also runs one task, because SQLite allows one writer. For more, move its database to PostgreSQL or MySQL.

### **2. Cost**

us-east-1 list prices, December 2026, production config, 730 hours, free tiers ignored. It assumes 100,000 active series sampled every 30 seconds, which is 8.76 billion samples per month.

| Item | Calculation | Monthly cost |
|------|-------------|-------------:|
| **Prometheus task** (2 vCPU, 8 GB) | (2 × $0.04048 + 8 × $0.004445) × 730 h | $85.06 |
| **Task disk** (80 GB above the included 20) | 80 × $0.000111 × 730 h | $6.48 |
| **Grafana task** (0.5 vCPU, 1 GB) | (0.5 × $0.04048 + 1 × $0.004445) × 730 h | $18.02 |
| **Two load balancers** | 2 × $0.0225 × 730 h | $32.85 |
| **Two NAT gateways** | 2 × $0.045 × 730 h | $65.70 |
| **AMP ingestion** | 2B × $0.90/10M + 6.76B × $0.35/10M | $416.60 |
| **Total** | | **$624.71** |

Load balancer capacity units, data transfer, logs, EFS, AMP storage ($0.03 per GB-month) and AMP queries are extra, as are the CloudWatch API calls made by the exporter.

**Ingestion is two thirds of the bill**, so the number of series and the sampling interval matter more than task size. Drop unused metrics at the source and avoid high-cardinality labels. Recording rules speed up queries, but they *add* series; they save storage only if you also stop forwarding the raw series.

### **3. When Not to Build This**

- **One cluster**: a Prometheus inside the cluster is enough
- **EKS only**: AMP's managed collectors scrape EKS without any Prometheus server of your own
- **Few Grafana users**: Amazon Managed Grafana costs $9 per editor and $5 per viewer each month. The Grafana task and its load balancer cost about $34, so the managed service is cheaper up to about three editors and brings high availability

## Conclusion

A central Prometheus gives you one place to query, alert and build dashboards across clusters. The parts that decide whether it works are easy to miss:

1. **Durable storage** belongs in AMP, Thanos, Mimir or per-replica EBS, not on EFS
2. **Configuration must reach the container**, here by building it into the image
3. **Choose federation or remote_write per source**, not both
4. **Something outside Prometheus must watch Prometheus**, here a CloudWatch alarm on healthy hosts. Add an SNS action to it before relying on it
5. **Active series drive the cost**, so filter metrics at the source

The CDK code was synthesized and the Prometheus and Alertmanager files were checked with `promtool` and `amtool`. The stack has not been deployed as a whole, so test it in a dev account first.

---

**Related Posts:**
- [Building Centralized Monitoring System with AWS CloudWatch and Grafana](/posts/centralized-monitoring-system-aws-cloudwatch-grafana-cdk/)
- [Building Centralized Logging with OpenSearch and AWS CDK](/posts/building-centralized-logging-opensearch-aws-cdk/)
- [Building Production Kubernetes Platform with AWS EKS and CDK](/posts/building-production-kubernetes-platform-aws-eks-cdk/)
