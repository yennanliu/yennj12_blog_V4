---
title: "AWS API Gateway: Complete Guide with Load Balancer Comparison, Microservices Architecture, and Java Implementation"
date: 2025-09-29T08:19:47+08:00
draft: false
description: "When AWS API Gateway beats a load balancer and when it does not: REST vs HTTP vs WebSocket APIs, Lambda and Spring Boot integration, caching and auth."
categories: ["all", "engineering", "architecture", "infrastructure"]
tags: ["Microservices", "Java", "Spring Boot", "REST API", "System Design", "Cloud Architecture", "Serverless", "AWS"]
authors: ["yen"]
readTime: "22 min"
---

> Versions, APIs and prices in this guide are as of 2025-09 (the post date); AWS services and SDKs change frequently — verify against the current docs.

## 🎯 Introduction

In modern distributed systems with dozens or hundreds of microservices, managing API traffic becomes increasingly complex. AWS API Gateway emerges as a critical component that acts as a single entry point for all client requests, solving major challenges in microservices architecture. This comprehensive guide explores API Gateway fundamentals, compares it with load balancers, and provides production-ready Java implementations.

API Gateway transforms chaotic microservices communication into organized, secure, and scalable architecture patterns that are essential for enterprise-grade applications.

## 🤔 Why API Gateway?

### 📊 Microservices Challenges Without API Gateway

```mermaid
graph TD
    subgraph "Without API Gateway - Chaos"
        C1[Mobile App] --> S1[User Service]
        C1 --> S2[Order Service]
        C1 --> S3[Payment Service]
        C1 --> S4[Inventory Service]

        C2[Web App] --> S1
        C2 --> S2
        C2 --> S3
        C2 --> S4

        C3[Partner API] --> S1
        C3 --> S2
        C3 --> S3
        C3 --> S4
    end

    subgraph "Problems"
        P1[Inconsistent Interfaces]
        P2[Increased Latency]
        P3[Security Concerns]
        P4[Traffic Spikes]
        P5[Cross-Cutting Logic Duplication]
    end

    style C1 fill:#ff6b6b
    style C2 fill:#ff6b6b
    style C3 fill:#ff6b6b
    style P1 fill:#e74c3c
    style P2 fill:#e74c3c
    style P3 fill:#e74c3c
    style P4 fill:#e74c3c
    style P5 fill:#e74c3c
```

When you have dozens or hundreds of microservices, exposing each one directly to clients leads to several critical problems:

#### 🔴 **Core Problems:**

1. **Inconsistent Interfaces**: Each service may have different authentication methods, response formats, and error handling
2. **Increased Latency**: Multiple round trips between client and services
3. **Security Concerns**: Each service needs its own security implementation
4. **Traffic Spikes**: Individual services can be overwhelmed without proper traffic management
5. **Cross-Cutting Logic Duplication**: Authentication, logging, rate limiting implemented multiple times

### ✅ API Gateway Solution

```mermaid
graph TD
    subgraph "With API Gateway - Organized"
        C1[Mobile App] --> AG[API Gateway]
        C2[Web App] --> AG
        C3[Partner API] --> AG

        AG --> S1[User Service]
        AG --> S2[Order Service]
        AG --> S3[Payment Service]
        AG --> S4[Inventory Service]
    end

    subgraph "API Gateway Features"
        F1[Single Entry Point]
        F2[Authentication & Authorization]
        F3[Rate Limiting & Throttling]
        F4[Request/Response Transformation]
        F5[Caching]
        F6[Monitoring & Analytics]
        F7[Usage Plans & API Keys]
        F8[Stages & Canary Releases]
    end

    AG -.-> F1
    AG -.-> F2
    AG -.-> F3
    AG -.-> F4
    AG -.-> F5
    AG -.-> F6
    AG -.-> F7
    AG -.-> F8

    style AG fill:#4ecdc4
    style F1 fill:#2ecc71
    style F2 fill:#2ecc71
    style F3 fill:#2ecc71
    style F4 fill:#2ecc71
    style F5 fill:#2ecc71
    style F6 fill:#2ecc71
    style F7 fill:#2ecc71
    style F8 fill:#2ecc71
```

An API Gateway acts as a **concierge desk** that checks and directs each request, solving microservices challenges by:

- **Single Entry Point**: Unified interface for all client interactions
- **Centralized Cross-Cutting Concerns**: Authentication, rate limiting, monitoring in one place
- **Smart Routing**: Path-based and method-based request routing
- **Performance Optimization**: Response caching per stage, and throttling that protects the backends

## 🏗️ AWS API Gateway Architecture

### 🔧 How API Gateway Works

```mermaid
sequenceDiagram
    participant C as Client
    participant AG as API Gateway
    participant Auth as Authentication
    participant Cache as Cache Layer
    participant S1 as User Service
    participant S2 as Order Service
    participant Mon as Monitoring

    C->>AG: HTTP Request
    AG->>Auth: Validate Token
    Auth-->>AG: Authentication Result

    alt Authenticated
        AG->>Cache: Check Cache
        alt Cache Miss
            AG->>S1: Route to User Service
            S1-->>AG: Response
            AG->>Cache: Store in Cache
        else Cache Hit
            Cache-->>AG: Cached Response
        end

        AG->>Mon: Log Request Metrics
        AG-->>C: HTTP Response
    else Not Authenticated
        AG-->>C: 401 Unauthorized
    end
```

### 📋 Core API Gateway Functions

1. **Request Handling**: Clients send all API requests to the gateway
2. **Routing**: Gateway inspects requests and routes to appropriate backend services
3. **Cross-Cutting Features**: Handles authentication, rate limiting, caching, logging

AWS API Gateway forwards each request to **one** integration. It does not combine responses from several services by itself; put a Lambda function or a small backend-for-frontend service behind it for that (section 5 below).

Two hard limits shape the design: the integration timeout is 29 seconds by default, and the payload limit is 10 MB. Longer work needs an asynchronous flow, and larger files should go to S3 through presigned URLs.

## ⚖️ API Gateway vs Load Balancer: Detailed Comparison

### 📊 Comprehensive Comparison Table

