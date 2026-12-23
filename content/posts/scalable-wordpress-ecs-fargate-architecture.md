---
title: "Building Scalable WordPress on AWS ECS Fargate"
date: 2025-08-10T16:08:16+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture", "infrastructure"]
tags: ["AWS", "ECS", "fargate", "Containers", "rds", "CDK"]
description: "Run WordPress on ECS Fargate with RDS Multi-AZ, EFS and CloudFront in CDK: where state lives, how to install safely, and what it costs per month."
readTime: "14 min"
---

WordPress assumes one server: code, uploads and login keys all sit on the same disk. Put it behind a load balancer with ten containers and each assumption breaks in its own way. This post runs WordPress on AWS ECS Fargate with those problems solved explicitly: code goes into the image, uploads go to EFS, and login keys come from one shared secret, all in AWS CDK.

## The Challenge: WordPress at Scale

| On one server | With several containers | Solution here |
|---------------|-------------------------|---------------|
| Plugins and themes are installed through the admin UI | Each container has its own disk, so an install reaches only one of them | Bake code into the image and deploy to change it |
| Uploads are written to `wp-content/uploads` | The next request may hit a container without the file | Mount that one folder from EFS |
| Login keys are generated at setup | Random keys per container log users out at random | Derive all keys from one shared secret |
| MySQL runs next to PHP | Every added container opens more connections | Cap Apache workers and size RDS for the maximum |
| Every page view runs PHP | Traffic spikes hit MySQL | Cache pages for anonymous visitors at CloudFront |

## Architecture Overview

The application stays a monolith. It is scaled horizontally by moving its state out of the container:

```
 Visitors
    │ HTTPS
    ▼
┌──────────────────┐  cache hit: page or asset returned here
│    CloudFront    │
└────────┬─────────┘
         │ HTTPS, CloudFront address ranges only
         ▼
┌──────────────────┐
│       ALB        │  public subnets
└────────┬─────────┘
         │ HTTP inside the VPC
         ▼
┌──────────────────────────────────────┐
│ ECS Fargate, 2-10 tasks              │  private subnets
│ WordPress + plugins + themes (image) │
└────────┬───────────────────┬─────────┘
         ▼                   ▼
┌──────────────────┐ ┌──────────────────┐
│  RDS MySQL 8.4   │ │       EFS        │
│  Multi-AZ        │ │  uploads only    │
└──────────────────┘ └──────────────────┘
```

Keeping only uploads on EFS also matters for speed. PHP loads hundreds of small files per request, and reading each of them over NFS is a common reason why WordPress on shared storage feels slow.

```
wordpress-stack/
├── bin/app.ts
├── lib/wordpress-stack.ts
└── wordpress/
    ├── Dockerfile
    ├── entrypoint.sh      # shared login keys
    ├── php.ini
    ├── workers.conf       # Apache process limit
    ├── plugins/           # unzipped plugins, or an empty .gitkeep
    └── themes/
```

## The WordPress Image

The official image already contains the PHP extensions WordPress recommends, including GD, Imagick, zip and OPcache, so nothing needs compiling:

```dockerfile
# wordpress/Dockerfile
FROM wordpress:7.2-php8.4-apache

# Code lives in the image. Unzipped plugins and themes go into these folders.
COPY plugins/ /usr/src/wordpress/wp-content/plugins/
COPY themes/ /usr/src/wordpress/wp-content/themes/

COPY php.ini /usr/local/etc/php/conf.d/zz-wordpress.ini
COPY workers.conf /etc/apache2/conf-enabled/workers.conf

# WP-CLI, for the one-time installation and for maintenance
ADD --checksum=sha256:9fa301a5a49818abc77f5a0c70656978487cefc53150c1abc3ac2562d733a161 --chmod=755 \
  https://github.com/wp-cli/wp-cli/releases/download/v3.0.1/wp-cli-3.0.1.phar \
  /usr/local/bin/wp

COPY --chmod=755 entrypoint.sh /usr/local/bin/entrypoint.sh
ENTRYPOINT ["entrypoint.sh"]
CMD ["apache2-foreground"]
```

