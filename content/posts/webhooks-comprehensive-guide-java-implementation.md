---
title: "Webhooks: Complete Guide with Java Implementation - Event-Driven Architecture, Real-Time Integrations, and Best Practices"
date: 2025-09-29T08:06:11+08:00
draft: false
description: "Webhooks vs polling vs HTTP calls, then a production Spring Boot receiver with signature verification, idempotency and retries, with Stripe and GitHub examples."
categories: ["all", "engineering", "architecture"]
tags: ["Java", "Spring Boot", "API Integration", "GitHub", "Shopify", "HTTP", "REST API", "Integration"]
authors: ["yen"]
readTime: "20 min"
---

## 🎯 Introduction

Webhooks are HTTP callbacks that enable real-time, event-driven communication between applications. Instead of continuously polling for updates, webhooks allow systems to push data immediately when events occur. This comprehensive guide explores webhook architecture, compares different integration approaches, and builds a Spring Boot receiver for Stripe, Shopify and GitHub that verifies signatures, ignores duplicates and retries failures.

Webhooks have become essential for modern distributed systems, enabling efficient, scalable, and responsive integrations that power everything from payment processing to CI/CD pipelines and e-commerce automation.

## 🔍 Understanding Webhooks

### 📡 What are Webhooks?

```mermaid
sequenceDiagram
    participant E as External Service
    participant W as Webhook Endpoint
    participant A as Your Application
    participant D as Database

    Note over E,D: Event-Driven Flow

    E->>E: Event occurs
    E->>W: HTTP POST with event data
    W->>W: Validate signature
    W->>D: Store event (unique provider + event ID)
    W->>E: Return 200 OK

    A->>D: Pick up stored event
    A->>D: Update data, mark event processed

    Note over E,D: Slow or failing work never delays the 200
```

Webhooks are user-defined HTTP callbacks triggered by specific events in external systems. When an event occurs, the source application makes an HTTP POST request to a configured URL endpoint with event details.

### 🏗️ Webhook Architecture Components

```mermaid
graph TD
    A[Event Source<br/>Stripe, GitHub, etc.] --> B[Webhook Payload]
    B --> C[HTTP POST Request]
    C --> D[Your Webhook Endpoint]

    D --> E[Signature Validation]
    E --> F[Store Event<br/>skip duplicates]
    F --> G[Background Worker<br/>Business Logic]

    G --> H[Database Updates]
    G --> I[External API Calls]
    G --> J[Queue Messages]
    G -->|on error| K[Error Handling]

    K --> L[Retry Logic]
    K --> M[Dead Letter Queue]
    K --> N[Monitoring/Alerts]

    style A fill:#ff6b6b
    style D fill:#4ecdc4
    style G fill:#feca57
    style K fill:#45b7d1
```

## ⚖️ Technology Comparison: Webhooks vs Alternatives

### 📊 Comparison Matrix

| Aspect | Webhooks | HTTP Polling | Server-Sent Events | WebSockets |
|--------|----------|-------------|-------------------|------------|
| **Direction** | Push (Server→Client) | Pull (Client→Server) | Push (Server→Client) | Bidirectional |
| **Real-Time** | Immediate | Delayed | Immediate | Immediate |
| **Resource Usage** | Low | High | Medium | Medium |
| **Reliability** | Good with retries | High | Medium | Medium |
| **Complexity** | Medium | Low | Medium | High |
| **Firewall Issues** | Yes | No | No | Yes |
| **Scalability** | Excellent | Poor | Good | Good |
| **Bandwidth** | Efficient | Inefficient | Efficient | Efficient |
| **Connection State** | Stateless | Stateless | Stateful | Stateful |

### 🔄 Communication Pattern Comparison

```mermaid
graph TD
    subgraph "HTTP Polling"
        P1[Client] -->|1. Request| P2[Server]
        P2 -->|2. Response| P1
        P1 -->|3. Wait...| P3[Delay]
        P3 -->|4. Request Again| P2
    end

    subgraph "Webhooks"
        W1[Server] -->|Event Occurs| W2[HTTP POST]
        W2 -->|Immediate| W3[Client Endpoint]
        W3 -->|Process| W4[Business Logic]
    end

    subgraph "WebSockets"
        WS1[Client] <-->|Persistent Connection| WS2[Server]
        WS2 -->|Real-time Data| WS1
        WS1 -->|Commands| WS2
    end

    style P1 fill:#ff6b6b
    style W1 fill:#4ecdc4
    style WS1 fill:#feca57
```

