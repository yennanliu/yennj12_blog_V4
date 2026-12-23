---
title: "Building a Centralized User Access Control System with AWS Cognito and CDK"
date: 2025-11-30T13:00:00Z
draft: false
description: "Centralise auth for every app with AWS Cognito and CDK in TypeScript: user pools, app clients, group-based RBAC and ABAC, Lambda triggers and multi-tenancy."
categories: ["all", "engineering", "architecture", "infrastructure"]
tags: ["CDK", "TypeScript", "IAM", "Security", "Multi-tenant", "RBAC", "API Gateway", "AWS"]
authors: ["yen"]
readTime: "22 min"
---

## 🎯 Introduction

Building a centralized user access control system is one of the most critical architectural decisions for modern applications. Whether you're managing a single application or a microservices ecosystem, having a robust, scalable authentication and authorization system is essential for:

- **Single Source of Truth**: One system managing all user identities and permissions
- **Consistency**: Uniform authentication experience across all services
- **Security**: Centralized security policies and compliance controls
- **Scalability**: Support for millions of users across multiple applications
- **Developer Experience**: Simple integration for new services
- **Cost Efficiency**: Managed service without operational overhead

This comprehensive guide demonstrates how to design and implement a production-ready centralized access control system using AWS Cognito and CDK (TypeScript), with strategies for multi-tenancy, role-based access control (RBAC), and integration patterns for various services.

> 💡 **Core Philosophy**: "A well-designed identity system should be invisible to users, straightforward for developers, and bulletproof for security teams"

### 🎬 What We'll Build

A complete centralized authentication and authorization system featuring:

- **AWS Cognito User Pools** for user authentication and management
- **Custom Domain** with hosted UI for seamless user experience
- **Multiple App Clients** for different applications and services
- **Group-based RBAC**: Cognito groups are the roles
- **A tenant attribute** that reaches the access token, for multi-tenant checks
- **Lambda Triggers** for sign-up rules, tenant assignment and token claims
- **API Integration** patterns for microservices
- **Multi-tenant Support** with different isolation strategies
- **Sign-in Monitoring** with failure alarms

## 🏗️ Architecture Overview

### 📊 High-Level Architecture

```mermaid
graph TB
    subgraph "Client Applications"
        WebApp[Web Application]
        MobileApp[Mobile App]
        AdminPortal[Admin Portal]
        ThirdParty[Third-party App]
    end

    subgraph "Centralized Auth System"
        Cognito[Cognito User Pool]
        CustomDomain[Custom Domain]
        HostedUI[Hosted UI]

        subgraph "App Clients"
            WebClient[Web Client]
            MobileClient[Mobile Client]
            AdminClient[Admin Client]
            APIClient[API Client]
        end

        subgraph "User Groups"
            AdminGroup[global-admin]
            TenantAdminGroup[tenant-admin]
            UserGroup[tenant-user]
            SupportGroup[support]
        end

        subgraph "Triggers"
            PreAuth[Pre-Authentication]
            PostAuth[Post-Authentication]
            PreSignUp[Pre-Sign Up]
            PostConfirm[Post-Confirmation]
            PreToken[Pre-Token Generation]
        end
    end

    subgraph "Backend Services"
        APIGW[API Gateway]
        Lambda1[Service Lambda]
        Lambda2[Service Lambda]
    end

    subgraph "Monitoring"
        CloudWatch[CloudWatch Metrics and Logs]
    end

    WebApp --> CustomDomain
    MobileApp --> Cognito
    AdminPortal --> CustomDomain
    ThirdParty --> APIClient

    CustomDomain --> HostedUI
    HostedUI --> Cognito

    Cognito --> WebClient
    Cognito --> MobileClient
    Cognito --> AdminClient
    Cognito --> APIClient

    Cognito --> AdminGroup
    Cognito --> TenantAdminGroup
    Cognito --> UserGroup
    Cognito --> SupportGroup

    Cognito --> PreAuth
    Cognito --> PostAuth
    Cognito --> PreSignUp
    Cognito --> PostConfirm
    Cognito --> PreToken

    WebClient --> APIGW
    MobileClient --> APIGW
    AdminClient --> APIGW
    APIClient --> APIGW

    APIGW --> Lambda1
    APIGW --> Lambda2

    Cognito -.-> CloudWatch

    style Cognito fill:#ff6b6b
    style APIGW fill:#4ecdc4
    style AdminGroup fill:#feca57
    style CloudWatch fill:#95e1d3
```

### 🔄 Authentication Flow

