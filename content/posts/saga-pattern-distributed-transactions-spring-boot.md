---
title: "SAGA Pattern: Managing Distributed Transactions in Spring Boot Microservices"
date: 2025-01-28T01:00:00+08:00
draft: false
description: "Replace two-phase commit with the SAGA pattern in Spring Boot: orchestration vs choreography, compensating transactions and when SAGA is the wrong tool."
categories: ["all", "engineering", "architecture"]
tags: ["Java", "Spring Boot", "Microservices", "Orchestration"]
authors: ["yen"]
readTime: "20 min"
---

## 🎯 Introduction

In the era of microservices architecture, managing transactions across multiple services presents significant challenges. Traditional distributed transaction mechanisms like Two-Phase Commit (2PC) often lead to tight coupling, reduced availability, and poor performance. The **SAGA Pattern** emerges as a powerful alternative, providing a way to manage distributed transactions through a sequence of local transactions, each with compensating actions for rollback scenarios.

## 📚 What is the SAGA Pattern?

### 🔍 Core Concepts

The SAGA pattern is a design pattern for managing **long-running distributed transactions** across multiple microservices. Instead of using distributed locks or two-phase commits, SAGA breaks down a complex business transaction into a series of smaller, local transactions that can be independently committed or rolled back.

```mermaid
graph TD
    A[Start SAGA Transaction] --> B[Local Transaction 1]
    B --> C{Success?}
    C -->|Yes| D[Local Transaction 2]
    C -->|No| E[Compensate T1]
    D --> F{Success?}
    F -->|Yes| G[Local Transaction 3]
    F -->|No| H[Compensate T2]
    H --> I[Compensate T1]
    G --> J{Success?}
    J -->|Yes| K[SAGA Complete]
    J -->|No| L[Compensate T3]
    L --> M[Compensate T2]
    M --> N[Compensate T1]

    style A fill:#ff6b6b
    style K fill:#4ecdc4
    style E fill:#feca57
    style I fill:#feca57
    style N fill:#feca57
```

### 🏗️ SAGA vs Traditional Approaches

**Key Differences:**

| Aspect | Two-Phase Commit | SAGA Pattern |
|--------|-----------------|--------------|
| **Consistency** | Strong (ACID) | Eventually Consistent |
| **Availability** | Reduced during locks | High availability |
| **Performance** | Blocking operations | Non-blocking |
| **Complexity** | Protocol complexity | Business logic complexity |
| **Fault Tolerance** | Coordinator failure risks | Resilient to service failures |
| **Scalability** | Limited by lock duration | Highly scalable |

### 📋 SAGA Properties

**What a SAGA gives you (the "I" of ACID is the one it gives up):**
1. **Atomicity**: Either all transactions complete, or all compensations are executed
2. **Consistency**: System maintains consistent state through compensations
3. **No isolation**: Other transactions can see intermediate states, such as an order that is later cancelled
4. **Durability**: Each local transaction and compensation is durable

## 🎭 SAGA Implementation Patterns

### 🎼 1. Orchestration Pattern

In the orchestration approach, a central **SAGA Orchestrator** coordinates the entire transaction flow, explicitly calling each service and managing the sequence of operations.

#### 📋 Orchestration Architecture

```mermaid
graph TD
    A[SAGA Orchestrator] --> B[Order Service]
    A --> C[Payment Service]
    A --> D[Inventory Service]
    A --> E[Shipping Service]

    B --> F[Create Order]
    C --> G[Process Payment]
    D --> H[Reserve Inventory]
    E --> I[Schedule Shipment]

    F --> A
    G --> A
    H --> A
    I --> A

    A --> J[Success Path]
    A --> K[Compensation Path]

    K --> L[Cancel Shipment]
    K --> M[Release Inventory]
    K --> N[Refund Payment]
    K --> O[Cancel Order]

    style A fill:#ff6b6b
    style J fill:#4ecdc4
    style K fill:#feca57
```

#### 🛠️ Java Spring Boot Implementation

**SAGA Orchestrator Service:**

The saga log must outlive the failure it records. If the orchestrator itself were `@Transactional`, a failing step would mark that transaction rollback-only and take the log rows with it. So the orchestrator is *not* transactional, and every log write goes through a separate bean whose methods use `REQUIRES_NEW` and commit on their own.

