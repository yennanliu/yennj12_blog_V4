---
title: "Deploying Apache Superset at Scale: Production-Ready BI Platform with AWS CDK and ECS Fargate"
date: 2026-01-10T11:00:00+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture", "infrastructure"]
tags: ["AWS", "CDK", "ECS", "fargate", "rds", "postgresql", "ALB", "Analytics"]
description: "Run Apache Superset on ECS Fargate with RDS PostgreSQL, Redis, Celery workers and an ALB, all in AWS CDK, with ordered migrations and a worked cost table."
readTime: "15 min"
---

Superset starts with one `docker run`. Running it for a company takes more parts than the container suggests: a metadata database that survives restarts, a Redis that every process shares, a worker for queries that outlive a web request, and a schema migration that must finish before new code starts. This post builds all of them on ECS Fargate and RDS PostgreSQL with AWS CDK.

## The Challenge: What a Superset Deployment Actually Needs

- **Shared state**: dashboards, users and database connections live in a relational database, not in the container
- **Background work**: asynchronous SQL Lab queries, alerts and scheduled reports run in Celery processes, not in the web server
- **Ordered upgrades**: `superset db upgrade` has to run once, to completion, before the new version serves traffic
- **Drivers**: the published image ships without database drivers, including the PostgreSQL one its own metadata needs
- **Security**: a BI tool holds credentials for your warehouses, so secrets, TLS and network boundaries matter

## Why ECS Fargate + RDS for Superset?

### **ECS Fargate for the containers**

Web, worker and scheduler are the same image with a different command, which maps cleanly to three ECS services in one cluster. There are no instances to patch, failed tasks are replaced, and web and worker scale separately. The price is a higher cost per vCPU than EC2 and no control over the host.

### **RDS PostgreSQL for the metadata**

```
Superset Metadata Storage
┌──────────────────────────────────────────┐
│ • User accounts, roles and permissions   │
│ • Dashboard and chart definitions        │
│ • Database connection credentials        │
│ • Saved queries and query history        │
│ • Alert and report schedules             │
│ • Activity logs                          │
└──────────────────────────────────────────┘
```

| Database | Suitability | Notes |
|----------|------------|-------|
| **PostgreSQL** | Recommended | Used in this post |
| **MySQL** | Supported | Fine if your team already runs it |
| **SQLite** | Development only | A local file cannot be shared between tasks |

Multi-AZ gives automatic failover, usually within one to two minutes. The warehouse data itself never lives here; Superset queries it in place.

### **ElastiCache Redis is not optional here**

Redis is often introduced as a cache you add later. In this design it is also the Celery broker, so without it there are no asynchronous queries, alerts or reports. It holds four things: the task queue, chart and metadata caches, SQL Lab results, and rate-limit counters that all web tasks share.

## Architecture Overview

```
                Users
                  │ HTTPS (analytics.company.com)
                  ▼
┌──────────────────────────────────────────────────────┐
│ Public subnets, 2 AZs                                │
│   Application Load Balancer        NAT gateway       │
└─────────────────┬────────────────────────────────────┘
                  │ HTTP 8088
                  ▼
┌──────────────────────────────────────────────────────┐
│ App subnets: ECS Fargate cluster                     │
│ ┌───────────────┐ ┌───────────────┐ ┌──────────────┐ │
│ │ Web, 3-10     │ │ Worker, 2-6   │ │ Beat, 1      │ │
│ │ gunicorn      │ │ Celery        │ │ scheduler    │ │
│ └───────────────┘ └───────────────┘ └──────────────┘ │
└─────────────────┬────────────────────────────────────┘
                  │ PostgreSQL 5432, Redis 6379 (TLS)
                  ▼
┌──────────────────────────────────────────────────────┐
│ Data subnets, no internet route                      │
│ ┌────────────────────────┐ ┌───────────────────────┐ │
│ │ RDS PostgreSQL         │ │ ElastiCache Redis     │ │
│ │ Multi-AZ               │ │ primary + replica     │ │
│ └────────────────────────┘ └───────────────────────┘ │
└──────────────────────────────────────────────────────┘
```