```mermaid
sequenceDiagram
    participant User
    participant App
    participant Cognito
    participant Lambda Trigger
    participant API Gateway
    participant Backend Service

    User->>App: Access Application
    App->>Cognito: Redirect to sign-in page (OAuth2/OIDC)
    Cognito->>User: Show Login UI
    User->>Cognito: Provide Credentials
    Cognito->>Lambda Trigger: Pre-Authentication
    Lambda Trigger-->>Cognito: Continue/Deny
    Cognito->>Cognito: Validate Credentials
    Cognito->>Lambda Trigger: Post-Authentication (side effects only)
    Lambda Trigger-->>Cognito: Done
    Cognito->>Lambda Trigger: Pre-Token Generation (V2)
    Lambda Trigger-->>Cognito: Add tenantId claim
    Cognito-->>App: Return Tokens (ID, Access, Refresh)
    App->>API Gateway: Request + Access Token
    API Gateway->>API Gateway: Validate Token, scope and group
    API Gateway->>Backend Service: Forward Request
    Backend Service->>Backend Service: Filter data by tenantId
    Backend Service-->>API Gateway: Response
    API Gateway-->>App: Response
    App-->>User: Show Data
```

## 🎨 Design Patterns: Single vs Multiple User Pools

### 📋 Pattern Comparison

| Aspect | Single User Pool | Multiple User Pools |
|--------|-----------------|---------------------|
| **Use Case** | One product, tenants share a user directory | Tenants that need separate directories |
| **Complexity** | Low | High |
| **Cost** | Per monthly active user (MAU) | Same MAU price; a person active in two pools is billed twice |
| **Isolation** | Enforced by your code, from a token claim | Enforced by Cognito (stronger) |
| **Management** | Centralized | Distributed |
| **Scalability** | Very high (millions of users) | High per pool |
| **Customization** | Shared settings | Per-tenant settings |
| **Migration** | Easier | More complex |

### ✅ Recommended: Single User Pool with Groups

For most use cases, a **single user pool with group-based access control** provides the best balance of simplicity, cost, and functionality.

```
UserPool
├── Groups (what the user may do)
│   ├── global-admin
│   ├── tenant-admin
│   ├── tenant-user
│   └── support
├── Custom attribute (whose data)
│   └── tenantId
└── App Clients
    ├── webApp
    ├── mobileApp
    ├── adminPortal
    └── apiClient
```

Keep the role and the tenant separate. Creating groups per tenant (`tenant-acme-admin`, `tenant-widget-admin`, …) also works, but it multiplies the number of groups by the number of tenants, and authorization code then has to parse group names.

### 🔄 When to Use Multiple User Pools

Use multiple user pools when you need:

1. **Regulatory Compliance**: Data residency requirements (different regions)
2. **Strong Tenant Isolation**: Complete separation of user data
3. **Different Security Policies**: Varying password policies per tenant
4. **Custom Branding**: Unique hosted UI per tenant
5. **B2B SaaS**: Enterprise customers requiring dedicated pools

```
├── UserPool-TenantA (Region: us-east-1)
├── UserPool-TenantB (Region: eu-west-1)
└── UserPool-TenantC (Region: ap-southeast-1)
```

## 📦 CDK Project Structure

```
auth-system-cdk/
├── bin/
│   └── auth-system.ts                 # CDK app entry point
├── lib/
│   ├── config/
│   │   ├── auth-config.ts             # Per-environment settings
│   │   ├── groups-config.ts           # Roles
│   │   └── app-clients-config.ts      # App client settings
│   └── stacks/
│       ├── cognito-stack.ts           # Pool, triggers, domain, clients
│       ├── api-integration-stack.ts   # API Gateway authorizers
│       └── monitoring-stack.ts        # Dashboard and alarms
└── lambda/
    ├── shared/tenants.ts              # Email domain to tenant lookup
    ├── triggers/
    │   ├── pre-sign-up.ts
    │   ├── post-confirmation.ts
    │   ├── pre-authentication.ts
    │   ├── post-authentication.ts
    │   └── pre-token-generation.ts
    └── authorizers/
        └── cognito-authorizer.ts
```

## ⚙️ Configuration Design

### 🎯 Authentication Configuration

```typescript
// lib/config/auth-config.ts
export type Environment = 'development' | 'production';

export interface AuthConfig {
  userPoolName: string;
  passwordMinLength: number;
  requireMfa: boolean;
  threatProtection: boolean;    // needs the Plus feature plan
  sesFromEmail?: string;        // omit to use Cognito's low-volume default sender
  customDomain?: { name: string; certificateArn: string }; // certificate in us-east-1
  googleClientId?: string;
  samlMetadataUrl?: string;
}

export const authConfigs: Record<Environment, AuthConfig> = {
  development: {
    userPoolName: 'dev-central-auth-pool',
    passwordMinLength: 8,
    requireMfa: false,
    threatProtection: false,
  },
  production: {
    userPoolName: 'prod-central-auth-pool',
    passwordMinLength: 12,
    requireMfa: true,
    threatProtection: true,
    sesFromEmail: 'auth@yourdomain.com',
    customDomain: {
      name: 'auth.yourdomain.com',
      certificateArn: 'arn:aws:acm:us-east-1:111111111111:certificate/your-certificate-id',
    },
    googleClientId: 'your-google-client-id',
    samlMetadataUrl: 'https://your-idp.com/metadata.xml',
  },
};
```

### 👥 Groups Configuration

