---
title: "Building Centralized Logging with OpenSearch and AWS CDK"
date: 2024-12-15T14:30:00+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture", "infrastructure"]
tags: ["AWS", "CDK", "Kubernetes", "Logging", "Kinesis", "Observability", "CloudWatch"]
description: "Ship Kubernetes logs into one searchable OpenSearch cluster with a Lambda forwarder and Data Firehose, all in AWS CDK, including role mapping and retention."
readTime: "12 min"
---

Modern cloud-native applications running on Kubernetes generate massive amounts of log data across multiple services, pods, and infrastructure components. Without a centralized logging strategy, debugging issues, monitoring system health, and gaining operational insights becomes nearly impossible. This post explores building a production-ready centralized logging platform using OpenSearch, Kinesis Data Firehose, and AWS CDK.

## The Challenge: Taming Kubernetes Log Complexity

Kubernetes environments present unique logging challenges that traditional approaches struggle to address:

- **Distributed Log Sources**: Logs scattered across multiple pods, nodes, and services
- **Dynamic Infrastructure**: Containers and pods that come and go, making log correlation difficult
- **Volume and Velocity**: High-throughput applications generating millions of log entries per day
- **Multi-Format Data**: Structured JSON logs mixed with unstructured application logs
- **Operational Overhead**: Manual log aggregation and searching across multiple sources
- **Retention and Cost**: Balancing log retention needs with storage costs

## Why OpenSearch + Kinesis for Centralized Logging?

Before diving into the implementation, let's understand why this technology combination excels for Kubernetes logging:

### **OpenSearch: Elasticsearch-Compatible Search and Analytics**

OpenSearch provides powerful search and analytics capabilities specifically designed for log data:

```json
{
  "timestamp": "2024-12-15T14:30:00Z",
  "kubernetes": {
    "namespace": "production",
    "pod_name": "api-server-7d84f9b8c-k5x2p",
    "container": "api-server"
  },
  "level": "ERROR",
  "message": "Database connection failed",
  "request_id": "req-123456789"
}
```

**Key advantages:**
- **Full-text search** across all log fields and message content
- **Time-series analysis** for performance monitoring and trend analysis
- **Flexible querying** with complex filters and aggregations
- **Dashboards and visualizations** through OpenSearch Dashboards

### **Kinesis Data Firehose: Reliable Log Delivery**

Kinesis Data Firehose (renamed **Amazon Data Firehose** in 2024; the CDK module and APIs keep the old name) buffers records, retries delivery and keeps what it could not deliver:

| Traditional Approach | Kinesis Firehose Approach |
|---------------------|---------------------------|
| Custom log shipping agents | Managed delivery service |
| Manual scaling and monitoring | Automatic scaling |
| Lost data when the target is down | Retries, then backup to S3 |
| Single points of failure | Built-in redundancy |

## Architecture Overview: End-to-End Log Pipeline

