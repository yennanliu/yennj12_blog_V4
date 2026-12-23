---
title: "Building a Centralized Monitoring System with AWS CloudWatch and Grafana using CDK"
date: 2025-11-30T14:00:00Z
draft: false
description: "One monitoring pane for Lambda, ECS and API Gateway: CloudWatch plus Grafana on Fargate via CDK in TypeScript, with metric filters, Log Insights and SNS alerts."
categories: ["all", "engineering", "infrastructure"]
tags: ["Grafana", "CDK", "TypeScript", "Monitoring", "Observability", "Metrics", "DevOps", "AWS"]
authors: ["yen"]
readTime: "22 min"
---

## 🎯 Introduction

In distributed systems running on AWS, observability is critical for maintaining reliability, debugging issues, and ensuring optimal performance. A centralized monitoring system provides:

- **Unified Visibility**: Single pane of glass for all services, applications, and infrastructure
- **Proactive Alerting**: Detect and respond to issues before they impact users
- **Performance Optimization**: Identify bottlenecks and optimization opportunities
- **Cost Management**: Track resource utilization and spending patterns
- **Compliance**: Meet audit and regulatory requirements for logging
- **Troubleshooting**: Quickly diagnose and resolve production issues

This comprehensive guide demonstrates how to build a production-ready centralized monitoring system using AWS CloudWatch and Grafana, deployed with CDK (TypeScript). We'll focus on cross-service log aggregation, metric collection, proper IAM permissions, and creating actionable dashboards.

> 💡 **Core Philosophy**: "You can't improve what you don't measure. Good monitoring isn't about collecting data—it's about extracting insights that drive action"

### 🎬 What We'll Build

A complete centralized monitoring and observability platform featuring:

- **CloudWatch Logs Aggregation** from Lambda, ECS, API Gateway, and more
- **CloudWatch Metrics** collection and custom metrics
- **Grafana on ECS Fargate** for advanced visualization
- **CloudWatch as Data Source** for Grafana dashboards
- **A read-only IAM role** for Grafana
- **Automated Alerting** via SNS and PagerDuty
- **A dashboard per environment**, generated from one service list
- **Log Insights Queries** for log analysis
- **Metric Filters** for extracting metrics from logs
- **Container Insights** for ECS/EKS monitoring
- **Lambda Insights** for serverless monitoring

Everything here runs in **one account and one region**. To watch several accounts, set up CloudWatch cross-account observability (a monitoring-account sink and a link in each source account), which this post does not cover.

## 🏗️ Architecture Overview

### 📊 High-Level Architecture

```mermaid
graph TB
    subgraph "AWS Services Being Monitored"
        Lambda[Lambda Functions]
        ECS[ECS/Fargate]
        RDS[RDS Databases]
        APIGW[API Gateway]
        ALB[Application Load Balancer]
        S3[S3 Buckets]
        DynamoDB[DynamoDB]
        SQS[SQS Queues]
    end

    subgraph "Log Collection Layer"
        CWLogs[CloudWatch Logs]
        LogGroups[Log Groups]
        MetricFilters[Metric Filters]
    end

    subgraph "Metrics Collection Layer"
        CWMetrics[CloudWatch Metrics]
        CustomMetrics[Custom Metrics]
        ContainerInsights[Container Insights]
        LambdaInsights[Lambda Insights]
    end

    subgraph "Monitoring Platform"
        Grafana[Grafana on ECS]
        CWDashboards[CloudWatch Dashboards]
        LogInsights[CloudWatch Log Insights]
    end

    subgraph "Alerting & Notifications"
        CWAlarms[CloudWatch Alarms]
        SNS[SNS Topics]
        Lambda2[Alert Lambda]
        PagerDuty[PagerDuty]
        Slack[Slack]
        Email[Email]
    end

    subgraph "IAM & Security"
        MonitoringRole[Grafana Task Role, read-only]
    end

    Lambda --> CWLogs
    ECS --> CWLogs
    APIGW --> CWLogs
    ALB --> CWMetrics

    Lambda --> CWMetrics
    ECS --> CWMetrics
    RDS --> CWMetrics
    DynamoDB --> CWMetrics
    SQS --> CWMetrics

    CWLogs --> LogGroups
    LogGroups --> MetricFilters
    MetricFilters --> CWMetrics

    ECS --> ContainerInsights
    Lambda --> LambdaInsights

    CWMetrics --> Grafana
    CWLogs --> Grafana
    ContainerInsights --> Grafana
    LambdaInsights --> Grafana

    CWMetrics --> CWDashboards
    CWLogs --> LogInsights

    CWMetrics --> CWAlarms
    CWAlarms --> SNS
    SNS --> Lambda2
    Lambda2 --> PagerDuty
    Lambda2 --> Slack
    SNS --> Email

    Grafana -.assumes.-> MonitoringRole

    style Grafana fill:#ff6b6b
    style CWMetrics fill:#4ecdc4
    style CWAlarms fill:#feca57
    style MonitoringRole fill:#95e1d3
```