```bash
# wordpress/entrypoint.sh
#!/usr/bin/env bash
# Derive WordPress's eight keys and salts from one shared secret. Without this,
# the official image generates random ones in every container, and a login made
# on one task is rejected by the next.
set -euo pipefail

for name in AUTH_KEY SECURE_AUTH_KEY LOGGED_IN_KEY NONCE_KEY \
            AUTH_SALT SECURE_AUTH_SALT LOGGED_IN_SALT NONCE_SALT; do
  value=$(printf '%s:%s' "$name" "$SALT_SEED" | sha512sum | cut -d' ' -f1)
  export "WORDPRESS_$name=$value"
done
unset SALT_SEED

exec docker-entrypoint.sh "$@"
```

The official image writes a `wp-config.php` that reads its settings from environment variables, so this post does not replace that file. Copying a config with literal values such as `'your-auth-key'` into an image is a real vulnerability: anyone who knows the keys can forge login cookies.

```ini
; wordpress/php.ini
memory_limit = 256M
upload_max_filesize = 32M
post_max_size = 32M
max_execution_time = 60
expose_php = Off

; The code never changes inside a running container
opcache.validate_timestamps = 0
opcache.memory_consumption = 128
opcache.max_accelerated_files = 10000
```

```apache
# wordpress/workers.conf
# Each worker can hold one MySQL connection and one PHP process in memory
ServerLimit 25
MaxRequestWorkers 25
MaxConnectionsPerChild 1000
```

## CDK Infrastructure Implementation