One constraint shapes the pipeline. CloudWatch Logs packs many log events into a single gzip-compressed record, and Firehose requires exactly one transformed record per input record. The OpenSearch destination in turn cannot index several events from one record, so [AWS documents a direct CloudWatch Logs → Firehose → OpenSearch path as unsupported](https://docs.aws.amazon.com/firehose/latest/dev/writing-with-cloudwatch-logs.html). A Firehose transform Lambda cannot fix this, because it may not return more records than it received.

The fix is to put the Lambda function *in front of* Firehose. It unpacks each batch and writes one Firehose record per log event:

```
┌──────────────┐    ┌──────────────┐    ┌───────────────────┐
│ EKS cluster  │    │ CloudWatch   │    │ Lambda            │
│ (Fluent Bit) │───▶│ Logs         │───▶│ • gunzip batch    │
│              │    │ subscription │    │ • one JSON doc    │
└──────────────┘    └──────────────┘    │   per log event   │
                                        └─────────┬─────────┘
                                                  │ PutRecordBatch
                                                  ▼
┌──────────────┐    ┌──────────────┐    ┌───────────────────┐
│ S3           │◀───│ failed docs  │◀───│ Data Firehose     │
│ failed-logs/ │    └──────────────┘    │ buffer + retry    │
└──────────────┘                        └─────────┬─────────┘
                                                  ▼
                                        ┌───────────────────┐
                                        │ OpenSearch domain │
                                        │ one index per day │
                                        └───────────────────┘
```

1. **Collection**: Fluent Bit (installed with Container Insights) sends pod logs to a CloudWatch log group.
2. **Fan-out**: A subscription filter invokes the Lambda function with each batch.
3. **Transformation**: The function writes one enriched JSON document per log event to Firehose.
4. **Indexing**: Firehose buffers documents and bulk-indexes them into a daily index.
5. **Error handling**: Documents that still fail after the retry window go to S3.

If you control the cluster, Fluent Bit can also write to Firehose or OpenSearch directly. That removes CloudWatch Logs and this Lambda function, at the cost of losing CloudWatch as a second place to look when the pipeline is down.

## Infrastructure as Code: AWS CDK Implementation

### **Configuration per Environment**

```typescript
// lib/config.ts
export interface LoggingConfig {
  dataNodes: number;
  dataNodeInstanceType: string;
  volumeSizeGiB: number;
  availabilityZones: 1 | 2 | 3;
  bufferSizeMiB: number;      // Firehose allows 1-100 for OpenSearch
  bufferSeconds: number;
}

export const configs: Record<string, LoggingConfig> = {
  dev: {
    dataNodes: 1, dataNodeInstanceType: 't3.small.search', volumeSizeGiB: 10,
    availabilityZones: 1, bufferSizeMiB: 1, bufferSeconds: 60,
  },
  prod: {
    dataNodes: 3, dataNodeInstanceType: 'r6g.large.search', volumeSizeGiB: 200,
    availabilityZones: 3, bufferSizeMiB: 5, bufferSeconds: 60,
  },
};
```

The volume size is a placeholder. Size it from your daily log volume × retention × (1 + replicas), plus free space for merges.

### **The Stack**

```typescript
// lib/logging-stack.ts
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as firehose from 'aws-cdk-lib/aws-kinesisfirehose';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as destinations from 'aws-cdk-lib/aws-logs-destinations';
import * as opensearch from 'aws-cdk-lib/aws-opensearchservice';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { LoggingConfig } from './config';

export interface LoggingStackProps extends cdk.StackProps {
  config: LoggingConfig;
  /** e.g. /aws/containerinsights/my-cluster/application */
  logGroupName: string;
}

export class LoggingStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: LoggingStackProps) {
    super(scope, id, props);
    const { config } = props;

    const domain = new opensearch.Domain(this, 'LoggingDomain', {
      version: opensearch.EngineVersion.OPENSEARCH_2_19,
      capacity: {
        dataNodes: config.dataNodes,
        dataNodeInstanceType: config.dataNodeInstanceType,
        multiAzWithStandbyEnabled: false,
      },
      zoneAwareness: config.availabilityZones > 1
        ? { enabled: true, availabilityZoneCount: config.availabilityZones }
        : undefined,
      ebs: {
        volumeSize: config.volumeSizeGiB,
        volumeType: ec2.EbsDeviceVolumeType.GP3,
      },
      nodeToNodeEncryption: true,
      encryptionAtRest: { enabled: true },
      enforceHttps: true,
      // CDK generates the password in Secrets Manager
      fineGrainedAccessControl: { masterUserName: 'admin' },
    });
    // With fine-grained access control on, the security plugin decides who may
    // do what; the resource policy only lets requests reach it.
    domain.addAccessPolicies(new iam.PolicyStatement({
      principals: [new iam.AnyPrincipal()],
      actions: ['es:ESHttp*'],
      resources: [`${domain.domainArn}/*`],
    }));

    // --- Firehose ---
    const failedLogs = new s3.Bucket(this, 'FailedLogs', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(30) }],
    });

    const firehoseRole = new iam.Role(this, 'FirehoseRole', {
      assumedBy: new iam.ServicePrincipal('firehose.amazonaws.com'),
    });
    const bucketGrant = failedLogs.grantReadWrite(firehoseRole);
    const domainGrant = iam.Grant.addToPrincipal({
      grantee: firehoseRole,
      actions: [
        'es:DescribeDomain', 'es:DescribeDomains', 'es:DescribeDomainConfig',
        'es:ESHttpGet', 'es:ESHttpPost', 'es:ESHttpPut',
      ],
      resourceArns: [domain.domainArn, `${domain.domainArn}/*`],
    });

    const stream = new firehose.CfnDeliveryStream(this, 'LogStream', {
      deliveryStreamType: 'DirectPut',
      amazonopensearchserviceDestinationConfiguration: {
        domainArn: domain.domainArn,
        indexName: 'application-logs',
        indexRotationPeriod: 'OneDay', // application-logs-YYYY-MM-DD
        roleArn: firehoseRole.roleArn,
        bufferingHints: {
          sizeInMBs: config.bufferSizeMiB,
          intervalInSeconds: config.bufferSeconds,
        },
        retryOptions: { durationInSeconds: 3600 },
        s3BackupMode: 'FailedDocumentsOnly',
        s3Configuration: {
          roleArn: firehoseRole.roleArn,
          bucketArn: failedLogs.bucketArn,
          prefix: 'failed-logs/',
        },
      },
    });
    bucketGrant.applyBefore(stream);
    domainGrant.applyBefore(stream);

    // --- CloudWatch Logs → Lambda → Firehose ---
    const forwarder = new lambda.Function(this, 'LogForwarder', {
      runtime: lambda.Runtime.PYTHON_3_13,
      handler: 'forwarder.handler',
      code: lambda.Code.fromAsset('lambda'),
      timeout: cdk.Duration.minutes(1),
      memorySize: 512,
      environment: { STREAM_NAME: stream.ref },
    });
    forwarder.addToRolePolicy(new iam.PolicyStatement({
      actions: ['firehose:PutRecordBatch'],
      resources: [stream.attrArn],
    }));

    new logs.SubscriptionFilter(this, 'Subscription', {
      logGroup: logs.LogGroup.fromLogGroupName(this, 'Source', props.logGroupName),
      destination: new destinations.LambdaDestination(forwarder),
      filterPattern: logs.FilterPattern.allEvents(),
    });

    // --- Monitoring the pipeline itself ---
    const firehoseMetric = (metricName: string, statistic: string) =>
      new cloudwatch.Metric({
        namespace: 'AWS/Firehose',
        metricName,
        dimensionsMap: { DeliveryStreamName: stream.ref },
        statistic,
        period: cdk.Duration.minutes(5),
      });

    // Age in seconds of the oldest undelivered record. It climbs while Firehose
    // is retrying, well before documents start landing in S3.
    new cloudwatch.Alarm(this, 'DeliveryStuck', {
      metric: firehoseMetric('DeliveryToAmazonOpenSearchService.DataFreshness', 'Maximum'),
      threshold: 900,
      evaluationPeriods: 2,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    // No data at all is also a failure, so missing data must breach here.
    new cloudwatch.Alarm(this, 'NoLogsArriving', {
      metric: firehoseMetric('IncomingRecords', 'Sum'),
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 3,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });
    new cloudwatch.Alarm(this, 'ForwarderErrors', {
      metric: forwarder.metricErrors(),
      threshold: 1,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    new cloudwatch.Alarm(this, 'ClusterRed', {
      metric: domain.metricClusterStatusRed(),
      threshold: 1,
      evaluationPeriods: 1,
    });

    new cdk.CfnOutput(this, 'DomainEndpoint', { value: domain.domainEndpoint });
    new cdk.CfnOutput(this, 'FirehoseRoleArn', { value: firehoseRole.roleArn });
  }
}
```

The domain endpoint is public but requires the generated `admin` credentials or a mapped IAM role. To keep it off the internet, pass `vpc`, `vpcSubnets` and `securityGroups` to the domain and give Firehose a matching `vpcConfiguration`. Switching an existing domain between public and VPC access means creating a new domain, so decide this first.

### **Map the Firehose Role Inside OpenSearch**

IAM permission alone is not enough once fine-grained access control is on. Until the Firehose role is mapped to an OpenSearch role, every delivery is rejected with a 403 and the documents land in S3. Run this once, as `admin`:

```bash
# Create a role that may write the log indices
curl -u "admin:$PASSWORD" -H 'Content-Type: application/json' \
  -X PUT "https://$DOMAIN_ENDPOINT/_plugins/_security/api/roles/firehose_writer" -d '{
    "cluster_permissions": ["cluster_composite_ops", "cluster_monitor"],
    "index_permissions": [{
      "index_patterns": ["application-logs*"],
      "allowed_actions": ["crud", "create_index", "manage"]
    }]
  }'

# Map the IAM role used by Firehose to it
curl -u "admin:$PASSWORD" -H 'Content-Type: application/json' \
  -X PUT "https://$DOMAIN_ENDPOINT/_plugins/_security/api/rolesmapping/firehose_writer" \
  -d "{\"backend_roles\": [\"$FIREHOSE_ROLE_ARN\"]}"
```

## Log Transformation

Container Insights writes each pod log line as a JSON object with the raw text in `log` and the pod details in `kubernetes`. The Kubernetes fields therefore come from the message, not from the log group name:

```python
# lambda/forwarder.py
import base64
import gzip
import json
import os
import time
from datetime import datetime, timezone

import boto3

firehose = boto3.client('firehose')
STREAM = os.environ['STREAM_NAME']

MAX_RECORDS = 500          # PutRecordBatch limits: 500 records ...
MAX_BYTES = 3_500_000      # ... and 4 MiB per call, with some headroom


def handler(event, context):
    payload = json.loads(gzip.decompress(base64.b64decode(event['awslogs']['data'])))
    if payload['messageType'] != 'DATA_MESSAGE':
        return  # CONTROL_MESSAGE: CloudWatch checking that we are reachable

    batch, size = [], 0
    for log_event in payload['logEvents']:
        data = json.dumps(to_document(log_event, payload)).encode('utf-8')
        if batch and (len(batch) == MAX_RECORDS or size + len(data) > MAX_BYTES):
            send(batch)
            batch, size = [], 0
        batch.append({'Data': data})
        size += len(data)
    if batch:
        send(batch)


def send(records, attempts=4):
    """PutRecordBatch can fail for individual records; resend only those."""
    for attempt in range(attempts):
        result = firehose.put_record_batch(DeliveryStreamName=STREAM, Records=records)
        if result['FailedPutCount'] == 0:
            return
        records = [record for record, outcome
                   in zip(records, result['RequestResponses']) if 'ErrorCode' in outcome]
        time.sleep(0.2 * 2 ** attempt)
    raise RuntimeError(f'{len(records)} records rejected by Firehose')


def to_document(log_event, payload):
    entry = parse_json(log_event['message'])
    line = entry.get('log', log_event['message'])
    app = parse_json(line)
    k8s = entry.get('kubernetes', {})

    return {
        '@timestamp': datetime.fromtimestamp(
            log_event['timestamp'] / 1000, tz=timezone.utc).isoformat(),
        'event_id': log_event['id'],
        'kubernetes': {
            'namespace': k8s.get('namespace_name'),
            'pod_name': k8s.get('pod_name'),
            'container': k8s.get('container_name'),
        },
        'log_level': str(app.get('level', 'UNKNOWN')).upper(),
        'message': app.get('message', line.rstrip()),
        'request_id': app.get('request_id'),
        'log_group': payload['logGroup'],
        'log_stream': payload['logStream'],
    }


def parse_json(text):
    try:
        value = json.loads(text)
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}
```

If the function raises, Lambda retries the whole batch, so some events can be indexed twice. The `event_id` field lets you spot duplicates.

## Deployment

```typescript
// bin/app.ts
import * as cdk from 'aws-cdk-lib';
import { configs } from '../lib/config';
import { LoggingStack } from '../lib/logging-stack';

const app = new cdk.App();
const envName = app.node.tryGetContext('env') ?? 'dev';
const config = configs[envName];
if (!config) throw new Error(`Unknown env "${envName}"`);

new LoggingStack(app, `Logging-${envName}`, {
  config,
  logGroupName: app.node.tryGetContext('logGroup')
    ?? '/aws/containerinsights/my-cluster/application',
});
```

```bash
cdk deploy -c env=dev -c logGroup=/aws/containerinsights/my-cluster/application
```

The log group must already exist, which means Container Insights has to be installed on the cluster first.

### **Retention**

Daily indices make retention cheap: dropping an old index is far less work for the cluster than deleting documents. An Index State Management policy does it automatically:

```json
{
  "policy": {
    "description": "Delete application logs after 30 days",
    "default_state": "hot",
    "states": [
      {
        "name": "hot",
        "actions": [],
        "transitions": [
          { "state_name": "delete", "conditions": { "min_index_age": "30d" } }
        ]
      },
      { "name": "delete", "actions": [{ "delete": {} }], "transitions": [] }
    ],
    "ism_template": [{ "index_patterns": ["application-logs-*"], "priority": 100 }]
  }
}
```

Send it with `PUT _plugins/_ism/policies/application-logs`. It applies to indices created after the policy exists. Set a retention period on the CloudWatch log group as well, or you pay to store the same logs twice.

## Diagnosing the Pipeline

| Symptom | Look at | Likely cause |
|---------|---------|--------------|
| `IncomingRecords` is zero | Lambda `Invocations` and `Errors` | Missing subscription filter, or the function is failing |
| Records arrive, `DeliveryToAmazonOpenSearchService.DataFreshness` climbs | Objects under `failed-logs/` in S3 | 403: role not mapped. 400: mapping conflict between documents |
| Delivery succeeds only after retries | `ThreadpoolWriteRejected` in `AWS/ES` | Cluster undersized for the write rate |
| Writes stop entirely | `ClusterIndexWritesBlocked`, `FreeStorageSpace` | Disk full; shorten retention or grow the volumes |

## Querying the Logs

With default dynamic mapping, strings are analysed text with a `.keyword` sub-field. Exact matches and aggregations must use the sub-field; `{"term": {"log_level": "ERROR"}}` finds nothing, because the analysed value is lowercase.

Errors in the last hour, by namespace:

```json
{
  "size": 0,
  "query": {
    "bool": {
      "filter": [
        { "range": { "@timestamp": { "gte": "now-1h" } } },
        { "term": { "log_level.keyword": "ERROR" } }
      ]
    }
  },
  "aggs": {
    "errors_by_namespace": {
      "terms": { "field": "kubernetes.namespace.keyword" }
    }
  }
}
```

One request across all services:

```json
{
  "query": { "term": { "request_id.keyword": "req-123456789" } },
  "sort": [{ "@timestamp": "asc" }]
}
```

## Key Takeaways

- **One log event must become one Firehose record.** CloudWatch Logs batches break that rule, so unpack them before Firehose, not in its transform step.
- **Fine-grained access control needs a role mapping.** Without it, IAM looks right and every document still fails.
- **Alarm on silence.** A logging pipeline that stops completely produces no errors, only missing data.
- **A provisioned domain still needs capacity planning**, unlike OpenSearch Serverless.

The original demo is in the [CDK Playground repository](https://github.com/yennanliu/cdk-playground/tree/fe6a02dfb5bd7f4bb8a8e703c9ad0e280f0394f2/archived/opensearch-stack-1) (archived). It uses the unsupported transform-in-Firehose layout and a hard-coded master password, so use the code above rather than copying it.