### 🔄 Data Flow

```mermaid
sequenceDiagram
    participant Service as AWS Service
    participant CWLogs as CloudWatch Logs
    participant MetricFilter as Metric Filter
    participant CWMetrics as CloudWatch Metrics
    participant Alarm as CloudWatch Alarm
    participant SNS as SNS Topic
    participant Grafana as Grafana

    Service->>CWLogs: Send Logs
    CWLogs->>MetricFilter: Process Logs
    MetricFilter->>CWMetrics: Extract Metrics

    Service->>CWMetrics: Send Metrics

    CWMetrics->>Alarm: Evaluate Threshold
    Alarm->>SNS: Trigger Alert
    SNS->>SNS: Fan out notifications

    Grafana->>CWMetrics: Query Metrics
    Grafana->>CWLogs: Query Logs
    Grafana->>Grafana: Render Dashboard
```

## 🎨 Monitoring Strategy: CloudWatch vs Grafana

### 📋 Feature Comparison

| Feature | CloudWatch | Grafana |
|---------|------------|---------|
| **Native AWS Integration** | ✅ Excellent | ⚠️ Requires setup |
| **Custom Dashboards** | ✅ Good | ✅ Excellent |
| **Visualization Options** | ⚠️ Limited | ✅ Extensive |
| **Multi-Cloud Support** | ❌ AWS only | ✅ Yes |
| **Cost** | Pay per metric/log | Infrastructure cost |
| **Setup Complexity** | ✅ Minimal | ⚠️ Moderate |
| **Alerting** | ✅ Native | ✅ Advanced |
| **Log Analysis** | ✅ Logs Insights | ✅ Logs Insights through the CloudWatch data source |
| **Query Language** | Logs Insights, Metrics Insights | That of each data source |
| **User Management** | AWS IAM | Built-in |
| **Customization** | ⚠️ Limited | ✅ Extensive |

### ✅ Recommended: Hybrid Approach

Use **both CloudWatch and Grafana** for maximum flexibility:

- **CloudWatch**: Primary data store and native AWS service monitoring
- **Grafana**: Advanced visualization and unified dashboard for all data sources

```
CloudWatch (Data Layer)
├── Collect all logs and metrics
├── Native AWS service integration
├── CloudWatch Alarms for critical alerts
└── Log Insights for ad-hoc queries

Grafana (Visualization Layer)
├── Use CloudWatch as data source
├── Advanced dashboards
├── Custom visualizations
└── Unified view across services
```

## 📦 CDK Project Structure

```
monitoring-system-cdk/
├── bin/
│   └── monitoring-system.ts        # CDK app entry point
├── lib/
│   ├── config/
│   │   ├── monitoring-config.ts    # Per-environment settings
│   │   └── services-config.ts      # Services, metrics and alarms
│   └── stacks/
│       ├── cloudwatch-stack.ts     # Log retention, metric filters, dashboard
│       ├── alerting-stack.ts       # Alarms, SNS, alert processor
│       └── grafana-stack.ts        # VPC and Grafana on ECS
├── lambda/
│   └── alert-processor/index.ts    # Slack and PagerDuty
└── grafana/
    ├── Dockerfile
    ├── provisioning/               # Data source, dashboard provider
    └── dashboards/service-dashboard.json
```

## ⚙️ Configuration Design

### 🎯 Monitoring Configuration

The Grafana admin password is generated in Secrets Manager, so it does not appear here.

```typescript
// lib/config/monitoring-config.ts
export interface MonitoringConfig {
  logRetentionDays: number;
  dashboardPrefix: string;
  containerInsights: boolean;
  alerting: {
    emailEndpoints: string[];
    slackWebhookUrl?: string;
    pagerDutyIntegrationKey?: string;
  };
  grafana: {
    cpu: number;             // Fargate CPU units
    memoryLimitMiB: number;
    domain?: string;
    certificateArn?: string; // ACM certificate for the domain
  };
}

export type Environment = 'development' | 'production';

export const monitoringConfigs: Record<Environment, MonitoringConfig> = {
  development: {
    logRetentionDays: 7,
    dashboardPrefix: 'Development',
    containerInsights: false,
    alerting: { emailEndpoints: ['dev-team@company.com'] },
    grafana: { cpu: 512, memoryLimitMiB: 1024 },
  },
  production: {
    logRetentionDays: 90,
    dashboardPrefix: 'Production',
    containerInsights: true,
    alerting: {
      emailEndpoints: ['oncall@company.com', 'platform-team@company.com'],
      slackWebhookUrl: process.env.SLACK_WEBHOOK_URL,
      pagerDutyIntegrationKey: process.env.PAGERDUTY_KEY,
    },
    grafana: {
      cpu: 512,
      memoryLimitMiB: 1024,
      domain: 'monitoring.yourdomain.com',
      certificateArn: process.env.GRAFANA_CERTIFICATE_ARN,
    },
  },
};
```