Web tasks and workers query the warehouses. Private ones need routing from the VPC; public ones such as BigQuery or Snowflake are reached through the NAT gateway.

There are two query paths, and the difference explains the worker:

```
Chart on a dashboard (synchronous)
  Browser → ALB → web → chart cache hit? → return
                          └─ miss → warehouse → cache → return
  Must finish inside the 60 s web timeout.

SQL Lab with asynchronous execution enabled
  Browser → ALB → web → enqueue in Redis → return at once
  Worker  → warehouse → store result in Redis
  Browser polls until the result is ready (limit here: 5 minutes)
```

SQL Lab uses the second path only for connections where you enable **Asynchronous query execution** in the database's settings.

## Project Layout

```
superset-stack/
├── bin/app.ts                 # stack parameters
├── lib/superset-stack.ts      # all infrastructure
├── superset-image/
│   ├── Dockerfile             # official image + drivers + config
│   └── superset_config.py
└── lambda/migrate/index.py    # runs the migration task and waits
```

## Step 1: Build the Image

```dockerfile
# superset-image/Dockerfile
FROM apache/superset:6.1.0

USER root
# The published image ships without database drivers. Add psycopg2 for the
# metadata database, plus one driver per warehouse you query.
RUN . /app/.venv/bin/activate && uv pip install psycopg2-binary
COPY superset_config.py /app/pythonpath/superset_config.py
USER superset
```

Pin the version. With `:latest`, a routine task replacement can bring in a release whose schema your database does not have yet.

Superset does not read a `DATABASE_URL` environment variable, and the RDS secret is a JSON document rather than a URL. The config file therefore assembles the connection string from separate fields:

```python
# superset-image/superset_config.py
import os
from urllib.parse import quote

from cachelib.redis import RedisCache
from celery.schedules import crontab

SECRET_KEY = os.environ['SUPERSET_SECRET_KEY']

# --- Metadata database ---
SQLALCHEMY_DATABASE_URI = (
    f"postgresql+psycopg2://{os.environ['DB_USER']}:"
    f"{quote(os.environ['DB_PASSWORD'], safe='')}@"
    f"{os.environ['DB_HOST']}:{os.environ['DB_PORT']}/{os.environ['DB_NAME']}"
    '?sslmode=require'
)
SQLALCHEMY_ENGINE_OPTIONS = {
    'pool_size': 5,
    'max_overflow': 10,
    'pool_recycle': 3600,
    'pool_pre_ping': True,  # drop connections that died in a failover
}

# --- Redis: broker, caches and SQL Lab results ---
REDIS_HOST = os.environ['REDIS_HOST']
REDIS_PORT = int(os.environ['REDIS_PORT'])
REDIS_TOKEN = os.environ['REDIS_AUTH_TOKEN']


def redis_url(db):
    return (f'rediss://:{quote(REDIS_TOKEN, safe="")}@{REDIS_HOST}:{REDIS_PORT}/{db}'
            '?ssl_cert_reqs=required')


def redis_cache(prefix, timeout):
    return {
        'CACHE_TYPE': 'RedisCache',
        'CACHE_REDIS_URL': redis_url(1),
        'CACHE_KEY_PREFIX': prefix,
        'CACHE_DEFAULT_TIMEOUT': timeout,
    }


CACHE_CONFIG = redis_cache('superset_meta_', 3600)
DATA_CACHE_CONFIG = redis_cache('superset_data_', 3600)
FILTER_STATE_CACHE_CONFIG = redis_cache('superset_filter_', 86400)
EXPLORE_FORM_DATA_CACHE_CONFIG = redis_cache('superset_explore_', 86400)
RESULTS_BACKEND = RedisCache(
    host=REDIS_HOST, port=REDIS_PORT, password=REDIS_TOKEN, db=2,
    key_prefix='superset_results_', ssl=True,
)
RATELIMIT_STORAGE_URI = redis_url(3)  # share rate limits between web tasks


class CeleryConfig:
    broker_url = redis_url(0)
    result_backend = redis_url(0)
    imports = (
        'superset.sql_lab',
        'superset.tasks.scheduler',
        'superset.tasks.thumbnails',
        'superset.tasks.cache',
    )
    worker_prefetch_multiplier = 1
    beat_schedule = {
        'reports.scheduler': {
            'task': 'reports.scheduler',
            'schedule': crontab(minute='*', hour='*'),
        },
        'reports.prune_log': {
            'task': 'reports.prune_log',
            'schedule': crontab(minute=0, hour=0),
        },
    }


CELERY_CONFIG = CeleryConfig
SQLLAB_ASYNC_TIME_LIMIT_SEC = 300  # kill async SQL Lab queries after 5 minutes

# --- Running behind the ALB ---
# The ALB sets X-Forwarded-For, -Proto and -Port. It passes X-Forwarded-Host and
# X-Forwarded-Prefix through from the client, so do not trust those two.
ENABLE_PROXY_FIX = True
PROXY_FIX_CONFIG = {'x_for': 1, 'x_proto': 1, 'x_host': 0, 'x_port': 1, 'x_prefix': 0}
SESSION_COOKIE_SECURE = True

FEATURE_FLAGS = {'ALERT_REPORTS': True}
```

