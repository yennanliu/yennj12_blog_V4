---
title: "Deploying Hugging Face Models to AWS: A Complete Guide with CDK, SageMaker, and Lambda"
date: 2025-11-30T12:00:00Z
draft: false
description: "Serve a slow Hugging Face model with SageMaker Async Inference, Lambda and API Gateway in CDK TypeScript: custom container, queue-based scaling and cost."
categories: ["all", "ai", "engineering", "infrastructure"]
tags: ["SageMaker", "Hugging Face", "ML", "MLOps", "TypeScript", "Python", "AI", "AWS"]
authors: ["yen"]
readTime: "15 min"
---

## 🎯 Introduction

Serving a large Hugging Face model raises one question before any other: does a request finish while the caller waits? For Stable Diffusion XL (SDXL) on an entry-level GPU, it does not. This guide plans for 30-60 seconds per image, and an API Gateway REST integration gives up after 29 seconds by default. A plain "API calls Lambda, Lambda calls the model" design therefore returns errors for work that succeeds.

The design here accepts a job, returns an ID, and lets the client fetch the image later. It uses SageMaker Asynchronous Inference, two small Lambda functions and AWS CDK in TypeScript, with a container you build yourself.

> The 30-60 second figure is a sizing assumption, not a benchmark. Measure your own model, step count and instance type. If a request reliably finishes in a few seconds, use a real-time endpoint and skip the polling.

The infrastructure is close to the one in [Building AI Music Generation Platform](/posts/ai-music-generation-aws-cdk-infrastructure/), which compares the SageMaker serving options in more detail. This post adds the part that one leaves out: writing and packaging the inference container.

### 🎬 What We'll Build

- **A custom inference container** with the model weights baked in
- **A SageMaker asynchronous endpoint** that scales on queue depth, down to zero in development
- **Two Lambda functions**: submit a job and report its status
- **A REST API** with request validation, API keys and quotas
- **Alarms** for failed and stuck jobs

## 🏗️ System Architecture

```mermaid
sequenceDiagram
    participant Client
    participant API as API Gateway
    participant Submit as Submit Lambda
    participant Status as Status Lambda
    participant DB as DynamoDB
    participant S3
    participant SM as SageMaker async endpoint

    Client->>API: POST /predict
    API->>Submit: validated body
    Submit->>S3: store input JSON
    Submit->>SM: InvokeEndpointAsync(input location)
    SM-->>Submit: queued, output location
    Submit->>DB: jobId → output location
    Submit-->>Client: 202 with jobId

    SM->>S3: read input
    SM->>SM: run the model on the GPU
    SM->>S3: write PNG

    loop until completed or failed
        Client->>API: GET /status/{jobId}
        API->>Status: jobId
        Status->>S3: does the output exist?
        Status-->>Client: processing, or completed with a download URL
    end
```

No Lambda function waits for the GPU, so neither Lambda duration nor the API timeout depends on the model.

| Decision | Choice | Why | When to choose differently |
|----------|--------|-----|----------------------------|
| **Serving mode** | Asynchronous Inference | Built-in queue, up to one hour per job, can scale to zero | Real-time endpoint for requests that finish in seconds |
| **Container** | Custom image | Full control over libraries and the response format | AWS Hugging Face containers for standard text tasks |
| **Weights** | Baked into the image | Pinned, no download at start, no internet access needed | `ModelDataSource` from S3 when images become unmanageably large |
| **Result delivery** | Polling | Works for every client | SNS notifications via `notificationConfig` for server-side callers |

## 📦 Prerequisites

- Node.js 22 or later and the AWS CDK CLI (`npx cdk --version`)
- Docker with at least 40 GB of free disk space; the image holds a CUDA runtime plus about 7 GB of weights
- An AWS account with a SageMaker service quota of at least 1 for `ml.g4dn.xlarge` **endpoint usage**. New accounts often have 0; request an increase before deploying

```bash
mkdir ml-inference-cdk && cd ml-inference-cdk
npx cdk init app --language typescript
npm install @aws-sdk/client-sagemaker-runtime @aws-sdk/client-s3 \
  @aws-sdk/s3-request-presigner @aws-sdk/client-dynamodb @aws-sdk/lib-dynamodb
npm install --save-dev @types/aws-lambda esbuild
npx cdk bootstrap
```