### 📊 Services to Monitor Configuration

Each service names the CloudWatch **dimensions** that identify it. They are not optional: ECS, for example, publishes `CPUUtilization` per cluster and service, so an alarm without those dimensions points at a metric that does not exist and stays silent.

```typescript
// lib/config/services-config.ts
export interface MetricConfig {
  name: string;
  statistic: 'Average' | 'Sum' | 'Minimum' | 'Maximum';
}

export interface AlarmConfig {
  name: string;
  description: string;
  metric: MetricConfig;
  threshold: number;
  comparison: 'above' | 'below';
  evaluationPeriods: number;       // each period is 5 minutes
  severity: 'critical' | 'warning';
}

export interface ServiceMonitoringConfig {
  serviceName: string;
  namespace: string;
  dimensions: Record<string, string>;
  logGroups: string[];
  jsonLogs: boolean;               // true if the logs are JSON with a "duration" field
  metrics: MetricConfig[];
  alarms: AlarmConfig[];
}

export const servicesConfig: ServiceMonitoringConfig[] = [
  {
    serviceName: 'api-service',
    namespace: 'AWS/Lambda',
    dimensions: { FunctionName: 'api-handler' },
    logGroups: ['/aws/lambda/api-handler'],
    jsonLogs: true,
    metrics: [
      { name: 'Invocations', statistic: 'Sum' },
      { name: 'Duration', statistic: 'Average' },
      { name: 'Errors', statistic: 'Sum' },
      { name: 'Throttles', statistic: 'Sum' },
    ],
    alarms: [
      {
        name: 'api-service-high-errors',
        description: 'More than 10 failed invocations in 5 minutes, twice in a row',
        metric: { name: 'Errors', statistic: 'Sum' },
        threshold: 10,
        comparison: 'above',
        evaluationPeriods: 2,
        severity: 'critical',
      },
    ],
  },
  {
    serviceName: 'web-application',
    namespace: 'AWS/ECS',
    dimensions: { ClusterName: 'web-cluster', ServiceName: 'web-app' },
    logGroups: ['/ecs/web-app'],
    jsonLogs: false,
    metrics: [
      { name: 'CPUUtilization', statistic: 'Average' },
      { name: 'MemoryUtilization', statistic: 'Average' },
    ],
    alarms: [
      {
        name: 'ecs-high-cpu',
        description: 'ECS service CPU above 80% for 10 minutes',
        metric: { name: 'CPUUtilization', statistic: 'Average' },
        threshold: 80,
        comparison: 'above',
        evaluationPeriods: 2,
        severity: 'warning',
      },
    ],
  },
  {
    serviceName: 'api-gateway',
    namespace: 'AWS/ApiGateway',
    dimensions: { ApiName: 'public-api' },
    logGroups: ['/aws/apigateway/api-logs'],
    jsonLogs: false,
    metrics: [
      { name: 'Count', statistic: 'Sum' },
      { name: '4XXError', statistic: 'Sum' },
      { name: '5XXError', statistic: 'Sum' },
      { name: 'Latency', statistic: 'Average' },
    ],
    alarms: [
      {
        name: 'api-gateway-5xx-errors',
        description: 'More than 5 server errors in 5 minutes',
        metric: { name: '5XXError', statistic: 'Sum' },
        threshold: 5,
        comparison: 'above',
        evaluationPeriods: 1,
        severity: 'critical',
      },
    ],
  },
  {
    serviceName: 'database',
    namespace: 'AWS/RDS',
    dimensions: { DBInstanceIdentifier: 'postgres' },
    logGroups: ['/aws/rds/instance/postgres/postgresql'],
    jsonLogs: false,
    metrics: [
      { name: 'CPUUtilization', statistic: 'Average' },
      { name: 'DatabaseConnections', statistic: 'Average' },
      { name: 'FreeableMemory', statistic: 'Average' },
    ],
    alarms: [
      {
        name: 'rds-high-cpu',
        description: 'RDS CPU above 80% for 15 minutes',
        metric: { name: 'CPUUtilization', statistic: 'Average' },
        threshold: 80,
        comparison: 'above',
        evaluationPeriods: 3,
        severity: 'critical',
      },
      {
        name: 'rds-low-memory',
        description: 'RDS freeable memory below 1 GB for 10 minutes',
        metric: { name: 'FreeableMemory', statistic: 'Average' },
        threshold: 1_000_000_000, // the metric is in bytes
        comparison: 'below',
        evaluationPeriods: 2,
        severity: 'warning',
      },
    ],
  },
];
```