| Feature | Load Balancer | API Gateway |
|---------|---------------|-------------|
| **Primary Role** | Distribute traffic across multiple backend servers | Manage and route API requests from clients to services |
| **OSI Layer** | Network/Transport Layer (L4) or Application Layer (L7) | Application Layer (L7 only) |
| **Core Function** | Balances traffic for availability and fault tolerance | Routes, authenticates, throttles, transforms API requests |
| **HTTP API Understanding** | Only L7 load balancers understand HTTP | Built specifically for HTTP APIs |
| **Smart Routing** | L4: by connection. L7 (ALB): by path, host, header, method, query string | By path and method, with path variables and per-method settings |
| **Security Features** | TLS termination, security groups; ALB adds OIDC/Cognito login and WAF | IAM, Cognito and Lambda authorizers, throttling, request validation, CORS, WAF |
| **Aggregation/Orchestration** | ❌ No | ⚠️ Not built in on AWS: needs a Lambda function or BFF service behind it |
| **Request Transformation** | ❌ Limited | ✅ Request/response transformation |
| **Caching** | ❌ Basic (some L7 balancers) | ✅ Built-in response caching |
| **API Management** | ❌ No | ✅ Versioning, documentation, SDK generation |
| **Monitoring & Analytics** | Basic health checks | Detailed API metrics, usage analytics |
| **Example Tools** | AWS ELB, NGINX, HAProxy, Envoy | AWS API Gateway, Kong, Apigee, Zuul |

### 🚗 Analogy Comparison

```mermaid
graph TD
    subgraph "Load Balancer - Traffic Cop"
        LB[Load Balancer<br/>Traffic Cop] --> L1[Lane 1<br/>Server A]
        LB --> L2[Lane 2<br/>Server B]
        LB --> L3[Lane 3<br/>Server C]

        Note1[Distributes cars evenly<br/>across multiple lanes<br/>to prevent traffic jams]
    end

    subgraph "API Gateway - Concierge Desk"
        AG[API Gateway<br/>Concierge] --> Check[Check ID<br/>Authentication]
        Check --> Route[Decide Service<br/>Smart Routing]
        Route --> Transform[Modify Request<br/>Transformation]
        Transform --> Track[Track Usage<br/>Analytics]

        Note2[Authenticates requests<br/>Routes intelligently<br/>Transforms data<br/>Monitors usage]
    end

    style LB fill:#3498db
    style AG fill:#e74c3c
    style Note1 fill:#f39c12
    style Note2 fill:#f39c12
```

### 🎯 When to Use What

#### ✅ **Use Load Balancer When:**
- Simple traffic distribution across identical servers
- High-performance, low-latency requirements
- Handling non-HTTP protocols (TCP, UDP)
- Basic high availability and fault tolerance
- Cost-sensitive scenarios (simpler = cheaper)

#### ✅ **Use API Gateway When:**
- Managing multiple microservices
- Need centralized authentication/authorization
- Require request/response transformation
- API versioning and documentation needed
- Rate limiting and throttling required
- Detailed API analytics and monitoring needed

#### ✅ **Use Both Together:**
Most enterprise architectures use **both** - API Gateway for API management and Load Balancer for traffic distribution behind the gateway.

## 🛠️ AWS API Gateway Implementation

### 1. Java SDK Integration

**Maven Dependencies:**

```xml
<dependencies>
    <!-- AWS SDK for API Gateway -->
    <dependency>
        <groupId>software.amazon.awssdk</groupId>
        <artifactId>apigateway</artifactId>
        <version>2.34.0</version>
    </dependency>

    <!-- AWS SDK for CloudWatch (for the metrics service) -->
    <dependency>
        <groupId>software.amazon.awssdk</groupId>
        <artifactId>cloudwatch</artifactId>
        <version>2.34.0</version>
    </dependency>

    <!-- Spring Boot for API development -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <!-- Caching and rate limiting -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-data-redis</artifactId>
    </dependency>

    <!-- Circuit breaker and retry annotations (Spring Boot 3; they need AOP) -->
    <dependency>
        <groupId>io.github.resilience4j</groupId>
        <artifactId>resilience4j-spring-boot3</artifactId>
        <version>2.3.0</version>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-aop</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-actuator</artifactId>
    </dependency>

    <!-- For the Lambda authorizer (package it separately from the Spring application) -->
    <dependency>
        <groupId>com.amazonaws</groupId>
        <artifactId>aws-lambda-java-core</artifactId>
        <version>1.3.0</version>
    </dependency>
    <dependency>
        <groupId>com.amazonaws</groupId>
        <artifactId>aws-lambda-java-events</artifactId>
        <version>3.16.1</version>
    </dependency>
    <dependency>
        <groupId>com.auth0</groupId>
        <artifactId>java-jwt</artifactId>
        <version>4.5.0</version>
    </dependency>

    <!-- JSON processing -->
    <dependency>
        <groupId>com.fasterxml.jackson.core</groupId>
        <artifactId>jackson-databind</artifactId>
    </dependency>

    <!-- Validation -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-validation</artifactId>
    </dependency>
</dependencies>
```

### 2. API Gateway Configuration Service

The backends in this example are private, so the integrations go through a **VPC Link**. For a REST API that is a link to an internal Network Load Balancer. One NLB can serve all four services: forward its listener to an internal ALB, and let the ALB route by host name. With a VPC Link, the host in the integration URI is not resolved; it only becomes the `Host` header that the ALB rules match on.