```
ml-inference-cdk/
├── bin/ml-inference.ts           # dev and prod stacks
├── lib/ml-inference-stack.ts     # all infrastructure
├── container/
│   ├── Dockerfile
│   ├── requirements.txt
│   ├── model.py                  # download and load the pipeline
│   └── serve.py                  # HTTP server: /ping, /invocations
└── lambda/
    ├── submit.ts
    └── status.ts
```

## 🐳 Step 1: The Inference Container

SageMaker's contract with a custom container is small. The container must listen on port 8080, answer `GET /ping` with 200 when it is ready, and handle `POST /invocations`. The response body becomes the output object in S3.

`model.py` is used twice: at build time to download the weights, and at run time to load them.

```python
# container/model.py
import os

import torch
from diffusers import DiffusionPipeline

SOURCE = {
    'pretrained_model_name': os.environ['MODEL_ID'],
    'revision': os.environ['MODEL_REVISION'],
    'variant': 'fp16',
    'use_safetensors': True,
}


def load():
    source = dict(SOURCE)
    pipe = DiffusionPipeline.from_pretrained(
        source.pop('pretrained_model_name'), torch_dtype=torch.float16, **source)
    pipe.vae.enable_tiling()  # lowers peak GPU memory while decoding
    return pipe.to('cuda')


if __name__ == '__main__':  # docker build: download only the files load() needs
    DiffusionPipeline.download(**SOURCE)
```

```python
# container/serve.py
import io
from contextlib import asynccontextmanager

import torch
import uvicorn
from fastapi import FastAPI, Response
from pydantic import BaseModel, Field

import model

state = {}


@asynccontextmanager
async def lifespan(app):
    state['pipe'] = model.load()  # /ping answers only after this returns
    yield


app = FastAPI(lifespan=lifespan)


class Job(BaseModel):
    prompt: str = Field(min_length=1, max_length=1000)
    negative_prompt: str = ''
    num_inference_steps: int = Field(30, ge=1, le=50)
    guidance_scale: float = Field(7.5, ge=0, le=20)
    width: int = Field(1024, ge=512, le=1024, multiple_of=8)
    height: int = Field(1024, ge=512, le=1024, multiple_of=8)
    seed: int | None = None


@app.get('/ping')
def ping():
    return Response(status_code=200)


@app.post('/invocations')
def invocations(job: Job):
    args = job.model_dump(exclude={'seed'})
    if job.seed is not None:
        args['generator'] = torch.Generator('cpu').manual_seed(job.seed)
    image = state['pipe'](**args).images[0]

    buffer = io.BytesIO()
    image.save(buffer, format='PNG')
    return Response(buffer.getvalue(), media_type='image/png')


if __name__ == '__main__':
    uvicorn.run(app, host='0.0.0.0', port=8080)
```

```txt
# container/requirements.txt (torch comes with the base image)
diffusers==0.31.0
transformers==4.46.3
accelerate==1.1.1
safetensors==0.4.5
fastapi==0.115.5
uvicorn==0.32.1
```

```dockerfile
# container/Dockerfile
FROM pytorch/pytorch:2.5.1-cuda12.1-cudnn9-runtime

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Bake the weights into the image, pinned to one commit. Do not put them under
# /opt/ml/model: SageMaker mounts model artifacts there.
ENV HF_HOME=/app/hf \
    MODEL_ID=stabilityai/stable-diffusion-xl-base-1.0 \
    MODEL_REVISION=462165984030d82259a11f4367a4eed129e94a7b
COPY model.py .
RUN python model.py

ENV HF_HUB_OFFLINE=1 PYTHONUNBUFFERED=1
COPY serve.py .
# SageMaker runs "docker run <image> serve", so the entry point must
# tolerate that extra argument.
ENTRYPOINT ["python", "serve.py"]
```

Three details decide whether this works:

- **`/ping` must not answer too early.** The model loads before the server accepts connections, so SageMaker sends no job to an instance that is not ready.
- **`/invocations` is a normal function, not `async def`.** FastAPI runs it in a thread, so health checks still get answers while an image is being generated.
- **The limits match the hardware.** `ml.g4dn.xlarge` has one 16 GB GPU. Unbounded width, height or steps would let a single request run out of memory or block the queue.

SDXL 1.0 is published under the CreativeML Open RAIL++-M license, which allows commercial use but restricts certain applications. Check the license of any model you swap in.