## 🏗️ CDK Stack Implementation

### 📈 CloudWatch Stack - Log Aggregation and Metrics

```typescript
// lib/stacks/cloudwatch-stack.ts
import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { Environment, monitoringConfigs } from '../config/monitoring-config';
import { servicesConfig, ServiceMonitoringConfig } from '../config/services-config';

export interface CloudWatchStackProps extends cdk.StackProps {
  environment: Environment;
}

export class CloudWatchStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: CloudWatchStackProps) {
    super(scope, id, props);
    const config = monitoringConfigs[props.environment];

    const dashboard = new cloudwatch.Dashboard(this, 'CentralMonitoringDashboard', {
      dashboardName: `${config.dashboardPrefix}-Central-Monitoring`,
    });

    servicesConfig.forEach((service) => {
      service.logGroups.forEach((name) =>
        this.monitorLogGroup(service, name, config.logRetentionDays));
      dashboard.addWidgets(...this.createWidgets(service));
    });
  }

  private monitorLogGroup(
    service: ServiceMonitoringConfig,
    logGroupName: string,
    retentionDays: number,
  ): void {
    const suffix = logGroupName.replace(/\//g, '-');

    // Lambda, RDS and ECS create these log groups themselves, so declaring
    // them with `new LogGroup` would fail with "already exists". LogRetention
    // is a custom resource that creates the group only if it is missing.
    const retention = new logs.LogRetention(this, `Retention${suffix}`, {
      logGroupName,
      retention: retentionDays, // must be a value CloudWatch accepts: 7, 30, 90, ...
    });
    const logGroup = logs.LogGroup.fromLogGroupName(this, `LogGroup${suffix}`, logGroupName);

    const addFilter = (metric: string, pattern: logs.IFilterPattern, value: string) =>
      new logs.MetricFilter(this, `${metric}${suffix}`, {
        logGroup,
        filterPattern: pattern,
        metricNamespace: 'CustomMetrics',
        metricName: `${service.serviceName}-${metric}`,
        metricValue: value,
      }).node.addDependency(retention);

    addFilter('Errors', logs.FilterPattern.anyTerm('ERROR', 'Error', 'Exception'), '1');
    addFilter('Warnings', logs.FilterPattern.anyTerm('WARNING', 'Warning', 'WARN'), '1');
    if (service.jsonLogs) {
      addFilter('ResponseTime', logs.FilterPattern.exists('$.duration'), '$.duration');
    }
  }

  private createWidgets(service: ServiceMonitoringConfig): cloudwatch.IWidget[] {
    const awsMetrics = service.metrics.map((metric) =>
      new cloudwatch.GraphWidget({
        title: `${service.serviceName} - ${metric.name}`,
        width: 12,
        left: [new cloudwatch.Metric({
          namespace: service.namespace,
          metricName: metric.name,
          dimensionsMap: service.dimensions,
          statistic: metric.statistic,
        })],
      }));

    const logMetric = (name: string) => new cloudwatch.Metric({
      namespace: 'CustomMetrics',
      metricName: `${service.serviceName}-${name}`,
      statistic: 'Sum',
    });

    return [...awsMetrics, new cloudwatch.GraphWidget({
      title: `${service.serviceName} - Errors & Warnings in Logs`,
      width: 12,
      left: [logMetric('Errors')],
      right: [logMetric('Warnings')],
    })];
  }
}
```

### 🔔 Alerting Stack - CloudWatch Alarms and SNS