```java
@Service
@Slf4j
public class ApiGatewayService {

    private final ApiGatewayClient apiGatewayClient;
    private final String region;
    private final String vpcLinkId;

    public ApiGatewayService(@Value("${aws.region}") String region,
                           @Value("${aws.apigateway.vpc-link-id}") String vpcLinkId) {
        this.region = region;
        this.vpcLinkId = vpcLinkId;
        this.apiGatewayClient = ApiGatewayClient.builder()
            .region(Region.of(region))
            .build();
    }

    public String createRestApi(String apiName, String description) {
        try {
            CreateRestApiRequest request = CreateRestApiRequest.builder()
                .name(apiName)
                .description(description)
                .endpointConfiguration(EndpointConfiguration.builder()
                    .types(EndpointType.REGIONAL)
                    .build())
                // No resource policy. One that allows Principal "*" can only loosen access; use a
                // policy to restrict callers, for example to a VPC endpoint or an IP range
                .build();

            CreateRestApiResponse response = apiGatewayClient.createRestApi(request);
            String restApiId = response.id();

            log.info("Created REST API: {} with ID: {}", apiName, restApiId);
            return restApiId;

        } catch (Exception e) {
            log.error("Failed to create REST API: {}", apiName, e);
            throw new RuntimeException("API creation failed", e);
        }
    }

    public String createResource(String restApiId, String parentId, String pathPart) {
        try {
            CreateResourceRequest request = CreateResourceRequest.builder()
                .restApiId(restApiId)
                .parentId(parentId)
                .pathPart(pathPart)
                .build();

            CreateResourceResponse response = apiGatewayClient.createResource(request);
            String resourceId = response.id();

            log.info("Created resource: {} under parent: {}", pathPart, parentId);
            return resourceId;

        } catch (Exception e) {
            log.error("Failed to create resource: {}", pathPart, e);
            throw new RuntimeException("Resource creation failed", e);
        }
    }

    private static final Pattern PATH_VARIABLE = Pattern.compile("\\{(\\w+)}");

    public void createMethod(String restApiId, String resourceId, String httpMethod,
                           boolean requireAuth, String integrationUri) {
        try {
            // Every {variable} in the URI must be declared on the method and mapped to the integration
            Map<String, Boolean> methodParameters = new HashMap<>();
            Map<String, String> integrationParameters = new HashMap<>();
            PATH_VARIABLE.matcher(integrationUri).results().map(m -> m.group(1)).forEach(name -> {
                methodParameters.put("method.request.path." + name, true);
                integrationParameters.put("integration.request.path." + name, "method.request.path." + name);
            });

            apiGatewayClient.putMethod(PutMethodRequest.builder()
                .restApiId(restApiId)
                .resourceId(resourceId)
                .httpMethod(httpMethod)
                .authorizationType(requireAuth ? "AWS_IAM" : "NONE")
                .apiKeyRequired(true)  // Usage plans only meter requests that carry an API key
                .requestParameters(methodParameters)
                .build());

            apiGatewayClient.putIntegration(PutIntegrationRequest.builder()
                .restApiId(restApiId)
                .resourceId(resourceId)
                .httpMethod(httpMethod)
                .type(IntegrationType.HTTP_PROXY)
                .integrationHttpMethod(httpMethod)  // The backend sees the method the client used
                .connectionType(ConnectionType.VPC_LINK)
                .connectionId(vpcLinkId)
                .uri(integrationUri)
                .requestParameters(integrationParameters)
                .build());

            // A proxy integration returns the backend's status, headers and body unchanged, so there is
            // no method response to define here. CORS headers must come from the backend

            log.info("Created method {} for resource {}", httpMethod, resourceId);

        } catch (Exception e) {
            log.error("Failed to create method: {} for resource: {}", httpMethod, resourceId, e);
            throw new RuntimeException("Method creation failed", e);
        }
    }

    public String getRootResourceId(String restApiId) {
        return apiGatewayClient.getResources(r -> r.restApiId(restApiId)).items().stream()
            .filter(resource -> "/".equals(resource.path()))
            .findFirst()
            .map(Resource::id)
            .orElseThrow(() -> new IllegalStateException("Root resource not found"));
    }

    public String deployApi(String restApiId, String stageName, String description) {
        try {
            CreateDeploymentRequest request = CreateDeploymentRequest.builder()
                .restApiId(restApiId)
                .stageName(stageName)
                .description(description)
                .build();

            apiGatewayClient.createDeployment(request);

            String invokeUrl = String.format("https://%s.execute-api.%s.amazonaws.com/%s",
                restApiId, region, stageName);

            log.info("Deployed API to stage: {} with URL: {}", stageName, invokeUrl);
            return invokeUrl;

        } catch (Exception e) {
            log.error("Failed to deploy API: {}", restApiId, e);
            throw new RuntimeException("API deployment failed", e);
        }
    }

    public String createUsagePlan(String restApiId, String planName, String stageName,
                              int throttleRate, int throttleBurst, int quotaLimit) {
        try {
            CreateUsagePlanRequest request = CreateUsagePlanRequest.builder()
                .name(planName)
                .description("Usage plan for " + planName)
                .apiStages(ApiStage.builder()
                    .apiId(restApiId)
                    .stage(stageName)
                    .build())
                .throttle(ThrottleSettings.builder()
                    .rateLimit((double) throttleRate)
                    .burstLimit(throttleBurst)
                    .build())
                .quota(QuotaSettings.builder()
                    .limit(quotaLimit)
                    .period(QuotaPeriodType.DAY)
                    .build())
                .build();

            CreateUsagePlanResponse response = apiGatewayClient.createUsagePlan(request);

            log.info("Created usage plan: {} with ID: {}", planName, response.id());
            return response.id();

        } catch (Exception e) {
            log.error("Failed to create usage plan: {}", planName, e);
            throw new RuntimeException("Usage plan creation failed", e);
        }
    }

    // A usage plan has no effect until a client's API key is attached to it.
    // An API key identifies a client for quotas; it is not authentication
    public String createClientKey(String usagePlanId, String clientName) {
        CreateApiKeyResponse key = apiGatewayClient.createApiKey(r -> r.name(clientName).enabled(true));
        apiGatewayClient.createUsagePlanKey(r -> r
            .usagePlanId(usagePlanId)
            .keyId(key.id())
            .keyType("API_KEY"));
        return key.id();
    }

    public void cleanup(String restApiId) {
        try {
            DeleteRestApiRequest request = DeleteRestApiRequest.builder()
                .restApiId(restApiId)
                .build();

            apiGatewayClient.deleteRestApi(request);
            log.info("Deleted REST API: {}", restApiId);

        } catch (Exception e) {
            log.error("Failed to delete REST API: {}", restApiId, e);
        }
    }
}
```

### 3. Complete Microservices Setup with API Gateway

This creates real infrastructure, so run it once from an admin tool or a deployment job. Do not put it behind a web endpoint. In production you would normally describe the same API in CDK, CloudFormation or Terraform.