On a machine with an NVIDIA GPU, test the image before you deploy it:

```bash
docker build --platform linux/amd64 -t sdxl-inference container/
docker run --rm --gpus all -p 8080:8080 sdxl-inference serve

# in a second terminal, once /ping returns 200
curl -i localhost:8080/ping
curl -X POST localhost:8080/invocations -H 'Content-Type: application/json' \
  -d '{"prompt": "A lake at sunset", "seed": 42}' -o test.png
```

## 🏗️ Step 2: The CDK Stack

```typescript
// lib/ml-inference-stack.ts
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as appscaling from 'aws-cdk-lib/aws-applicationautoscaling';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ecrAssets from 'aws-cdk-lib/aws-ecr-assets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sagemaker from 'aws-cdk-lib/aws-sagemaker';

export interface MlInferenceStackProps extends cdk.StackProps {
  instanceType: string;
  minInstances: number; // 0 lets the endpoint scale to zero
  maxInstances: number;
}

export class MlInferenceStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: MlInferenceStackProps) {
    super(scope, id, props);

    // --- Storage ---
    const bucket = new s3.Bucket(this, 'JobBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(7) }],
    });
    const jobTable = new dynamodb.Table(this, 'JobTable', {
      partitionKey: { name: 'jobId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
    });

    // --- Model ---
    const image = new ecrAssets.DockerImageAsset(this, 'ModelImage', {
      directory: path.join(__dirname, '../container'),
      platform: ecrAssets.Platform.LINUX_AMD64,
    });
    const endpointRole = new iam.Role(this, 'EndpointRole', {
      assumedBy: new iam.ServicePrincipal('sagemaker.amazonaws.com'),
    });
    image.repository.grantPull(endpointRole);
    bucket.grantReadWrite(endpointRole);
    endpointRole.addToPolicy(new iam.PolicyStatement({
      actions: [
        'logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:DescribeLogStreams',
        'logs:PutLogEvents', 'cloudwatch:PutMetricData',
      ],
      resources: ['*'],
    }));

    const model = new sagemaker.CfnModel(this, 'Model', {
      executionRoleArn: endpointRole.roleArn,
      primaryContainer: { image: image.imageUri },
      enableNetworkIsolation: true, // the weights are in the image; no internet needed
    });
    model.node.addDependency(endpointRole); // includes its policy

    // --- Asynchronous endpoint ---
    const endpointConfig = new sagemaker.CfnEndpointConfig(this, 'EndpointConfig', {
      productionVariants: [{
        variantName: 'AllTraffic',
        modelName: model.attrModelName,
        instanceType: props.instanceType,
        initialInstanceCount: 1,
        initialVariantWeight: 1,
        inferenceAmiVersion: 'al2-ami-sagemaker-inference-gpu-2', // driver for CUDA 12
        containerStartupHealthCheckTimeoutInSeconds: 900,
      }],
      asyncInferenceConfig: {
        clientConfig: { maxConcurrentInvocationsPerInstance: 1 }, // one image per GPU
        outputConfig: {
          s3OutputPath: bucket.s3UrlForObject('async-output/'),
          s3FailurePath: bucket.s3UrlForObject('async-failures/'),
        },
      },
    });
    const endpoint = new sagemaker.CfnEndpoint(this, 'Endpoint', {
      endpointConfigName: endpointConfig.attrEndpointConfigName,
    });

    // --- Auto-scaling on queue depth ---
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
      minCapacity: props.minInstances,
      maxCapacity: props.maxInstances,
    });
    scaling.scaleToTrackMetric('Backlog', {
      customMetric: endpointMetric('ApproximateBacklogSizePerInstance'),
      targetValue: 3, // queued or running jobs per instance
      scaleOutCooldown: cdk.Duration.minutes(5),
      scaleInCooldown: cdk.Duration.minutes(10),
    });
    if (props.minInstances === 0) {
      // The per-instance metric is undefined at zero instances, so waking up
      // needs its own policy.
      scaling.scaleOnMetric('WakeUp', {
        metric: endpointMetric('HasBacklogWithoutCapacity'),
        scalingSteps: [{ upper: 0, change: 0 }, { lower: 1, change: +1 }],
        adjustmentType: appscaling.AdjustmentType.CHANGE_IN_CAPACITY,
        cooldown: cdk.Duration.minutes(5),
      });
    }

    // --- Lambda functions ---
    const apiFunction = (name: string, file: string) => new NodejsFunction(this, name, {
      entry: path.join(__dirname, `../lambda/${file}`),
      runtime: lambda.Runtime.NODEJS_22_X,
      timeout: cdk.Duration.seconds(10),
      memorySize: 256,
      environment: {
        BUCKET: bucket.bucketName,
        ENDPOINT_NAME: endpoint.attrEndpointName,
        TABLE_NAME: jobTable.tableName,
      },
    });
    const submitFn = apiFunction('SubmitFunction', 'submit.ts');
    bucket.grantPut(submitFn, 'async-input/*');
    jobTable.grantWriteData(submitFn);
    submitFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['sagemaker:InvokeEndpointAsync'],
      resources: [endpoint.ref], // Ref returns the endpoint ARN
    }));

    const statusFn = apiFunction('StatusFunction', 'status.ts');
    bucket.grantRead(statusFn); // includes ListBucket, so a missing key is 404, not 403
    jobTable.grantReadWriteData(statusFn);

    // --- API ---
    const api = new apigateway.RestApi(this, 'InferenceApi', {
      deployOptions: { throttlingRateLimit: 20, throttlingBurstLimit: 40 },
    });
    const { INTEGER, NUMBER, OBJECT, STRING } = apigateway.JsonSchemaType;
    const size = { type: INTEGER, minimum: 512, maximum: 1024, multipleOf: 8 };

    api.root.addResource('predict').addMethod(
      'POST', new apigateway.LambdaIntegration(submitFn), {
        apiKeyRequired: true,
        requestValidatorOptions: { validateRequestBody: true },
        requestModels: {
          'application/json': api.addModel('PredictRequest', {
            schema: {
              type: OBJECT,
              required: ['prompt'],
              additionalProperties: false,
              properties: {
                prompt: { type: STRING, minLength: 1, maxLength: 1000 },
                negative_prompt: { type: STRING, maxLength: 1000 },
                num_inference_steps: { type: INTEGER, minimum: 1, maximum: 50 },
                guidance_scale: { type: NUMBER, minimum: 0, maximum: 20 },
                width: size,
                height: size,
                seed: { type: INTEGER, minimum: 0 },
              },
            },
          }),
        },
      });
    api.root.addResource('status').addResource('{jobId}').addMethod(
      'GET', new apigateway.LambdaIntegration(statusFn), { apiKeyRequired: true });

    const plan = api.addUsagePlan('Standard', {
      throttle: { rateLimit: 10, burstLimit: 20 },
      quota: { limit: 10000, period: apigateway.Period.DAY }, // polling counts too
      apiStages: [{ stage: api.deploymentStage }],
    });
    const apiKey = api.addApiKey('ApiKey');
    plan.addApiKey(apiKey);

    // --- Alarms ---
    new cloudwatch.Alarm(this, 'FailedJobs', {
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
    new cloudwatch.Alarm(this, 'OldestJobWaiting', {
      metric: endpointMetric('ApproximateAgeOfOldestRequest'), // seconds
      threshold: 900,
      evaluationPeriods: 3,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    new cloudwatch.Alarm(this, 'SubmitErrors', {
      metric: submitFn.metricErrors(),
      threshold: 5,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cdk.CfnOutput(this, 'ApiUrl', { value: api.url });
    new cdk.CfnOutput(this, 'ApiKeyId', { value: apiKey.keyId });
  }
}
```