Three settings are easy to miss:

- **`FILTER_STATE_CACHE_CONFIG` and `EXPLORE_FORM_DATA_CACHE_CONFIG`** are required by Superset. If you leave them out, it stores that state in the metadata database.
- **`ssl_cert_reqs=required`** has to appear in a `rediss://` URL, or Celery refuses to start.
- **`ENABLE_PROXY_FIX`** lets Superset know that the original request was HTTPS, because TLS ends at the load balancer.

`ALERT_REPORTS` turns the feature on, but delivery needs more: SMTP or Slack settings, `WEBDRIVER_BASEURL`, and a headless browser in the image. The [Superset Docker guide](https://superset.apache.org/docs/installation/docker-builds) shows the browser installation.

## Step 2: Run Migrations Before the Services

Calling `ecs:RunTask` from a plain `AwsCustomResource` returns as soon as the task is *requested*, so web tasks would start against an empty database and a failed migration would go unnoticed. This function pair starts the task and then reports whether it finished:

```python
# lambda/migrate/index.py
import boto3

ecs = boto3.client('ecs')


def on_event(event, context):
    """Start the migration task. Runs on create and whenever its definition changes."""
    if event['RequestType'] == 'Delete':
        return {'PhysicalResourceId': event['PhysicalResourceId']}

    props = event['ResourceProperties']
    response = ecs.run_task(
        cluster=props['Cluster'],
        taskDefinition=props['TaskDefinition'],
        launchType='FARGATE',
        networkConfiguration={'awsvpcConfiguration': {
            'subnets': props['Subnets'],
            'securityGroups': props['SecurityGroups'],
            'assignPublicIp': 'DISABLED',
        }},
    )
    if response['failures']:
        raise RuntimeError(f'run_task failed: {response["failures"]}')
    return {
        'PhysicalResourceId': 'superset-migration',
        'Data': {'TaskArn': response['tasks'][0]['taskArn']},
    }


def is_complete(event, context):
    """Polled by CloudFormation until the task stops; a non-zero exit fails the deploy."""
    if event['RequestType'] == 'Delete':
        return {'IsComplete': True}

    task = ecs.describe_tasks(
        cluster=event['ResourceProperties']['Cluster'],
        tasks=[event['Data']['TaskArn']],
    )['tasks'][0]
    if task['lastStatus'] != 'STOPPED':
        return {'IsComplete': False}
    if task['containers'][0].get('exitCode') != 0:
        raise RuntimeError(f'migration failed: {task.get("stoppedReason")}')
    return {'IsComplete': True}
```

The custom resource receives the task definition ARN. A new image produces a new ARN, which makes CloudFormation run the migration again before it updates the services. If the migration fails, the deployment stops and the old version keeps running.

## Step 3: The CDK Stack

```typescript
// lib/superset-stack.ts
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as cr from 'aws-cdk-lib/custom-resources';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecrAssets from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elasticache from 'aws-cdk-lib/aws-elasticache';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';

export interface SupersetStackProps extends cdk.StackProps {
  zoneName: string;    // existing public hosted zone, e.g. company.com
  domainName: string;  // e.g. analytics.company.com
  alertEmail: string;
}

export class SupersetStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: SupersetStackProps) {
    super(scope, id, props);

    // --- Network ---
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 1, // cheaper, but one AZ outage cuts egress for both
      subnetConfiguration: [
        { name: 'Public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'App', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'Data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    const appSg = new ec2.SecurityGroup(this, 'AppSg', { vpc });
    const cacheSg = new ec2.SecurityGroup(this, 'CacheSg', { vpc, allowAllOutbound: false });
    cacheSg.addIngressRule(appSg, ec2.Port.tcp(6379), 'Redis from Superset');

    // --- Secrets ---
    const randomSecret = (name: string) => new secretsmanager.Secret(this, name, {
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });
    const secretKey = randomSecret('SupersetSecretKey');
    const adminPassword = randomSecret('AdminPassword');
    const redisToken = randomSecret('RedisAuthToken');

    // --- Metadata database ---
    const database = new rds.DatabaseInstance(this, 'MetadataDb', {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_16,
      }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.R6G, ec2.InstanceSize.LARGE),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      databaseName: 'superset',
      credentials: rds.Credentials.fromGeneratedSecret('superset_admin'),
      multiAz: true,
      storageType: rds.StorageType.GP3,
      allocatedStorage: 100,
      maxAllocatedStorage: 500,
      storageEncrypted: true,
      backupRetention: cdk.Duration.days(7),
      deletionProtection: true,
      cloudwatchLogsExports: ['postgresql'],
    });
    database.connections.allowDefaultPortFrom(appSg, 'PostgreSQL from Superset');

    // --- Redis ---
    const redis = new elasticache.CfnReplicationGroup(this, 'Redis', {
      replicationGroupDescription: 'Superset cache and Celery broker',
      engine: 'redis',
      engineVersion: '7.1',
      cacheNodeType: 'cache.r6g.large',
      numCacheClusters: 2, // primary + replica
      automaticFailoverEnabled: true,
      multiAzEnabled: true,
      cacheSubnetGroupName: new elasticache.CfnSubnetGroup(this, 'CacheSubnets', {
        description: 'Superset Redis',
        subnetIds: vpc.selectSubnets({
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        }).subnetIds,
      }).ref,
      securityGroupIds: [cacheSg.securityGroupId],
      atRestEncryptionEnabled: true,
      transitEncryptionEnabled: true,
      // Synthesizes to a {{resolve:secretsmanager:...}} reference, not the value
      authToken: redisToken.secretValue.unsafeUnwrap(),
    });

    // --- One image, four roles: web, worker, beat, migration ---
    const cluster = new ecs.Cluster(this, 'Cluster', {
      vpc,
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
    });
    const image = ecs.ContainerImage.fromAsset('superset-image', {
      platform: ecrAssets.Platform.LINUX_AMD64,
    });
    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.ONE_MONTH,
    });

    const supersetTask = (
      name: string, cpu: number, memoryLimitMiB: number,
      container: Partial<ecs.ContainerDefinitionOptions> = {},
    ) => {
      const task = new ecs.FargateTaskDefinition(this, `${name}Task`, { cpu, memoryLimitMiB });
      task.addContainer('superset', {
        image,
        logging: ecs.LogDrivers.awsLogs({ streamPrefix: name.toLowerCase(), logGroup }),
        environment: {
          DB_HOST: database.dbInstanceEndpointAddress,
          DB_PORT: database.dbInstanceEndpointPort,
          DB_NAME: 'superset',
          REDIS_HOST: redis.attrPrimaryEndPointAddress,
          REDIS_PORT: redis.attrPrimaryEndPointPort,
        },
        ...container,
        secrets: {
          SUPERSET_SECRET_KEY: ecs.Secret.fromSecretsManager(secretKey),
          DB_USER: ecs.Secret.fromSecretsManager(database.secret!, 'username'),
          DB_PASSWORD: ecs.Secret.fromSecretsManager(database.secret!, 'password'),
          REDIS_AUTH_TOKEN: ecs.Secret.fromSecretsManager(redisToken),
          ...container.secrets,
        },
      });
      return task;
    };

    // --- Migration: runs to completion before any service is created or updated ---
    const migrationTask = supersetTask('Migrate', 512, 2048, {
      command: ['/bin/bash', '-ec', [
        'superset db upgrade',
        'superset fab create-admin --username admin --firstname Superset'
          + ' --lastname Admin --email admin@example.com --password "$ADMIN_PASSWORD"',
        'superset init',
      ].join('\n')],
      secrets: { ADMIN_PASSWORD: ecs.Secret.fromSecretsManager(adminPassword) },
    });

    const migrateFn = (name: string, handler: string) => new lambda.Function(this, name, {
      runtime: lambda.Runtime.PYTHON_3_13,
      code: lambda.Code.fromAsset('lambda/migrate'),
      handler: `index.${handler}`,
      timeout: cdk.Duration.seconds(30),
    });
    const startFn = migrateFn('StartMigration', 'on_event');
    migrationTask.grantRun(startFn); // ecs:RunTask plus iam:PassRole on both roles
    const pollFn = migrateFn('PollMigration', 'is_complete');
    pollFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['ecs:DescribeTasks'],
      resources: ['*'],
      conditions: { ArnEquals: { 'ecs:cluster': cluster.clusterArn } },
    }));

    const migration = new cdk.CustomResource(this, 'Migration', {
      serviceToken: new cr.Provider(this, 'MigrationProvider', {
        onEventHandler: startFn,
        isCompleteHandler: pollFn,
        queryInterval: cdk.Duration.seconds(15),
        totalTimeout: cdk.Duration.minutes(30),
      }).serviceToken,
      properties: {
        Cluster: cluster.clusterArn,
        TaskDefinition: migrationTask.taskDefinitionArn, // new image → new ARN → rerun
        Subnets: vpc.privateSubnets.map((subnet) => subnet.subnetId),
        SecurityGroups: [appSg.securityGroupId],
      },
    });
    // Network path and IAM policies must exist before the task starts
    migration.node.addDependency(database, redis, cacheSg, vpc, migrationTask, startFn, pollFn);

    // --- Services ---
    const service = (
      name: string, taskDefinition: ecs.FargateTaskDefinition,
      options: Partial<ecs.FargateServiceProps> = {},
    ) => {
      const fargate = new ecs.FargateService(this, `${name}Service`, {
        cluster,
        taskDefinition,
        securityGroups: [appSg],
        vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
        minHealthyPercent: 100,
        circuitBreaker: { rollback: true },
        enableExecuteCommand: true,
        ...options,
      });
      fargate.node.addDependency(migration);
      return fargate;
    };

    const web = service('Web', supersetTask('Web', 1024, 2048, {
      portMappings: [{ containerPort: 8088 }],
      healthCheck: {
        command: ['CMD-SHELL', 'curl -f http://localhost:8088/health || exit 1'],
        startPeriod: cdk.Duration.seconds(120),
      },
    }), { desiredCount: 3, healthCheckGracePeriod: cdk.Duration.seconds(180) });

    const worker = service('Worker', supersetTask('Worker', 1024, 2048, {
      command: ['celery', '--app=superset.tasks.celery_app:app', 'worker',
        '--pool=prefork', '-O', 'fair', '-c', '2'],
      stopTimeout: cdk.Duration.seconds(120), // let running queries finish
    }), { desiredCount: 2 });

    // Exactly one scheduler: two would send every report twice
    service('Beat', supersetTask('Beat', 256, 1024, {
      command: ['celery', '--app=superset.tasks.celery_app:app', 'beat',
        '--pidfile', '/tmp/celerybeat.pid', '--schedule', '/tmp/celerybeat-schedule'],
    }), { desiredCount: 1, minHealthyPercent: 0, maxHealthyPercent: 100 });

    // A deployment resets both services to desiredCount; auto-scaling then takes over
    web.autoScaleTaskCount({ minCapacity: 3, maxCapacity: 10 })
      .scaleOnCpuUtilization('Cpu', {
        targetUtilizationPercent: 70,
        scaleOutCooldown: cdk.Duration.seconds(60),
        scaleInCooldown: cdk.Duration.seconds(300),
      });
    worker.autoScaleTaskCount({ minCapacity: 2, maxCapacity: 6 })
      .scaleOnCpuUtilization('Cpu', { targetUtilizationPercent: 70 });

    // --- HTTPS entry point ---
    const zone = route53.HostedZone.fromLookup(this, 'Zone', { domainName: props.zoneName });
    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', { vpc, internetFacing: true });
    alb.addRedirect(); // 80 → 443
    const targetGroup = alb.addListener('Https', {
      port: 443,
      certificates: [new acm.Certificate(this, 'Certificate', {
        domainName: props.domainName,
        validation: acm.CertificateValidation.fromDns(zone),
      })],
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
    }).addTargets('Web', {
      port: 8088,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [web],
      healthCheck: { path: '/health' },
      deregistrationDelay: cdk.Duration.seconds(60),
    });
    new route53.ARecord(this, 'Alias', {
      zone,
      recordName: props.domainName,
      target: route53.RecordTarget.fromAlias(new targets.LoadBalancerTarget(alb)),
    });

    // --- Alarms ---
    const topic = new sns.Topic(this, 'Alerts');
    topic.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));
    const alarm = (name: string, metric: cloudwatch.IMetric,
      options: Omit<cloudwatch.AlarmProps, 'metric' | 'evaluationPeriods'>) =>
      new cloudwatch.Alarm(this, name, { metric, evaluationPeriods: 3, ...options })
        .addAlarmAction(new cwActions.SnsAction(topic));

    alarm('Web5xx', targetGroup.metrics.httpCodeTarget(
      elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { statistic: 'Sum' }), {
      threshold: 10,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    alarm('FewHealthyWebTasks', targetGroup.metrics.healthyHostCount({ statistic: 'Minimum' }), {
      threshold: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });
    alarm('NoWorkers', new cloudwatch.Metric({
      namespace: 'ECS/ContainerInsights',
      metricName: 'RunningTaskCount',
      dimensionsMap: { ClusterName: cluster.clusterName, ServiceName: worker.serviceName },
      statistic: 'Minimum',
      period: cdk.Duration.minutes(1),
    }), {
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });
    alarm('DatabaseCpu', database.metricCPUUtilization(), { threshold: 80 });

    new cdk.CfnOutput(this, 'Url', { value: `https://${props.domainName}` });
    new cdk.CfnOutput(this, 'AdminPasswordSecret', { value: adminPassword.secretName });
    new cdk.CfnOutput(this, 'ClusterName', { value: cluster.clusterName });
    new cdk.CfnOutput(this, 'WebServiceName', { value: web.serviceName });
  }
}
```

```typescript
// bin/app.ts
import * as cdk from 'aws-cdk-lib';
import { SupersetStack } from '../lib/superset-stack';