```typescript
// lib/config/groups-config.ts
export const groupConfigs = [
  { name: 'global-admin', description: 'Full access across tenants', precedence: 1 },
  { name: 'tenant-admin', description: 'Administers one tenant', precedence: 10 },
  { name: 'tenant-user', description: 'Standard user of one tenant', precedence: 20 },
  { name: 'support', description: 'Customer support team', precedence: 30 },
];
```

A group is only a name in the token. What each one may do is decided by the authorizer and your services.

### 📱 App Clients Configuration

```typescript
// lib/config/app-clients-config.ts
export interface UserClientConfig {
  callbackUrls: string[];
  logoutUrls: string[];
  apiScopes: ('read' | 'write')[];
  accessTokenMinutes: number;
  refreshTokenDays: number;
}

// Clients that people sign in through. The server-to-server client is
// different enough that it is defined directly in the stack.
export const userClientConfigs: Record<string, UserClientConfig> = {
  webApp: {
    callbackUrls: ['http://localhost:3000/callback', 'https://app.yourdomain.com/callback'],
    logoutUrls: ['http://localhost:3000', 'https://app.yourdomain.com'],
    apiScopes: ['read', 'write'],
    accessTokenMinutes: 60,
    refreshTokenDays: 30,
  },
  mobileApp: {
    callbackUrls: ['myapp://callback'],
    logoutUrls: ['myapp://logout'],
    apiScopes: ['read', 'write'],
    accessTokenMinutes: 60,
    refreshTokenDays: 90,
  },
  adminPortal: {
    callbackUrls: ['http://localhost:3001/callback', 'https://admin.yourdomain.com/callback'],
    logoutUrls: ['http://localhost:3001', 'https://admin.yourdomain.com'],
    apiScopes: ['read', 'write'],
    accessTokenMinutes: 30, // shorter sessions for administrators
    refreshTokenDays: 1,
  },
};
```

## 🏗️ CDK Stack Implementation

### 🎯 Main Cognito Stack