```typescript
// bin/ml-inference.ts
import * as cdk from 'aws-cdk-lib';
import { MlInferenceStack } from '../lib/ml-inference-stack';

const app = new cdk.App();

new MlInferenceStack(app, 'MlInferenceDev', {
  instanceType: 'ml.g4dn.xlarge',
  minInstances: 0, // pay nothing for the GPU while idle
  maxInstances: 1,
});

new MlInferenceStack(app, 'MlInferenceProd', {
  instanceType: 'ml.g4dn.xlarge',
  minInstances: 1, // no cold start for the first request
  maxInstances: 5,
  terminationProtection: true,
});
```

What to notice:

- **Scaling follows the queue, not invocations per minute.** An instance that finishes one or two images a minute never reaches a target such as 70 invocations, so that policy would never add capacity. `ApproximateBacklogSizePerInstance` rises as soon as jobs wait.
- **The endpoint role has no `AmazonSageMakerFullAccess`.** It can pull one image, use one bucket and write logs and metrics.
- **Network isolation replaces a VPC.** The container cannot make outbound calls, and SageMaker itself moves the input and output. You need a VPC only if the model must reach private resources.
- **`inferenceAmiVersion` is explicit.** It selects the NVIDIA driver on the host, which must support the CUDA version in your image.

## 🔧 Step 3: The Lambda Functions