const app = new cdk.App();
new SupersetStack(app, 'SupersetStack', {
  // Explicit env: the hosted-zone lookup needs an account and a region
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'us-east-1' },
  zoneName: 'company.com',
  domainName: 'analytics.company.com',
  alertEmail: 'ops-team@company.com',
});
```

What to notice:

- **`$ADMIN_PASSWORD` stays literal in the template.** Writing `${...}` inside a TypeScript template literal would interpolate at synth time. Here the shell reads the variable from Secrets Manager when the task runs.
- **`create-admin` can run on every deployment.** If the user exists, it prints a message and exits with code 0, so later runs do not reset the password.
- **There are no sticky sessions.** Superset keeps the session in a signed cookie, and all tasks share the same `SECRET_KEY`.
- **Secrets reach the container through the execution role.** CDK grants that role read access to exactly the secrets listed, so the task role needs no Secrets Manager permission.
- **Beat has `maxHealthyPercent: 100`.** ECS stops the old scheduler before it starts the new one, so two never overlap.

## Security

| Layer | What the stack does | What is left to you |
|-------|---------------------|---------------------|
| **Network** | Tasks and data stores in private subnets, security groups between them | Restrict the ALB to office or VPN ranges, or add AWS WAF |
| **Transport** | HTTPS at the ALB, TLS to RDS and Redis | HTTP between ALB and tasks stays inside the VPC |
| **At rest** | Encrypted RDS and Redis | Customer-managed KMS keys, if policy requires them |
| **Secrets** | Generated in Secrets Manager, never in the template | Rotation. Changing `SECRET_KEY` needs Superset's re-encryption procedure |
| **Application** | Superset's built-in login and roles | SSO through `AUTH_TYPE = AUTH_OAUTH`; delete the shared admin afterwards |

Row-level security rules apply to charts and dashboards. They do not apply to SQL Lab unless you enable the `RLS_IN_SQLLAB` flag, which the project says can break queries or be bypassed. Give untrusted users no SQL Lab access rather than relying on that flag.

## Deployment and Operations

```bash
# First time only
npx cdk bootstrap aws://ACCOUNT_ID/us-east-1