```typescript
// lib/stacks/cognito-stack.ts
import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { Construct } from 'constructs';
import { userClientConfigs } from '../config/app-clients-config';
import { AuthConfig, authConfigs, Environment } from '../config/auth-config';
import { groupConfigs } from '../config/groups-config';

export interface CognitoStackProps extends cdk.StackProps {
  environment: Environment;
}

export class CognitoStack extends cdk.Stack {
  public readonly userPool: cognito.UserPool;
  public readonly userClients: Record<string, cognito.UserPoolClient> = {};

  constructor(scope: Construct, id: string, props: CognitoStackProps) {
    super(scope, id, props);
    const config = authConfigs[props.environment];
    const isProduction = props.environment === 'production';

    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: config.userPoolName,
      signInAliases: { email: true },
      autoVerify: { email: true }, // sends a code; the address is verified once it is entered
      selfSignUpEnabled: true,
      standardAttributes: {
        email: { required: true, mutable: true },
        givenName: { required: true, mutable: true },
        familyName: { required: true, mutable: true },
      },
      customAttributes: {
        // Mutable, because the post-confirmation trigger sets it. App clients
        // get read access only, so users cannot move themselves to another tenant.
        tenantId: new cognito.StringAttribute({ mutable: true, maxLen: 64 }),
      },
      passwordPolicy: { minLength: config.passwordMinLength },
      mfa: config.requireMfa ? cognito.Mfa.REQUIRED : cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      email: config.sesFromEmail
        ? cognito.UserPoolEmail.withSES({ fromEmail: config.sesFromEmail }) // verified in SES
        : cognito.UserPoolEmail.withCognito(),
      // Access-token customization needs Essentials; threat protection needs Plus
      featurePlan: config.threatProtection
        ? cognito.FeaturePlan.PLUS
        : cognito.FeaturePlan.ESSENTIALS,
      standardThreatProtectionMode: config.threatProtection
        ? cognito.StandardThreatProtectionMode.FULL_FUNCTION
        : undefined,
      deletionProtection: isProduction,
      removalPolicy: isProduction ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
    });

    this.addTriggers();
    this.addDomain(config);
    groupConfigs.forEach((group) =>
      new cognito.CfnUserPoolGroup(this, `Group-${group.name}`, {
        userPoolId: this.userPool.userPoolId,
        groupName: group.name,
        description: group.description,
        precedence: group.precedence,
      }));
    const providers = this.addIdentityProviders(config);
    this.addAppClients(providers);

    new cdk.CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
  }

  private addTriggers(): void {
    const trigger = (name: string) =>
      new NodejsFunction(this, `${name}-trigger`, {
        runtime: lambda.Runtime.NODEJS_22_X,
        entry: path.join(__dirname, `../../lambda/triggers/${name}.ts`),
        timeout: cdk.Duration.seconds(5), // Cognito stops waiting after 5 seconds
      });
    const { UserPoolOperation: Op } = cognito;

    this.userPool.addTrigger(Op.PRE_SIGN_UP, trigger('pre-sign-up'));
    this.userPool.addTrigger(Op.PRE_AUTHENTICATION, trigger('pre-authentication'));
    this.userPool.addTrigger(Op.POST_AUTHENTICATION, trigger('post-authentication'));
    this.userPool.addTrigger(
      Op.PRE_TOKEN_GENERATION_CONFIG,
      trigger('pre-token-generation'),
      cognito.LambdaVersion.V2_0, // V1 can only change the ID token
    );

    const postConfirmation = trigger('post-confirmation');
    this.userPool.addTrigger(Op.POST_CONFIRMATION, postConfirmation);
    // A separate policy: adding this to the function's default policy would
    // make the pool and the function depend on each other
    new iam.Policy(this, 'PostConfirmationPolicy', {
      roles: [postConfirmation.role!],
      statements: [new iam.PolicyStatement({
        actions: ['cognito-idp:AdminAddUserToGroup', 'cognito-idp:AdminUpdateUserAttributes'],
        resources: [this.userPool.userPoolArn],
      })],
    });
  }

  private addDomain(config: AuthConfig): void {
    if (config.customDomain) {
      this.userPool.addDomain('Domain', {
        customDomain: {
          domainName: config.customDomain.name,
          certificate: acm.Certificate.fromCertificateArn(
            this, 'DomainCertificate', config.customDomain.certificateArn),
        },
      });
    } else {
      this.userPool.addDomain('Domain', {
        cognitoDomain: { domainPrefix: `${config.userPoolName}-${this.account}` },
      });
    }
  }

  private addIdentityProviders(config: AuthConfig): cognito.IUserPoolIdentityProvider[] {
    const providers: cognito.IUserPoolIdentityProvider[] = [];

    if (config.googleClientId) {
      providers.push(new cognito.UserPoolIdentityProviderGoogle(this, 'GoogleProvider', {
        userPool: this.userPool,
        clientId: config.googleClientId,
        clientSecretValue: cdk.SecretValue.secretsManager('auth/google-client-secret'),
        scopes: ['openid', 'email', 'profile'],
        attributeMapping: {
          email: cognito.ProviderAttribute.GOOGLE_EMAIL,
          emailVerified: cognito.ProviderAttribute.GOOGLE_EMAIL_VERIFIED,
          givenName: cognito.ProviderAttribute.GOOGLE_GIVEN_NAME,
          familyName: cognito.ProviderAttribute.GOOGLE_FAMILY_NAME,
        },
      }));
    }

    if (config.samlMetadataUrl) {
      providers.push(new cognito.UserPoolIdentityProviderSaml(this, 'SamlProvider', {
        userPool: this.userPool,
        name: 'SAML',
        metadata: cognito.UserPoolIdentityProviderSamlMetadata.url(config.samlMetadataUrl),
        attributeMapping: {
          email: cognito.ProviderAttribute.other('email'),
          givenName: cognito.ProviderAttribute.other('firstName'),
          familyName: cognito.ProviderAttribute.other('lastName'),
        },
      }));
    }
    return providers;
  }

  private addAppClients(providers: cognito.IUserPoolIdentityProvider[]): void {
    // Custom scopes exist only if a resource server defines them
    const scopes = {
      read: new cognito.ResourceServerScope({ scopeName: 'read', scopeDescription: 'Read' }),
      write: new cognito.ResourceServerScope({ scopeName: 'write', scopeDescription: 'Write' }),
    };
    const api = this.userPool.addResourceServer('Api', {
      identifier: 'api',
      scopes: Object.values(scopes),
    });

    const names = { email: true, givenName: true, familyName: true };

    Object.entries(userClientConfigs).forEach(([key, client]) => {
      const userClient = this.userPool.addClient(key, {
        authFlows: { userSrp: true },
        oAuth: {
          flows: { authorizationCodeGrant: true },
          scopes: [
            cognito.OAuthScope.OPENID,
            cognito.OAuthScope.EMAIL,
            cognito.OAuthScope.PROFILE,
            ...client.apiScopes.map((s) => cognito.OAuthScope.resourceServer(api, scopes[s])),
          ],
          callbackUrls: client.callbackUrls,
          logoutUrls: client.logoutUrls,
        },
        accessTokenValidity: cdk.Duration.minutes(client.accessTokenMinutes),
        idTokenValidity: cdk.Duration.minutes(client.accessTokenMinutes),
        refreshTokenValidity: cdk.Duration.days(client.refreshTokenDays),
        preventUserExistenceErrors: true,
        readAttributes: new cognito.ClientAttributes()
          .withStandardAttributes({ ...names, emailVerified: true })
          .withCustomAttributes('tenantId'),
        // Every required attribute must be writable. tenantId must not be.
        writeAttributes: new cognito.ClientAttributes().withStandardAttributes(names),
      });
      // The client lists the providers by name, so they must exist first
      providers.forEach((provider) => userClient.node.addDependency(provider));
      this.userClients[key] = userClient;
    });

    // Server-to-server: no user, no redirect, and it needs a secret
    this.userPool.addClient('apiClient', {
      generateSecret: true,
      oAuth: {
        flows: { clientCredentials: true },
        scopes: [cognito.OAuthScope.resourceServer(api, scopes.read)],
      },
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
    });
  }
}
```

Before deploying the production configuration:

- The ACM certificate must be in **us-east-1**, whatever region the pool is in, and the parent domain must already resolve in DNS
- The SES sender address or domain must be verified
- The Google client secret must exist in Secrets Manager as `auth/google-client-secret`

Threat protection is not free. In us-east-1 (December 2026 list prices) the Plus plan costs $0.02 per MAU and Essentials $0.015. The 10,000 free MAUs apply to Lite and Essentials, not to Plus. For 50,000 MAUs that is $1,000 per month on Plus against $600 on Essentials.

The triggers live in the same stack as the pool. In a separate stack they would create a circular reference: the pool needs the function ARNs, and the functions' permissions need the pool ARN.

### 🔐 Lambda Trigger Implementations

Each trigger can do only certain things:

| Trigger | Used here for | Can it add token claims? |
|---------|---------------|--------------------------|
| Pre-sign-up | Reject unknown organizations | No |
| Post-confirmation | Set `tenantId`, add the default group | No |
| Pre-authentication | Block suspended tenants | No |
| Post-authentication | Record the sign-in | No, the response is ignored |
| Pre-token generation (V2) | Put `tenantId` in the access token | **Yes, the only one** |

```typescript
// lambda/shared/tenants.ts
// Replace with a lookup in your tenant table
const tenantByDomain: Record<string, string> = {
  'company.com': 'company',
  'startup.io': 'startup',
};

export function tenantForEmail(email: string | undefined): string | undefined {
  const domain = email?.split('@').pop()?.toLowerCase();
  return domain ? tenantByDomain[domain] : undefined;
}
```

```typescript
// lambda/triggers/pre-sign-up.ts
import type { PreSignUpTriggerHandler } from 'aws-lambda';
import { tenantForEmail } from '../shared/tenants';

export const handler: PreSignUpTriggerHandler = async (event) => {
  if (!tenantForEmail(event.request.userAttributes.email)) {
    throw new Error('Sign-up is limited to known organizations');
  }
  // Do not set autoConfirmUser or autoVerifyEmail here. The tenant is derived
  // from the email domain, so an unverified address would let anyone join it.
  return event;
};
```

```typescript
// lambda/triggers/post-confirmation.ts
import {
  AdminAddUserToGroupCommand,
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import type { PostConfirmationTriggerHandler } from 'aws-lambda';
import { tenantForEmail } from '../shared/tenants';

const cognito = new CognitoIdentityProviderClient({});

export const handler: PostConfirmationTriggerHandler = async (event) => {
  // This trigger also runs after a password reset
  if (event.triggerSource !== 'PostConfirmation_ConfirmSignUp') return event;

  const { email, email_verified: emailVerified } = event.request.userAttributes;
  const tenantId = tenantForEmail(email);
  if (!tenantId || emailVerified !== 'true') return event; // no tenant means no access

  const user = { UserPoolId: event.userPoolId, Username: event.userName };
  await cognito.send(new AdminUpdateUserAttributesCommand({
    ...user,
    UserAttributes: [{ Name: 'custom:tenantId', Value: tenantId }],
  }));
  await cognito.send(new AdminAddUserToGroupCommand({ ...user, GroupName: 'tenant-user' }));
  return event;
};
```

```typescript
// lambda/triggers/pre-authentication.ts
import type { PreAuthenticationTriggerHandler } from 'aws-lambda';

export const handler: PreAuthenticationTriggerHandler = async (event) => {
  const tenantId = event.request.userAttributes['custom:tenantId'];
  if (tenantId && !(await isTenantActive(tenantId))) {
    throw new Error('Tenant account is suspended');
  }
  return event;
};

async function isTenantActive(tenantId: string): Promise<boolean> {
  // Placeholder: look the tenant up in your own database
  return true;
}
```

```typescript
// lambda/triggers/post-authentication.ts
import type { PostAuthenticationTriggerHandler } from 'aws-lambda';

// Side effects only: Cognito ignores anything added to event.response here
export const handler: PostAuthenticationTriggerHandler = async (event) => {
  console.log(JSON.stringify({
    type: 'sign-in',
    userId: event.request.userAttributes.sub,
    clientId: event.callerContext.clientId,
  }));
  return event;
};
```

```typescript
// lambda/triggers/pre-token-generation.ts
import type { PreTokenGenerationV2TriggerHandler } from 'aws-lambda';

// The only trigger that can add claims. Custom attributes reach the ID token by
// themselves, but the access token carries tenantId only because of this.
export const handler: PreTokenGenerationV2TriggerHandler = async (event) => {
  const tenantId = event.request.userAttributes['custom:tenantId'];
  if (tenantId) {
    event.response = {
      claimsAndScopeOverrideDetails: {
        accessTokenGeneration: { claimsToAddOrOverride: { tenantId } },
      },
    };
  }
  return event;
};
```

Two cases to handle in your own setup:

- **Federated and admin-created users.** AWS documents the post-confirmation trigger for people who sign up in the pool; it does not run for users an administrator creates. Set `tenantId` when you create those. For Google and SAML users, check that the trigger ran and that the provider's email arrives verified; until `tenantId` is set, the authorizer denies them
- **Changed attributes and groups** reach a user's token when it is next issued or refreshed. An access token already in use keeps the old values until it expires

