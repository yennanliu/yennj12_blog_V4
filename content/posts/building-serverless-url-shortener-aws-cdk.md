---
title: "Building Serverless URL Shortener with AWS CDK"
date: 2025-08-10T15:55:00+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture", "infrastructure"]
tags: ["Serverless", "AWS", "CDK", "DynamoDB", "Lambda", "API Gateway"]
description: "A URL shortener on Lambda, API Gateway and DynamoDB with CDK: collision-safe short codes, click counting, request validation and a worked cost table."
readTime: "10 min"
---

Building a URL shortener might seem straightforward, but designing one that scales to millions of requests while maintaining reliability and performance requires careful architectural decisions. This post explores the design choices, tradeoffs, and implementation details of a serverless URL shortener built with AWS CDK.

## The Challenge: More Than Just Shortened URLs

URL shorteners like bit.ly and tinyurl.com handle billions of requests daily. While the core functionality is simple—mapping short codes to long URLs—production systems must address:

- **Scale**: Handling millions of requests per day with unpredictable traffic patterns
- **Availability**: 99.9%+ uptime for critical link infrastructure
- **Performance**: Fast redirects, including for users far from the home region
- **Cost Efficiency**: Economical at scale without over-provisioning resources
- **Analytics**: Click tracking, user behavior analytics, and usage metrics
- **Security**: Preventing abuse, malicious links, and rate limiting

## Why Serverless Architecture?

Before diving into the implementation, let's understand why serverless is particularly well-suited for URL shorteners:

### **Traffic Patterns Match Serverless Strengths**

URL shorteners experience highly variable traffic. A single viral link can generate millions of clicks within minutes, followed by periods of minimal activity. Traditional server-based architectures require:

- **Over-provisioning** for peak loads (expensive during quiet periods)
- **Complex auto-scaling** configurations with lag time
- **Load balancer management** and health monitoring
- **Server maintenance** and security patching

Lambda scales from zero without this work, up to your account's concurrency limit (1,000 concurrent executions per region by default, raised on request).

### **Cost Model Alignment**

The serverless pay-per-request model perfectly aligns with URL shortener economics:

| Traditional Approach | Serverless Approach |
|---------------------|-------------------|
| Fixed server costs 24/7 | Pay only when URLs are accessed |
| Over-provision for peak traffic | Automatic scaling without waste |
| Idle time = wasted money | Zero cost during idle periods |
| Scaling complexity | Built-in elasticity |

### **Operational Simplicity**

Serverless reduces operational overhead by eliminating:
- Server provisioning and configuration
- Operating system updates and patches
- Infrastructure monitoring and maintenance
- Database cluster management
- Load balancer configuration

## Architecture Overview

CloudFront is the single entry point. It serves the UI from S3 and passes everything else to API Gateway without caching, so every click reaches Lambda and can be counted:

```
┌────────────────────────────────────────────────────────────────┐
│                        CLIENT REQUESTS                         │
│       Web Browser    │    Mobile App    │    API Client        │
└──────────────────────────────┬─────────────────────────────────┘
                               ▼
┌────────────────────────────────────────────────────────────────┐
│                         CLOUDFRONT                             │
│   /app/*  ──▶ S3 (UI, cached)                                  │
│   others  ──▶ API Gateway (caching disabled)                   │
└──────────────────────────────┬─────────────────────────────────┘
                               ▼
┌────────────────────────────────────────────────────────────────┐
│              API GATEWAY (stage-wide throttle)                 │
│  ┌───────────────┐  ┌──────────────────┐  ┌─────────────────┐  │
│  │ POST /urls    │  │ GET /analytics/  │  │ GET /{code}     │  │
│  │ body schema   │  │     {code}       │  │                 │  │
│  └───────┬───────┘  └────────┬─────────┘  └────────┬────────┘  │
└──────────┼───────────────────┼─────────────────────┼───────────┘
           ▼                   ▼                     ▼
┌────────────────────────────────────────────────────────────────┐
│                      LAMBDA FUNCTIONS                          │
│  ┌───────────────┐  ┌──────────────────┐  ┌─────────────────┐  │
│  │ shorten       │  │ stats            │  │ resolve         │  │
│  │ validate URL  │  │ read click count │  │ count click     │  │
│  │ draw code     │  │                  │  │ 302 redirect    │  │
│  └───────┬───────┘  └────────┬─────────┘  └──┬───────────┬──┘  │
└──────────┼───────────────────┼───────────────┼───────────┼─────┘
           │ PutItem           │ GetItem       │ Update    │ click
           │ (if absent)       │               │ Item      │ log
           ▼                   ▼               ▼           ▼
┌──────────────────────────────────────────────────┐ ┌───────────┐
│ DYNAMODB UrlTable                                │ │CLOUDWATCH │
│ PK: shortCode                                    │ │Logs       │
│ originalUrl, createdAt, clickCount               │ │Insights,  │
│ expiresAt (TTL, optional)                        │ │5XX alarm  │
└──────────────────────────────────────────────────┘ └───────────┘
```