# Builds the image, creates the data stores, migrates, then starts the services
npx cdk deploy SupersetStack

# Read the generated admin password (names are in the stack outputs)
aws secretsmanager get-secret-value --secret-id <AdminPasswordSecret> \
  --query SecretString --output text
```

**Upgrading Superset**: change the tag in the Dockerfile, take a snapshot, and deploy. Old web tasks keep running while the migration changes the schema, so read the release notes first and schedule major versions for a quiet period.

```bash
aws rds create-db-snapshot \
  --db-instance-identifier <instance-id> \
  --db-snapshot-identifier superset-before-upgrade-$(date +%Y%m%d)
```

**Debugging a running container** (requires the Session Manager plugin):

```bash
TASK_ARN=$(aws ecs list-tasks --cluster <ClusterName> \
  --service-name <WebServiceName> --query 'taskArns[0]' --output text)

aws ecs execute-command --cluster <ClusterName> --task "$TASK_ARN" \
  --container superset --interactive --command "/bin/bash"
```

### **Database connections**

Every gunicorn worker and every Celery child process keeps its own pool. The image starts one gunicorn worker per task, and this stack runs two Celery children per worker task:

```
connections = processes × (pool_size + max_overflow)

web:     10 tasks × 1 process   × (5 + 10) = 150
worker:   6 tasks × 2 processes × (5 + 10) = 180
                                 worst case = 330