## 🔗 Integration Patterns

### 🌐 API Gateway Integration

```typescript
// lib/stacks/api-integration-stack.ts
import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { Construct } from 'constructs';

export interface ApiIntegrationStackProps extends cdk.StackProps {
  userPool: cognito.UserPool;
  userClients: Record<string, cognito.UserPoolClient>;
}

export class ApiIntegrationStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ApiIntegrationStackProps) {
    super(scope, id, props);

    const api = new apigateway.RestApi(this, 'ProtectedApi', {
      defaultCorsPreflightOptions: {
        allowOrigins: ['https://app.yourdomain.com'],
        allowHeaders: ['Content-Type', 'Authorization'],
      },
    });

    // Option 1: built-in authorizer. Checks the signature, expiry and scope.
    const scopeAuthorizer = new apigateway.CognitoUserPoolsAuthorizer(this, 'ScopeAuthorizer', {
      cognitoUserPools: [props.userPool],
    });
    api.root.addResource('protected').addMethod('GET', this.mock('protected'), {
      authorizer: scopeAuthorizer,
      authorizationScopes: ['api/read'],
      methodResponses: [{ statusCode: '200' }],
    });

    // Option 2: Lambda authorizer. Can also decide by group and tenant.
    const authorizerFunction = new NodejsFunction(this, 'AuthorizerFunction', {
      runtime: lambda.Runtime.NODEJS_22_X,
      entry: path.join(__dirname, '../../lambda/authorizers/cognito-authorizer.ts'),
      environment: {
        USER_POOL_ID: props.userPool.userPoolId,
        CLIENT_IDS: Object.values(props.userClients).map((c) => c.userPoolClientId).join(','),
      },
    });
    const groupAuthorizer = new apigateway.TokenAuthorizer(this, 'GroupAuthorizer', {
      handler: authorizerFunction,
      // The returned policy covers one method. With caching on, it would be
      // reused for the token's next request, whatever that request is.
      resultsCacheTtl: cdk.Duration.seconds(0),
    });
    api.root.addResource('admin').addMethod('POST', this.mock('admin'), {
      authorizer: groupAuthorizer,
      methodResponses: [{ statusCode: '200' }],
    });
  }

  // Stands in for a real backend integration
  private mock(message: string): apigateway.MockIntegration {
    return new apigateway.MockIntegration({
      requestTemplates: { 'application/json': '{"statusCode": 200}' },
      integrationResponses: [{
        statusCode: '200',
        responseTemplates: { 'application/json': JSON.stringify({ message }) },
      }],
    });
  }
}
```

### 🔐 Custom Lambda Authorizer for Fine-Grained Access

```typescript
// lambda/authorizers/cognito-authorizer.ts
import type {
  APIGatewayAuthorizerResult,
  APIGatewayTokenAuthorizerEvent,
} from 'aws-lambda';
import { CognitoJwtVerifier } from 'aws-jwt-verify';

const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID!,
  tokenUse: 'access',
  clientId: process.env.CLIENT_IDS!.split(','),
});

export const handler = async (
  event: APIGatewayTokenAuthorizerEvent,
): Promise<APIGatewayAuthorizerResult> => {
  let claims;
  try {
    claims = await verifier.verify(event.authorizationToken.replace(/^Bearer /, ''));
  } catch {
    throw new Error('Unauthorized'); // API Gateway turns exactly this message into a 401
  }

  const groups = claims['cognito:groups'] ?? [];
  const tenantId = typeof claims.tenantId === 'string' ? claims.tenantId : '';

  // arn:aws:execute-api:region:account:apiId/stage/METHOD/path...
  const path = '/' + event.methodArn.split('/').slice(3).join('/');
  const allowed = isAllowed(path, groups, tenantId);

  return {
    principalId: claims.sub,
    policyDocument: {
      Version: '2012-10-17',
      Statement: [{
        Action: 'execute-api:Invoke',
        Effect: allowed ? 'Allow' : 'Deny', // Deny becomes a 403
        Resource: event.methodArn,
      }],
    },
    // Available to the backend as $context.authorizer.tenantId
    context: { tenantId, groups: groups.join(',') },
  };
};

export function isAllowed(path: string, groups: string[], tenantId: string): boolean {
  if (groups.includes('global-admin')) return true;
  if (!tenantId) return false;
  if (path === '/admin' || path.startsWith('/admin/')) return groups.includes('tenant-admin');
  return true;
}
```

The authorizer decides whether a request may proceed. It does not isolate data: every query in the backend must still filter by the `tenantId` it receives from the authorizer context, never by one sent in the request.

## 🎯 User Management Strategies

### 📊 Strategy Comparison

| Strategy | Use Case | Isolation | Complexity | Cost |
|----------|----------|-----------|------------|------|
| **Single Pool + Groups** | One organization, several roles | Role-level | Low | Per MAU |
| **Single Pool + Tenant Attribute** | Multi-tenant SaaS | Application-level | Low | Per MAU |
| **Multiple Pools per Tenant** | Enterprise B2B | Pool-level | High | Per MAU, plus operations |
| **Multiple Pools per Region** | Global apps with data residency | Region-level | Medium | Per MAU, plus operations |
| **Hybrid (Pool + Groups)** | Mix of enterprise and SMB | Multi-level | High | Per MAU, plus operations |