```typescript
// lib/wordpress-stack.ts
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as backup from 'aws-cdk-lib/aws-backup';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecrAssets from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';

export interface WordPressStackProps extends cdk.StackProps {
  zoneName: string;    // existing public hosted zone, e.g. company.com
  domainName: string;  // e.g. blog.company.com
  adminEmail: string;
  installed: boolean;  // false for the first deployment, see "Deploying"
}

export class WordPressStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: WordPressStackProps) {
    super(scope, id, props);

    // --- Network ---
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 2, // one per AZ
      subnetConfiguration: [
        { name: 'Public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'App', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'Data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 28 },
      ],
    });
    const appSg = new ec2.SecurityGroup(this, 'AppSg', { vpc });

    // --- Uploads ---
    const fileSystem = new efs.FileSystem(this, 'Uploads', {
      vpc, // also creates one mount target per AZ
      encrypted: true,
      throughputMode: efs.ThroughputMode.ELASTIC,
      lifecyclePolicy: efs.LifecyclePolicy.AFTER_30_DAYS,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    fileSystem.connections.allowDefaultPortFrom(appSg, 'NFS from WordPress');
    const accessPoint = fileSystem.addAccessPoint('UploadsAccessPoint', {
      path: '/uploads',
      createAcl: { ownerUid: '33', ownerGid: '33', permissions: '755' }, // www-data
      posixUser: { uid: '33', gid: '33' },
    });

    // --- Database ---
    const database = new rds.DatabaseInstance(this, 'Database', {
      engine: rds.DatabaseInstanceEngine.mysql({
        version: rds.MysqlEngineVersion.of('8.4', '8.4'), // RDS picks the minor
      }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MEDIUM),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      databaseName: 'wordpress',
      credentials: rds.Credentials.fromGeneratedSecret('wordpressadmin'),
      multiAz: true,
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      backupRetention: cdk.Duration.days(7),
      deletionProtection: true,
    });
    database.connections.allowDefaultPortFrom(appSg, 'MySQL from WordPress');

    // --- Containers ---
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc });
    const image = ecs.ContainerImage.fromAsset(path.join(__dirname, '../wordpress'), {
      platform: ecrAssets.Platform.LINUX_AMD64,
    });
    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.ONE_MONTH,
    });
    const randomSecret = (name: string) => new secretsmanager.Secret(this, name, {
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });
    const saltSeed = randomSecret('SaltSeed');
    const adminPassword = randomSecret('AdminPassword');

    const wordpressTask = (
      name: string, container: Partial<ecs.ContainerDefinitionOptions> = {},
    ) => {
      const task = new ecs.FargateTaskDefinition(this, `${name}Task`, {
        cpu: 1024,
        memoryLimitMiB: 2048,
        volumes: [{
          name: 'uploads',
          efsVolumeConfiguration: {
            fileSystemId: fileSystem.fileSystemId,
            transitEncryption: 'ENABLED',
            authorizationConfig: { accessPointId: accessPoint.accessPointId, iam: 'ENABLED' },
          },
        }],
      });
      fileSystem.grantReadWrite(task.taskRole);

      task.addContainer('wordpress', {
        image,
        logging: ecs.LogDrivers.awsLogs({ streamPrefix: name.toLowerCase(), logGroup }),
        environment: {
          WORDPRESS_DB_HOST: database.dbInstanceEndpointAddress,
          WORDPRESS_DB_NAME: 'wordpress',
          // Evaluated by the wp-config.php that ships with the official image
          WORDPRESS_CONFIG_EXTRA: `
            define('WP_HOME', 'https://${props.domainName}');
            define('WP_SITEURL', 'https://${props.domainName}');
            define('FORCE_SSL_ADMIN', true);
            define('DISALLOW_FILE_MODS', true);
            define('WP_POST_REVISIONS', 5);
          `,
        },
        ...container,
        secrets: {
          WORDPRESS_DB_USER: ecs.Secret.fromSecretsManager(database.secret!, 'username'),
          WORDPRESS_DB_PASSWORD: ecs.Secret.fromSecretsManager(database.secret!, 'password'),
          SALT_SEED: ecs.Secret.fromSecretsManager(saltSeed),
          ...container.secrets,
        },
      }).addMountPoints({
        sourceVolume: 'uploads',
        containerPath: '/var/www/html/wp-content/uploads',
        readOnly: false,
      });
      return task;
    };

    // Run once by hand, before the site is reachable
    const installTask = wordpressTask('Install', {
      command: ['docker-ensure-installed.sh', 'bash', '-c',
        `wp core install --allow-root --url=https://${props.domainName} --title=Blog`
          + ` --admin_user=siteadmin --admin_email=${props.adminEmail}`
          + ' --admin_password="$ADMIN_PASSWORD" --skip-email'],
      secrets: { ADMIN_PASSWORD: ecs.Secret.fromSecretsManager(adminPassword) },
    });

    const minTasks = props.installed ? 2 : 0;
    const service = new ecs.FargateService(this, 'Service', {
      cluster,
      taskDefinition: wordpressTask('Web', { portMappings: [{ containerPort: 80 }] }),
      desiredCount: minTasks, // a deployment resets the count; auto-scaling then takes over
      minHealthyPercent: 100,
      securityGroups: [appSg],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      healthCheckGracePeriod: cdk.Duration.seconds(120),
      circuitBreaker: { rollback: true },
      enableExecuteCommand: true,
    });
    service.node.addDependency(fileSystem.mountTargetsAvailable);
    service.autoScaleTaskCount({ minCapacity: minTasks, maxCapacity: 10 })
      .scaleOnCpuUtilization('Cpu', {
        targetUtilizationPercent: 60,
        scaleOutCooldown: cdk.Duration.minutes(1),
        scaleInCooldown: cdk.Duration.minutes(5),
      });

    // --- Load balancer: accepts CloudFront only ---
    const zone = route53.HostedZone.fromLookup(this, 'Zone', { domainName: props.zoneName });
    const certificate = new acm.Certificate(this, 'Certificate', {
      domainName: props.domainName,
      validation: acm.CertificateValidation.fromDns(zone),
    });
    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', { vpc, internetFacing: true });
    const cloudFrontRanges = ec2.PrefixList.fromLookup(this, 'CloudFrontRanges', {
      prefixListName: 'com.amazonaws.global.cloudfront.origin-facing',
    });
    alb.connections.allowFrom(
      ec2.Peer.prefixList(cloudFrontRanges.prefixListId), ec2.Port.tcp(443), 'CloudFront');

    const targetGroup = alb.addListener('Https', {
      port: 443,
      open: false, // do not add the default 0.0.0.0/0 rule
      certificates: [certificate],
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
    }).addTargets('Web', {
      port: 80,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [service],
      deregistrationDelay: cdk.Duration.seconds(60),
      // Runs PHP but not MySQL, so a database failover does not kill every task
      healthCheck: { path: '/wp-includes/version.php' },
    });

    // --- CloudFront ---
    const origin = new origins.LoadBalancerV2Origin(alb, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
    });
    const cachePolicy = (name: string, options: cloudfront.CachePolicyProps) =>
      new cloudfront.CachePolicy(this, name, {
        // Host must reach the origin: WordPress redirects on a different host,
        // and CloudFront checks it against the ALB certificate
        headerBehavior: cloudfront.CacheHeaderBehavior.allowList('Host'),
        queryStringBehavior: cloudfront.CacheQueryStringBehavior.all(),
        enableAcceptEncodingGzip: true,
        enableAcceptEncodingBrotli: true,
        minTtl: cdk.Duration.seconds(0),
        ...options,
      });
    const pages = cachePolicy('PagesPolicy', {
      defaultTtl: cdk.Duration.minutes(5), // WordPress sends no max-age for public pages
      maxTtl: cdk.Duration.days(1),
      cookieBehavior: cloudfront.CacheCookieBehavior.allowList(
        'wordpress_logged_in_*', 'wp-postpass_*', 'comment_author_*'),
    });
    const assets = cachePolicy('AssetsPolicy', {
      defaultTtl: cdk.Duration.days(1),
      maxTtl: cdk.Duration.days(365),
    });

    const common = {
      origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
    };
    const uncached: cloudfront.BehaviorOptions = {
      ...common,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
    };
    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      domainNames: [props.domainName],
      certificate, // CloudFront requires us-east-1, which is where this stack runs
      defaultBehavior: {
        ...common,
        cachePolicy: pages,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL, // comments are POSTs
      },
      additionalBehaviors: {
        '/wp-admin/*': uncached,
        '/wp-login.php': uncached,
        '/wp-json/*': uncached,
        '/wp-content/*': { ...common, cachePolicy: assets },
        '/wp-includes/*': { ...common, cachePolicy: assets },
      },
    });
    new route53.ARecord(this, 'Alias', {
      zone,
      recordName: props.domainName,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution)),
    });

    // --- Backups: database and uploads together ---
    const plan = new backup.BackupPlan(this, 'Backups', {
      backupPlanRules: [backup.BackupPlanRule.daily()], // kept for 35 days
    });
    plan.addSelection('Data', {
      resources: [
        backup.BackupResource.fromRdsDatabaseInstance(database),
        backup.BackupResource.fromEfsFileSystem(fileSystem),
      ],
    });

    // --- Alarms ---
    const topic = new sns.Topic(this, 'Alerts');
    topic.addSubscription(new subscriptions.EmailSubscription(props.adminEmail));
    const alarm = (name: string, metric: cloudwatch.IMetric, threshold: number) =>
      new cloudwatch.Alarm(this, name, {
        metric,
        threshold,
        evaluationPeriods: 3,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cwActions.SnsAction(topic));
    alarm('SlowResponses', targetGroup.metrics.targetResponseTime({ statistic: 'p95' }), 2);
    alarm('ServerErrors', targetGroup.metrics.httpCodeTarget(
      elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { statistic: 'Sum' }), 10);
    alarm('DatabaseConnections', database.metricDatabaseConnections(), 200);

    // --- Values used by the installation commands ---
    const output = (name: string, value: string) => new cdk.CfnOutput(this, name, { value });
    output('ClusterName', cluster.clusterName);
    output('InstallTaskArn', installTask.taskDefinitionArn);
    output('AppSubnets', vpc.privateSubnets.map((subnet) => subnet.subnetId).join(','));
    output('AppSecurityGroup', appSg.securityGroupId);
    output('AdminPasswordSecret', adminPassword.secretName);
  }
}
```

```typescript
// bin/app.ts
import * as cdk from 'aws-cdk-lib';
import { WordPressStack } from '../lib/wordpress-stack';