```

RDS derives the PostgreSQL limit from memory: `max_connections` defaults to `DBInstanceClassMemory / 9531392`. That is about 1,800 for 16 GB and 450 for 4 GB, slightly less in practice because the variable excludes memory reserved by RDS. If you raise `SERVER_WORKER_AMOUNT`, repeat the calculation.

### **Common pitfalls**

| Symptom | Likely cause |
|---------|--------------|
| Dashboards disappear after a task restart | The config file was not loaded and Superset fell back to SQLite inside the container |
| `No module named 'psycopg2'` at startup | Driver installed outside `/app/.venv`, or not at all |
| Async query stays "pending" | No worker running, or web and worker use different broker URLs |
| Every report arrives twice | More than one beat process |
| Chart fails after 60 seconds | Web timeout. Tune the query, pre-aggregate, or raise the gunicorn, Superset and ALB timeouts together |
| Login redirects to `http://` | `ENABLE_PROXY_FIX` is off |

## Cost Analysis

List prices for us-east-1, taken from the AWS price list in December 2026, with 730 hours per month and services at their minimum task count:

| Item | Calculation | Monthly |
|------|-------------|---------|
| **Web** | 3 tasks × (1 vCPU × $0.04048 + 2 GB × $0.004445) × 730 | $108.12 |
| **Workers** | 2 tasks × (1 vCPU × $0.04048 + 2 GB × $0.004445) × 730 | $72.08 |
| **Beat** | (0.25 vCPU × $0.04048 + 1 GB × $0.004445) × 730 | $10.63 |
| **RDS instance** | db.r6g.large Multi-AZ, $0.45 × 730 | $328.50 |
| **RDS storage** | 100 GB gp3 Multi-AZ × $0.23 | $23.00 |
| **Redis** | 2 × cache.r6g.large, 2 × $0.206 × 730 | $300.76 |
| **ALB** | $0.0225 × 730, plus 1 LCU at $0.008 × 730 | $22.27 |
| **NAT gateway** | $0.045 × 730, before $0.045 per GB processed | $32.85 |
| **Public IPv4** | 3 addresses × $0.005 × 730 | $10.95 |
| **Secrets** | 4 × $0.40 | $1.60 |
| **Total** | | **$910.76** |