### System Workflow

```
Shorten:  validate URL → draw random code → conditional PutItem
                              ▲                    │ code taken
                              └────────────────────┘
          → 201 { shortCode }

Resolve:  UpdateItem (clickCount + 1, return the URL)
          → log the click → 302 with Cache-Control: no-store
```

The redirect is a **302**, not a 301. Browsers may cache a 301 indefinitely, after which repeat clicks never reach the service and the count is wrong.

## Technology Stack Deep Dive

### **Why DynamoDB Over Relational Databases?**

The choice of DynamoDB over traditional relational databases is crucial for this architecture:

| Aspect | DynamoDB | RDS/Aurora |
|--------|----------|------------|
| **Latency** | Single-digit ms | Also single-digit ms for a primary-key lookup on a warm connection |
| **Scaling** | Automatic, no connections to manage | Instance or ACU sizing; Lambda needs connection pooling (RDS Proxy) |
| **Cost Model** | Pay per request | Instance hours, or ACU hours on Aurora Serverless v2 |
| **Operational** | Fully managed | Requires maintenance |
| **Global Scale** | Global tables built-in | Complex replication |

**Key DynamoDB Design Decisions:**

1. **Partition Key Strategy**: `shortCode` is random, so links spread evenly. One very hot link still lands on one partition, which takes about 1,000 writes per second. Because every redirect writes the counter, that is the ceiling for a single viral link
2. **No Secondary Indexes**: Every request looks up one item by its key. Shortening the same URL twice gives two codes, which keeps their click counts separate
3. **Time-to-Live (TTL)**: Expired items are deleted in the background, typically within a few days, so the resolver also checks `expiresAt` itself
4. **On-Demand Billing**: Suits unpredictable traffic patterns

### **Lambda Function Architecture**

One function per route, each with its own memory size and IAM permissions:

| Function | Memory | Timeout | DynamoDB permission |
|----------|--------|---------|---------------------|
| `shorten` | 256 MB | 10 s | `PutItem` |
| `resolve` | 128 MB | 10 s | `UpdateItem` |
| `stats` | 128 MB | 10 s | `GetItem` |

**Function Specialization Benefits:**
- **Independent scaling** based on usage patterns  
- **Optimized resource allocation** for each function's needs
- **Isolated failures** don't affect other operations
- **Granular monitoring** and cost tracking

## CDK Infrastructure Implementation

### Core Infrastructure Design

The infrastructure follows Infrastructure as Code principles using AWS CDK:

```typescript
// lib/url-shortener-stack.ts (constructor body)
const urlTable = new dynamodb.Table(this, 'UrlTable', {
  partitionKey: { name: 'shortCode', type: dynamodb.AttributeType.STRING },
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  timeToLiveAttribute: 'expiresAt', // epoch seconds; items without it never expire
  pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
});

const makeFunction = (id: string, handler: string, memorySize: number) =>
  new lambda.Function(this, id, {
    runtime: lambda.Runtime.NODEJS_22_X, // ships with AWS SDK v3, not v2
    code: lambda.Code.fromAsset('lambda'),
    handler,
    memorySize,
    timeout: Duration.seconds(10),
    environment: { TABLE_NAME: urlTable.tableName },
  });

const shortenFunction = makeFunction('ShortenFunction', 'shorten.handler', 256);
const resolveFunction = makeFunction('ResolveFunction', 'resolve.handler', 128);
const statsFunction = makeFunction('StatsFunction', 'stats.handler', 128);

urlTable.grant(shortenFunction, 'dynamodb:PutItem');
urlTable.grant(resolveFunction, 'dynamodb:UpdateItem');
urlTable.grant(statsFunction, 'dynamodb:GetItem');
```