`NodejsFunction` bundles both files with esbuild during `cdk deploy`.

```typescript
// lambda/submit.ts
import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  InvokeEndpointAsyncCommand,
  SageMakerRuntimeClient,
} from '@aws-sdk/client-sagemaker-runtime';
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';

const sagemaker = new SageMakerRuntimeClient({});
const s3 = new S3Client({});
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const { BUCKET, ENDPOINT_NAME, TABLE_NAME } = process.env;

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  // API Gateway has already validated the body against PredictRequest
  const jobId = randomUUID();
  const inputKey = `async-input/${jobId}.json`;

  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: inputKey,
    Body: event.body!,
    ContentType: 'application/json',
  }));

  const job = await sagemaker.send(new InvokeEndpointAsyncCommand({
    EndpointName: ENDPOINT_NAME,
    InputLocation: `s3://${BUCKET}/${inputKey}`,
    ContentType: 'application/json',
    Accept: 'image/png',
    InferenceId: jobId,
  }));

  await dynamo.send(new PutCommand({
    TableName: TABLE_NAME,
    Item: {
      jobId,
      ownerKeyId: event.requestContext.identity.apiKeyId,
      status: 'processing',
      outputLocation: job.OutputLocation,
      failureLocation: job.FailureLocation,
      createdAt: new Date().toISOString(),
      ttl: Math.floor(Date.now() / 1000) + 7 * 24 * 3600,
    },
  }));

  return {
    statusCode: 202,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId, status: 'processing' }),
  };
};
```

```typescript
// lambda/status.ts
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { GetObjectCommand, HeadObjectCommand, NotFound, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';

const s3 = new S3Client({});
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TableName = process.env.TABLE_NAME;

const locate = (uri: string) => {
  const { hostname, pathname } = new URL(uri);
  return { Bucket: hostname, Key: pathname.slice(1) };
};

const exists = async (uri: string): Promise<boolean> => {
  try {
    await s3.send(new HeadObjectCommand(locate(uri)));
    return true;
  } catch (error) {
    if (error instanceof NotFound) return false;
    throw error;
  }
};

const respond = (statusCode: number, body: object): APIGatewayProxyResult => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  const jobId = event.pathParameters!.jobId!;
  const { Item: job } = await dynamo.send(new GetCommand({ TableName, Key: { jobId } }));
  if (!job || job.ownerKeyId !== event.requestContext.identity.apiKeyId) {
    return respond(404, { error: 'Job not found' });
  }

  let status: string = job.status;
  if (status === 'processing') {
    if (await exists(job.outputLocation)) status = 'completed';
    else if (await exists(job.failureLocation)) status = 'failed';

    if (status !== 'processing') {
      await dynamo.send(new UpdateCommand({
        TableName,
        Key: { jobId },
        UpdateExpression: 'SET #s = :s',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':s': status },
      }));
    }
  }

  const downloadUrl = status === 'completed'
    ? await getSignedUrl(s3, new GetObjectCommand({
      ...locate(job.outputLocation),
      ResponseContentType: 'image/png',
    }), { expiresIn: 900 }) // signed with temporary role credentials, so keep it short
    : undefined;

  return respond(200, { jobId, status, createdAt: job.createdAt, downloadUrl });
};
```

The status function compares the caller's API key with the one that created the job, so one customer cannot fetch another's image by guessing IDs. The download URL is signed on every call and lasts 15 minutes. Links that should last days do not work here, because the Lambda role's temporary credentials expire first.

## 🚀 Step 4: Deploy and Test

```bash
npx cdk deploy MlInferenceDev
```

The first deployment is slow: Docker downloads the weights, the image is pushed to ECR, and SageMaker starts a GPU instance. Later deployments reuse unchanged layers.

```bash
export API_URL=...   # stack output ApiUrl, ends with /prod/
export API_KEY=$(aws apigateway get-api-key --api-key <ApiKeyId> \
  --include-value --query value --output text)