```java
@Service // deliberately not @Transactional: see SagaLog below
public class OrderSagaOrchestrator {

    private final OrderService orderService;
    private final PaymentService paymentService;
    private final InventoryService inventoryService;
    private final ShippingService shippingService;
    private final SagaLog sagaLog;
    private final ApplicationEventPublisher eventPublisher;

    public SagaExecutionResult executeOrderSaga(OrderSagaRequest request) {
        String sagaId = UUID.randomUUID().toString();
        // Chosen here, not by the order service, so that every compensation has an id to
        // work with even if the reply to CREATE_ORDER is lost
        String orderId = UUID.randomUUID().toString();
        sagaLog.start(sagaId, orderId, request);

        try {
            executeStep(sagaId, "CREATE_ORDER", () ->
                orderService.createOrder(orderId, request.toOrderRequest()));

            executeStep(sagaId, "RESERVE_INVENTORY", () ->
                inventoryService.reserveItems(request.getItems(), orderId));

            executeStep(sagaId, "PROCESS_PAYMENT", () ->
                paymentService.processPayment(
                    request.getPaymentDetails(), orderId, request.getTotalAmount()));

            executeStep(sagaId, "SCHEDULE_SHIPPING", () ->
                shippingService.scheduleShipping(orderId, request.getShippingAddress()));

        } catch (SagaStepExecutionException e) {
            SagaStatus status = compensate(sagaId, orderId);
            return SagaExecutionResult.failed(sagaId, status, e.getMessage());
        }

        sagaLog.updateStatus(sagaId, SagaStatus.COMPLETED);
        eventPublisher.publishEvent(new OrderSagaCompletedEvent(sagaId));
        return SagaExecutionResult.success(sagaId);
    }

    private void executeStep(String sagaId, String stepName, Runnable operation) {
        // Logged before the call: after a crash, recovery can see that the step may have run
        sagaLog.recordStep(sagaId, stepName, SagaStepStatus.IN_PROGRESS, null);
        try {
            operation.run();
            sagaLog.recordStep(sagaId, stepName, SagaStepStatus.COMPLETED, null);
        } catch (Exception e) {
            sagaLog.recordStep(sagaId, stepName, SagaStepStatus.FAILED, e.getMessage());
            throw new SagaStepExecutionException(stepName, e);
        }
    }

    // Also called by the recovery job, so it may run more than once for the same saga
    public SagaStatus compensate(String sagaId, String orderId) {
        sagaLog.updateStatus(sagaId, SagaStatus.COMPENSATING);
        boolean allCompensated = true;

        for (String stepName : sagaLog.findStepsToCompensate(sagaId)) {
            try {
                executeCompensation(stepName, orderId);
                sagaLog.recordStep(sagaId, stepName, SagaStepStatus.COMPENSATED, null);
            } catch (Exception e) {
                // Continue with the other compensations, but do not report success
                allCompensated = false;
                log.error("Compensation failed for step: {}, saga: {}", stepName, sagaId, e);
            }
        }

        // FAILED means some step was not undone and someone has to look at it: alert on it
        SagaStatus finalStatus = allCompensated ? SagaStatus.COMPENSATED : SagaStatus.FAILED;
        sagaLog.updateStatus(sagaId, finalStatus);

        if (allCompensated) {
            eventPublisher.publishEvent(new OrderSagaCompensatedEvent(sagaId));
        }
        return finalStatus;
    }

    private void executeCompensation(String stepName, String orderId) {
        switch (stepName) {
            case "CREATE_ORDER" -> orderService.cancelOrder(orderId);
            case "RESERVE_INVENTORY" -> inventoryService.releaseReservation(orderId);
            case "PROCESS_PAYMENT" -> paymentService.refundPayment(orderId);
            case "SCHEDULE_SHIPPING" -> shippingService.cancelShipment(orderId);
            default -> throw new IllegalStateException("No compensation defined for step: " + stepName);
        }
    }
}

@Service
@Transactional(propagation = Propagation.REQUIRES_NEW) // each write commits on its own
public class SagaLog {

    private final SagaTransactionRepository sagaRepository;

    public void start(String sagaId, String orderId, OrderSagaRequest request) {
        sagaRepository.save(new SagaTransaction(sagaId, orderId, request));
    }

    public void recordStep(String sagaId, String stepName, SagaStepStatus status, String error) {
        SagaTransaction saga = sagaRepository.findById(sagaId).orElseThrow();
        saga.recordStep(stepName, status, error);
        if (saga.getStatus() == SagaStatus.STARTED) {
            saga.setStatus(SagaStatus.IN_PROGRESS);
        }
    }

    public void updateStatus(String sagaId, SagaStatus status) {
        SagaTransaction saga = sagaRepository.findById(sagaId).orElseThrow();
        saga.setStatus(status);
        saga.setUpdatedAt(LocalDateTime.now());
    }

    // Every step that may have had an effect, newest first
    public List<String> findStepsToCompensate(String sagaId) {
        return sagaRepository.findById(sagaId).orElseThrow().getSteps().stream()
            .filter(step -> step.getStatus() != SagaStepStatus.COMPENSATED)
            .sorted(Comparator.comparing(SagaStep::getId).reversed())
            .map(SagaStep::getStepName)
            .toList();
    }

    public Optional<SagaTransaction> find(String sagaId) {
        return sagaRepository.findById(sagaId);
    }
}
```