```typescript
// lib/stacks/alerting-stack.ts
import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatch_actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import { Environment, monitoringConfigs } from '../config/monitoring-config';
import { servicesConfig } from '../config/services-config';

export interface AlertingStackProps extends cdk.StackProps {
  environment: Environment;
}

export class AlertingStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: AlertingStackProps) {
    super(scope, id, props);
    const { alerting } = monitoringConfigs[props.environment];

    const topics = {
      critical: new sns.Topic(this, 'CriticalAlertsTopic', { displayName: 'Critical Alerts' }),
      warning: new sns.Topic(this, 'WarningAlertsTopic', { displayName: 'Warning Alerts' }),
    };

    const alertProcessor = new NodejsFunction(this, 'AlertProcessor', {
      runtime: lambda.Runtime.NODEJS_22_X,
      entry: path.join(__dirname, '../../lambda/alert-processor/index.ts'),
      timeout: cdk.Duration.seconds(30),
      environment: {
        SLACK_WEBHOOK_URL: alerting.slackWebhookUrl ?? '',
        PAGERDUTY_KEY: alerting.pagerDutyIntegrationKey ?? '',
      },
    });

    Object.values(topics).forEach((topic) => {
      topic.addSubscription(new subscriptions.LambdaSubscription(alertProcessor));
      alerting.emailEndpoints.forEach((email) =>
        topic.addSubscription(new subscriptions.EmailSubscription(email)));
    });

    servicesConfig.forEach((service) =>
      service.alarms.forEach((config) => {
        const alarm = new cloudwatch.Alarm(this, `Alarm-${config.name}`, {
          alarmName: config.name,
          alarmDescription: config.description,
          metric: new cloudwatch.Metric({
            namespace: service.namespace,
            metricName: config.metric.name,
            dimensionsMap: service.dimensions,
            statistic: config.metric.statistic,
            period: cdk.Duration.minutes(5),
          }),
          threshold: config.threshold,
          comparisonOperator: config.comparison === 'above'
            ? cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD
            : cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
          evaluationPeriods: config.evaluationPeriods,
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        });

        const action = new cloudwatch_actions.SnsAction(topics[config.severity]);
        alarm.addAlarmAction(action);
        alarm.addOkAction(action); // lets PagerDuty and Slack show recovery
      }));
  }
}
```

Two things to know before using this:

- Each email address must confirm its SNS subscription before it receives anything
- The webhook URL and PagerDuty key end up in the CloudFormation template as plain text. For production, store them in Secrets Manager and read them in the function

### 📊 Grafana Stack - ECS Deployment

```typescript
// lib/stacks/grafana-stack.ts
import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecs_patterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { Environment, monitoringConfigs } from '../config/monitoring-config';

export interface GrafanaStackProps extends cdk.StackProps {
  environment: Environment;
}

export class GrafanaStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: GrafanaStackProps) {
    super(scope, id, props);
    const config = monitoringConfigs[props.environment];

    const vpc = new ec2.Vpc(this, 'MonitoringVpc', { maxAzs: 2, natGateways: 1 });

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
      memoryLimitMiB: config.grafana.memoryLimitMiB,
    });
    // Read-only access for the CloudWatch data source. These actions either have
    // no resource-level permissions or need every log group to be selectable.
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: [
        'cloudwatch:DescribeAlarms',
        'cloudwatch:DescribeAlarmsForMetric',
        'cloudwatch:DescribeAlarmHistory',
        'cloudwatch:GetMetricData',
        'cloudwatch:ListMetrics',
        'logs:DescribeLogGroups',
        'logs:GetLogGroupFields',
        'logs:StartQuery',
        'logs:StopQuery',
        'logs:GetQueryResults',
        'logs:GetLogEvents',
        'ec2:DescribeRegions',
        'ec2:DescribeInstances',
        'tag:GetResources',
      ],
      resources: ['*'],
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
      environment: config.grafana.domain
        ? { GF_SERVER_ROOT_URL: `https://${config.grafana.domain}` }
        : {},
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
      cluster: new ecs.Cluster(this, 'Cluster', {
        vpc,
        containerInsightsV2: config.containerInsights
          ? ecs.ContainerInsights.ENABLED
          : ecs.ContainerInsights.DISABLED,
      }),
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

Without a certificate the load balancer serves plain HTTP, which is acceptable only for a short-lived dev environment. With one, point a DNS record for `domain` at the load balancer. Running more than one Grafana task requires moving its database to PostgreSQL or MySQL.

## ⚡ Lambda Functions Implementation

### 🔔 Alert Processor Lambda

```typescript
// lambda/alert-processor/index.ts
import type { SNSEvent } from 'aws-lambda';

interface CloudWatchAlarm {
  AlarmName: string;
  AlarmDescription: string | null;
  NewStateValue: 'OK' | 'ALARM' | 'INSUFFICIENT_DATA';
  NewStateReason: string;
  OldStateValue: string;
  StateChangeTime: string;
  Region: string;
  Trigger: {
    MetricName: string;
    Namespace: string;
    ComparisonOperator: string;
    Threshold: number;
  };
}

export const handler = async (event: SNSEvent): Promise<void> => {
  for (const record of event.Records) {
    const alarm: CloudWatchAlarm = JSON.parse(record.Sns.Message);

    // Try every channel, then fail the invocation if any of them failed, so
    // Lambda retries instead of silently dropping the alert
    const results = await Promise.allSettled([notifySlack(alarm), notifyPagerDuty(alarm)]);
    const failures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
    if (failures.length > 0) {
      throw new AggregateError(failures, `Notification failed for ${alarm.AlarmName}`);
    }
  }
};

async function post(url: string, body: unknown): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${new URL(url).host} returned ${response.status}`);
}