```java
@Component
@Slf4j
public class EcommerceApiSetup {

    private final ApiGatewayService apiGatewayService;

    public EcommerceApiSetup(ApiGatewayService apiGatewayService) {
        this.apiGatewayService = apiGatewayService;
    }

    /** Returns the invoke URL of the new stage. */
    public String setupCompleteApi() {
        // 1. Create REST API
        String restApiId = apiGatewayService.createRestApi(
            "E-commerce-API",
            "Complete e-commerce microservices API"
        );

        // 2. Setup API resources and methods
        setupEcommerceApi(restApiId, apiGatewayService.getRootResourceId(restApiId));

        // 3. Deploy to stage. Methods added later need another deployment
        String invokeUrl = apiGatewayService.deployApi(restApiId, "prod", "Production deployment");

        // 4. Create usage plans
        setupUsagePlans(restApiId);

        return invokeUrl;
    }

    private void setupEcommerceApi(String restApiId, String rootResourceId) {
        // Users resource
        String usersResourceId = apiGatewayService.createResource(restApiId, rootResourceId, "users");
        apiGatewayService.createMethod(restApiId, usersResourceId, "GET", true,
            "http://user-service.internal:8080/users");
        apiGatewayService.createMethod(restApiId, usersResourceId, "POST", true,
            "http://user-service.internal:8080/users");

        // User by ID resource
        String userByIdResourceId = apiGatewayService.createResource(restApiId, usersResourceId, "{id}");
        apiGatewayService.createMethod(restApiId, userByIdResourceId, "GET", true,
            "http://user-service.internal:8080/users/{id}");
        apiGatewayService.createMethod(restApiId, userByIdResourceId, "PUT", true,
            "http://user-service.internal:8080/users/{id}");
        apiGatewayService.createMethod(restApiId, userByIdResourceId, "DELETE", true,
            "http://user-service.internal:8080/users/{id}");

        // Orders resource
        String ordersResourceId = apiGatewayService.createResource(restApiId, rootResourceId, "orders");
        apiGatewayService.createMethod(restApiId, ordersResourceId, "GET", true,
            "http://order-service.internal:8080/orders");
        apiGatewayService.createMethod(restApiId, ordersResourceId, "POST", true,
            "http://order-service.internal:8080/orders");

        // Products resource
        String productsResourceId = apiGatewayService.createResource(restApiId, rootResourceId, "products");
        apiGatewayService.createMethod(restApiId, productsResourceId, "GET", false,
            "http://product-service.internal:8080/products");

        // Payments resource
        String paymentsResourceId = apiGatewayService.createResource(restApiId, rootResourceId, "payments");
        apiGatewayService.createMethod(restApiId, paymentsResourceId, "POST", true,
            "http://payment-service.internal:8080/payments");

        log.info("E-commerce API resources setup completed");
    }

    private void setupUsagePlans(String restApiId) {
        // Basic plan
        String basicPlanId = apiGatewayService.createUsagePlan(restApiId, "BasicPlan", "prod",
            100, 200, 10000); // 100 req/sec, burst 200, 10k daily quota
        apiGatewayService.createClientKey(basicPlanId, "client-1");

        // Premium plan
        String premiumPlanId = apiGatewayService.createUsagePlan(restApiId, "PremiumPlan", "prod",
            1000, 2000, 100000); // 1000 req/sec, burst 2000, 100k daily quota
        apiGatewayService.createClientKey(premiumPlanId, "client-2");

        log.info("Usage plans setup completed");
    }
}
```

### 4. Custom Authorizer Implementation

This Lambda function is an alternative to the IAM authorization above, for clients that send a JWT. It is written for an authorizer of type `REQUEST`. API Gateway caches the returned policy, so the policy covers the whole stage: a policy for only the current method would deny the client's next call to another path until the cache entry expires.

```java
public class ApiGatewayCustomAuthorizer
        implements RequestHandler<APIGatewayCustomAuthorizerEvent, IamPolicyResponse> {

    private final JWTVerifier jwtVerifier = JWT.require(Algorithm.HMAC256(System.getenv("JWT_SECRET")))
        .withIssuer("your-app")
        .withClaimPresence("sub")
        .build();
    private final UserService userService = new UserService();

    @Override
    public IamPolicyResponse handleRequest(APIGatewayCustomAuthorizerEvent input, Context context) {
        DecodedJWT jwt;
        try {
            jwt = jwtVerifier.verify(extractToken(input));
        } catch (JWTVerificationException e) {
            context.getLogger().log("JWT verification failed: " + e.getMessage());
            // API Gateway turns exactly this message into a 401; any other error becomes a 500
            throw new RuntimeException("Unauthorized");
        }

        String userId = jwt.getSubject();
        // arn:aws:execute-api:region:account:apiId/stage/METHOD/path -> .../apiId/stage/*
        String[] arnParts = input.getMethodArn().split("/");
        String stageArn = arnParts[0] + "/" + arnParts[1] + "/*";

        return IamPolicyResponse.builder()
            .withPrincipalId(userId)
            .withPolicyDocument(IamPolicyResponse.PolicyDocument.builder()
                .withVersion(IamPolicyResponse.VERSION_2012_10_17)
                .withStatement(List.of(userService.isUserActive(userId)
                    ? IamPolicyResponse.allowStatement(stageArn)
                    : IamPolicyResponse.denyStatement(stageArn)))  // 403
                .build())
            .withContext(Map.of("userId", userId))  // Available to the backend mapping
            .build();
    }

    // Header only: a token in the query string ends up in access logs and browser history
    private String extractToken(APIGatewayCustomAuthorizerEvent input) {
        Map<String, String> headers = input.getHeaders() == null ? Map.of() : input.getHeaders();
        return headers.entrySet().stream()
            .filter(h -> h.getKey().equalsIgnoreCase("Authorization"))
            .map(Map.Entry::getValue)
            .filter(value -> value.startsWith("Bearer "))
            .map(value -> value.substring(7))
            .findFirst()
            .orElse("");  // Fails verification, so the caller gets a 401
    }

    // Mock user service
    private static class UserService {
        public boolean isUserActive(String userId) {
            // In real implementation, check database
            return userId != null && !userId.isEmpty();
        }
    }
}
```

### 5. Response Aggregation Service

This service runs behind the gateway, as the backend-for-frontend that API Gateway itself does not provide. The remote calls live in a separate bean: Spring applies `@CircuitBreaker` and `@Retry` through a proxy, so the annotations do nothing on private methods or on calls inside the same class.