**Infrastructure Design Principles:**
- **Pay-per-request billing** aligns costs with usage
- **Point-in-time recovery** ensures data resilience  
- **Least-privilege IAM** restricts function permissions to required resources only

## Algorithm Strategy: Short Code Generation

The heart of any URL shortener is the algorithm that generates unique, short codes. We need to balance several competing requirements:

### **Code Generation Approaches**

| Approach | Pros | Cons | Use Case |
|----------|------|------|----------|
| **Sequential Counter** | Predictable length, no collisions | Predictable patterns, scalability bottleneck | Low-volume internal tools |
| **Random Generation** | Unpredictable, simple implementation | Collision probability increases with scale | Medium-volume applications |
| **Hash-based** | Deterministic, same URL = same code | Potential collisions, fixed length | Duplicate URL handling |
| **Random + conditional write** | Unpredictable, and the database rejects duplicates | One retry on the rare collision | What we use |

### **Our Implementation Strategy**

Draw seven random base62 characters and let DynamoDB refuse a code that already exists:

```javascript
// lambda/shorten.mjs
import { randomInt } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

// Created outside the handler so warm invocations reuse the connection
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const CHARSET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const generateShortCode = () =>
  Array.from({ length: 7 }, () => CHARSET[randomInt(62)]).join('');

export async function saveUrl(originalUrl, { client = db, generate = generateShortCode } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const shortCode = generate();
    try {
      await client.send(new PutCommand({
        TableName: process.env.TABLE_NAME,
        Item: { shortCode, originalUrl, clickCount: 0, createdAt: new Date().toISOString() },
        ConditionExpression: 'attribute_not_exists(shortCode)',
      }));
      return shortCode;
    } catch (err) {
      if (err.name !== 'ConditionalCheckFailedException') throw err;
      // Code already taken: draw another one
    }
  }
  throw new Error('Could not allocate a short code');
}

export const handler = async (event) => {
  let url;
  try {
    url = validateUrl(JSON.parse(event.body).url);
  } catch (err) {
    return { statusCode: 400, body: JSON.stringify({ error: err.message }) };
  }
  return { statusCode: 201, body: JSON.stringify({ shortCode: await saveUrl(url) }) };
};
```

(`validateUrl` is shown in the input validation section below.)

**Why this works:**
- **Uniqueness is enforced by the table**, not assumed. The conditional `PutItem` is atomic, so two concurrent requests cannot both claim a code. A separate "does it exist?" read before the write would leave a gap between the two
- **Collisions are rare**: 62⁷ is about 3.5 trillion codes. With 100 million links stored, a new code collides about 0.003% of the time, and the loop draws another
- **Codes are hard to guess**: `crypto.randomInt` is a cryptographic source, unlike `Math.random`. Short codes are still not access control, so do not rely on them to hide a private URL
- **No central counter** or coordination is needed

> **A tempting mistake: truncating a timestamp.** Encoding `Date.now() * 1000 + random` in base62 gives nine digits. Keeping the *first* seven discards the fastest-changing two, which hold the random part and the last milliseconds. Every request within a window of about 4 ms then gets the same code.

## URL Resolution & Analytics

The resolver makes one DynamoDB call that both counts the click and returns the URL:

```javascript
// lambda/resolve.mjs
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler = async (event) => {
  const shortCode = event.pathParameters.code;
  let item;
  try {
    // One request both counts the click and returns the URL
    ({ Attributes: item } = await db.send(new UpdateCommand({
      TableName: process.env.TABLE_NAME,
      Key: { shortCode },
      UpdateExpression: 'ADD clickCount :one',
      // TTL deletion lags by up to a few days, so check expiry here too
      ConditionExpression:
        'attribute_exists(shortCode) AND (attribute_not_exists(expiresAt) OR expiresAt > :now)',
      ExpressionAttributeValues: { ':one': 1, ':now': Math.floor(Date.now() / 1000) },
      ReturnValues: 'ALL_NEW',
    })));
  } catch (err) {
    if (err.name === 'ConditionalCheckFailedException') return { statusCode: 404, body: 'Not found' };
    throw err;
  }

  // Per-click detail goes to CloudWatch Logs, queried later with Logs Insights
  console.log(JSON.stringify({
    type: 'click',
    shortCode,
    userAgent: event.headers['User-Agent'],
    referer: event.headers.Referer ?? 'Direct',
  }));

  return {
    statusCode: 302,
    headers: { Location: item.originalUrl, 'Cache-Control': 'no-store' },
    body: '',
  };
};
```