### ✅ Recommended: Single Pool with Groups + Tenant Attribute

The access token your API receives then contains (other standard claims omitted):

```json
{
  "sub": "uuid",
  "token_use": "access",
  "scope": "openid email profile api/read api/write",
  "cognito:groups": ["tenant-user"],
  "tenantId": "company"
}
```

### 🔄 Multi-Tenant User Lifecycle

```mermaid
graph TD
    A[New User Signup] --> B{Email domain known?}
    B -->|No| X[Sign-up rejected]
    B -->|Yes| C[Cognito emails a code]
    C --> D[User enters the code: email verified]
    D --> E[Post-confirmation sets tenantId]
    E --> F[Added to tenant-user]
    F --> G[Sign in: tenantId added to access token]
    G --> H{Needs admin rights?}
    H -->|Yes| I[Existing admin adds user to tenant-admin]
    H -->|No| J[User Active]
    I --> J

    style A fill:#ff6b6b
    style J fill:#4ecdc4
    style E fill:#feca57
```

## 📈 Monitoring

### 📊 CloudWatch Dashboard

```typescript
// lib/stacks/monitoring-stack.ts
import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import { Construct } from 'constructs';

export interface MonitoringStackProps extends cdk.StackProps {
  userPool: cognito.UserPool;
  userClients: Record<string, cognito.UserPoolClient>;
}

export class MonitoringStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: MonitoringStackProps) {
    super(scope, id, props);
    const dashboard = new cloudwatch.Dashboard(this, 'AuthDashboard');

    Object.entries(props.userClients).forEach(([name, client]) => {
      // Cognito publishes these per pool AND client; both dimensions are needed
      const metric = (metricName: string, statistic: string) => new cloudwatch.Metric({
        namespace: 'AWS/Cognito',
        metricName,
        statistic,
        dimensionsMap: {
          UserPool: props.userPool.userPoolId,
          UserPoolClient: client.userPoolClientId,
        },
        period: cdk.Duration.minutes(5),
      });

      // Each attempt records 1 (success) or 0 (failure), so the number of
      // samples is the number of attempts
      const failedSignIns = new cloudwatch.MathExpression({
        label: 'Failed sign-ins',
        expression: 'attempts - successes',
        usingMetrics: {
          attempts: metric('SignInSuccesses', 'SampleCount'),
          successes: metric('SignInSuccesses', 'Sum'),
        },
        period: cdk.Duration.minutes(5),
      });

      dashboard.addWidgets(
        new cloudwatch.GraphWidget({
          title: `${name}: sign-ins`,
          width: 12,
          left: [metric('SignInSuccesses', 'Sum'), failedSignIns],
          right: [metric('SignInThrottles', 'Sum')],
        }),
        new cloudwatch.GraphWidget({
          title: `${name}: sign-ups`,
          width: 12,
          left: [metric('SignUpSuccesses', 'Sum')],
        }),
      );

      new cloudwatch.Alarm(this, `HighFailedSignIns-${name}`, {
        metric: failedSignIns,
        threshold: 100, // tune to your normal traffic
        evaluationPeriods: 2,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
    });
  }
}
```

Add an SNS action to the alarms to be notified. These metrics are totals; for who signed in and when, use the post-authentication log or CloudTrail.

### 🚀 CDK App

```typescript
#!/usr/bin/env node
// bin/auth-system.ts
import * as cdk from 'aws-cdk-lib';
import { authConfigs, Environment } from '../lib/config/auth-config';
import { ApiIntegrationStack } from '../lib/stacks/api-integration-stack';
import { CognitoStack } from '../lib/stacks/cognito-stack';
import { MonitoringStack } from '../lib/stacks/monitoring-stack';

const app = new cdk.App();
const environment: Environment = app.node.tryGetContext('environment') ?? 'development';
if (!(environment in authConfigs)) throw new Error(`Unknown environment: ${environment}`);

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION,
};

const { userPool, userClients } = new CognitoStack(app, 'CognitoStack', { env, environment });
new ApiIntegrationStack(app, 'ApiIntegrationStack', { env, userPool, userClients });
new MonitoringStack(app, 'MonitoringStack', { env, userPool, userClients });
```

## ✅ Pros and Cons Analysis

### 🎯 Single User Pool Approach

#### Pros:
- ✅ **No Double Billing**: Each person counts as one MAU
- ✅ **Simpler Management**: One place to manage all users
- ✅ **Easier Migration**: Move users between tenants without pool migration
- ✅ **Unified Analytics**: Single dashboard for all users
- ✅ **Shared Features**: SSO, MFA policies apply consistently
- ✅ **Better for SaaS**: Most SaaS applications use this pattern