### ⚡ Performance Comparison

#### HTTP Polling Implementation (Inefficient)

```java
@Service
@Slf4j
public class PollingService {

    private final RestTemplate restTemplate;
    private final ScheduledExecutorService scheduler;
    private Instant lastCheck = Instant.now(); // only used by the polling thread

    public PollingService(RestTemplate restTemplate) {
        this.restTemplate = restTemplate;
        this.scheduler = Executors.newSingleThreadScheduledExecutor();
    }

    // Inefficient polling approach
    @PostConstruct
    public void startPolling() {
        // Poll every 30 seconds, whether or not anything changed
        scheduler.scheduleAtFixedRate(this::checkForUpdates, 0, 30, TimeUnit.SECONDS);
    }

    private void checkForUpdates() {
        Instant startedAt = Instant.now();
        try {
            ResponseEntity<PaymentUpdate[]> response = restTemplate.getForEntity(
                "https://api.example.com/payments/updates?since={since}",
                PaymentUpdate[].class,
                lastCheck
            );

            if (response.getStatusCode().is2xxSuccessful() && response.getBody() != null) {
                Arrays.stream(response.getBody())
                    .forEach(this::processUpdate);
            }
            lastCheck = startedAt; // advance only on success, so a failed poll loses nothing

        } catch (Exception e) {
            log.error("Failed to poll for updates", e);
        }
    }

    private void processUpdate(PaymentUpdate update) {
        log.info("Processing polled update: {}", update.getId());
        // Process update...
    }

    public static class PaymentUpdate {
        private String id;
        private String status;
        private Instant timestamp;

        // Constructors, getters, setters...
        public PaymentUpdate() {}

        public String getId() { return id; }
        public void setId(String id) { this.id = id; }
        public String getStatus() { return status; }
        public void setStatus(String status) { this.status = status; }
        public Instant getTimestamp() { return timestamp; }
        public void setTimestamp(Instant timestamp) { this.timestamp = timestamp; }
    }
}
```

#### Webhook Implementation (Efficient)

With a webhook there is no schedule and no "since" cursor: the provider calls you when something happens. In exchange you take on three jobs that polling does not have, namely proving that the caller is genuine, coping with the same event arriving twice, and answering quickly. The rest of this post builds a receiver that does all three.

## 🎯 When to Use Webhooks

### ✅ Ideal Use Cases

1. **Payment Processing**
   - Real-time payment status updates
   - Subscription lifecycle events
   - Fraud detection notifications

2. **E-commerce Integration**
   - Order status changes
   - Inventory updates
   - Customer lifecycle events

3. **CI/CD Pipelines**
   - Code repository changes
   - Build completion notifications
   - Deployment status updates

4. **Communication Systems**
   - Message delivery status
   - User presence updates
   - Chat events

5. **IoT and Monitoring**
   - Device status changes
   - Alert notifications
   - Metric threshold breaches

### ❌ When NOT to Use Webhooks

1. **High-Frequency Updates** (the exact ceiling is illustrative — on the order of hundreds to thousands of events per second, streaming or polling beats one HTTP call per event)
2. **Request-Response Patterns** requiring immediate responses
3. **Client-Initiated Queries** for specific data
4. **Environments with strict firewall restrictions**
5. **When polling frequency is very low** (daily/weekly)

## 🛠️ Java Implementation

### 1. Design and Dependencies

The three providers behave differently when a delivery fails, and the design has to work for all of them:

| | Respond within | After a failure | Event ID |
|---|---|---|---|
| **Stripe** | quickly, before any complex logic | retries for up to three days in live mode | `id` in the body |
| **GitHub** | 10 seconds | no automatic retry; you redeliver by hand or by API | `X-GitHub-Delivery` header |
| **Shopify** | a few seconds | retries up to eight times over four hours | `X-Shopify-Webhook-Id` header |