```java
@Service
@Slf4j
public class DownstreamClients {

    private final RestTemplate restTemplate;

    public DownstreamClients(RestTemplateBuilder builder) {
        this.restTemplate = builder
            .connectTimeout(Duration.ofSeconds(1))
            .readTimeout(Duration.ofSeconds(2))  // Without a timeout, a slow service blocks the caller
            .build();
    }

    // UserProfile, Order and the other data classes are nested in ResponseAggregationService below.
    // Retry is the outer layer and the circuit breaker the inner one (the Resilience4j default),
    // so the fallback belongs on @Retry. On @CircuitBreaker it would hide the failure from the retry.
    // A fallback returns null, meaning "unavailable". Do not invent a user, a price or a stock level
    @Retry(name = "user-service", fallbackMethod = "unavailable")
    @CircuitBreaker(name = "user-service")
    public UserProfile userProfile(String userId) {
        return restTemplate.getForObject("http://user-service/users/{id}", UserProfile.class, userId);
    }

    @Retry(name = "order-service", fallbackMethod = "unavailableList")
    @CircuitBreaker(name = "order-service")
    public List<Order> userOrders(String userId) {
        return List.of(restTemplate.getForObject("http://order-service/orders?userId={id}", Order[].class, userId));
    }

    @Retry(name = "preference-service", fallbackMethod = "noPreferences")
    @CircuitBreaker(name = "preference-service")
    public UserPreferences userPreferences(String userId) {
        return restTemplate.getForObject("http://preference-service/preferences/{id}", UserPreferences.class, userId);
    }

    @Retry(name = "recommendation-service", fallbackMethod = "noRecommendations")
    @CircuitBreaker(name = "recommendation-service")
    public List<Recommendation> recommendations(String userId) {
        return List.of(restTemplate.getForObject(
            "http://recommendation-service/recommendations/{id}", Recommendation[].class, userId));
    }

    // product(), reviews(), inventory() and price() follow the same pattern

    // A fallback has the same parameters plus the exception, and the same return type
    private UserProfile unavailable(String userId, Exception e) {
        log.warn("user-service unavailable for {}", userId, e);
        return null;
    }

    private List<Order> unavailableList(String userId, Exception e) {
        log.warn("order-service unavailable for {}", userId, e);
        return null;
    }

    private UserPreferences noPreferences(String userId, Exception e) {
        log.warn("preference-service unavailable for {}", userId, e);
        return null;
    }

    private List<Recommendation> noRecommendations(String userId, Exception e) {
        log.warn("recommendation-service unavailable for {}", userId, e);
        return null;
    }
}

@Service
@Slf4j
public class ResponseAggregationService {

    private final DownstreamClients clients;
    private final RedisTemplate<String, Object> redisTemplate;
    private final MeterRegistry meterRegistry;
    private final Executor ioExecutor;  // Blocking calls do not belong on the common pool

    public ResponseAggregationService(DownstreamClients clients,
                                    RedisTemplate<String, Object> redisTemplate,
                                    MeterRegistry meterRegistry,
                                    @Qualifier("ioExecutor") Executor ioExecutor) {
        this.clients = clients;
        this.redisTemplate = redisTemplate;
        this.meterRegistry = meterRegistry;
        this.ioExecutor = ioExecutor;
    }

    // Aggregate user profile with orders, preferences and recommendations.
    // getProductAggregate(productId) has the same shape with the four product calls
    public CompletableFuture<UserProfileAggregate> getUserProfileAggregate(String userId) {
        // Check cache first
        String cacheKey = "user_profile_aggregate:" + userId;
        UserProfileAggregate cached = (UserProfileAggregate) redisTemplate.opsForValue().get(cacheKey);

        if (cached != null) {
            meterRegistry.counter("api_gateway.aggregation.cache_hit").increment();
            return CompletableFuture.completedFuture(cached);
        }
        meterRegistry.counter("api_gateway.aggregation.cache_miss").increment();

        Timer.Sample sample = Timer.start(meterRegistry);

        // Parallel calls to multiple services
        CompletableFuture<UserProfile> profile = async(() -> clients.userProfile(userId));
        CompletableFuture<List<Order>> orders = async(() -> clients.userOrders(userId));
        CompletableFuture<UserPreferences> preferences = async(() -> clients.userPreferences(userId));
        CompletableFuture<List<Recommendation>> recommendations = async(() -> clients.recommendations(userId));

        return CompletableFuture.allOf(profile, orders, preferences, recommendations)
            .thenApply(v -> {
                UserProfileAggregate aggregate = new UserProfileAggregate();
                aggregate.setUserProfile(profile.join());
                aggregate.setRecentOrders(orders.join());
                aggregate.setPreferences(preferences.join());
                aggregate.setRecommendations(recommendations.join());
                aggregate.setAggregatedAt(Instant.now());

                // Cache for 5 minutes, but only a complete answer: caching a partial one
                // would keep showing the outage after the service has recovered
                boolean complete = profile.join() != null && orders.join() != null
                    && preferences.join() != null && recommendations.join() != null;
                if (complete) {
                    redisTemplate.opsForValue().set(cacheKey, aggregate, Duration.ofMinutes(5));
                }
                return aggregate;
            })
            // Stop the timer when the calls are done, not when this method returns
            .whenComplete((result, error) -> sample.stop(Timer.builder("api_gateway.aggregation.duration")
                .tag("operation", "user_profile")
                .register(meterRegistry)));
    }

    private <T> CompletableFuture<T> async(Supplier<T> call) {
        return CompletableFuture.supplyAsync(call, ioExecutor);
    }

    // Aggregate response classes
    public static class UserProfileAggregate {
        private UserProfile userProfile;
        private List<Order> recentOrders;
        private UserPreferences preferences;
        private List<Recommendation> recommendations;
        private Instant aggregatedAt;

        // Constructors, getters, setters
        public UserProfileAggregate() {}

        public UserProfile getUserProfile() { return userProfile; }
        public void setUserProfile(UserProfile userProfile) { this.userProfile = userProfile; }
        public List<Order> getRecentOrders() { return recentOrders; }
        public void setRecentOrders(List<Order> recentOrders) { this.recentOrders = recentOrders; }
        public UserPreferences getPreferences() { return preferences; }
        public void setPreferences(UserPreferences preferences) { this.preferences = preferences; }
        public List<Recommendation> getRecommendations() { return recommendations; }
        public void setRecommendations(List<Recommendation> recommendations) { this.recommendations = recommendations; }
        public Instant getAggregatedAt() { return aggregatedAt; }
        public void setAggregatedAt(Instant aggregatedAt) { this.aggregatedAt = aggregatedAt; }
    }

    public static class ProductAggregate {
        private Product product;
        private List<Review> reviews;
        private InventoryStatus inventoryStatus;
        private PriceInfo priceInfo;
        private Instant aggregatedAt;

        // Constructors, getters, setters
        public ProductAggregate() {}

        public Product getProduct() { return product; }
        public void setProduct(Product product) { this.product = product; }
        public List<Review> getReviews() { return reviews; }
        public void setReviews(List<Review> reviews) { this.reviews = reviews; }
        public InventoryStatus getInventoryStatus() { return inventoryStatus; }
        public void setInventoryStatus(InventoryStatus inventoryStatus) { this.inventoryStatus = inventoryStatus; }
        public PriceInfo getPriceInfo() { return priceInfo; }
        public void setPriceInfo(PriceInfo priceInfo) { this.priceInfo = priceInfo; }
        public Instant getAggregatedAt() { return aggregatedAt; }
        public void setAggregatedAt(Instant aggregatedAt) { this.aggregatedAt = aggregatedAt; }
    }

    // Supporting data classes
    public static class UserProfile {
        private String userId;
        private String name;
        private String email;
        private boolean isPremium;

        public UserProfile() {}
        public UserProfile(String userId, String name, String email, boolean isPremium) {
            this.userId = userId;
            this.name = name;
            this.email = email;
            this.isPremium = isPremium;
        }

        // Getters and setters
        public String getUserId() { return userId; }
        public void setUserId(String userId) { this.userId = userId; }
        public String getName() { return name; }
        public void setName(String name) { this.name = name; }
        public String getEmail() { return email; }
        public void setEmail(String email) { this.email = email; }
        public boolean isPremium() { return isPremium; }
        public void setPremium(boolean premium) { isPremium = premium; }
    }

    public static class Order {
        private String orderId;
        private String status;
        private BigDecimal total;
        private Instant createdAt;

        // Constructors, getters, setters
        public Order() {}
        public String getOrderId() { return orderId; }
        public void setOrderId(String orderId) { this.orderId = orderId; }
        public String getStatus() { return status; }
        public void setStatus(String status) { this.status = status; }
        public BigDecimal getTotal() { return total; }
        public void setTotal(BigDecimal total) { this.total = total; }
        public Instant getCreatedAt() { return createdAt; }
        public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
    }

    public static class UserPreferences {
        private String userId;
        private Map<String, Object> preferences;

        public UserPreferences() { this.preferences = new HashMap<>(); }
        public UserPreferences(String userId, Map<String, Object> preferences) {
            this.userId = userId;
            this.preferences = preferences;
        }

        // Getters and setters
        public String getUserId() { return userId; }
        public void setUserId(String userId) { this.userId = userId; }
        public Map<String, Object> getPreferences() { return preferences; }
        public void setPreferences(Map<String, Object> preferences) { this.preferences = preferences; }
    }

    public static class Recommendation {
        private String productId;
        private String title;
        private double score;

        // Constructors, getters, setters
        public Recommendation() {}
        public String getProductId() { return productId; }
        public void setProductId(String productId) { this.productId = productId; }
        public String getTitle() { return title; }
        public void setTitle(String title) { this.title = title; }
        public double getScore() { return score; }
        public void setScore(double score) { this.score = score; }
    }

    public static class Product {
        private String productId;
        private String name;
        private String description;
        private BigDecimal price;
        private boolean available;

        public Product() {}
        public Product(String productId, String name, String description, BigDecimal price, boolean available) {
            this.productId = productId;
            this.name = name;
            this.description = description;
            this.price = price;
            this.available = available;
        }

        // Getters and setters
        public String getProductId() { return productId; }
        public void setProductId(String productId) { this.productId = productId; }
        public String getName() { return name; }
        public void setName(String name) { this.name = name; }
        public String getDescription() { return description; }
        public void setDescription(String description) { this.description = description; }
        public BigDecimal getPrice() { return price; }
        public void setPrice(BigDecimal price) { this.price = price; }
        public boolean isAvailable() { return available; }
        public void setAvailable(boolean available) { this.available = available; }
    }

    public static class Review {
        private String reviewId;
        private String productId;
        private int rating;
        private String comment;

        // Constructors, getters, setters
        public Review() {}
        public String getReviewId() { return reviewId; }
        public void setReviewId(String reviewId) { this.reviewId = reviewId; }
        public String getProductId() { return productId; }
        public void setProductId(String productId) { this.productId = productId; }
        public int getRating() { return rating; }
        public void setRating(int rating) { this.rating = rating; }
        public String getComment() { return comment; }
        public void setComment(String comment) { this.comment = comment; }
    }

    public static class InventoryStatus {
        private String productId;
        private int quantity;
        private boolean inStock;

        public InventoryStatus() {}
        public InventoryStatus(String productId, int quantity, boolean inStock) {
            this.productId = productId;
            this.quantity = quantity;
            this.inStock = inStock;
        }

        // Getters and setters
        public String getProductId() { return productId; }
        public void setProductId(String productId) { this.productId = productId; }
        public int getQuantity() { return quantity; }
        public void setQuantity(int quantity) { this.quantity = quantity; }
        public boolean isInStock() { return inStock; }
        public void setInStock(boolean inStock) { this.inStock = inStock; }
    }

    public static class PriceInfo {
        private String productId;
        private BigDecimal currentPrice;
        private BigDecimal discountPrice;

        public PriceInfo() {}
        public PriceInfo(String productId, BigDecimal currentPrice, BigDecimal discountPrice) {
            this.productId = productId;
            this.currentPrice = currentPrice;
            this.discountPrice = discountPrice;
        }

        // Getters and setters
        public String getProductId() { return productId; }
        public void setProductId(String productId) { this.productId = productId; }
        public BigDecimal getCurrentPrice() { return currentPrice; }
        public void setCurrentPrice(BigDecimal currentPrice) { this.currentPrice = currentPrice; }
        public BigDecimal getDiscountPrice() { return discountPrice; }
        public void setDiscountPrice(BigDecimal discountPrice) { this.discountPrice = discountPrice; }
    }
}
```