Note that the failed step is compensated too, not only the completed ones. A payment call that timed out may still have charged the card, so the orchestrator cannot treat "failed" as "had no effect". This is why every compensation must be idempotent and must succeed when there is nothing to undo. Constructors and the simple request, result and event classes are omitted in this post.

**SAGA Data Models:**
```java
@Entity
@Table(name = "saga_transactions")
public class SagaTransaction {

    @Id
    private String sagaId;

    @Enumerated(EnumType.STRING)
    private SagaStatus status;

    @Column(name = "order_id")
    private String orderId;

    @Column(columnDefinition = "TEXT")
    @Convert(converter = OrderSagaRequestConverter.class) // to and from a JSON string
    private OrderSagaRequest request;

    @OneToMany(mappedBy = "sagaTransaction", cascade = CascadeType.ALL, fetch = FetchType.LAZY)
    private List<SagaStep> steps = new ArrayList<>();

    @Column(name = "created_at")
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;

    // One row per step: created the first time, updated afterwards
    public void recordStep(String stepName, SagaStepStatus status, String error) {
        LocalDateTime now = LocalDateTime.now();
        SagaStep step = steps.stream()
            .filter(s -> s.getStepName().equals(stepName))
            .findFirst()
            .orElseGet(() -> {
                SagaStep created = new SagaStep(this, stepName, now);
                steps.add(created);
                return created;
            });
        step.setStatus(status);
        if (status != SagaStepStatus.IN_PROGRESS) {
            step.setEndTime(now);
        }
        if (error != null) {
            step.setErrorMessage(error);
        }
        this.updatedAt = now;
    }

    // Constructors, getters, setters
}

@Entity
@Table(name = "saga_steps")
public class SagaStep {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "step_name")
    private String stepName;

    @Enumerated(EnumType.STRING)
    private SagaStepStatus status;

    @Column(name = "start_time")
    private LocalDateTime startTime;

    @Column(name = "end_time")
    private LocalDateTime endTime;

    @Column(columnDefinition = "TEXT")
    private String errorMessage;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "saga_id")
    private SagaTransaction sagaTransaction;

    // Constructors, getters, setters
}

public enum SagaStatus {
    STARTED, IN_PROGRESS, COMPLETED, COMPENSATING, COMPENSATED, FAILED
}

public enum SagaStepStatus {
    IN_PROGRESS, COMPLETED, FAILED, COMPENSATED
}
```

**REST Controller:**
```java
@RestController
@RequestMapping("/api/orders")
public class OrderSagaController {

    private final OrderSagaOrchestrator orchestrator;
    private final SagaLog sagaLog;

    @PostMapping("/saga")
    public ResponseEntity<SagaResponse> createOrderWithSaga(@RequestBody OrderSagaRequest request) {
        try {
            SagaExecutionResult result = orchestrator.executeOrderSaga(request);

            if (result.isSuccess()) {
                return ResponseEntity.ok(SagaResponse.success(result.getSagaId()));
            } else {
                return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(SagaResponse.failed(result.getSagaId(), result.getErrorMessage()));
            }

        } catch (Exception e) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(SagaResponse.error("SAGA execution failed: " + e.getMessage()));
        }
    }

    @GetMapping("/saga/{sagaId}")
    public ResponseEntity<SagaStatusResponse> getSagaStatus(@PathVariable String sagaId) {
        Optional<SagaTransaction> saga = sagaLog.find(sagaId);

        if (saga.isPresent()) {
            return ResponseEntity.ok(SagaStatusResponse.from(saga.get()));
        } else {
            return ResponseEntity.notFound().build();
        }
    }
}
```

### 💃 2. Choreography Pattern

In the choreography approach, there's no central coordinator. Each service publishes and listens to events, and the SAGA progresses through a series of event-driven interactions between services.

#### 📋 Choreography Architecture

```mermaid
graph TD
    B[Order Service] --> A[Order Created Event]
    A --> C[Inventory Service]

    C --> D[Inventory Reserved Event]
    D --> E[Payment Service]

    E --> F[Payment Processed Event]
    F --> G[Shipping Service]

    G --> H[Shipment Scheduled Event]
    H --> I[Order Complete]

    J[Inventory Failed Event] --> K[Order Service]
    K --> L[Order Cancelled Event]

    M[Payment Failed Event] --> N[Inventory Service]
    N --> O[Inventory Released Event]
    O --> K

    P[Shipping Failed Event] --> Q[Payment Service]
    Q --> R[Payment Refunded Event]
    R --> N

    style I fill:#4ecdc4
    style L fill:#feca57
    style O fill:#feca57
    style R fill:#feca57
```