Reading the count is a plain `GetItem`:

```javascript
// lambda/stats.mjs
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler = async (event) => {
  const { Item } = await db.send(new GetCommand({
    TableName: process.env.TABLE_NAME,
    Key: { shortCode: event.pathParameters.code },
  }));
  if (!Item) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
  return {
    statusCode: 200,
    body: JSON.stringify({ shortCode: Item.shortCode, clicks: Item.clickCount, createdAt: Item.createdAt }),
  };
};
```

**What to know about this design:**
- **The counter is atomic but not exactly-once.** If the SDK retries an `UpdateItem` that had in fact succeeded, that click counts twice. That is fine for click statistics, not for billing
- **Bots count too.** Link-preview crawlers follow redirects; filter them by user agent in Logs Insights
- **Source IPs are personal data** in many jurisdictions, so the log line leaves them out

> **Edge caching and Lambda-side counting conflict.** A redirect cached at CloudFront never reaches Lambda, so the counter would only see cache misses. This stack disables caching for redirects. If you need more than about 1,000 clicks per second on one link, cache redirects at the edge and derive click counts from CloudFront access logs instead.

## API Design & Security

The API follows RESTful principles with built-in security and validation:

### **Endpoint Architecture**

| Endpoint | Method | Purpose | Caching Strategy |
|----------|--------|---------|------------------|
| `/urls` | POST | Create shortened URL | No caching (dynamic) |
| `/{code}` | GET | Redirect to original | Not cached, so every click is counted |
| `/analytics/{code}` | GET | Get click count | Not cached |

### **Security & Validation Features**

```typescript
// url-shortener-stack.ts (continued)
const api = new apigateway.RestApi(this, 'UrlShortenerApi', {
  deployOptions: {
    throttlingRateLimit: 1000,    // requests per second, for the whole stage
    throttlingBurstLimit: 2000,
    metricsEnabled: true,
  },
});

const shortenModel = api.addModel('ShortenModel', {
  schema: {
    type: apigateway.JsonSchemaType.OBJECT,
    required: ['url'],
    properties: { url: { type: apigateway.JsonSchemaType.STRING, maxLength: 2048 } },
  },
});

api.root.addResource('urls').addMethod(
  'POST',
  new apigateway.LambdaIntegration(shortenFunction),
  {
    requestModels: { 'application/json': shortenModel },
    requestValidatorOptions: { validateRequestBody: true },
  },
);
api.root.addResource('{code}').addMethod(
  'GET', new apigateway.LambdaIntegration(resolveFunction));
api.root.addResource('analytics').addResource('{code}').addMethod(
  'GET', new apigateway.LambdaIntegration(statsFunction));
```

**What this gives you:**
- **Throttling**: 1000 RPS steady state and a burst of 2000, shared by all callers of the stage. It is not a per-IP limit; for that, add an AWS WAF rate-based rule on the distribution
- **Input validation**: API Gateway rejects a body without a string `url` before Lambda runs
- **No CORS setup**: the UI and the API share the CloudFront domain
- **No authentication**: `/analytics/{code}` and `/urls` are open. Add an authorizer before exposing them publicly

## Frontend Architecture

The frontend is a static page in a private S3 bucket, served by the same CloudFront distribution under `/app/`:

```typescript
// url-shortener-stack.ts (continued)
const uiBucket = new s3.Bucket(this, 'UiBucket', {
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
});

new cloudfront.Distribution(this, 'Cdn', {
  defaultBehavior: {
    origin: new origins.RestApiOrigin(api),
    viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
    cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED, // every click must reach Lambda
    originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
  },
  additionalBehaviors: {
    '/app/*': {
      origin: origins.S3BucketOrigin.withOriginAccessControl(uiBucket),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    },
  },
});
```

The page calls the API on its own origin and builds the short link from the returned code:

```javascript
// Essential frontend interaction
const shortenUrl = async (formData) => {
  const response = await fetch('/urls', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(formData)
  });
  
  if (!response.ok) throw new Error((await response.json()).error ?? 'Request failed');
  const { shortCode } = await response.json();
  return `${location.origin}/${shortCode}`;
};
```

## Architecture Tradeoffs Analysis

### **Serverless vs. Traditional Architecture**

| Aspect | Serverless | Traditional |
|--------|------------|-------------|
| **Scaling** | Automatic, up to the concurrency limit | Auto Scaling groups to configure |
| **Cost Model** | Pay-per-request | Always-on servers |
| **Operational Overhead** | Minimal | Server management required |
| **Cold Start Latency** | Often a few hundred ms on the first request | Always warm |
| **State Management** | External storage | In-memory possible |
| **Vendor Lock-in** | High | More portable |

### **Database Technology Decision Matrix**

| Use Case | DynamoDB | Aurora Serverless | RDS |
|----------|----------|-------------------|-----|
| **Simple Key-Value** | ✅ Optimal | ❌ Over-engineered | ❌ Over-engineered |
| **Complex Analytics** | ⚠️ Limited | ✅ Full SQL | ✅ Full SQL |
| **Global Scale** | ✅ Built-in | ⚠️ Complex setup | ❌ Regional |
| **Unpredictable Traffic** | ✅ Auto-scaling | ✅ Auto-scaling | ❌ Fixed capacity |
| **Cost at Low Volume** | ✅ Pay-per-use | ⚠️ Minimum charges | ❌ Always running |

### **Why DynamoDB Wins for URL Shorteners**

The access patterns of URL shorteners perfectly match DynamoDB's strengths:

```
Primary Access Pattern: redirect by short code (most of the traffic)
- Single-item lookup by partition key
- Low latency requirement
- Very uneven traffic

Secondary Patterns:
- Create a link
- Read one link's click count
```

**DynamoDB Design Benefits:**
- **Horizontal Scaling**: Automatically distributes load across partitions
- **Global Tables**: Built-in multi-region replication, but concurrent writes to one item resolve last-writer-wins, so a shared `clickCount` would lose clicks across regions
- **Predictable Performance**: Consistent single-digit millisecond latency
- **No Schema Management**: Add fields without downtime

## Performance Engineering

- **Reuse clients**: create the DynamoDB client outside the handler, as the code above does. SDK v3 keeps connections alive by default
- **Right-size memory**: Lambda CPU scales with memory. Measure with a tool such as AWS Lambda Power Tuning instead of guessing
- **Cold starts**: if they matter, use Provisioned Concurrency. A scheduled "warm-up" ping keeps only one execution environment warm and does nothing for a traffic spike
- **Distance**: this is a single-region stack, so a user far from the region pays the round trip on every redirect. CloudFront shortens the TLS handshake but not the trip to the origin

## Security Architecture

### **Multi-Layer Security Strategy**

| Layer | In this stack | Worth adding |
|-------|---------------|--------------|
| **Edge** | CloudFront with AWS Shield Standard | WAF rate-based rule per IP |
| **API** | Stage throttle, body schema | Authorizer on `POST /urls` and `/analytics` |
| **Application** | URL scheme and length checks | Malicious-URL lookup |
| **Data** | One DynamoDB action per function | |

### **Input Validation Framework**

```javascript
// lambda/shorten.mjs (continued)
function validateUrl(url) {
  if (typeof url !== 'string' || url.length > 2048) throw new Error('Invalid URL');
  const parsed = new URL(url); // throws on malformed input

  // Blocks javascript:, data:, file: and friends
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http and https URLs are allowed');
  }
  return parsed.toString();
}
```

The service never fetches the URL it stores, so server-side request forgery does not apply. The real abuse case is **phishing**: a short link hides its destination. Before opening the service to the public, check submitted URLs against a threat list and keep a way to disable a code quickly.

## Monitoring and Observability

Alarm on server errors. Client errors (4XX) include every mistyped or expired code, so they make a noisy alarm:

```typescript
// url-shortener-stack.ts (continued)
new cloudwatch.Alarm(this, 'ServerErrorAlarm', {
  metric: api.metricServerError({ statistic: 'Sum', period: Duration.minutes(5) }),
  threshold: 10,
  evaluationPeriods: 2,
  treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, // no traffic is not an outage
});
```