async function notifySlack(alarm: CloudWatchAlarm): Promise<void> {
  const webhookUrl = process.env.SLACK_WEBHOOK_URL;
  if (!webhookUrl) return;

  const firing = alarm.NewStateValue === 'ALARM';
  await post(webhookUrl, {
    text: `${firing ? ':rotating_light:' : ':white_check_mark:'} CloudWatch Alarm ${alarm.NewStateValue}`,
    attachments: [{
      color: firing ? '#ff0000' : '#36a64f',
      title: alarm.AlarmName,
      text: alarm.AlarmDescription ?? '',
      fields: [
        { title: 'State', value: `${alarm.OldStateValue} → ${alarm.NewStateValue}`, short: true },
        { title: 'Region', value: alarm.Region, short: true },
        { title: 'Metric', value: `${alarm.Trigger.Namespace}/${alarm.Trigger.MetricName}`, short: true },
        {
          title: 'Threshold',
          value: `${alarm.Trigger.ComparisonOperator} ${alarm.Trigger.Threshold}`,
          short: true,
        },
        { title: 'Reason', value: alarm.NewStateReason, short: false },
      ],
      footer: 'AWS CloudWatch',
      ts: Math.floor(new Date(alarm.StateChangeTime).getTime() / 1000),
    }],
  });
}

async function notifyPagerDuty(alarm: CloudWatchAlarm): Promise<void> {
  const routingKey = process.env.PAGERDUTY_KEY;
  if (!routingKey || alarm.NewStateValue === 'INSUFFICIENT_DATA') return;

  await post('https://events.pagerduty.com/v2/enqueue', {
    routing_key: routingKey,
    // The shared dedup_key lets the OK event close the incident the ALARM opened
    event_action: alarm.NewStateValue === 'ALARM' ? 'trigger' : 'resolve',
    dedup_key: alarm.AlarmName,
    payload: {
      summary: `${alarm.AlarmName}: ${alarm.NewStateReason}`.slice(0, 1024),
      severity: 'critical',
      source: alarm.Region,
      custom_details: {
        alarm_description: alarm.AlarmDescription,
        metric: `${alarm.Trigger.Namespace}/${alarm.Trigger.MetricName}`,
        threshold: alarm.Trigger.Threshold,
      },
    },
  });
}
```

If one channel fails, a retry sends to both again. PagerDuty merges the repeat through `dedup_key`; Slack shows a duplicate message, which is better than a lost alert.

## 📊 Grafana Configuration

The files below are copied into the Grafana image. A data source or dashboard file that is not in the container has no effect.

```dockerfile
# grafana/Dockerfile
FROM grafana/grafana:13.4.1
COPY provisioning /etc/grafana/provisioning
# Not under /var/lib/grafana: the EFS mount would hide anything copied there
COPY dashboards /etc/grafana/dashboards
```

### 🔧 CloudWatch Data Source

```yaml
# grafana/provisioning/datasources/cloudwatch.yaml
apiVersion: 1

datasources:
  - name: CloudWatch
    uid: cloudwatch
    type: cloudwatch
    access: proxy
    isDefault: true
    jsonData:
      authType: default         # use the ECS task role
      defaultRegion: us-east-1
```

### 📈 Sample Dashboard

```yaml
# grafana/provisioning/dashboards/default.yaml
apiVersion: 1

providers:
  - name: 'default'
    type: file
    options:
      path: /etc/grafana/dashboards
```

```json
{
  "uid": "service-overview",
  "title": "Service Monitoring Dashboard",
  "tags": ["monitoring", "services"],
  "schemaVersion": 39,
  "time": { "from": "now-6h", "to": "now" },
  "panels": [
    {
      "id": 1,
      "title": "Lambda Errors by Function",
      "type": "timeseries",
      "datasource": { "type": "cloudwatch", "uid": "cloudwatch" },
      "targets": [
        {
          "refId": "A",
          "queryMode": "Metrics",
          "metricQueryType": 0,
          "metricEditorMode": 0,
          "region": "default",
          "namespace": "AWS/Lambda",
          "metricName": "Errors",
          "dimensions": { "FunctionName": ["*"] },
          "matchExact": true,
          "statistic": "Sum",
          "period": "300"
        }
      ],
      "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 }
    },
    {
      "id": 2,
      "title": "API Gateway 5XX Errors by API",
      "type": "timeseries",
      "datasource": { "type": "cloudwatch", "uid": "cloudwatch" },
      "targets": [
        {
          "refId": "A",
          "queryMode": "Metrics",
          "metricQueryType": 0,
          "metricEditorMode": 0,
          "region": "default",
          "namespace": "AWS/ApiGateway",
          "metricName": "5XXError",
          "dimensions": { "ApiName": ["*"] },
          "matchExact": true,
          "statistic": "Sum",
          "period": "300"
        }
      ],
      "gridPos": { "x": 12, "y": 0, "w": 12, "h": 8 }
    }
  ]
}
```

## 🚀 Main CDK App

```typescript
#!/usr/bin/env node
// bin/monitoring-system.ts
import * as cdk from 'aws-cdk-lib';
import { Environment, monitoringConfigs } from '../lib/config/monitoring-config';
import { AlertingStack } from '../lib/stacks/alerting-stack';
import { CloudWatchStack } from '../lib/stacks/cloudwatch-stack';
import { GrafanaStack } from '../lib/stacks/grafana-stack';