CloudWatch logs, Container Insights, backups beyond the free allowance and data transfer come on top and depend on usage.

The two memory-optimized data stores are 69% of the bill. Superset's metadata is usually small, so start smaller if you have no evidence that you need them:

| Change | Calculation | New line |
|--------|-------------|----------|
| db.r6g.large → db.t4g.medium, Multi-AZ | $0.129 × 730 | $94.17 |
| cache.r6g.large → cache.t4g.small, 2 nodes | 2 × $0.032 × 730 | $46.72 |
| **Total with both changes** | | **$422.39** |

Other levers:

- **Fargate Spot for workers.** Queries on an interrupted task fail and must be rerun, so keep at least one on-demand worker. Do not use Spot for beat.
- **Stop development environments at night.** Scheduled actions on the ECS services stop the Fargate charge. RDS can be stopped for up to seven days at a time; ElastiCache cannot be stopped.
- **Compute Savings Plans and RDS reserved instances**, once the size has been stable for a few months.

## When Another Setup Fits Better

- **A handful of users.** One EC2 instance with Docker Compose costs a fraction of this. You accept downtime during upgrades.
- **You already run Kubernetes.** The official Helm chart covers web, worker, beat and migrations.
- **Nobody wants to operate it.** Hosted Superset or Amazon QuickSight trades control for less work.
- **Several regions.** Copying this stack to a second region creates a second, separate set of dashboards. Shared content needs one writable metadata database, and distant web tasks then pay cross-region latency on every page. Solve slow warehouses first.

## Relation to the Demo Repository

This stack is not what the original demo repository deploys. The [archived demo](https://github.com/yennanliu/cdk-playground/tree/fe6a02dfb5bd7f4bb8a8e703c9ad0e280f0394f2/archived/superset-stack-3) runs web tasks only, migrates in the container's start command, serves plain HTTP with the login `admin`/`admin`, and opens a sample reporting database to the internet. It is a learning exercise; do not deploy it with real data.

The code above has been synthesized with aws-cdk-lib 2.279. The configuration file, the migration commands and the `/health` endpoint were tested locally with Superset 6.1.0 on SQLite. It has not been deployed to an AWS account, so try it in a sandbox first.