#### 🛠️ Java Spring Boot Implementation

> **Note:** For brevity these services use Spring's in-process events, which only deliver inside one JVM. Real cross-service choreography publishes to a broker (e.g. the Kafka setup shown later) and consumes with `@KafkaListener` in each service. Also beware the dual-write problem: saving state and publishing an event in the same method is not atomic. Use a transactional outbox (write the event to an outbox table in the same DB transaction, then relay it to the broker) so a crash cannot lose or duplicate the event.

All listeners below use one small composed annotation. A plain `@EventListener` would run *inside* the publisher's transaction, before it commits: a downstream step could react to an order that is then rolled back. `@TransactionalEventListener` waits for the commit, and `@Async` moves the work to another thread, as a broker would.

```java
@Target(ElementType.METHOD)
@Retention(RetentionPolicy.RUNTIME)
@Async("sagaEventExecutor")
@TransactionalEventListener(fallbackExecution = true) // also run if there was no transaction
public @interface SagaEventListener {
}
```

**Event-Driven Order Service:**
```java
@Service
public class ChoreographyOrderService {

    private final OrderRepository orderRepository;
    private final ApplicationEventPublisher eventPublisher;
    private final SagaEventRepository sagaEventRepository;
    private final TransactionTemplate transactionTemplate;

    @SagaEventListener
    public void handleOrderCreationRequest(OrderCreationRequestEvent event) {
        try {
            transactionTemplate.executeWithoutResult(tx -> {
                Order order = createOrder(event.getSagaId(), event.getOrderRequest());

                OrderCreatedEvent orderCreatedEvent = OrderCreatedEvent.builder()
                    .sagaId(event.getSagaId())
                    .orderId(order.getId())
                    .customerId(order.getCustomerId())
                    .items(order.getItems())
                    .totalAmount(order.getTotalAmount())
                    .timestamp(LocalDateTime.now())
                    .build();

                recordSagaEvent(orderCreatedEvent);
                eventPublisher.publishEvent(orderCreatedEvent); // delivered after commit
            });

        } catch (Exception e) {
            // The order has been rolled back. Publish the failure outside that transaction,
            // otherwise it would be rolled back too
            OrderCreationFailedEvent failedEvent = OrderCreationFailedEvent.builder()
                .sagaId(event.getSagaId())
                .reason(e.getMessage())
                .timestamp(LocalDateTime.now())
                .build();

            recordSagaEvent(failedEvent);
            eventPublisher.publishEvent(failedEvent);
        }
    }

    @SagaEventListener
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void handleInventoryFailure(InventoryReservationFailedEvent event) {
        cancelOrder(event.getSagaId(), "Inventory reservation failed: " + event.getReason());
    }

    // End of the compensation chain after a payment or shipping failure
    @SagaEventListener
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void handleInventoryReleased(InventoryReleasedEvent event) {
        cancelOrder(event.getSagaId(), event.getReason());
    }

    // No try/catch that only logs: a swallowed exception here is a compensation that
    // silently never happened. Let it reach the error handler (or the broker's retry).
    private void cancelOrder(String sagaId, String reason) {
        Order order = orderRepository.findBySagaId(sagaId)
            .orElseThrow(() -> new OrderNotFoundException(sagaId));

        order.setStatus(OrderStatus.CANCELLED);
        order.setCancellationReason(reason);
        orderRepository.save(order);

        OrderCancelledEvent cancelledEvent = OrderCancelledEvent.builder()
            .sagaId(sagaId)
            .orderId(order.getId())
            .reason(reason)
            .timestamp(LocalDateTime.now())
            .build();

        recordSagaEvent(cancelledEvent);
        eventPublisher.publishEvent(cancelledEvent);
    }

    @SagaEventListener
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void handleSagaCompletion(ShipmentScheduledEvent event) {
        Order order = orderRepository.findBySagaId(event.getSagaId())
            .orElseThrow(() -> new OrderNotFoundException(event.getSagaId()));

        order.setStatus(OrderStatus.CONFIRMED);
        order.setShipmentId(event.getShipmentId());
        orderRepository.save(order);

        // Publish final completion event
        OrderSagaCompletedEvent completedEvent = OrderSagaCompletedEvent.builder()
            .sagaId(event.getSagaId())
            .orderId(order.getId())
            .timestamp(LocalDateTime.now())
            .build();

        recordSagaEvent(completedEvent);
        eventPublisher.publishEvent(completedEvent);
    }

    private void recordSagaEvent(SagaEvent event) {
        SagaEventRecord record = SagaEventRecord.builder()
            .sagaId(event.getSagaId())
            .eventType(event.getClass().getSimpleName())
            .eventData(JsonUtils.toJson(event))
            .timestamp(event.getTimestamp())
            .build();

        sagaEventRepository.save(record);
    }
}
```