const app = new cdk.App();
new WordPressStack(app, 'WordPressStack', {
  // us-east-1 because one certificate serves both CloudFront and the ALB
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'us-east-1' },
  zoneName: 'company.com',
  domainName: 'blog.company.com',
  adminEmail: 'ops-team@company.com',
  installed: app.node.tryGetContext('installed') !== 'false',
});
```

### What to Notice

- **`efs.FileSystem` creates its own mount targets.** Adding `MountTarget` constructs by hand fails, because EFS allows one per Availability Zone.
- **The Host header is part of both cache policies.** WordPress redirects requests that arrive under another host name, and CloudFront compares the forwarded host with the certificate on the ALB. Without it, visitors see redirect loops or 502 errors.
- **Admin paths forward everything and cache nothing.** Disabling the cache alone is not enough: without an origin request policy, CloudFront strips the cookies and logins fail.
- **Anonymous pages are cached for five minutes.** A new post can take that long to appear on a page someone already requested. Shorten the TTL or invalidate the path after publishing. Plugins that personalize public pages, such as shopping carts, need their cookies added to `PagesPolicy`.
- **The health check runs PHP but not MySQL.** If it queried the database, a failover would mark every task unhealthy and ECS would replace them all at the worst moment.

## Deploying

An uninstalled WordPress shows its setup page to every visitor, and the first one to complete it becomes administrator. So the first deployment starts no web tasks. You install WordPress with a one-off task, then open the site.

```bash
npx cdk bootstrap aws://ACCOUNT_ID/us-east-1   # first time only