## 📊 Monitoring and Analytics

### 1. API Gateway Metrics Service

REST API metrics are published per API (dimension `ApiName`, which is the API's **name**, not its ID) and per stage (`ApiName` plus `Stage`). A query without dimensions returns nothing. There is no throttle metric: throttled requests get a 429 and are counted in `4XXError`, so use access logs to tell them apart.

```java
@Service
@Slf4j
public class ApiGatewayMetricsService {

    private final CloudWatchClient cloudWatchClient;
    private final String apiName;
    private final String stage;

    // Latest values. Each gauge is registered once and reads from this map
    private final Map<String, Double> latest = new ConcurrentHashMap<>();

    public ApiGatewayMetricsService(MeterRegistry meterRegistry,
                                    CloudWatchClient cloudWatchClient,
                                    @Value("${aws.apigateway.api-name}") String apiName,
                                    @Value("${aws.apigateway.stage}") String stage) {
        this.cloudWatchClient = cloudWatchClient;
        this.apiName = apiName;
        this.stage = stage;

        for (String metric : List.of("Count", "Latency", "IntegrationLatency",
                                     "4XXError", "5XXError", "CacheHitCount", "CacheMissCount")) {
            latest.put(metric, 0.0);
            Gauge.builder("api_gateway." + metric.toLowerCase(), latest, values -> values.get(metric))
                .tag("api", apiName)
                .tag("stage", stage)
                .register(meterRegistry);
        }
    }

    @Scheduled(fixedRate = 300000) // Every 5 minutes, the same as the CloudWatch period
    public void collectApiGatewayMetrics() {
        latest.replaceAll((metric, previous) -> {
            try {
                return fetch(metric);
            } catch (Exception e) {
                log.error("Failed to collect API Gateway metric {}", metric, e);
                return previous;
            }
        });
    }

    private double fetch(String metric) {
        // Latency metrics are averaged; the others are summed over the period
        Statistic statistic = metric.endsWith("Latency") ? Statistic.AVERAGE : Statistic.SUM;

        return cloudWatchClient.getMetricStatistics(GetMetricStatisticsRequest.builder()
                .namespace("AWS/ApiGateway")
                .metricName(metric)
                .dimensions(
                    Dimension.builder().name("ApiName").value(apiName).build(),
                    Dimension.builder().name("Stage").value(stage).build())
                .startTime(Instant.now().minus(Duration.ofMinutes(10)))
                .endTime(Instant.now())
                .period(300) // 5 minutes
                .statistics(statistic)
                .build())
            .datapoints().stream()
            .max(Comparator.comparing(Datapoint::timestamp))
            .map(dp -> statistic == Statistic.SUM ? dp.sum() : dp.average())
            .orElse(0.0);
    }

    public ApiGatewayHealthSummary getHealthSummary() {
        double requests = latest.get("Count");
        double errors5xx = latest.get("5XXError");
        double hits = latest.get("CacheHitCount");
        double lookups = hits + latest.get("CacheMissCount");

        // Illustrative thresholds: set them from your own SLO
        boolean healthy = latest.get("Latency") < 1000 && (requests == 0 || errors5xx / requests < 0.01);

        return new ApiGatewayHealthSummary(
            healthy,
            latest.get("Latency"),
            latest.get("4XXError").longValue(),
            (long) errors5xx,
            lookups > 0 ? hits / lookups : 0.0,
            Instant.now()
        );
    }

    public static class ApiGatewayHealthSummary {
        private final boolean healthy;
        private final double averageLatency;
        private final long error4xxCount;
        private final long error5xxCount;
        private final double cacheHitRatio;
        private final Instant timestamp;

        public ApiGatewayHealthSummary(boolean healthy, double averageLatency, long error4xxCount,
                                     long error5xxCount, double cacheHitRatio, Instant timestamp) {
            this.healthy = healthy;
            this.averageLatency = averageLatency;
            this.error4xxCount = error4xxCount;
            this.error5xxCount = error5xxCount;
            this.cacheHitRatio = cacheHitRatio;
            this.timestamp = timestamp;
        }

        // Getters
        public boolean isHealthy() { return healthy; }
        public double getAverageLatency() { return averageLatency; }
        public long getError4xxCount() { return error4xxCount; }
        public long getError5xxCount() { return error5xxCount; }
        public double getCacheHitRatio() { return cacheHitRatio; }
        public Instant getTimestamp() { return timestamp; }

        @Override
        public String toString() {
            return String.format(
                "ApiGatewayHealth{healthy=%s, latency=%.2fms, 4xx=%d, 5xx=%d, cache=%.2f%%}",
                healthy, averageLatency, error4xxCount, error5xxCount, cacheHitRatio * 100
            );
        }
    }
}
```

## 🔐 Security Best Practices

### 1. API Security Configuration

These controls are settings on the API itself. Nothing in the Spring application's `application.yml` turns them on.

| Control | Where it is set |
|---|---|
| Authentication | `authorizationType` on each method: `AWS_IAM`, `COGNITO_USER_POOLS` or `CUSTOM` (Lambda authorizer) |
| API keys and quotas | `apiKeyRequired` on the method, plus a usage plan with the key attached |
| Throttling for everyone | Stage method settings `throttling/rateLimit` and `throttling/burstLimit` |
| Request validation | `CreateRequestValidator`, referenced by the method together with a JSON Schema model |
| CORS | An `OPTIONS` method (`MOCK` integration) for the preflight; with proxy integrations, the backend adds the headers to its own responses. List exact origins, not `*` |
| Minimum TLS 1.2 | `securityPolicy: TLS_1_2` on a custom domain name with an ACM certificate |
| WAF | Associate a regional web ACL with the stage ARN |
| Private backends | VPC Link, and backend security groups that only admit the load balancer |

### 2. Security Interceptor

Prefer the gateway controls above. An interceptor in the backend is a second layer, and the place for rules that need application data. The interceptor only runs after a `WebMvcConfigurer` registers it.

```java
@Configuration
public class WebConfig implements WebMvcConfigurer {

    private final ApiGatewaySecurityInterceptor securityInterceptor;

    public WebConfig(ApiGatewaySecurityInterceptor securityInterceptor) {
        this.securityInterceptor = securityInterceptor;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(securityInterceptor).excludePathPatterns("/actuator/health");
    }
}

@Component
@Slf4j
public class ApiGatewaySecurityInterceptor implements HandlerInterceptor {

    private final ApiKeyValidator apiKeyValidator;
    private final RateLimitService rateLimitService;
    private final MeterRegistry meterRegistry;
    private final ObjectMapper objectMapper;

    public ApiGatewaySecurityInterceptor(ApiKeyValidator apiKeyValidator,
                                       RateLimitService rateLimitService,
                                       MeterRegistry meterRegistry,
                                       ObjectMapper objectMapper) {
        this.apiKeyValidator = apiKeyValidator;
        this.rateLimitService = rateLimitService;
        this.meterRegistry = meterRegistry;
        this.objectMapper = objectMapper;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws Exception {
        String requestId = UUID.randomUUID().toString();
        request.setAttribute("requestId", requestId);

        // 1. API key. Header only: a key in the query string ends up in access logs
        Optional<ApiKeyValidator.ApiKeyInfo> client = apiKeyValidator.find(request.getHeader("X-API-Key"));
        if (client.isEmpty()) {
            return reject(response, HttpStatus.UNAUTHORIZED, "Invalid API Key", "api_key_invalid", requestId);
        }

        // 2. Rate limiting, per client and by the client's plan
        if (!rateLimitService.isAllowed(client.get().clientId(), client.get().plan())) {
            return reject(response, HttpStatus.TOO_MANY_REQUESTS, "Rate limit exceeded", "rate_limited", requestId);
        }

        // 3. Request size validation
        if (!validateRequestSize(request)) {
            return reject(response, HttpStatus.PAYLOAD_TOO_LARGE, "Request too large", "request_too_large", requestId);
        }

        // 4. Content type validation
        if (!validateContentType(request)) {
            return reject(response, HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Invalid content type",
                "invalid_content_type", requestId);
        }

        meterRegistry.counter("api_gateway.security.passed").increment();
        return true;
    }

    private boolean validateRequestSize(HttpServletRequest request) {
        long maxSize = 10 * 1024 * 1024; // 10MB, the API Gateway payload limit
        // -1 (chunked, length unknown) passes here; the gateway enforces the limit for those
        return request.getContentLengthLong() <= maxSize;
    }

    private boolean validateContentType(HttpServletRequest request) {
        if ("POST".equals(request.getMethod()) || "PUT".equals(request.getMethod())) {
            String contentType = request.getContentType();
            return contentType != null &&
                   (contentType.startsWith("application/json") ||
                    contentType.startsWith("application/x-www-form-urlencoded"));
        }
        return true;
    }

    private boolean reject(HttpServletResponse response, HttpStatus status, String message,
                           String reason, String requestId) throws IOException {
        meterRegistry.counter("api_gateway.security.rejected", "reason", reason).increment();
        response.setStatus(status.value());
        response.setContentType("application/json");
        response.getWriter().write(objectMapper.writeValueAsString(Map.of(
            "error", status.getReasonPhrase(),
            "message", message,
            "requestId", requestId,
            "timestamp", Instant.now().toString()
        )));
        return false;
    }
}

@Service
public class ApiKeyValidator {

    public record ApiKeyInfo(String clientId, String plan) {}

    // Demo data. In production, look up a hash of the key in a database; never put keys in code
    private final Map<String, ApiKeyInfo> validApiKeys = Map.of(
        "ak_12345", new ApiKeyInfo("client_1", "basic"),
        "ak_67890", new ApiKeyInfo("client_2", "premium"));

    public Optional<ApiKeyInfo> find(String apiKey) {
        return apiKey == null ? Optional.empty() : Optional.ofNullable(validApiKeys.get(apiKey));
    }
}

@Service
@Slf4j
public class RateLimitService {

    private static final Duration WINDOW = Duration.ofMinutes(1);
    private static final Map<String, Integer> LIMITS = Map.of("basic", 100, "premium", 1000);

    // Count and set the expiry in one atomic step. The expiry is set only on the first request,
    // so a busy client cannot keep pushing the end of its own window back
    private static final RedisScript<Long> COUNT_REQUEST = RedisScript.of("""
        local count = redis.call('INCR', KEYS[1])
        if count == 1 then
          redis.call('PEXPIRE', KEYS[1], ARGV[1])
        end
        return count
        """, Long.class);

    private final StringRedisTemplate redisTemplate;

    public RateLimitService(StringRedisTemplate redisTemplate) {
        this.redisTemplate = redisTemplate;
    }

    public boolean isAllowed(String clientId, String plan) {
        try {
            Long count = redisTemplate.execute(COUNT_REQUEST,
                List.of("rate_limit:" + clientId), String.valueOf(WINDOW.toMillis()));
            return count != null && count <= LIMITS.getOrDefault(plan, LIMITS.get("basic"));

        } catch (Exception e) {
            // If Redis fails, allow the request (fail open); the gateway's throttle still applies
            log.warn("Rate limiting failed for {}: {}", clientId, e.getMessage());
            return true;
        }
    }
}
```

## 🎯 Conclusion

AWS API Gateway is a powerful solution for managing microservices architectures, providing essential capabilities that go far beyond simple load balancing. Understanding when to use API Gateway versus Load Balancer is crucial for building scalable, secure, and maintainable systems.

### 🔑 Key Takeaways:

1. **API Gateway**: Choose for API management, authentication, transformation, and aggregation
2. **Load Balancer**: Choose for simple traffic distribution and high-performance scenarios
3. **Combined Approach**: Use both together for enterprise architectures
4. **Security First**: Implement comprehensive security with API keys, rate limiting, and validation
5. **Monitor Everything**: Track latency, errors, cache performance, and business metrics

### 📋 Best Practices Summary:

1. **Design for Scale**: Plan your API structure with growth in mind
2. **Implement Security**: Use multiple layers of security validation
3. **Cache Strategically**: Cache responses to reduce backend load
4. **Monitor Actively**: Set up comprehensive monitoring and alerting
5. **Test Thoroughly**: Include load testing and security testing in your pipeline

API Gateway transforms complex microservices communication into organized, secure, and scalable architecture patterns essential for modern distributed systems.