**Inventory Service with Event Handling:**
```java
@Service
public class ChoreographyInventoryService {

    private final InventoryRepository inventoryRepository;
    private final ReservationRepository reservationRepository;
    private final ApplicationEventPublisher eventPublisher;
    private final TransactionTemplate transactionTemplate;

    @SagaEventListener
    public void handleOrderCreated(OrderCreatedEvent event) {
        try {
            // All items or none: if one item is short, the reservations already made for the
            // others roll back with this transaction
            transactionTemplate.executeWithoutResult(tx -> {
                List<InventoryReservation> reservations = event.getItems().stream()
                    // Same lock order in every transaction, so two orders cannot deadlock
                    .sorted(Comparator.comparing(OrderItem::getProductId))
                    .map(item -> reserveInventory(item, event.getSagaId(), event.getOrderId()))
                    .toList();

                InventoryReservedEvent reservedEvent = InventoryReservedEvent.builder()
                    .sagaId(event.getSagaId())
                    .orderId(event.getOrderId())
                    .reservations(reservations.stream()
                        .map(this::toReservationInfo)
                        .toList())
                    .timestamp(LocalDateTime.now())
                    .build();

                eventPublisher.publishEvent(reservedEvent);
            });

        } catch (Exception e) {
            publishInventoryFailure(event.getSagaId(), e.getMessage());
        }
    }

    @SagaEventListener
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void handlePaymentFailure(PaymentFailedEvent event) {
        releaseInventory(event.getSagaId(), "Payment failed: " + event.getReason());
    }

    // Shipping failed, and the payment service has already refunded the customer
    @SagaEventListener
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void handlePaymentRefunded(PaymentRefundedEvent event) {
        releaseInventory(event.getSagaId(), "Payment refunded: " + event.getReason());
    }

    private void releaseInventory(String sagaId, String reason) {
        for (InventoryReservation reservation : reservationRepository.findBySagaId(sagaId)) {
            releaseReservation(reservation); // must skip reservations already released
        }

        eventPublisher.publishEvent(InventoryReleasedEvent.builder()
            .sagaId(sagaId)
            .reason(reason)
            .timestamp(LocalDateTime.now())
            .build());
    }

    private void publishInventoryFailure(String sagaId, String reason) {
        InventoryReservationFailedEvent failedEvent = InventoryReservationFailedEvent.builder()
            .sagaId(sagaId)
            .reason(reason)
            .timestamp(LocalDateTime.now())
            .build();

        eventPublisher.publishEvent(failedEvent);
    }

    private InventoryReservation reserveInventory(OrderItem item, String sagaId, String orderId) {
        // SELECT ... FOR UPDATE (@Lock(PESSIMISTIC_WRITE) on the query): without it, two
        // concurrent orders could both pass the check below and oversell
        Inventory inventory = inventoryRepository.findByProductIdForUpdate(item.getProductId())
            .orElseThrow(() -> new ProductNotFoundException(item.getProductId()));

        if (inventory.getAvailableQuantity() < item.getQuantity()) {
            throw new InsufficientInventoryException(item.getProductId(), item.getQuantity());
        }

        inventory.setAvailableQuantity(inventory.getAvailableQuantity() - item.getQuantity());
        inventory.setReservedQuantity(inventory.getReservedQuantity() + item.getQuantity());
        inventoryRepository.save(inventory);

        // Create reservation record
        InventoryReservation reservation = InventoryReservation.builder()
            .sagaId(sagaId)
            .orderId(orderId)
            .productId(item.getProductId())
            .quantity(item.getQuantity())
            .status(ReservationStatus.RESERVED)
            .createdAt(LocalDateTime.now())
            .build();

        return reservationRepository.save(reservation);
    }
}
```

**Event Configuration with Spring Boot:**
```java
@Configuration
@EnableAsync
public class SagaEventConfiguration implements AsyncConfigurer {

    private static final Logger log = LoggerFactory.getLogger(SagaEventConfiguration.class);

    @Bean
    public ThreadPoolTaskExecutor sagaEventExecutor() {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(10);
        executor.setMaxPoolSize(50);
        executor.setQueueCapacity(200);
        executor.setThreadNamePrefix("saga-event-");
        executor.setWaitForTasksToCompleteOnShutdown(true);
        executor.setAwaitTerminationSeconds(60);
        return executor; // Spring calls initialize() on the bean
    }

    // Receives whatever a void @Async listener throws
    @Override
    public AsyncUncaughtExceptionHandler getAsyncUncaughtExceptionHandler() {
        return (throwable, method, params) -> {
            log.error("Error processing SAGA event in {}", method.getName(), throwable);
            // Implement dead letter queue or retry mechanism
        };
    }
}
```

