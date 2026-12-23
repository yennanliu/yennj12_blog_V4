---
title: "Building AI Music Generation Platform: AWS CDK Architecture with SageMaker Async Inference"
date: 2026-01-17T09:00:00+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture"]
tags: ["AI", "AWS", "CDK", "SageMaker", "ML", "Lambda", "API Gateway"]
description: "Serve MusicGen on AWS when one track takes longer than API Gateway will wait: SageMaker Asynchronous Inference, S3 and a status endpoint, in CDK."
readTime: "10 min"
---

Generating 30 seconds of music on a GPU can take longer than API Gateway is willing to wait. That one fact decides the architecture: the API has to accept a job and return an ID, and the client has to come back for the result. This post builds that with SageMaker Asynchronous Inference and AWS CDK, using Meta's MusicGen as the example model.

## The Challenge: Production AI Music Generation

Creating a platform that generates music from text prompts presents unique technical challenges:

- **Model Hosting**: Large AI models (1-10GB) require GPU infrastructure for acceptable latency
- **Scalability**: Traffic patterns vary dramatically between peak creative hours and idle periods
- **Cost Management**: GPU instances are expensive; inefficient utilization rapidly increases costs
- **Latency**: Plan for 30-60 seconds of inference per clip, which is longer than a synchronous API call allows
- **Multi-Modal Inputs**: Handle text prompts ("upbeat rock guitar solo"), style parameters (genre, tempo), duration controls
- **Output Management**: Generated audio files require storage, streaming, and lifecycle management

## Music Generation Models: Technology Landscape

Before diving into infrastructure, understanding available models guides architectural decisions:

### **Leading AI Music Generation Models**

| Model | Organization | Size | Strengths | Limitations |
|-------|-------------|------|-----------|------------|
| **MusicGen** | Meta AI | 300M-3.3B params | High quality, multiple duration options, controllable | Large model size, GPU intensive |
| **Riffusion** | Hayk & Seth | Stable Diffusion-based | Fast inference, good for short clips | Less coherent for long compositions |
| **AudioCraft** | Meta AI | Various | Comprehensive audio generation suite | Complex deployment |
| **MusicLM** | Google | Not public | State-of-art quality (research only) | Not available for commercial use |
| **Jukebox** | OpenAI | 1.2B-5B params | Long-form generation, multiple genres | Very slow inference, high compute cost |

### **Why MusicGen for Production?**

Meta's MusicGen offers the best balance for production deployment:

```
MusicGen Capabilities:
┌────────────────────────────────────────────┐
│ • Text-to-music generation                 │
│ • Melody conditioning (convert humming)    │
│ • Genre/style control (rock, jazz, EDM)    │
│ • Duration control (up to 30s standard)    │
│ • Multiple model sizes (300M, 1.5B, 3.3B)  │
│ • Planning assumption: 30-60s per clip     │
│ • Code: MIT; pretrained weights: CC-BY-NC  │
└────────────────────────────────────────────┘
```

> **Licensing:** The AudioCraft/MusicGen *code* is MIT-licensed, but Meta's pretrained MusicGen *weights* are released under CC-BY-NC 4.0, which forbids commercial use. A commercial product would need a model whose weights permit commercial use, or your own trained weights. Check the current model card before deploying.

**Key Features:**
- **Text prompts**: "Energetic rock guitar with heavy drums, 120 BPM"
- **Style transfer**: Convert melodies between genres
- **Controllable generation**: Tempo, key, instrumentation parameters
- **Quality vs Speed tradeoff**: Multiple model sizes for different use cases

The 30-60 second figure is an assumption used for sizing in the rest of this post, not a benchmark. Measure your own model size, clip length and instance type.

## Choosing a Serving Option

Amazon Bedrock is not a candidate here: it has no music-generation model as of this writing. Among the SageMaker options, the inference time rules most of them out:

| Option | GPU | Fits a 30-60 s job? | Idle cost |
|--------|-----|---------------------|-----------|
| **Real-time endpoint behind API Gateway** | Yes | No. A REST API integration times out at 29 s by default, and a real-time invocation is capped at 60 s | At least one instance, 24/7 |
| **Serverless Inference** | No | No. MusicGen needs a GPU | None |
| **Asynchronous Inference** | Yes | Yes. Requests are queued and may run for up to an hour | None if scaled to zero |
| **Batch Transform** | Yes | Only for offline batches | None |

Asynchronous Inference wins for user-submitted jobs. The price is that the first request after an idle period waits for an instance to start, which takes minutes. If that is unacceptable, keep one instance running and pay for it (see [Cost](#cost-always-on-versus-scale-to-zero)).

## Architecture

```
Client
  │ POST /music                        │ GET /music/{requestId}
  ▼                                    ▼
┌──────────────────────────────────────────────────────────┐
│ API Gateway (REST, API key, throttling)                  │
└────────┬───────────────────────────────────┬─────────────┘
         ▼                                   ▼
┌──────────────────┐                ┌──────────────────┐
│ Submit Lambda    │                │ Status Lambda    │
│ 1. input → S3    │                │ 1. read record   │
│ 2. enqueue job   │                │ 2. look for the  │
│ 3. save record   │                │    output in S3  │
│ 4. return 202    │                │ 3. presign URL   │
└───┬──────────┬───┘                └───┬──────────┬───┘
    │          │                        │          │
    │          ▼                        ▼          │
    │     ┌──────────────────────────────────┐     │
    │     │ DynamoDB: requestId → locations  │     │
    │     └──────────────────────────────────┘     │
    ▼                                              ▼
┌──────────────────────────────┐       ┌─────────────────────┐
│ SageMaker async endpoint     │──────▶│ S3: async-output/   │
│ queue → ml.g5.xlarge (0..5)  │       │     async-failures/ │
└──────────────────────────────┘       └─────────────────────┘
```

No Lambda function ever waits for the GPU. `InvokeEndpointAsync` returns as soon as the job is queued, together with the S3 location where the result will appear.

## CDK Implementation

The container is your own image. It has to answer `GET /ping` and `POST /invocations` on port 8080, take the JSON below as input, and return MP3 bytes as the response body. SageMaker writes that body to the S3 output path unchanged.

```typescript
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as appscaling from 'aws-cdk-lib/aws-applicationautoscaling';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ecrAssets from 'aws-cdk-lib/aws-ecr-assets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sagemaker from 'aws-cdk-lib/aws-sagemaker';

export class MusicGenStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Expire only per-request objects; a bucket-wide rule would also delete
    // the model artifact if you keep it here.
    const bucket = new s3.Bucket(this, 'JobBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: ['async-input/', 'async-output/', 'async-failures/'].map(
        (prefix) => ({ prefix, expiration: cdk.Duration.days(30) }),
      ),
    });

    const requestTable = new dynamodb.Table(this, 'RequestTable', {
      partitionKey: { name: 'requestId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
    });

    // --- SageMaker asynchronous endpoint ---
    const image = new ecrAssets.DockerImageAsset(this, 'MusicGenImage', {
      directory: 'container',
      platform: ecrAssets.Platform.LINUX_AMD64,
    });

    const endpointRole = new iam.Role(this, 'EndpointRole', {
      assumedBy: new iam.ServicePrincipal('sagemaker.amazonaws.com'),
    });
    image.repository.grantPull(endpointRole);
    const bucketAccess = bucket.grantReadWrite(endpointRole);
    endpointRole.addToPolicy(new iam.PolicyStatement({
      actions: [
        'logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:DescribeLogStreams',
        'logs:PutLogEvents', 'cloudwatch:PutMetricData',
      ],
      resources: ['*'],
    }));

    const model = new sagemaker.CfnModel(this, 'MusicGenModel', {
      executionRoleArn: endpointRole.roleArn,
      primaryContainer: {
        image: image.imageUri,
        environment: { MODEL_NAME: 'facebook/musicgen-medium' },
      },
    });
    model.node.addDependency(endpointRole);
    bucketAccess.applyBefore(model);

    const endpointConfig = new sagemaker.CfnEndpointConfig(this, 'EndpointConfig', {
      productionVariants: [{
        variantName: 'AllTraffic',
        modelName: model.attrModelName,
        instanceType: 'ml.g5.xlarge',
        initialInstanceCount: 1,
        initialVariantWeight: 1,
      }],
      asyncInferenceConfig: {
        clientConfig: { maxConcurrentInvocationsPerInstance: 1 }, // one job per GPU
        outputConfig: {
          s3OutputPath: bucket.s3UrlForObject('async-output/'),
          s3FailurePath: bucket.s3UrlForObject('async-failures/'),
        },
      },
    });

    const endpoint = new sagemaker.CfnEndpoint(this, 'Endpoint', {
      endpointConfigName: endpointConfig.attrEndpointConfigName,
    });

    // --- Scale on queue depth, down to zero ---
    const endpointMetric = (metricName: string) => new cloudwatch.Metric({
      namespace: 'AWS/SageMaker',
      metricName,
      dimensionsMap: { EndpointName: endpoint.attrEndpointName },
      statistic: 'Average',
      period: cdk.Duration.minutes(1),
    });

    const scaling = new appscaling.ScalableTarget(this, 'Scaling', {
      serviceNamespace: appscaling.ServiceNamespace.SAGEMAKER,
      resourceId: `endpoint/${endpoint.attrEndpointName}/variant/AllTraffic`,
      scalableDimension: 'sagemaker:variant:DesiredInstanceCount',
      minCapacity: 0,
      maxCapacity: 5,
    });

    // 1..5 instances: aim for at most 3 queued or running jobs per instance
    scaling.scaleToTrackMetric('Backlog', {
      customMetric: endpointMetric('ApproximateBacklogSizePerInstance'),
      targetValue: 3,
      scaleOutCooldown: cdk.Duration.minutes(5),
      scaleInCooldown: cdk.Duration.minutes(10),
    });

    // 0 → 1: the per-instance metric is undefined with no instances, so this
    // transition needs its own policy.
    scaling.scaleOnMetric('WakeUp', {
      metric: endpointMetric('HasBacklogWithoutCapacity'),
      scalingSteps: [{ upper: 0, change: 0 }, { lower: 1, change: +1 }],
      adjustmentType: appscaling.AdjustmentType.CHANGE_IN_CAPACITY,
      cooldown: cdk.Duration.minutes(5),
    });

    // --- Lambda functions ---
    const functionProps = {
      runtime: lambda.Runtime.PYTHON_3_13,
      code: lambda.Code.fromAsset('lambda'),
      timeout: cdk.Duration.seconds(10),
      memorySize: 256,
      environment: {
        ENDPOINT_NAME: endpoint.attrEndpointName,
        BUCKET: bucket.bucketName,
        TABLE_NAME: requestTable.tableName,
      },
    };
    const submitFn = new lambda.Function(this, 'SubmitFn', {
      ...functionProps, handler: 'submit.handler',
    });
    const statusFn = new lambda.Function(this, 'StatusFn', {
      ...functionProps, handler: 'status.handler',
    });

    bucket.grantPut(submitFn, 'async-input/*');
    requestTable.grantWriteData(submitFn);
    submitFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['sagemaker:InvokeEndpointAsync'],
      resources: [endpoint.ref], // Ref returns the endpoint ARN
    }));
    bucket.grantRead(statusFn);
    requestTable.grantReadWriteData(statusFn);

    // --- API ---
    const api = new apigateway.RestApi(this, 'MusicApi', {
      deployOptions: { throttlingRateLimit: 100, throttlingBurstLimit: 200 },
    });
    const music = api.root.addResource('music');

    music.addMethod('POST', new apigateway.LambdaIntegration(submitFn), {
      apiKeyRequired: true,
      requestValidatorOptions: { validateRequestBody: true },
      requestModels: {
        'application/json': api.addModel('GenerateRequest', {
          schema: {
            type: apigateway.JsonSchemaType.OBJECT,
            required: ['prompt'],
            properties: {
              prompt: { type: apigateway.JsonSchemaType.STRING, maxLength: 500 },
              duration: { type: apigateway.JsonSchemaType.INTEGER, minimum: 1, maximum: 30 },
            },
          },
        }),
      },
    });
    music.addResource('{requestId}').addMethod(
      'GET', new apigateway.LambdaIntegration(statusFn), { apiKeyRequired: true });

    const plan = api.addUsagePlan('Standard', {
      throttle: { rateLimit: 10, burstLimit: 20 },
      quota: { limit: 10000, period: apigateway.Period.MONTH }, // polling counts too
      apiStages: [{ stage: api.deploymentStage }],
    });
    plan.addApiKey(api.addApiKey('MusicGenApiKey'));

    // --- Alarms ---
    new cloudwatch.Alarm(this, 'JobFailures', {
      metric: new cloudwatch.Metric({
        namespace: 'AWS/SageMaker',
        metricName: 'InvocationFailures',
        dimensionsMap: {
          EndpointName: endpoint.attrEndpointName,
          VariantName: 'AllTraffic',
        },
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    new cloudwatch.Alarm(this, 'QueueTooOld', {
      metric: endpointMetric('ApproximateAgeOfOldestRequest'), // seconds
      threshold: 900,
      evaluationPeriods: 3,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cdk.CfnOutput(this, 'ApiUrl', { value: api.url });
  }
}
```

API keys identify callers for quotas; they are not a strong authentication mechanism. Put Cognito or an IAM authorizer in front for a real product.

## Lambda Functions

`submit.py` stores the input, queues the job and answers immediately:

```python
# lambda/submit.py
import json
import os
import time
import uuid

import boto3

runtime = boto3.client('sagemaker-runtime')
s3 = boto3.client('s3')
table = boto3.resource('dynamodb').Table(os.environ['TABLE_NAME'])

BUCKET = os.environ['BUCKET']


def handler(event, context):
    body = json.loads(event['body'])
    request_id = str(uuid.uuid4())
    input_key = f'async-input/{request_id}.json'

    s3.put_object(
        Bucket=BUCKET,
        Key=input_key,
        ContentType='application/json',
        Body=json.dumps({
            'prompt': body['prompt'],
            'duration': body.get('duration', 30),
        }),
    )

    job = runtime.invoke_endpoint_async(
        EndpointName=os.environ['ENDPOINT_NAME'],
        InputLocation=f's3://{BUCKET}/{input_key}',
        ContentType='application/json',
        Accept='audio/mpeg',
        InferenceId=request_id,
    )

    now = int(time.time())
    table.put_item(Item={
        'requestId': request_id,
        'ownerKeyId': event['requestContext']['identity']['apiKeyId'],
        'status': 'processing',
        'outputLocation': job['OutputLocation'],
        'failureLocation': job['FailureLocation'],
        'createdAt': now,
        'ttl': now + 30 * 24 * 3600,
    })

    return {
        'statusCode': 202,
        'headers': {'Content-Type': 'application/json'},
        'body': json.dumps({'requestId': request_id, 'status': 'processing'}),
    }
```

`status.py` checks whether SageMaker has written the result yet:

```python
# lambda/status.py
import json
import os
from urllib.parse import urlparse

import boto3
from botocore.exceptions import ClientError

s3 = boto3.client('s3')
table = boto3.resource('dynamodb').Table(os.environ['TABLE_NAME'])


def split(uri):
    parsed = urlparse(uri)
    return parsed.netloc, parsed.path.lstrip('/')


def exists(uri):
    bucket, key = split(uri)
    try:
        s3.head_object(Bucket=bucket, Key=key)
        return True
    except ClientError as err:
        if err.response['Error']['Code'] in ('404', 'NoSuchKey'):
            return False
        raise


def respond(code, payload):
    return {
        'statusCode': code,
        'headers': {'Content-Type': 'application/json'},
        'body': json.dumps(payload),
    }


def handler(event, context):
    request_id = event['pathParameters']['requestId']
    item = table.get_item(Key={'requestId': request_id}).get('Item')
    caller = event['requestContext']['identity']['apiKeyId']
    if item is None or item['ownerKeyId'] != caller:
        return respond(404, {'error': 'unknown requestId'})

    status = item['status']
    if status == 'processing':
        if exists(item['outputLocation']):
            status = 'completed'
        elif exists(item['failureLocation']):
            status = 'failed'
        if status != 'processing':
            table.update_item(
                Key={'requestId': request_id},
                UpdateExpression='SET #s = :s',
                ExpressionAttributeNames={'#s': 'status'},
                ExpressionAttributeValues={':s': status},
            )

    result = {'requestId': request_id, 'status': status}
    if status == 'completed':
        bucket, key = split(item['outputLocation'])
        # Signed with the Lambda role's temporary credentials, so keep it short.
        result['downloadUrl'] = s3.generate_presigned_url(
            'get_object', Params={'Bucket': bucket, 'Key': key}, ExpiresIn=900)
    return respond(200, result)
```

A presigned URL stops working when the credentials that signed it expire, so a "24-hour" link signed inside Lambda is not reliable. Signing a fresh 15-minute URL on every status call avoids the problem. To push completion instead of polling, set `notificationConfig` on `outputConfig` and let SageMaker publish to an SNS topic.

## Testing

```python
# test_generation.py
import os
import time

import requests

API_URL = os.environ['API_URL'].rstrip('/')
HEADERS = {'x-api-key': os.environ['API_KEY']}

job = requests.post(f'{API_URL}/music', headers=HEADERS, timeout=10, json={
    'prompt': 'Energetic rock guitar with heavy drums, 120 BPM',
    'duration': 30,
})
job.raise_for_status()
request_id = job.json()['requestId']

deadline = time.time() + 1200  # allows for an endpoint waking up from zero
while time.time() < deadline:
    poll = requests.get(f'{API_URL}/music/{request_id}', headers=HEADERS, timeout=10)
    poll.raise_for_status()
    result = poll.json()
    if result['status'] != 'processing':
        break
    time.sleep(10)

if result['status'] != 'completed':
    raise SystemExit(f'job ended as {result["status"]}')

audio = requests.get(result['downloadUrl'], timeout=60)
audio.raise_for_status()
with open('output.mp3', 'wb') as f:
    f.write(audio.content)
```

## Cost: Always On Versus Scale to Zero

SageMaker hosting for `ml.g5.xlarge` lists at $1.408 per hour in us-east-1 (AWS price list, December 2026). The endpoint dominates the bill; S3, DynamoDB and Lambda are small next to it.

| Mode | Calculation | Monthly GPU cost |
|------|-------------|------------------|
| **One instance, 24/7** | $1.408 × 730 h | $1,027.84 |
| **Scale to zero, 4 busy hours a day** | $1.408 × 4 h × 30 | $168.96 |

One instance working through one 45-second job at a time costs $1.408 × 45 / 3600 ≈ $0.018 per clip when it is fully busy. "Busy hours" include instance start-up and the scale-in cooldown, not only inference time, so sparse traffic costs more per clip than that.

## When This Design Is Wrong

- **Clips finish well under 29 seconds.** A smaller model or a shorter clip may fit a plain real-time endpoint, and polling is then needless complexity.
- **Users expect a result within a minute at any hour.** Set `minCapacity: 1` and accept the always-on cost.
- **All work is scheduled.** Batch Transform or a one-off SageMaker job is simpler than a queue-backed endpoint.

This design is not what the original demo repository does. The [archived demo stack](https://github.com/yennanliu/cdk-playground/tree/fe6a02dfb5bd7f4bb8a8e703c9ad0e280f0394f2/archived/ai-music-gen-stack-1) calls an external model API from one Lambda function behind API Gateway and contains no SageMaker resources, so treat the code above as the reference for the asynchronous version.