JOB_ID=$(curl -s -X POST "${API_URL}predict" \
  -H "x-api-key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"prompt": "A lake at sunset, oil painting", "seed": 42}' | jq -r .jobId)

while true; do
  RESULT=$(curl -s "${API_URL}status/$JOB_ID" -H "x-api-key: $API_KEY")
  STATUS=$(echo "$RESULT" | jq -r .status)
  echo "$STATUS"
  [ "$STATUS" = processing ] || break
  sleep 5
done

curl -s "$(echo "$RESULT" | jq -r .downloadUrl)" -o result.png
```

If the development endpoint has scaled to zero, the first job waits several minutes for an instance. That is the cost of paying nothing while idle.

## 📊 Monitoring

| Metric (`AWS/SageMaker`) | What it tells you |
|--------------------------|-------------------|
| `ApproximateBacklogSize` | Jobs queued or running across the endpoint |
| `ApproximateAgeOfOldestRequest` | How long the oldest job has waited. Alarm on this for user-facing delay |
| `InvocationFailures` | Jobs that ended in an error; details are under `async-failures/` in S3 |
| `ModelLatency` | Time spent in your container. Use it to replace the 30-60 second assumption |

GPU and memory use are in the `/aws/sagemaker/Endpoints` namespace. Container output goes to the CloudWatch log group `/aws/sagemaker/Endpoints/<endpoint-name>`.

## 💰 Cost

SageMaker lists `ml.g4dn.xlarge` asynchronous inference at $0.736 per hour in us-east-1 (AWS price list, December 2026). The GPU dominates the bill:

| Mode | Calculation | Monthly GPU cost |
|------|-------------|------------------|
| **One instance, 24/7** (prod, minimum capacity) | $0.736 × 730 h | $537.28 |
| **Scale to zero, 4 active hours per working day** (dev) | $0.736 × 4 h × 22 days | $64.77 |

A fully busy instance at 45 seconds per image makes 80 images an hour, or $0.736 ÷ 80 ≈ $0.0092 each. Active hours include start-up and the scale-in delay, so occasional use costs more per image.

What helps, in order of effect:

1. **Scale to zero** wherever a cold start is acceptable.
2. **Fewer inference steps.** GPU time grows roughly in line with the step count; compare quality at 20 and 30 steps before paying for 50.
3. **A SageMaker Savings Plan** for the minimum capacity you keep running all year.

Spot instances are not an option: managed spot applies to SageMaker training jobs, not to endpoints.

## 🔒 Before You Call It Production

The stack already blocks public access to the bucket, enforces TLS, isolates the container and deletes inputs and outputs after seven days. These gaps remain:

- **Authentication**: API keys identify callers for quotas; they are not strong credentials. Put Cognito or a Lambda authorizer in front, and store the user ID as the job owner.
- **Content safety**: the SDXL pipeline has no safety checker. Filter prompts and outputs if the public can use the API.
- **Encryption keys**: the bucket uses S3-managed keys. Use a customer-managed KMS key if your policy requires one, and grant the endpoint role access to it.
- **Cleanup**: `cdk destroy` keeps the bucket and the table, because CDK retains stateful resources by default. Delete them yourself, and check that no endpoint is left running.

## 🎯 Key Takeaways

1. Compare inference time with the API timeout first; it decides the architecture.
2. A custom container needs a real HTTP server on port 8080. Handler functions alone are not enough.
3. Scale slow models on queue depth, not on request rate.
4. Pin the model revision and bake it in, so every instance runs the same weights.

The CDK stack was synthesized with aws-cdk-lib 2.279, the Lambda functions were run against a local AWS mock, and the server was tested on a CPU with a tiny SDXL test model. It has not been deployed to an AWS account, and the full model has not been run on a GPU here.

---

**Related Posts:**
- [Building AI Music Generation Platform: AWS CDK Architecture with SageMaker Async Inference](/posts/ai-music-generation-aws-cdk-infrastructure/)
- [Building Serverless URL Shortener with AWS CDK](/posts/building-serverless-url-shortener-aws-cdk/)
- [TypeScript Best Practices: A Comprehensive Guide to Type-Safe Development](/posts/typescript-best-practices-comprehensive-guide/)