(From the [Stripe](https://docs.stripe.com/webhooks), [GitHub](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries) and [Shopify](https://shopify.dev/docs/apps/build/webhooks/troubleshooting-webhooks) documentation, checked December 2026.)

So the controller does only two things: verify the signature and store the event. The business logic runs afterwards in a worker that reads the stored events, and that worker owns the only retry loop. Once the event is stored, a bug in your order code no longer depends on the provider sending the event again, which GitHub would not do.

**Maven Dependencies:**

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-data-jpa</artifactId>
    </dependency>

    <!-- @Getter, @Setter, @Slf4j in the examples -->
    <dependency>
        <groupId>org.projectlombok</groupId>
        <artifactId>lombok</artifactId>
        <optional>true</optional>
    </dependency>

    <!-- For monitoring -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-actuator</artifactId>
    </dependency>

    <dependency>
        <groupId>io.micrometer</groupId>
        <artifactId>micrometer-registry-prometheus</artifactId>
    </dependency>
</dependencies>
```

Add your database driver as well. If the application already uses Spring Security, its defaults reject these requests: permit `/api/webhooks/**` and exempt it from CSRF protection, since the signature is what authenticates the caller.

### 2. Webhook Security and Validation

> **Two practical notes before the code:**
> - **Sign over the exact raw bytes.** The provider computes the HMAC over the request body exactly as sent. Any change in whitespace, key order or character encoding breaks verification, so the code below takes the body as `byte[]` and verifies it before parsing any JSON.
> - **Prefer the provider's SDK where one exists.** For Stripe, `com.stripe.net.Webhook.constructEvent(payload, sigHeader, endpointSecret)` handles header parsing, multiple `v1` signatures and the timestamp tolerance for you. The hand-rolled validator below shows what that call does.

**Signature Validation Service:**

```java
@Component
public class WebhookValidator {

    private static final long STRIPE_TOLERANCE_SECONDS = 300;

    private final String stripeSecret;
    private final String githubSecret;
    private final String shopifySecret;

    // No defaults: the application must not start with a missing secret
    public WebhookValidator(@Value("${webhook.stripe.secret}") String stripeSecret,
                            @Value("${webhook.github.secret}") String githubSecret,
                            @Value("${webhook.shopify.secret}") String shopifySecret) {
        this.stripeSecret = stripeSecret;
        this.githubSecret = githubSecret;
        this.shopifySecret = shopifySecret;
    }

    // Header: t=<unix seconds>,v1=<hex>[,v1=<hex>...]; signed content: "<t>.<body>"
    public boolean validateStripeSignature(byte[] payload, String signatureHeader) {
        String timestamp = null;
        List<String> signatures = new ArrayList<>(); // two v1 entries while a secret is being rolled
        for (String element : signatureHeader.split(",")) {
            String[] pair = element.trim().split("=", 2);
            if (pair.length != 2) continue;
            if (pair[0].equals("t")) timestamp = pair[1];
            if (pair[0].equals("v1")) signatures.add(pair[1]);
        }
        if (timestamp == null || !timestamp.matches("\\d{1,12}")) {
            return false;
        }

        // Reject old deliveries, so a captured request cannot be replayed later
        long age = Instant.now().getEpochSecond() - Long.parseLong(timestamp);
        if (Math.abs(age) > STRIPE_TOLERANCE_SECONDS) {
            return false;
        }

        byte[] prefix = (timestamp + ".").getBytes(StandardCharsets.UTF_8);
        String expected = HexFormat.of().formatHex(hmacSha256(stripeSecret, prefix, payload));
        return signatures.stream().anyMatch(signature -> constantTimeEquals(expected, signature));
    }

    // Header X-Hub-Signature-256: sha256=<hex> (the SHA-1 X-Hub-Signature is legacy)
    public boolean validateGitHubSignature(byte[] payload, String signatureHeader) {
        String expected = "sha256=" + HexFormat.of().formatHex(hmacSha256(githubSecret, payload));
        return constantTimeEquals(expected, signatureHeader);
    }

    // Header X-Shopify-Hmac-Sha256: <base64>
    public boolean validateShopifySignature(byte[] payload, String signatureHeader) {
        String expected = Base64.getEncoder().encodeToString(hmacSha256(shopifySecret, payload));
        return constantTimeEquals(expected, signatureHeader);
    }

    // equals() returns at the first different character, and that timing leaks information
    private static boolean constantTimeEquals(String expected, String actual) {
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8),
                                     actual.getBytes(StandardCharsets.UTF_8));
    }

    private static byte[] hmacSha256(String secret, byte[]... parts) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            for (byte[] part : parts) {
                mac.update(part);
            }
            return mac.doFinal();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is not available", e);
        }
    }
}
```

The secrets come from configuration, never from the source code:

```yaml
# application.yml
webhook:
  stripe:
    secret: ${STRIPE_WEBHOOK_SECRET}   # whsec_..., one per endpoint
  github:
    secret: ${GITHUB_WEBHOOK_SECRET}
  shopify:
    secret: ${SHOPIFY_WEBHOOK_SECRET}
```

### 3. Storing Events Exactly Once

Every delivery becomes one row. The unique constraint is what makes duplicates harmless: two copies of the same event can arrive at the same moment on two servers, and only one insert succeeds. Checking first and inserting afterwards would let both through.

```java
@Entity
@Table(name = "webhook_events",
       uniqueConstraints = @UniqueConstraint(columnNames = {"provider", "event_id"}))
@Getter
@Setter
@NoArgsConstructor
public class WebhookEvent {

    public enum Status { PENDING, PROCESSED, FAILED }

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private String provider;

    @Column(name = "event_id", nullable = false)
    private String eventId;

    @Column(nullable = false)
    private String eventType;

    @Column(nullable = false, columnDefinition = "TEXT") // MEDIUMTEXT on MySQL
    private String payload;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private Status status = Status.PENDING;

    private int attempts;

    @Column(nullable = false)
    private Instant nextAttemptAt = Instant.now();

    private String lastError;

    public WebhookEvent(String provider, String eventId, String eventType, String payload) {
        this.provider = provider;
        this.eventId = eventId;
        this.eventType = eventType;
        this.payload = payload;
    }
}
```

```java
public interface WebhookEventRepository extends JpaRepository<WebhookEvent, Long> {

    boolean existsByProviderAndEventId(String provider, String eventId);

    long countByStatus(WebhookEvent.Status status);

    @Query("""
        select e.id from WebhookEvent e
        where e.status = 'PENDING' and e.nextAttemptAt <= :now
        order by e.nextAttemptAt
        """)
    List<Long> findDueIds(@Param("now") Instant now, Pageable limit);

    // Locks the row for the current transaction. -2 is Hibernate's SKIP LOCKED:
    // if another worker holds the row, this returns empty instead of waiting.
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("select e from WebhookEvent e where e.id = :id and e.status = 'PENDING'")
    Optional<WebhookEvent> lockPending(@Param("id") Long id);
}
```

The controller then has one short method per provider. They differ only in where the signature, the event ID and the event type are found:

```java
@RestController
@RequestMapping("/api/webhooks")
@Slf4j
public class WebhookController {

    private final WebhookValidator validator;
    private final WebhookEventRepository repository;
    private final ObjectMapper objectMapper;
    private final MeterRegistry meterRegistry;

    public WebhookController(WebhookValidator validator, WebhookEventRepository repository,
                             ObjectMapper objectMapper, MeterRegistry meterRegistry) {
        this.validator = validator;
        this.repository = repository;
        this.objectMapper = objectMapper;
        this.meterRegistry = meterRegistry;
    }

    @PostMapping("/stripe")
    public ResponseEntity<Void> stripe(@RequestBody byte[] payload,
                                       @RequestHeader("Stripe-Signature") String signature) throws IOException {
        if (!validator.validateStripeSignature(payload, signature)) {
            return rejected("stripe");
        }
        JsonNode event = objectMapper.readTree(payload);
        return store("stripe", event.path("id").asText(), event.path("type").asText(), payload);
    }

    @PostMapping("/github")
    public ResponseEntity<Void> github(@RequestBody byte[] payload,
                                       @RequestHeader("X-Hub-Signature-256") String signature,
                                       @RequestHeader("X-GitHub-Event") String eventType,
                                       @RequestHeader("X-GitHub-Delivery") String deliveryId) {
        if (!validator.validateGitHubSignature(payload, signature)) {
            return rejected("github");
        }
        return store("github", deliveryId, eventType, payload);
    }

    @PostMapping("/shopify")
    public ResponseEntity<Void> shopify(@RequestBody byte[] payload,
                                        @RequestHeader("X-Shopify-Hmac-Sha256") String signature,
                                        @RequestHeader("X-Shopify-Topic") String topic,
                                        @RequestHeader("X-Shopify-Webhook-Id") String webhookId) {
        if (!validator.validateShopifySignature(payload, signature)) {
            return rejected("shopify");
        }
        return store("shopify", webhookId, topic, payload);
    }

    private ResponseEntity<Void> store(String provider, String eventId, String eventType, byte[] payload) {
        try {
            repository.save(new WebhookEvent(provider, eventId, eventType,
                                             new String(payload, StandardCharsets.UTF_8)));
            count(provider, "accepted");
        } catch (DataIntegrityViolationException e) {
            if (!repository.existsByProviderAndEventId(provider, eventId)) {
                throw e; // some other constraint: answer 500 so the provider keeps the event
            }
            count(provider, "duplicate"); // already stored, so 200 is the right answer
        }
        return ResponseEntity.ok().build();
    }

    private ResponseEntity<Void> rejected(String provider) {
        log.warn("Rejected {} webhook: invalid signature", provider);
        count(provider, "invalid_signature");
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
    }

    private void count(String provider, String outcome) {
        meterRegistry.counter("webhook.received", "provider", provider, "outcome", outcome).increment();
    }
}
```

Any other exception, such as an unreachable database, becomes a 500. That is deliberate: a 200 for an event you did not store loses it.

### 4. Processing with a Single Retry Path

The worker picks up due events and hands each one to the processor. A failure is recorded with an exponentially growing delay, and after the last attempt the event is parked as `FAILED`, which is your dead letter queue. There is no `@Retryable` and no `@Async` on top of this. Stacking retry mechanisms multiplies the attempts, and an exception thrown inside an `@Async` method never reaches the caller.

```java
@Component // needs @EnableScheduling on a configuration class
@Slf4j
public class WebhookWorker {

    private final WebhookEventRepository repository;
    private final WebhookProcessor processor;

    public WebhookWorker(WebhookEventRepository repository, WebhookProcessor processor) {
        this.repository = repository;
        this.processor = processor;
    }

    @Scheduled(fixedDelayString = "${webhook.worker.delay-ms:1000}")
    public void processDueEvents() {
        for (Long id : repository.findDueIds(Instant.now(), PageRequest.of(0, 50))) {
            try {
                processor.process(id);
            } catch (Exception e) {
                log.error("Processing webhook event {} failed", id, e);
                processor.recordFailure(id, e);
            }
        }
    }
}
```

```java
@Service
public class WebhookProcessor {

    private static final int MAX_ATTEMPTS = 8;

    private final WebhookEventRepository repository;
    private final ObjectMapper objectMapper;
    private final PaymentService paymentService;
    private final OrderService orderService;
    private final DeploymentService deploymentService;

    public WebhookProcessor(WebhookEventRepository repository, ObjectMapper objectMapper,
                            PaymentService paymentService, OrderService orderService,
                            DeploymentService deploymentService) {
        this.repository = repository;
        this.objectMapper = objectMapper;
        this.paymentService = paymentService;
        this.orderService = orderService;
        this.deploymentService = deploymentService;
    }

    // One transaction: the business changes and the PROCESSED status commit together,
    // or roll back together. Checked exceptions must roll back too.
    @Transactional(rollbackFor = Exception.class)
    public void process(Long id) throws IOException {
        WebhookEvent event = repository.lockPending(id).orElse(null);
        if (event == null) {
            return; // another instance is working on it, or it is already done
        }

        JsonNode payload = objectMapper.readTree(event.getPayload());
        switch (event.getProvider()) {
            case "stripe" -> handleStripe(event.getEventType(), payload);
            case "github" -> handleGitHub(event.getEventType(), payload);
            case "shopify" -> handleShopify(event.getEventType(), payload);
            default -> throw new IllegalStateException("Unknown provider " + event.getProvider());
        }
        event.setStatus(WebhookEvent.Status.PROCESSED);
    }

    @Transactional
    public void recordFailure(Long id, Exception error) {
        repository.lockPending(id).ifPresent(event -> {
            int attempts = event.getAttempts() + 1;
            event.setAttempts(attempts);
            event.setLastError(error.getClass().getSimpleName());
            if (attempts >= MAX_ATTEMPTS) {
                event.setStatus(WebhookEvent.Status.FAILED);
            } else {
                // 30 s, 1 min, 2 min, 4 min, ...
                event.setNextAttemptAt(Instant.now().plusSeconds(30L << (attempts - 1)));
            }
        });
    }

    private void handleStripe(String type, JsonNode event) {
        JsonNode intent = event.path("data").path("object");
        String orderId = intent.path("metadata").path("order_id").asText(null);
        switch (type) {
            case "payment_intent.succeeded" -> {
                paymentService.markPaymentAsSucceeded(
                    intent.path("id").asText(), intent.path("amount_received").asLong());
                if (orderId != null) {
                    orderService.markOrderAsPaid(orderId);
                }
            }
            case "payment_intent.payment_failed" -> paymentService.markPaymentAsFailed(
                intent.path("id").asText(),
                intent.path("last_payment_error").path("message").asText(null));
            default -> { } // event types we do not use are simply marked as processed
        }
    }

    private void handleGitHub(String type, JsonNode event) {
        String repo = event.path("repository").path("full_name").asText();
        switch (type) {
            case "push" -> {
                boolean toMain = "refs/heads/main".equals(event.path("ref").asText());
                if (toMain && !event.path("deleted").asBoolean()) {
                    deploymentService.requestBuild(repo, event.path("after").asText());
                }
            }
            case "pull_request" -> {
                boolean merged = event.path("pull_request").path("merged").asBoolean();
                if ("closed".equals(event.path("action").asText()) && merged) {
                    deploymentService.pullRequestMerged(repo, event.path("number").asInt());
                }
            }
            default -> { }
        }
    }

    private void handleShopify(String topic, JsonNode order) {
        switch (topic) {
            case "orders/create" -> orderService.createShopifyOrder(order.path("id").asLong(), order);
            case "orders/paid" -> orderService.markShopifyOrderAsPaid(order.path("id").asLong());
            default -> { }
        }
    }
}
```

`PaymentService`, `OrderService` and `DeploymentService` stand for your own code. Three rules apply to them:

- **Database changes must join this transaction.** Then a crash halfway rolls back both the change and the `PROCESSED` status, and the next attempt starts clean.
- **External calls cannot be rolled back.** If `requestBuild` calls a CI server or a mail provider directly, a later failure repeats the call. Write the request to a table in this transaction and send it from there, or pass the event ID as an idempotency key.
- **Do not assume order.** Stripe [does not guarantee](https://docs.stripe.com/webhooks) that events arrive in the order they happened. `markPaymentAsFailed` must not overwrite a payment that already succeeded, and `markShopifyOrderAsPaid` must cope with an order it has not seen yet. For anything important, fetch the current object from the provider's API instead of trusting the snapshot.

### 5. Reading the Payload

The processor reads fields from a `JsonNode` instead of mapping the whole payload onto classes. Provider payloads are large, use snake_case (`full_name`, `amount_received`) and gain new fields without notice. A hand-written class read by a default `new ObjectMapper()` fails on the first field it does not know. If you prefer types, use the provider's SDK. With `stripe-java` that is `Webhook.constructEvent(...)` followed by `event.getDataObjectDeserializer().getObject()`; that `Optional` is empty when the event's API version differs from the one the SDK was built for, so handle that case.

## 📊 Monitoring and Observability

The `webhook_events` table already records what arrived, what failed and why, so no separate audit log is needed. Two numbers deserve an alert: events parked as `FAILED`, and a growing number of `PENDING` events, which means the worker is stuck or too slow.

```java
@Configuration
public class WebhookMetrics {

    @Bean
    MeterBinder webhookEventGauges(WebhookEventRepository repository) {
        return registry -> {
            for (WebhookEvent.Status status :
                    List.of(WebhookEvent.Status.PENDING, WebhookEvent.Status.FAILED)) {
                Gauge.builder("webhook.events", repository, r -> r.countByStatus(status))
                    .tag("status", status.name())
                    .register(registry);
            }
        };
    }
}
```

Together with the `webhook.received` counter from the controller, this also shows a rise in `invalid_signature`, which usually means a rotated secret rather than an attack. Use only fixed values as metric tags. An event ID or a type string taken from the request would create an unbounded number of time series.

Payloads contain names, addresses and email addresses. Delete processed rows after a retention period, but keep them longer than the provider's retry window, or a late retry will be processed as new.

## 🔧 Testing Webhooks

### 1. Integration Tests

```java
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "webhook.stripe.secret=test_secret",
    "webhook.github.secret=test_secret",
    "webhook.shopify.secret=test_secret",
    "webhook.worker.delay-ms=3600000" // the tests call the worker themselves
})
class WebhookIntegrationTest {

    @Autowired TestRestTemplate restTemplate;
    @Autowired WebhookEventRepository repository;
    @Autowired WebhookWorker worker;

    // Spring Boot 3.4+; use @MockBean on older versions
    @MockitoBean PaymentService paymentService;
    @MockitoBean OrderService orderService;
    @MockitoBean DeploymentService deploymentService;

    // Shortened, but with the snake_case and extra fields a real event has
    private static final String STRIPE_EVENT = """
        {
          "id": "evt_test_1", "object": "event", "api_version": "2025-09-30.clover",
          "created": 1759100000, "livemode": false, "pending_webhooks": 1,
          "request": {"id": "req_1", "idempotency_key": null},
          "type": "payment_intent.succeeded",
          "data": {"object": {
            "id": "pi_test_1", "object": "payment_intent",
            "amount": 2000, "amount_received": 2000, "currency": "usd",
            "receipt_email": null, "status": "succeeded",
            "metadata": {"order_id": "order_123"}
          }}
        }
        """;

    @BeforeEach
    void clean() {
        repository.deleteAll();
    }

    @Test
    void sameStripeEventTwiceIsProcessedOnce() throws Exception {
        assertThat(postStripe(STRIPE_EVENT, STRIPE_EVENT)).isEqualTo(HttpStatus.OK);
        assertThat(postStripe(STRIPE_EVENT, STRIPE_EVENT)).isEqualTo(HttpStatus.OK);
        assertThat(repository.count()).isEqualTo(1);

        worker.processDueEvents();
        worker.processDueEvents();

        verify(paymentService, times(1)).markPaymentAsSucceeded("pi_test_1", 2000L);
        verify(orderService, times(1)).markOrderAsPaid("order_123");
    }

    @Test
    void bodyChangedAfterSigningIsRejected() throws Exception {
        String tampered = STRIPE_EVENT.replace("2000", "1");

        assertThat(postStripe(STRIPE_EVENT, tampered)).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(repository.count()).isZero();
    }

    @Test
    void failedEventIsKeptForRetry() throws Exception {
        doThrow(new IllegalStateException("orders are down")).when(orderService).markOrderAsPaid(any());
        postStripe(STRIPE_EVENT, STRIPE_EVENT);

        worker.processDueEvents();

        WebhookEvent event = repository.findAll().get(0);
        assertThat(event.getStatus()).isEqualTo(WebhookEvent.Status.PENDING);
        assertThat(event.getAttempts()).isEqualTo(1);
        assertThat(event.getNextAttemptAt()).isAfter(Instant.now());
    }

    @Test
    void gitHubPushToMainRequestsBuild() throws Exception {
        String payload = """
            {"ref": "refs/heads/main", "after": "abc123", "deleted": false,
             "repository": {"id": 1, "full_name": "testuser/test-repo"}, "commits": []}
            """;
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Hub-Signature-256", "sha256=" + hmacHex(payload));
        headers.set("X-GitHub-Event", "push");
        headers.set("X-GitHub-Delivery", "delivery-1");

        assertThat(post("/api/webhooks/github", payload, headers)).isEqualTo(HttpStatus.OK);
        worker.processDueEvents();

        verify(deploymentService).requestBuild("testuser/test-repo", "abc123");
    }

    private HttpStatusCode postStripe(String signedBody, String sentBody) throws Exception {
        long timestamp = Instant.now().getEpochSecond();
        HttpHeaders headers = new HttpHeaders();
        headers.set("Stripe-Signature", "t=" + timestamp + ",v1=" + hmacHex(timestamp + "." + signedBody));
        return post("/api/webhooks/stripe", sentBody, headers);
    }

    private HttpStatusCode post(String path, String body, HttpHeaders headers) {
        headers.setContentType(MediaType.APPLICATION_JSON);
        return restTemplate.postForEntity(path, new HttpEntity<>(body, headers), Void.class).getStatusCode();
    }

    private static String hmacHex(String content) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec("test_secret".getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return HexFormat.of().formatHex(mac.doFinal(content.getBytes(StandardCharsets.UTF_8)));
    }
}
```

### 2. Manual Testing with ngrok

For Stripe alone the Stripe CLI is simpler. `stripe listen --forward-to localhost:8080/api/webhooks/stripe` prints a signing secret and forwards events, and `stripe trigger payment_intent.succeeded` sends one. For the others, open a tunnel to your machine. The script needs `ngrok`, `jq` and `openssl`.

```bash
#!/bin/bash

# Webhook Testing Script with ngrok

set -e

echo "=== Webhook Testing Setup ==="

# Check if ngrok is installed
if ! command -v ngrok &> /dev/null; then
    echo "Error: ngrok is not installed. Please install from https://ngrok.com/"
    exit 1
fi

# Start ngrok tunnel
echo "Starting ngrok tunnel..."
ngrok http 8080 > /dev/null &
NGROK_PID=$!
trap "kill $NGROK_PID" EXIT

# Wait for ngrok to start
sleep 3

# Get public URL
WEBHOOK_URL=$(curl -s http://localhost:4040/api/tunnels | jq -r '.tunnels[0].public_url')

if [ -z "$WEBHOOK_URL" ] || [ "$WEBHOOK_URL" = "null" ]; then
    echo "Error: Failed to get ngrok URL"
    exit 1
fi

echo "Webhook URL: $WEBHOOK_URL"

# Test endpoints
STRIPE_ENDPOINT="$WEBHOOK_URL/api/webhooks/stripe"
GITHUB_ENDPOINT="$WEBHOOK_URL/api/webhooks/github"
SHOPIFY_ENDPOINT="$WEBHOOK_URL/api/webhooks/shopify"

echo ""
echo "=== Test Endpoints ==="
echo "Stripe: $STRIPE_ENDPOINT"
echo "GitHub: $GITHUB_ENDPOINT"
echo "Shopify: $SHOPIFY_ENDPOINT"

# Send a signed GitHub "ping" through the tunnel. Expect 200;
# with a wrong secret the answer is 401.
echo ""
echo "=== Testing GitHub Endpoint ==="
PAYLOAD='{"zen": "Hello from webhook test"}'
SIGNATURE=$(printf '%s' "$PAYLOAD" \
    | openssl dgst -sha256 -hmac "$GITHUB_WEBHOOK_SECRET" | sed 's/^.* //')
curl -s -o /dev/null -w "HTTP %{http_code}\n" -X POST "$GITHUB_ENDPOINT" \
    -H "Content-Type: application/json" \
    -H "X-GitHub-Event: ping" \
    -H "X-GitHub-Delivery: $(uuidgen)" \
    -H "X-Hub-Signature-256: sha256=$SIGNATURE" \
    -d "$PAYLOAD"

echo ""
echo "=== Webhook URLs for External Services ==="
echo "Configure these URLs in your webhook providers:"
echo ""
echo "Stripe Dashboard -> Webhooks -> Add endpoint:"
echo "  URL: $STRIPE_ENDPOINT"
echo "  Events: payment_intent.succeeded, payment_intent.payment_failed"
echo ""
echo "GitHub Repository -> Settings -> Webhooks -> Add webhook:"
echo "  URL: $GITHUB_ENDPOINT"
echo "  Content type: application/json"
echo "  Events: push, pull_request"
echo ""
echo "Shopify Admin -> Settings -> Notifications -> Webhooks -> Create webhook:"
echo "  URL: $SHOPIFY_ENDPOINT"
echo "  Events: Order creation, Order payment"
echo ""

# Keep ngrok running
echo "Press Ctrl+C to stop ngrok and exit..."
wait
```

## ✅ Pros and Cons Summary

### 🎯 Webhooks Advantages

1. **Real-Time Processing**
   - Immediate event notification
   - No polling delays
   - Instant business logic execution

2. **Resource Efficiency**
   - Lower server load
   - Reduced bandwidth usage
   - No unnecessary API calls

3. **Scalability**
   - Event-driven architecture
   - Horizontal scaling support
   - Decoupled systems

4. **Developer Experience**
   - Simple HTTP endpoints
   - Standard REST patterns
   - Rich ecosystem support

### ⚠️ Webhooks Disadvantages

1. **Network Dependencies**
   - Firewall restrictions
   - NAT traversal issues
   - Internet connectivity requirements

2. **Reliability Challenges**
   - Delivery failures
   - Retry complexity
   - Ordering guarantees

3. **Security Concerns**
   - Signature validation required
   - Replay attack prevention
   - Endpoint exposure

4. **Debugging Complexity**
   - Harder to troubleshoot
   - Async processing issues
   - Limited request tracing

## 🎯 Conclusion

Webhooks are essential for modern event-driven architectures, providing efficient, real-time integrations between systems.

### 🔑 Key Takeaways:

1. **Choose Webhooks When**: Real-time processing is critical, events are infrequent, and you need efficient resource usage
2. **Security First**: Always validate signatures, implement proper authentication, and protect against replay attacks
3. **Handle Failures**: Implement robust retry mechanisms, dead letter queues, and comprehensive monitoring
4. **Monitor Everything**: Track webhook performance, failure rates, and processing times

### 📋 Best Practices:

1. **Idempotency**: Store `(provider, event_id)` under a unique constraint before processing and skip duplicates; Stripe and Shopify retry on their own, and GitHub deliveries can be resent by hand
2. **Validation**: Always verify webhook signatures and payloads
3. **Async Processing**: Verify, store, answer 200, and do the work afterwards from the stored event
4. **Monitoring**: Implement comprehensive logging and metrics
5. **Testing**: Build robust testing strategies including signature validation

Webhooks enable building responsive, efficient, and scalable distributed systems that react to events in real-time, making them indispensable for modern application architectures.