## 🔄 Advanced SAGA Patterns

### 🔄 SAGA Recovery Mechanism

If the process dies in the middle of a saga, nothing in memory is left to finish or undo it. The saga log is, so a scheduled job (enable it with `@EnableScheduling`) looks for sagas that have not moved for a while and compensates them:

```java
@Component
public class SagaRecoveryService {

    private final SagaTransactionRepository sagaRepository;
    private final OrderSagaOrchestrator orchestrator;

    @Scheduled(fixedDelay = 30000) // 30 seconds after the previous run ends
    public void recoverStuckSagas() {
        // Must be longer than the slowest healthy step, timeouts included. Otherwise this
        // job undoes a saga that is still running
        LocalDateTime cutoffTime = LocalDateTime.now().minusMinutes(10);

        List<SagaTransaction> stuckSagas = sagaRepository.findByStatusInAndUpdatedAtBefore(
            List.of(SagaStatus.STARTED, SagaStatus.IN_PROGRESS, SagaStatus.COMPENSATING),
            cutoffTime);

        for (SagaTransaction saga : stuckSagas) {
            try {
                log.info("Compensating stuck saga: {}, status: {}", saga.getSagaId(), saga.getStatus());
                orchestrator.compensate(saga.getSagaId(), saga.getOrderId());
            } catch (Exception e) {
                log.error("Failed to recover saga: {}", saga.getSagaId(), e);
            }
        }
    }
}
```

Compensating is the simple choice because it needs only the order id. Resuming forward is also possible, but then every *forward* step must be idempotent as well. With several application instances, each one runs this job, so claim the rows first (for example with `SELECT ... FOR UPDATE SKIP LOCKED` or a scheduler lock).

## 📈 Performance Optimization & Monitoring

### 🔍 SAGA Metrics and Monitoring

```java
@Component
public class SagaMetrics {

    private final MeterRegistry meterRegistry;
    private final Counter sagaSuccessCounter;
    private final Counter sagaFailureCounter;

    public SagaMetrics(MeterRegistry meterRegistry, SagaTransactionRepository sagaRepository) {
        this.meterRegistry = meterRegistry;

        this.sagaSuccessCounter = Counter.builder("saga.executions")
            .tag("result", "success")
            .description("Successful SAGA executions")
            .register(meterRegistry);

        this.sagaFailureCounter = Counter.builder("saga.executions")
            .tag("result", "failure")
            .description("Failed SAGA executions")
            .register(meterRegistry);

        Gauge.builder("saga.active.count", sagaRepository, repo ->
                repo.countByStatusIn(List.of(
                    SagaStatus.STARTED, SagaStatus.IN_PROGRESS, SagaStatus.COMPENSATING)))
            .description("Number of active SAGA transactions")
            .register(meterRegistry);
    }

    public Timer.Sample startSagaTimer() {
        return Timer.start(meterRegistry);
    }

    public void recordSagaSuccess(Timer.Sample sample, String sagaType) {
        stopTimer(sample, sagaType, "success", "none");
        sagaSuccessCounter.increment();
    }

    public void recordSagaFailure(Timer.Sample sample, String sagaType, String errorType) {
        stopTimer(sample, sagaType, "failure", errorType);
        sagaFailureCounter.increment();
    }

    // Prometheus requires the same tag keys on every meter that shares a name
    private void stopTimer(Timer.Sample sample, String sagaType, String result, String errorType) {
        sample.stop(Timer.builder("saga.execution.time")
            .description("Time taken to execute SAGA transactions")
            .tag("type", sagaType)
            .tag("result", result)
            .tag("error", errorType)
            .register(meterRegistry));
    }

    // Tag with the step only: a free-text reason would create a new time series per message
    public void recordCompensationEvent(String stepType) {
        Counter.builder("saga.compensations")
            .tag("step", stepType)
            .register(meterRegistry)
            .increment();
    }
}
```

### 🔧 Configuration Optimization