# 1. Infrastructure without web tasks
npx cdk deploy -c installed=false

# 2. Install WordPress (values come from the stack outputs)
TASK=$(aws ecs run-task --cluster <ClusterName> --launch-type FARGATE \
  --task-definition <InstallTaskArn> \
  --network-configuration "awsvpcConfiguration={subnets=[<AppSubnets>],securityGroups=[<AppSecurityGroup>]}" \
  --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --cluster <ClusterName> --tasks "$TASK"
aws ecs describe-tasks --cluster <ClusterName> --tasks "$TASK" \
  --query 'tasks[0].containers[0].exitCode'      # must print 0

# 3. Start the site
npx cdk deploy

# 4. Password for the user "siteadmin"
aws secretsmanager get-secret-value --secret-id <AdminPasswordSecret> \
  --query SecretString --output text
```

After that, every change is a `cdk deploy`: add a plugin folder or raise the base image version, and CDK builds the image, pushes it and replaces the tasks one by one. In a pipeline, run the same command with OIDC credentials for your CI system. After a WordPress version change, open `/wp-admin/` once and confirm the database update if it asks for one.

**What you give up:** with `DISALLOW_FILE_MODS`, editors cannot install or update plugins in the admin UI. Security updates become your job, so rebuild the image on a schedule. If your team depends on one-click plugins, mount all of `wp-content` from EFS instead and accept slower PHP and tasks that can change underneath you.

## Database Connections

Each busy Apache worker can hold one MySQL connection:

```
worst case = 10 tasks × 25 workers = 250 connections

RDS MySQL default: max_connections = DBInstanceClassMemory / 12582880
  db.t4g.medium (4 GB) ≈ 340    fits
  db.t4g.small  (2 GB) ≈ 170    fits up to 6 tasks
  db.t4g.micro  (1 GB) ≈  85    fits up to 3 tasks
```

The real limits are slightly lower because RDS reserves memory for itself. Before raising `maxCapacity` or `MaxRequestWorkers`, redo this calculation. Twenty-five workers in 2 GB is also a starting point: watch task memory with your own plugins.

Two older recommendations no longer apply. MySQL 8.0 removed the query cache, so the `query_cache_*` parameters found in many tuning guides no longer exist. And MySQL 8.0 itself left RDS standard support on July 31, 2026; staying on it adds Extended Support charges.

If database load remains high, add an ElastiCache cluster and a persistent object cache plugin. That helps logged-in users and uncached pages, which CloudFront cannot serve.

## Architecture Tradeoffs Analysis

### **EFS or S3 for uploads**

| | EFS | S3 with an offload plugin |
|---|-----|---------------------------|
| **Works with plugins** | Yes, it is a normal folder | Only through the plugin's integration |
| **Storage, us-east-1** | $0.30 per GB-month (Standard) | $0.023 per GB-month (Standard) |
| **Request path** | CloudFront → ALB → task → EFS on a cache miss | CloudFront → S3 on a cache miss |
| **Choose it when** | The library is small, or compatibility matters | Media reaches hundreds of gigabytes |

Moving to S3 takes both halves: a plugin that uploads the files, and a CloudFront behavior for `/wp-content/uploads/*` that points at the bucket. The behavior alone serves errors from an empty bucket.

### **Fargate or EC2**

One task with 1 vCPU and 2 GB costs (0.04048 + 2 × 0.004445) × 730 = $36.04 per month. A `t3.medium` with 2 burstable vCPUs and 4 GB costs $0.0416 × 730 = $30.37 plus its disk. EC2 is cheaper per unit of capacity; Fargate removes host patching and capacity planning. The gap grows with steady, high load.

### **This stack or managed WordPress hosting**

For a single site with modest traffic, managed hosting usually costs less than the table below and includes updates. This design pays off when you need your own VPC, your own compliance controls, or several sites on shared infrastructure.

## Cost Breakdown

List prices for us-east-1 from the AWS price list, December 2026, at 730 hours per month and the minimum of two tasks:

| Item | Calculation | Monthly |
|------|-------------|---------|
| **Fargate** | 2 tasks × (1 vCPU × $0.04048 + 2 GB × $0.004445) × 730 | $72.08 |
| **RDS instance** | db.t4g.medium Multi-AZ, $0.129 × 730 | $94.17 |
| **RDS storage** | 20 GB gp3 Multi-AZ × $0.23 | $4.60 |
| **NAT gateways** | 2 × $0.045 × 730, before $0.045 per GB | $65.70 |
| **ALB** | $0.0225 × 730, plus 1 LCU at $0.008 × 730 | $22.27 |
| **Public IPv4** | 4 addresses × $0.005 × 730 | $14.60 |
| **EFS** | 20 GB Standard × $0.30, before throughput charges | $6.00 |
| **Secrets** | 3 × $0.40 | $1.20 |
| **Total** | | **$280.62** |

CloudFront is not in the total: its always-free tier covers 1 TB of transfer and 10 million requests per month. Backup storage, logs and traffic beyond that are extra.

For development, one NAT gateway instead of two saves $36.50 including its address, and a Single-AZ `db.t4g.micro` ($0.016 × 730 = $11.68) replaces the $94.17 instance.

## Backup and Disaster Recovery

RDS keeps seven days of point-in-time recovery. AWS Backup adds daily copies of the database **and** the uploads for 35 days; restoring one without the other leaves posts that refer to missing images. The code needs no backup, because the image can be rebuilt from Git.

Both sets of backups live in the same region and account. Add a cross-region copy action if losing a region would end the business, and practice a restore before you need one.

## Security

What the stack does:

- The ALB accepts connections only from CloudFront's address ranges, tasks and data stores have no public addresses, and the setup page is never exposed.
- Database credentials, login keys and the admin password are generated in Secrets Manager.
- Uploads and database storage are encrypted, and an attacker who gains admin access cannot install a plugin or edit PHP files through the UI.

What it does not do:

- **Prove that traffic comes from *your* distribution.** The address ranges are shared by all CloudFront customers. Add a secret custom header in the origin and check it with an ALB listener rule.
- **Block bots and login attempts.** Attach AWS WAF with a rate limit on `/wp-login.php`, and block `/xmlrpc.php` if you do not use it.
- **Encrypt MySQL traffic inside the VPC.** RDS for MySQL 8.4 does not require TLS by default.

## Conclusion

Scaling WordPress is mostly about deciding where state lives:

1. **Code in the image**, so every task is identical and a rollback is a redeploy.
2. **Uploads on EFS**, and nothing else there.
3. **One shared secret for login keys**, or users are logged out at random.
4. **CloudFront for anonymous traffic**, which does more for spikes than additional containers.

This stack differs from the original [demo repository](https://github.com/yennanliu/cdk-playground/tree/fe6a02dfb5bd7f4bb8a8e703c9ad0e280f0394f2/ecs-wordpress-2). The demo keeps the whole WordPress directory on EFS, has no CloudFront or HTTPS, and does not share login keys between tasks.

The CDK code above was synthesized with aws-cdk-lib 2.279, but neither the stack nor the container image has been deployed or run. Try it in a sandbox account before you move a real site.