#### Cons:
- ❌ **Limited Isolation**: Users share same pool
- ❌ **Shared Limits**: Rate limits apply to entire pool
- ❌ **Complex Permissions**: Need careful group/attribute management
- ❌ **Single Region**: Can't have regional isolation easily

### 🔄 Multiple User Pools Approach

#### Pros:
- ✅ **Strong Isolation**: Complete separation between tenants
- ✅ **Custom Policies**: Different password/MFA policies per tenant
- ✅ **Regional Deployment**: Can deploy pools in different regions
- ✅ **Contained Mistakes**: A bad setting affects one tenant
- ✅ **Compliance**: Easier to meet strict isolation requirements

#### Cons:
- ❌ **Possible Double Billing**: A person active in two pools counts as two MAUs
- ❌ **Complex Management**: Multiple pools to maintain
- ❌ **Difficult Migration**: Moving users between pools is complex
- ❌ **Operational Overhead**: More infrastructure to monitor
- ❌ **Code Complexity**: Application needs to handle multiple pools

## 📚 Integration Guide for Services

### 🔗 React Web Application

The app redirects to the Cognito sign-in page. That matters here: calling `signIn({ username, password })` directly returns an access token with only the `aws.cognito.signin.user.admin` scope, which the `api/read` check on `/protected` rejects.

```typescript
// Example: React app integration
import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signInWithRedirect } from 'aws-amplify/auth';

Amplify.configure({
  Auth: {
    Cognito: {
      userPoolId: 'us-east-1_xxxxx',
      userPoolClientId: 'xxxxx',
      loginWith: {
        oauth: {
          domain: 'auth.yourdomain.com',
          scopes: ['openid', 'email', 'profile', 'api/read', 'api/write'],
          redirectSignIn: ['http://localhost:3000/callback'],
          redirectSignOut: ['http://localhost:3000'],
          responseType: 'code',
        },
      },
    },
  },
});

// Sends the user to the Cognito sign-in page
export const startSignIn = () => signInWithRedirect();

export async function callProtectedApi() {
  const { tokens } = await fetchAuthSession(); // refreshes an expired token
  const response = await fetch('https://api.yourdomain.com/protected', {
    headers: { Authorization: `Bearer ${tokens?.accessToken}` },
  });
  if (!response.ok) throw new Error(`API returned ${response.status}`);
  return response.json();
}
```

## 🚀 Deployment

```bash
# Install dependencies
npm install

# Bootstrap CDK (first time only)
cdk bootstrap

# Synthesize CloudFormation templates
cdk synth

# Deploy to a development account first (Docker is not needed if esbuild is installed)
cdk deploy --all --context environment=development

# Review changes before touching production
cdk diff --context environment=production
```

## 📋 Summary and Best Practices

### 🎯 Key Takeaways

1. **Start with Single Pool**: Use single user pool with groups for most use cases
2. **Tenant Attribute**: Keep it read-only for app clients, and set it only after the email is verified
3. **Group-based RBAC**: Implement role-based access control with groups
4. **Lambda Triggers**: Only pre-token generation can change what a token contains
5. **Monitoring**: Cognito metrics need both the pool and the client dimension
6. **Security**: Require MFA in production, and enforce tenant isolation in every backend query

## 🎓 Further Learning

- **AWS Cognito**: [Amazon Cognito Documentation](https://docs.aws.amazon.com/cognito/)
- **OAuth 2.0**: [OAuth 2.0 Simplified](https://www.oauth.com/)
- **JWT**: [JWT.io](https://jwt.io/)
- **Multi-tenancy**: [AWS Multi-Tenant SaaS Guidance](https://aws.amazon.com/solutions/guidance/saas-identity-and-isolation-with-amazon-cognito-on-aws/)

## 🎯 Conclusion

Building a centralized user access control system with AWS Cognito provides a scalable, secure, and cost-effective solution for managing authentication and authorization across multiple services and applications.

By using AWS CDK with TypeScript, you can create infrastructure as code that's maintainable, testable, and easily adaptable to changing requirements. The single user pool with groups and custom attributes approach is a good default. Move a tenant to its own pool when it needs its own password policy, region or directory.

The stacks were synthesized for both environments and the trigger and authorizer logic was run locally with mocked AWS calls. They have not been deployed, so test sign-up, sign-in and each authorizer path in a dev account first.

**Key Benefits:**
- Centralized identity management
- Consistent authentication across services
- Fine-grained access control with RBAC
- Scalable to millions of users
- Built-in security features (MFA, threat protection)
- Easy integration with AWS services and third-party applications

---

**Related Posts:**
- [Deploying Hugging Face Models to AWS: A Complete Guide with CDK, SageMaker, and Lambda](/posts/deploying-huggingface-models-aws-cdk-sagemaker/)
- [Building Production Kubernetes Platform with AWS EKS and CDK](/posts/building-production-kubernetes-platform-aws-eks-cdk/)
- [Building Serverless URL Shortener with AWS CDK](/posts/building-serverless-url-shortener-aws-cdk/)
- [TypeScript Best Practices: A Comprehensive Guide to Type-Safe Development](/posts/typescript-best-practices-comprehensive-guide/)