```yaml
# application.yml
spring:
  application:
    name: saga-orchestrator

  datasource:
    hikari:
      maximum-pool-size: 50
      minimum-idle: 10
      connection-timeout: 30000
      idle-timeout: 600000
      max-lifetime: 1800000

  kafka:
    producer:
      bootstrap-servers: ${KAFKA_BOOTSTRAP_SERVERS:localhost:9092}
      key-serializer: org.apache.kafka.common.serialization.StringSerializer
      value-serializer: org.springframework.kafka.support.serializer.JsonSerializer
      acks: all
      retries: 3
      batch-size: 16384
      properties:
        linger.ms: 5
      buffer-memory: 33554432

    consumer:
      bootstrap-servers: ${KAFKA_BOOTSTRAP_SERVERS:localhost:9092}
      key-deserializer: org.apache.kafka.common.serialization.StringDeserializer
      value-deserializer: org.springframework.kafka.support.serializer.JsonDeserializer
      properties:
        spring.json.trusted.packages: "com.example.saga.events"
      group-id: saga-choreography-group
      auto-offset-reset: earliest
      enable-auto-commit: false
      max-poll-records: 10

management:
  endpoints:
    web:
      exposure:
        include: health, metrics, prometheus
  endpoint:
    health:
      show-details: always
  prometheus:
    metrics:
      export:
        enabled: true
```

## ⚖️ SAGA Pattern Trade-offs

### 📊 Orchestration vs Choreography Comparison

```mermaid
graph TD
    A[SAGA Implementation Choice] --> B{System Characteristics}

    B -->|Complex Flow, Many Steps| C[Orchestration]
    B -->|Simple Flow, Few Services| D[Choreography]
    B -->|Mixed Requirements| E[Hybrid Approach]

    C --> F[Centralized Control]
    C --> G[Easy Debugging]
    C --> H[Single Point of Failure]

    D --> I[Distributed Control]
    D --> J[High Resilience]
    D --> K[Complex Event Chains]

    E --> L[Service-Specific Choice]
    E --> M[Gradual Migration]

    style C fill:#4ecdc4
    style D fill:#45b7d1
    style E fill:#feca57
    style H fill:#ff6b35
    style K fill:#ff9ff3
```

### 📈 Performance Comparison

These are general tendencies, not measurements:

| Aspect | Orchestration | Choreography | Two-Phase Commit |
|--------|---------------|--------------|-------------------|
| **Latency** | Medium | Low | High |
| **Throughput** | Medium | High | Low |
| **Complexity** | Medium | High | High (protocol + coordinator) |
| **Debugging** | Easy | Difficult | Easy |
| **Fault Tolerance** | Medium | High | Low |
| **Consistency** | Eventual | Eventual | Strong |

### ✅ SAGA Pattern Pros & Cons

**Advantages:**
- **High Availability**: No blocking distributed locks
- **Scalability**: Services can scale independently
- **Fault Tolerance**: Resilient to individual service failures
- **Performance**: Better throughput than 2PC
- **Flexibility**: Business logic can be distributed

**Disadvantages:**
- **Complexity**: More complex error handling and compensation logic
- **Eventual Consistency**: Temporary inconsistent states during execution
- **Debugging**: Harder to trace and debug distributed flows
- **Data Isolation**: Lack of isolation between concurrent SAGAs
- **Compensation Logic**: Requires careful design of compensating actions

## 🎯 Best Practices and Recommendations

### 🔧 Implementation Guidelines

**1. Idempotency Design:**

Checking for an existing key and then inserting is a race: two concurrent requests can both pass the check. Let a unique constraint on `payments.idempotency_key` decide instead. Whoever inserts the row first makes the charge; everyone else gets the existing row.

```java
@Service
public class IdempotentPaymentService { // not @Transactional: the PENDING row must commit before the charge

    private final PaymentRepository paymentRepository;
    private final PaymentGateway paymentGateway;

    public PaymentResult processPayment(String idempotencyKey, PaymentRequest request) {
        Payment payment;
        try {
            payment = paymentRepository.saveAndFlush(Payment.pending(idempotencyKey, request));
        } catch (DataIntegrityViolationException e) {
            // Same key seen before: return its current state (completed, failed or still pending)
            return paymentRepository.findByIdempotencyKey(idempotencyKey)
                .map(PaymentResult::from)
                .orElseThrow(() -> e);
        }

        try {
            paymentGateway.charge(idempotencyKey, request); // the gateway de-duplicates on it too
            payment.markCompleted();
        } catch (PaymentDeclinedException e) {
            payment.markFailed(e.getMessage());
        }
        // Any other exception (a timeout, say) leaves the row PENDING, because the outcome is
        // unknown. A reconciliation job then asks the gateway what happened to this key.
        return PaymentResult.from(paymentRepository.save(payment));
    }
}
```