The alarm has no action yet; attach an SNS topic with `addAlarmAction` to be notified. The next metrics to watch are Lambda `Throttles` and `Duration` (p99), and DynamoDB `ThrottledRequests` for hot links. X-Ray tracing is off by default; enable it with `tracing: lambda.Tracing.ACTIVE` when you need to see where time goes.

## Cost Analysis and Economics

### **Cost Structure Breakdown (10M monthly requests)**

us-east-1 list prices, December 2026, free tiers ignored. Assumptions: 128 MB and 50 ms average per invocation, items under 1 KB, 0.5 KB of logs per request.

| Service | Unit price × quantity | Monthly cost |
|---------|----------------------|-------------:|
| **API Gateway (REST)** | $3.50/M × 10M requests | $35.00 |
| **CloudFront** | $1.00/M HTTPS requests × 10M | $10.00 |
| **DynamoDB** | $0.625/M × 10M writes | $6.25 |
| **Lambda** | $0.20/M × 10M + $0.0000166667 × 62,500 GB-s | $3.04 |
| **CloudWatch Logs** | $0.50/GB × 5 GB | $2.50 |
| **Total** | | **$56.79** |

That is about $5.68 per million requests. Data transfer, stored data and point-in-time recovery are extra and small at this size.

### **Where the Money Goes**

- **API Gateway is over half the bill.** An HTTP API costs $1.00/M, which would save $25 here, but it has no request-body schema validation, so that check would live only in Lambda
- **Lambda memory**: compute cost is memory × time. Doubling memory costs the same only if it halves the duration:

| Memory (MB) | 10M invocations × 100 ms | Duration at which it costs the same as 128 MB × 100 ms |
|-------------|-------------------------:|------:|
| 128 | $2.08 | 100 ms |
| 256 | $4.17 | 50 ms |
| 512 | $8.33 | 25 ms |

- **DynamoDB on-demand vs provisioned**: a provisioned write unit costs $0.00065 per hour and covers up to 3,600 writes, or $0.18 per million at full use against $0.625 on-demand. Provisioned is cheaper once you use more than about 29% of what you provision, which steady traffic does and spiky traffic often does not

## Deployment Strategy

```bash
cdk diff     # review changes first, especially anything that replaces the table
cdk deploy
```

Deploy the same stack to a staging account before production. CloudFormation rolls back a failed deployment, but it does not undo writes to the table; point-in-time recovery covers that.

## Scaling Beyond One Region

A second region behind Route 53 latency routing cuts redirect latency for distant users, with DynamoDB Global Tables sharing the links. Two parts of this design must change first: with the default asynchronous replication, the conditional write only guarantees uniqueness within a region, and the shared click counter would lose updates. Prefixing codes with a region character and keeping one counter per region solves both.

## Conclusion

A URL shortener is a small amount of code around one important guarantee: a code maps to exactly one URL. Here DynamoDB enforces that guarantee, and managed services handle the rest.

### **Why This Architecture Succeeds**

The serverless approach excels for URL shorteners because:

- **Traffic Patterns Align**: Highly variable traffic maps perfectly to serverless auto-scaling
- **Cost Model Matches Usage**: Pay-per-request eliminates idle resource waste  
- **Operational Excellence**: Managed services remove server patching and capacity planning

### **Architecture Decision Framework**

The key decisions that make this system production-ready:

1. **DynamoDB over RDS**: NoSQL excels at simple key-value lookups at scale
2. **Multiple Lambda Functions**: Specialized functions optimize for specific workloads
3. **API Gateway Integration**: Built-in security, throttling, and validation
4. **CDK for Infrastructure**: Version-controlled, repeatable deployments

### **Not Measured**

This post contains no load-test results. Benchmark your own deployment before quoting a latency. On availability, the published SLAs in the request path (CloudFront 99.9%, API Gateway and Lambda 99.95% each, DynamoDB 99.99%) multiply to about 99.8%, so do not promise more than that from a single region.

A simpler version of this project is in the [CDK playground repository](https://github.com/yennanliu/cdk-playground/tree/main/urlShortener-app). It differs from the code above: the routes are `/shorten` and `/url/{shortUrl}`, there is no CloudFront or click counting, and it checks for an existing code with a separate read instead of a conditional write.