const app = new cdk.App();
const environment: Environment = app.node.tryGetContext('environment') ?? 'development';
if (!(environment in monitoringConfigs)) {
  throw new Error(`Unknown environment: ${environment}`);
}

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1',
};

new CloudWatchStack(app, 'MonitoringCloudWatchStack', { environment, env });
new AlertingStack(app, 'MonitoringAlertingStack', { environment, env });
new GrafanaStack(app, 'MonitoringGrafanaStack', { environment, env });

cdk.Tags.of(app).add('Project', 'CentralizedMonitoring');
cdk.Tags.of(app).add('Environment', environment);
```

## 🔍 Log Insights Queries

### 📊 Useful Query Examples

```typescript
// Common CloudWatch Log Insights queries

// 1. Error analysis
const errorQuery = `
fields @timestamp, @message
| filter @message like /ERROR/
| stats count() by bin(5m)
`;

// 2. Slow Lambda invocations (over 1 second)
const slowInvocationQuery = `
fields @timestamp, @requestId, @duration
| filter @type = "REPORT" and @duration > 1000
| sort @duration desc
| limit 100
`;

// 3. API request analysis (needs JSON access logs with these field names)
const apiAnalysisQuery = `
fields @timestamp, method, path, statusCode, duration
| filter statusCode >= 400
| stats count() by statusCode, bin(5m)
`;

// 4. Lambda cold starts
const coldStartQuery = `
fields @timestamp, @message, @initDuration
| filter @type = "REPORT"
| filter @initDuration > 0
| stats count(), avg(@initDuration), max(@initDuration) by bin(1h)
`;

// 5. Top error messages
const topErrorsQuery = `
fields @message
| filter @message like /ERROR/
| stats count() as error_count by @message
| sort error_count desc
| limit 10
`;
```

## 💰 Cost Optimization

### 💡 Cost Breakdown

us-east-1 list prices, December 2026, 730 hours, free tiers ignored, assuming 100 GB of logs ingested per month:

| Item | Calculation | Monthly cost |
|------|-------------|-------------:|
| **Log ingestion** | 100 GB × $0.50 | $50.00 |
| **Metric filter metrics** | 9 × $0.30 | $2.70 |
| **Alarms** | 5 × $0.10 | $0.50 |
| **Grafana task** (0.5 vCPU, 1 GB) | (0.5 × $0.04048 + 1 × $0.004445) × 730 h | $18.02 |
| **Load balancer** | $0.0225 × 730 h | $16.43 |
| **NAT gateway** | $0.045 × 730 h | $32.85 |
| **Total** | | **$120.50** |

Log storage ($0.03 per GB-month), Container Insights metrics, `GetMetricData` calls from dashboards, EFS and data transfer are extra.

### 🎯 What Actually Saves Money

- **Log less.** Ingestion costs far more than storage, so shorter retention helps less than lowering log levels or sampling
- **Metric filters are not free metrics.** Each one creates a custom metric billed at $0.30 per month. They save you from calling `PutMetricData`, not from paying for the metric
- **Composite alarms cut noise, not cost.** One costs $0.50 per month on top of the alarms it combines
- **Slow down dashboards.** Grafana pays for each metric it requests, so a 10-second auto-refresh on a wide dashboard adds up
- **Compare with Amazon Managed Grafana**, at $9 per editor and $5 per viewer each month. The Grafana part above costs about $67, so the managed service is cheaper for up to about seven editors

## 📚 Integration Examples

### 🔗 Enabling CloudWatch Logs for Services

```typescript
// Fragments: vpc and logGroup are assumed to exist

// Lambda with its own log group and Lambda Insights
const handler = new lambda.Function(this, 'Function', {
  runtime: lambda.Runtime.NODEJS_22_X,
  handler: 'index.handler',
  code: lambda.Code.fromAsset('lambda'),
  logGroup: new logs.LogGroup(this, 'FunctionLogs', { retention: logs.RetentionDays.ONE_WEEK }),
  insightsVersion: lambda.LambdaInsightsVersion.VERSION_1_0_229_0,
});