**2. Compensation Design:**
```java
public interface CompensatingAction {

    CompensationResult execute(CompensationContext context);

    boolean isCompensatable(CompensationContext context);

    default int getRetryAttempts() {
        return 3;
    }

    default Duration getRetryDelay() {
        return Duration.ofSeconds(5);
    }
}

@Component
public class OrderCancellationCompensation implements CompensatingAction {

    private final OrderRepository orderRepository;

    @Override
    public CompensationResult execute(CompensationContext context) {
        try {
            String orderId = context.getOrderId();
            Order order = orderRepository.findById(orderId)
                .orElse(null);

            if (order == null) {
                return CompensationResult.success("Order already cancelled or not found");
            }

            if (order.getStatus() == OrderStatus.SHIPPED) {
                // Cannot cancel shipped orders - need manual intervention
                return CompensationResult.failed("Cannot cancel shipped order - manual intervention required");
            }

            order.cancel("SAGA compensation");
            orderRepository.save(order);

            return CompensationResult.success("Order cancelled successfully");

        } catch (Exception e) {
            return CompensationResult.failed("Failed to cancel order: " + e.getMessage());
        }
    }

    @Override
    public boolean isCompensatable(CompensationContext context) {
        // Check if compensation is still possible
        String orderId = context.getOrderId();
        return orderRepository.findById(orderId)
            .map(order -> order.getStatus() != OrderStatus.SHIPPED)
            .orElse(true); // nothing to undo; execute() reports success
    }
}
```

**3. Testing Strategy:**
```java
@SpringBootTest
class SagaIntegrationTest {

    @Autowired
    private OrderSagaOrchestrator orchestrator;

    @Autowired
    private SagaTransactionRepository sagaRepository;

    // @MockitoBean replaces @MockBean, which is deprecated since Spring Boot 3.4
    @MockitoBean
    private OrderService orderService;
    @MockitoBean
    private InventoryService inventoryService;
    @MockitoBean
    private PaymentService paymentService;
    @MockitoBean
    private ShippingService shippingService;

    @Test
    void testSuccessfulSagaExecution() {
        SagaExecutionResult result = orchestrator.executeOrderSaga(createValidOrderRequest());

        assertThat(result.isSuccess()).isTrue();
        assertThat(savedStatus(result)).isEqualTo(SagaStatus.COMPLETED);
    }

    @Test
    void testSagaCompensationOnPaymentFailure() {
        doThrow(new PaymentProcessingException("Insufficient funds"))
            .when(paymentService).processPayment(any(), any(), any());

        SagaExecutionResult result = orchestrator.executeOrderSaga(createValidOrderRequest());

        assertThat(result.isSuccess()).isFalse();
        // Read back from the database: the log must have survived the failure
        assertThat(savedStatus(result)).isEqualTo(SagaStatus.COMPENSATED);

        // Newest step first
        InOrder inOrder = inOrder(paymentService, inventoryService, orderService);
        inOrder.verify(paymentService).refundPayment(any());
        inOrder.verify(inventoryService).releaseReservation(any());
        inOrder.verify(orderService).cancelOrder(any());
        verify(shippingService, never()).scheduleShipping(any(), any());
    }

    @Test
    void testFailedCompensationIsNotReportedAsCompensated() {
        doThrow(new PaymentProcessingException("Insufficient funds"))
            .when(paymentService).processPayment(any(), any(), any());
        doThrow(new IllegalStateException("inventory service down"))
            .when(inventoryService).releaseReservation(any());

        SagaExecutionResult result = orchestrator.executeOrderSaga(createValidOrderRequest());

        assertThat(savedStatus(result)).isEqualTo(SagaStatus.FAILED);
        verify(orderService).cancelOrder(any()); // the remaining compensations still run
    }

    private SagaStatus savedStatus(SagaExecutionResult result) {
        return sagaRepository.findById(result.getSagaId()).orElseThrow().getStatus();
    }
}
```

## 🎯 Conclusion

The SAGA pattern provides a robust alternative to traditional distributed transaction mechanisms, offering better availability and scalability at the cost of increased complexity. When implementing SAGA patterns in Spring Boot applications:

### 🏆 Key Takeaways

1. **Choose the Right Pattern**: Orchestration when the flow has many steps or branches and you want its state in one place; Choreography for short flows between a few loosely coupled services
2. **Design for Idempotency**: Ensure all operations can be safely retried
3. **Implement Comprehensive Compensation**: Plan for all possible failure scenarios
4. **Monitor and Observe**: Use metrics and logging to track SAGA execution
5. **Test Thoroughly**: Include failure scenarios and compensation paths in testing

### 🚀 When to Use SAGA Pattern

**Ideal Scenarios:**
- Microservices architecture with multiple data stores
- Long-running business processes
- Systems requiring high availability
- Applications with complex business workflows

**Avoid SAGA When:**
- Strong consistency is mandatory
- Simple, single-service transactions
- Systems with simple failure scenarios
- Applications requiring strict ACID properties

By implementing SAGA patterns correctly in your Spring Boot applications, you can achieve distributed transaction management that scales with your microservices architecture while maintaining business consistency requirements.