// ECS container logs
const taskDefinition = new ecs.FargateTaskDefinition(this, 'TaskDef');
taskDefinition.addContainer('app', {
  image: ecs.ContainerImage.fromRegistry('my-app'),
  logging: ecs.LogDrivers.awsLogs({
    streamPrefix: 'ecs',
    logRetention: logs.RetentionDays.ONE_WEEK,
  }),
});

// ECS Container Insights
const cluster = new ecs.Cluster(this, 'Cluster', {
  vpc,
  containerInsightsV2: ecs.ContainerInsights.ENABLED,
});

// API Gateway access logs and execution logs
const api = new apigateway.RestApi(this, 'API', {
  cloudWatchRole: true, // account-wide role that lets API Gateway write logs
  deployOptions: {
    loggingLevel: apigateway.MethodLoggingLevel.ERROR,
    accessLogDestination: new apigateway.LogGroupLogDestination(logGroup),
    // Leave dataTraceEnabled off: it writes full request and response bodies
  },
});

// RDS PostgreSQL logs
const database = new rds.DatabaseInstance(this, 'Database', {
  vpc,
  engine: rds.DatabaseInstanceEngine.postgres({
    version: rds.PostgresEngineVersion.VER_17,
  }),
  cloudwatchLogsExports: ['postgresql'],
});
```

## 🚀 Deployment

```bash
# Install dependencies
npm install

# Bootstrap CDK (first time only)
cdk bootstrap

# Synthesize CloudFormation templates
cdk synth

# Deploy everything (Docker must be running: CDK builds the Grafana image)
cdk deploy --all --context environment=development

# View Grafana's load balancer address
aws cloudformation describe-stacks \
  --stack-name MonitoringGrafanaStack \
  --query 'Stacks[0].Outputs[?OutputKey==`GrafanaAlbDns`].OutputValue' \
  --output text
```

## 📋 Summary and Best Practices

### 🎯 Key Takeaways

1. **Hybrid Approach**: Use CloudWatch for data collection, Grafana for visualization
2. **IAM Permissions**: Grafana needs only a read-only role
3. **Log Aggregation**: Centralize logs from all services in CloudWatch
4. **Metric Filters**: Turn log patterns into metrics without changing application code
5. **Alerting**: Multi-tier alerting with SNS topics and Lambda processors
6. **Retention**: Configure appropriate log retention based on environment
7. **Cost Management**: Reduce log ingestion first; it is the largest item
8. **Dashboard Design**: Create role-specific dashboards for different teams

### 🎨 Dashboard Organization

```
Dashboards by Role:
├── Executive Dashboard
│   ├── High-level KPIs
│   ├── Cost metrics
│   └── Availability metrics
├── Operations Dashboard
│   ├── Infrastructure health
│   ├── Service availability
│   └── Active incidents
├── Development Dashboard
│   ├── Application metrics
│   ├── Error rates
│   └── Performance metrics
└── SRE Dashboard
    ├── SLIs/SLOs
    ├── Detailed service metrics
    └── Capacity planning
```

## 🎓 Further Learning

- **CloudWatch**: [Amazon CloudWatch Documentation](https://docs.aws.amazon.com/cloudwatch/)
- **Grafana**: [Grafana Documentation](https://grafana.com/docs/)
- **Observability**: [AWS Observability Best Practices](https://aws-observability.github.io/observability-best-practices/)
- **Log Insights**: [CloudWatch Logs Insights Query Syntax](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CWL_QuerySyntax.html)

## 🎯 Conclusion

Building a centralized monitoring system is essential for maintaining visibility, reliability, and performance in distributed AWS environments. By combining CloudWatch's native AWS integration with Grafana's powerful visualization capabilities, you create a robust observability platform.

The key to successful monitoring is:
- **Comprehensive Coverage**: Monitor all services and infrastructure
- **Actionable Alerts**: Alert on symptoms, not just metrics
- **Cost Awareness**: Balance observability needs with cost
- **Team-Specific Dashboards**: Provide relevant views for different roles

**Key Benefits:**
- Single pane of glass for all AWS services
- Proactive issue detection and alerting
- Better understanding of system behavior

The three stacks were synthesized and the alert processor was run locally against sample events. They have not been deployed as a whole, so test them in a dev account first.

---

**Related Posts:**
- [Centralized User Access Control with AWS Cognito and CDK](/posts/centralized-user-access-control-aws-cognito-cdk/)
- [Deploying Hugging Face Models to AWS with CDK and SageMaker](/posts/deploying-huggingface-models-aws-cdk-sagemaker/)
- [Building Production Kubernetes Platform with AWS EKS and CDK](/posts/building-production-kubernetes-platform-aws-eks-cdk/)
- [Express.js Best Practices: Building Production-Ready Node.js Backend Applications](/posts/express-nodejs-backend-framework-best-practices/)
