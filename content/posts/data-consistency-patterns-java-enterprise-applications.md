---
title: "Data Consistency Patterns in Java Enterprise Applications"
date: 2025-01-28T00:00:00+08:00
draft: false
description: "Stop double bookings and lost updates in Java: optimistic vs pessimistic locking, JPA versioning, two-phase commit and its alternatives, with the cost of each."
categories: ["all", "engineering", "architecture"]
tags: ["Java", "Spring Boot", "Concurrency", "Distributed Systems", "JPA"]
authors: ["yen"]
readTime: "25 min"
---

## 🎯 Introduction

Data consistency is one of the most critical challenges in modern Java enterprise applications. As systems scale and become distributed, maintaining data integrity while ensuring performance becomes increasingly complex. This comprehensive guide explores practical data consistency patterns implemented in real-world Java applications, complete with case studies, implementation details, and detailed trade-off analysis.

## 📊 The Data Consistency Challenge

### 🔍 Understanding Data Consistency Levels

Data consistency refers to the guarantee that all nodes in a distributed system see the same data at the same time. In Java enterprise applications, we typically encounter several consistency models:

```mermaid
graph TD
    A[Data Consistency Models] --> B[Strong Consistency]
    A --> C[Eventual Consistency]
    A --> D[Weak Consistency]
    A --> E[Session Consistency]

    B --> F[ACID Transactions]
    B --> G[Two-Phase Commit]
    C --> H[BASE Properties]
    C --> I[Asynchronous Replication]
    D --> J[Best Effort Delivery]
    E --> K[Read Your Writes]
    E --> L[Monotonic Reads]

    style A fill:#ff6b6b
    style B fill:#4ecdc4
    style C fill:#45b7d1
```

### 🚨 Common Consistency Problems

**Race Conditions in Concurrent Operations:**
- Multiple users booking the same hotel room
- Inventory depletion during high-traffic sales
- Financial transaction conflicts
- Cache invalidation inconsistencies

**Distributed System Challenges:**
- Network partitions between microservices
- Service failures during transaction processing
- Clock synchronization issues
- Message delivery guarantees

## 🏛️ Core Data Consistency Patterns

### 🔒 1. Optimistic Locking Pattern

Optimistic locking assumes that conflicts are rare and checks for conflicts only when committing changes. This pattern is ideal for scenarios with low contention and high read-to-write ratios.

#### 📋 Implementation Architecture

```mermaid
graph TD
    A[Client Request] --> B[Read Data + Version]
    B --> C[Business Logic Processing]
    C --> D[Update with Version Check]
    D --> E{Version Match?}
    E -->|Yes| F[Commit Transaction]
    E -->|No| G[OptimisticLockException]
    G --> H[Retry Logic]
    H --> B
    F --> I[Success Response]

    style E fill:#feca57
    style G fill:#ff6b35
    style F fill:#4ecdc4
```

#### 🛠️ Java Implementation

**Entity with Version Control:**
```java
@Entity
@Table(name = "hotel_rooms")
public class Room {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Version
    private Long version;

    @Column(nullable = false)
    private String roomNumber;

    @Column(nullable = false)
    private Boolean isAvailable;

    @Column(nullable = false)
    private BigDecimal pricePerNight;

    @OneToMany(mappedBy = "room", cascade = CascadeType.ALL)
    private List<Booking> bookings = new ArrayList<>();

    // Constructors, getters, setters
    public void markAsBooked() {
        this.isAvailable = false;
    }

    public void markAsAvailable() {
        this.isAvailable = true;
    }
}

@Entity
@Table(name = "bookings")
public class Booking {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Version
    private Long version;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "room_id", nullable = false)
    private Room room;

    @Column(nullable = false)
    private String guestName;

    @Column(nullable = false)
    private LocalDateTime checkInDate;

    @Column(nullable = false)
    private LocalDateTime checkOutDate;

    @Enumerated(EnumType.STRING)
    private BookingStatus status;

    // Constructors, getters, setters
}
```

**Service Layer with Optimistic Locking:**

Where you catch the exception matters. JPA runs the `@Version` check at flush, which normally happens at commit, *after* the `@Transactional` method body has returned. A `try/catch` inside `bookRoom` would therefore never see the conflict. The service below only does the work; a separate, non-transactional bean catches `ObjectOptimisticLockingFailureException` (Spring's translation of the JPA exception) and retries. It has to be a separate bean because a call through `this` bypasses the Spring proxy, and with it both `@Transactional` and `@Retryable`.

```java
@Service
public class HotelBookingService {

    private final RoomRepository roomRepository;
    private final BookingRepository bookingRepository;

    @Transactional
    public BookingResponse bookRoom(BookingRequest request) {
        // Read room with current version
        Room room = roomRepository.findById(request.getRoomId())
            .orElseThrow(() -> new RoomNotFoundException(request.getRoomId()));

        // Business logic validation
        validateBookingRequest(room, request);

        // Changing the room bumps its version, so two concurrent bookings of the same
        // room conflict: UPDATE hotel_rooms SET ... WHERE id = ? AND version = ?
        room.markAsBooked();
        Booking booking = bookingRepository.save(createBooking(room, request));

        return BookingResponse.success(booking);
    } // <- the version check runs here, at commit

    private void validateBookingRequest(Room room, BookingRequest request) {
        if (!room.getIsAvailable()) {
            throw new RoomNotAvailableException(room.getId());
        }
    }
}

@Service
public class RetryingBookingService { // no @Transactional: every attempt needs a fresh transaction

    private final HotelBookingService bookingService;
    private final BookingMetrics bookingMetrics;

    @Retryable(
        retryFor = ObjectOptimisticLockingFailureException.class,
        // Business failures: rethrow as they are. Without this, a method that has any @Recover
        // wraps exceptions no @Recover matches in ExhaustedRetryException
        notRecoverable = {RoomNotAvailableException.class, RoomNotFoundException.class},
        maxAttempts = 3,
        backoff = @Backoff(delay = 100, multiplier = 2)
    )
    public BookingResponse bookRoom(BookingRequest request) {
        try {
            BookingResponse response = bookingService.bookRoom(request);
            bookingMetrics.incrementSuccessfulBookings();
            return response;
        } catch (ObjectOptimisticLockingFailureException e) {
            bookingMetrics.incrementOptimisticLockFailures();
            throw e; // rethrow so @Retryable sees it
        }
    }

    @Recover
    public BookingResponse recover(ObjectOptimisticLockingFailureException e, BookingRequest request) {
        throw new ConcurrentBookingException(
            "Room was modified by another user. Please try again."
        );
    }
}
```

`@Retryable` comes from the `spring-retry` library and needs `@EnableRetry` on a configuration class. Constructors and the `createBooking` helper are omitted here and below. A retry after a conflict usually ends in `RoomNotAvailableException`, which is the correct answer: the other guest got the room.

**Global Exception Handler:**
```java
@RestControllerAdvice
public class GlobalExceptionHandler {

    @ExceptionHandler(ConcurrentBookingException.class)
    public ResponseEntity<ErrorResponse> handleConcurrentBooking(
            ConcurrentBookingException e) {
        return ResponseEntity.status(HttpStatus.CONFLICT)
            .body(new ErrorResponse(
                "CONCURRENT_MODIFICATION",
                e.getMessage(),
                "Please refresh and try again"
            ));
    }

    // Conflicts from services that do not retry; Spring translates the JPA exception to this type
    @ExceptionHandler(ObjectOptimisticLockingFailureException.class)
    public ResponseEntity<ErrorResponse> handleOptimisticLock(
            ObjectOptimisticLockingFailureException e) {
        return ResponseEntity.status(HttpStatus.CONFLICT)
            .body(new ErrorResponse(
                "OPTIMISTIC_LOCK_FAILURE",
                "Data was modified by another process",
                "Please refresh and retry your operation"
            ));
    }

    public static class ErrorResponse {
        private String errorCode;
        private String message;
        private String suggestion;

        // Constructors, getters, setters
    }
}
```

#### ✅ Optimistic Locking Pros & Cons

**Advantages:**
- **High Performance**: No locks held during business logic processing
- **Scalability**: Supports high concurrent read operations
- **Deadlock Prevention**: No lock acquisition ordering issues
- **Resource Efficiency**: Minimal database connection usage

**Disadvantages:**
- **Retry Complexity**: Requires sophisticated retry mechanisms
- **High Contention Issues**: Performance degrades with frequent conflicts
- **User Experience**: May require multiple submission attempts
- **Wasted Work**: A losing transaction is rolled back and its work redone

**Best Use Cases:**
- Read-heavy applications with occasional updates
- Content management systems
- User profile management
- Configuration data updates

### 🔐 2. Pessimistic Locking Pattern

Pessimistic locking assumes conflicts are likely and prevents them by acquiring locks before performing operations.

#### 📋 Pessimistic Locking Architecture

```mermaid
graph TD
    A[Client Request] --> B[Acquire Lock]
    B --> C{Lock Available?}
    C -->|No| D[Wait/Timeout]
    D --> E[Lock Timeout Exception]
    C -->|Yes| F[Execute Business Logic]
    F --> G[Perform Database Updates]
    G --> H[Release Lock]
    H --> I[Success Response]

    style C fill:#feca57
    style E fill:#ff6b35
    style F fill:#4ecdc4
    style H fill:#96ceb4
```

#### 🛠️ Java Implementation

**Repository with Pessimistic Locking:**
```java
@Repository
public interface RoomRepository extends JpaRepository<Room, Long> {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM Room r WHERE r.id = :id")
    Optional<Room> findByIdWithPessimisticLock(@Param("id") Long id);

    @Lock(LockModeType.PESSIMISTIC_READ)
    @Query("SELECT r FROM Room r WHERE r.isAvailable = true")
    List<Room> findAvailableRoomsWithReadLock();

    @Modifying
    @Query("UPDATE Room r SET r.isAvailable = :available WHERE r.id = :id")
    int updateRoomAvailability(@Param("id") Long id, @Param("available") boolean available);
}
```

**Service with Pessimistic Locking Strategy:**
```java
@Service
public class PessimisticBookingService {

    private final RoomRepository roomRepository;
    private final BookingRepository bookingRepository;
    private final BookingMetrics bookingMetrics;

    @Transactional(timeout = 30) // Limits the whole transaction, not just the lock wait
    public BookingResponse bookRoomWithPessimisticLock(BookingRequest request) {
        try {
            // Acquire pessimistic write lock
            Room room = roomRepository.findByIdWithPessimisticLock(request.getRoomId())
                .orElseThrow(() -> new RoomNotFoundException(request.getRoomId()));

            // Validation under lock
            validateRoomAvailability(room, request);

            // Create booking and update room atomically
            Booking booking = createBookingAndUpdateRoom(room, request);

            return BookingResponse.success(booking);

        } catch (PessimisticLockingFailureException e) {
            bookingMetrics.incrementLockTimeoutFailures();
            throw new BookingLockException("Unable to acquire room lock. Please try again.");
        }
    }

    private Booking createBookingAndUpdateRoom(Room room, BookingRequest request) {
        // All operations under the same pessimistic lock
        Booking booking = Booking.builder()
            .room(room)
            .guestName(request.getGuestName())
            .checkInDate(request.getCheckInDate())
            .checkOutDate(request.getCheckOutDate())
            .status(BookingStatus.CONFIRMED)
            .build();

        room.markAsBooked(); // room is managed, so the change is flushed at commit

        return bookingRepository.save(booking);
    }
}
```

**Advanced Lock Management:**

When the resource to protect is not a database row, an in-process lock per key can help. `LockManager` hashes keys onto a fixed set of locks, so there is nothing to clean up: evicting per-key locks from a map is easy to get wrong, because a lock can be removed while another thread is about to acquire it. Two limits apply. It only works within one JVM (use the database or a distributed lock across instances), and it must wrap the transaction from outside, otherwise the lock is released before the commit.

```java
@Component
public class LockManager {

    private final ReentrantLock[] stripes = new ReentrantLock[64];
    private final MeterRegistry meterRegistry;

    public LockManager(MeterRegistry meterRegistry) {
        this.meterRegistry = meterRegistry;
        Arrays.setAll(stripes, i -> new ReentrantLock());
    }

    public <T> T executeWithLock(String lockKey, Supplier<T> operation, Duration timeout) {
        // Different keys may share a lock (extra waiting); the same key always gets the same one
        ReentrantLock lock = stripes[Math.floorMod(lockKey.hashCode(), stripes.length)];

        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            if (!lock.tryLock(timeout.toMillis(), TimeUnit.MILLISECONDS)) {
                throw new LockAcquisitionException("Failed to acquire lock: " + lockKey);
            }

            return operation.get();

        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new LockInterruptedException("Lock operation interrupted", e);
        } finally {
            if (lock.isHeldByCurrentThread()) {
                lock.unlock();
            }
            sample.stop(Timer.builder("lock.execution.time").register(meterRegistry));
        }
    }
}
```

#### ✅ Pessimistic Locking Pros & Cons

**Advantages:**
- **Guaranteed Consistency**: Prevents all concurrent modification issues
- **Predictable Behavior**: No unexpected failures due to conflicts
- **Data Integrity**: Strong consistency guarantees
- **Simple Error Handling**: Clear lock acquisition success/failure

**Disadvantages:**
- **Performance Impact**: Reduced concurrency and throughput
- **Deadlock Risk**: Potential for deadlocks with multiple locks
- **Lock Contention**: Threads blocked waiting for locks
- **Timeout Management**: Complex timeout and retry logic needed

**Best Use Cases:**
- Financial transactions and payment processing
- Inventory management with limited quantities
- Critical resource allocation
- Sequential processing requirements

### 🔄 3. Hybrid Locking Strategy

A sophisticated approach that dynamically selects locking strategies based on system conditions and contention levels.

#### 📋 Hybrid Strategy Architecture

```mermaid
graph TD
    A[Incoming Request] --> B[Analyze System Load]
    B --> C{Contention Level}
    C -->|Low| D[Optimistic Locking]
    C -->|Medium| E[Adaptive Strategy]
    C -->|High| F[Pessimistic Locking]

    D --> G[Version-Based Update]
    E --> H[Dynamic Selection]
    F --> I[Lock-Based Update]

    G --> J[Success/Retry]
    H --> K[Monitor & Adjust]
    I --> L[Success/Lock Timeout]

    style C fill:#feca57
    style E fill:#96ceb4
    style K fill:#ff9ff3
```

#### 🛠️ Java Implementation

**Contention Metrics and Strategy Selection:**
```java
@Component
public class BookingMetrics {

    private final MeterRegistry meterRegistry;
    private final ConcurrentHashMap<Long, AtomicLong> roomContentionMap = new ConcurrentHashMap<>();

    public void recordBookingAttempt(Long roomId) {
        roomContentionMap.computeIfAbsent(roomId, k -> new AtomicLong(0)).incrementAndGet();
        meterRegistry.counter("booking.attempts").increment(); // no room tag: one series per room
    }

    public void incrementSuccessfulBookings() {
        meterRegistry.counter("booking.success").increment();
    }

    public void incrementOptimisticLockFailures() {
        meterRegistry.counter("booking.optimistic.failures").increment();
    }

    public void incrementLockTimeoutFailures() {
        meterRegistry.counter("booking.lock.timeouts").increment();
    }

    public LockingStrategy recommendStrategy(Long roomId) {
        long contentionLevel = roomContentionMap.getOrDefault(roomId, new AtomicLong(0)).get();

        if (contentionLevel > 10) {
            return LockingStrategy.PESSIMISTIC;
        } else if (contentionLevel > 5) {
            return LockingStrategy.HYBRID;
        } else {
            return LockingStrategy.OPTIMISTIC;
        }
    }

    @Scheduled(fixedRate = 60000) // Reset every minute
    public void resetContentionMetrics() {
        roomContentionMap.clear();
    }
}
```

**Adaptive Booking Service:**

The adaptive service is deliberately *not* `@Transactional`. If it were, both delegates would join its transaction, the failed optimistic attempt would mark that transaction rollback-only, and the pessimistic fallback would be discarded with it (`UnexpectedRollbackException`).

```java
@Service
public class AdaptiveBookingService {

    private final HotelBookingService optimisticService;
    private final RetryingBookingService retryingService;
    private final PessimisticBookingService pessimisticService;
    private final BookingMetrics bookingMetrics;

    public BookingResponse bookRoom(BookingRequest request) {
        bookingMetrics.recordBookingAttempt(request.getRoomId());
        LockingStrategy strategy = bookingMetrics.recommendStrategy(request.getRoomId());

        return switch (strategy) {
            case OPTIMISTIC -> retryingService.bookRoom(request);
            case PESSIMISTIC -> bookPessimistically(request);
            case HYBRID -> bookWithHybridStrategy(request);
        };
    }

    // One optimistic attempt; on conflict go straight to the lock instead of retrying blindly
    private BookingResponse bookWithHybridStrategy(BookingRequest request) {
        try {
            BookingResponse response = optimisticService.bookRoom(request);
            bookingMetrics.incrementSuccessfulBookings();
            return response;

        } catch (ObjectOptimisticLockingFailureException e) {
            bookingMetrics.incrementOptimisticLockFailures();
            return bookPessimistically(request);
        }
    }

    private BookingResponse bookPessimistically(BookingRequest request) {
        BookingResponse response = pessimisticService.bookRoomWithPessimisticLock(request);
        bookingMetrics.incrementSuccessfulBookings();
        return response;
    }
}
```

## 🌐 Distributed Transaction Patterns

### 🔄 Two-Phase Commit (2PC) Implementation

For distributed systems requiring strong consistency across multiple services, the Two-Phase Commit protocol provides ACID guarantees at the cost of increased complexity and reduced availability.

#### 📋 2PC Architecture

```mermaid
graph TD
    A[Transaction Coordinator] --> B[Phase 1: Prepare]
    B --> C[Room Service]
    B --> D[Payment Service]
    B --> E[Notification Service]

    C --> F[Prepare Response]
    D --> G[Prepare Response]
    E --> H[Prepare Response]

    F --> I[Phase 2: Decision]
    G --> I
    H --> I

    I --> J{All Prepared?}
    J -->|Yes| K[Commit Command]
    J -->|No| L[Rollback Command]

    K --> M[Room Service Commit]
    K --> N[Payment Service Commit]
    K --> O[Notification Service Commit]

    style I fill:#feca57
    style J fill:#ff6b35
    style K fill:#4ecdc4
    style L fill:#ff9ff3
```

#### 🛠️ Java Implementation

> **Note:** The code below is a teaching sketch of the protocol. In production, 2PC across resources is done through XA with a JTA transaction manager (e.g. Atomikos or Narayana), and most teams avoid 2PC entirely in favour of the SAGA pattern with a transactional outbox.

**Transaction Coordinator:**

The coordinator is not `@Transactional`. Its log is what makes the protocol recoverable, so every entry must be committed on its own before the next step starts. The decisive entry is `COMMITTING`: before it is durable, a crash means rollback; after it, every participant must eventually commit.

```java
@Component
public class BookingTransactionCoordinator {

    private final List<TransactionParticipant> participants;
    private final TransactionLog transactionLog;

    public BookingResult executeDistributedBooking(DistributedBookingRequest request) {
        TransactionContext context = new TransactionContext(UUID.randomUUID().toString(), request);
        String transactionId = context.getTransactionId();

        // Phase 1: Prepare
        transactionLog.record(transactionId, TransactionState.PREPARING);
        if (!executePhaseOne(context)) {
            // Phase 2: Rollback
            transactionLog.record(transactionId, TransactionState.ROLLING_BACK);
            participants.forEach(participant -> participant.rollback(context));
            transactionLog.record(transactionId, TransactionState.ROLLED_BACK);
            return BookingResult.failed("One or more services failed to prepare");
        }

        // Phase 2: Commit. From here on there is no way back.
        transactionLog.record(transactionId, TransactionState.COMMITTING);
        if (executePhaseTwo(context)) {
            transactionLog.record(transactionId, TransactionState.COMMITTED);
            return BookingResult.success(transactionId);
        }

        // Some participant did not confirm. Never roll back now: others have already committed.
        // The log still says COMMITTING, so a recovery job must repeat commit() until it succeeds.
        return BookingResult.pending(transactionId);
    }

    private boolean executePhaseOne(TransactionContext context) {
        List<CompletableFuture<PrepareResponse>> futures = participants.stream()
            .map(participant -> CompletableFuture
                .supplyAsync(() -> participant.prepare(context))
                .orTimeout(30, TimeUnit.SECONDS)
                .exceptionally(e -> PrepareResponse.failure(participant.getServiceId(), e.getMessage())))
            .toList();

        // Wait for every vote, even after a "no": rollback must not overtake a running prepare
        List<PrepareResponse> votes = futures.stream().map(CompletableFuture::join).toList();
        return votes.stream().allMatch(PrepareResponse::isSuccess);
    }

    private boolean executePhaseTwo(TransactionContext context) {
        List<CompletableFuture<CommitResponse>> futures = participants.stream()
            .map(participant -> CompletableFuture
                .supplyAsync(() -> participant.commit(context))
                .exceptionally(e -> CommitResponse.failure(participant.getServiceId(), e.getMessage())))
            .toList();

        List<CommitResponse> responses = futures.stream().map(CompletableFuture::join).toList();
        return responses.stream().allMatch(CommitResponse::isSuccess);
    }
}

@Component
public class TransactionLog {

    private final TransactionLogRepository repository;

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void record(String transactionId, TransactionState state) {
        repository.save(new TransactionLogEntry(transactionId, state, LocalDateTime.now()));
    }
}
```

A prepare that exceeds the 30-second timeout may still finish later and leave a prepared transaction behind. The same recovery job has to find and roll back those orphans, because they hold their locks until someone decides.

**Transaction Participant (Room Service):**

A participant that votes "yes" must be able to commit later, even after a restart. Keeping the entity in a map does not achieve that. PostgreSQL has the primitive built in: `PREPARE TRANSACTION` stores the transaction on disk together with its locks (it requires `max_prepared_transactions` > 0), and `COMMIT PREPARED` finishes it from any connection.

```java
@Service
public class RoomServiceParticipant implements TransactionParticipant {

    private final DataSource dataSource;
    private final JdbcTemplate jdbcTemplate;

    @Override
    public PrepareResponse prepare(TransactionContext context) {
        try (Connection connection = dataSource.getConnection()) {
            connection.setAutoCommit(false);
            try (PreparedStatement update = connection.prepareStatement(
                    "UPDATE hotel_rooms SET is_available = false, version = version + 1 "
                        + "WHERE id = ? AND is_available = true")) {
                update.setLong(1, context.getRequest().getRoomId());
                if (update.executeUpdate() == 0) {
                    connection.rollback();
                    return PrepareResponse.failure(getServiceId(), "Room not available");
                }
                try (Statement prepare = connection.createStatement()) {
                    prepare.execute("PREPARE TRANSACTION '" + gid(context) + "'");
                }
                return PrepareResponse.success(getServiceId());
            } catch (SQLException e) {
                connection.rollback();
                throw e;
            }
        } catch (SQLException e) {
            return PrepareResponse.failure(getServiceId(), e.getMessage());
        }
    }

    @Override
    public CommitResponse commit(TransactionContext context) {
        finish("COMMIT PREPARED", context);
        return CommitResponse.success(getServiceId());
    }

    @Override
    public void rollback(TransactionContext context) {
        finish("ROLLBACK PREPARED", context);
    }

    // Idempotent, so recovery can repeat it: does nothing if this participant never prepared
    // or has already finished. Both commands fail for an unknown id.
    private void finish(String command, TransactionContext context) {
        Integer prepared = jdbcTemplate.queryForObject(
            "SELECT count(*) FROM pg_prepared_xacts WHERE gid = ?", Integer.class, gid(context));
        if (prepared != null && prepared > 0) {
            jdbcTemplate.execute(command + " '" + gid(context) + "'");
        }
    }

    // Safe to concatenate: a fixed prefix plus a UUID generated by the coordinator
    private String gid(TransactionContext context) {
        return getServiceId() + ":" + context.getTransactionId();
    }

    @Override
    public String getServiceId() {
        return "room-service";
    }
}
```

**Transaction Data Structures:**
```java
public class TransactionContext {
    private final String transactionId;
    private final DistributedBookingRequest request;
}

public enum TransactionState {
    PREPARING, ROLLING_BACK, ROLLED_BACK, COMMITTING, COMMITTED
}

public class PrepareResponse {
    private final String participantId;
    private final boolean success;
    private final String message;

    public static PrepareResponse success(String participantId) {
        return new PrepareResponse(participantId, true, "Prepared successfully");
    }

    public static PrepareResponse failure(String participantId, String message) {
        return new PrepareResponse(participantId, false, message);
    }
}

@Entity
public class TransactionLogEntry {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    private String transactionId;

    @Enumerated(EnumType.STRING)
    private TransactionState state;
    private LocalDateTime timestamp;
}
```

#### ✅ Two-Phase Commit Pros & Cons

**Advantages:**
- **Atomic Outcome**: Every participant ends up with the same commit or rollback decision
- **Data Integrity**: All-or-nothing transaction semantics
- **Recovery Support**: Well-defined recovery procedures

**Disadvantages:**
- **Availability Impact**: Blocking protocol reduces system availability
- **Performance Overhead**: Multiple round trips increase latency
- **Coordinator Bottleneck**: Single point of failure
- **Complexity**: Complex failure handling and recovery logic

**Best Use Cases:**
- Financial systems requiring strict consistency
- Critical business processes
- Regulatory compliance scenarios
- Systems with infrequent distributed transactions

## 📈 Performance Analysis and Trade-offs

### 🔍 Consistency vs. Performance Trade-offs

```mermaid
graph TD
    A[Consistency Requirements] --> B{Application Type}
    B -->|Financial/Critical| C[Strong Consistency]
    B -->|Social/Content| D[Eventual Consistency]
    B -->|Mixed Requirements| E[Hybrid Approach]

    C --> F[Two-Phase Commit]
    C --> G[Pessimistic Locking]

    D --> H[Async Replication]
    D --> I[CQRS/Event Sourcing/Saga]

    E --> J[Optimistic + Retry]
    E --> K[Dynamic Strategy]

    F --> L[High Latency, Strong Guarantees]
    G --> L
    H --> M[Low Latency, Weak Guarantees]
    I --> M
    J --> N[Balanced Approach]
    K --> N

    style C fill:#ff6b35
    style D fill:#4ecdc4
    style E fill:#feca57
```

### 🎯 Strategy Selection Guidelines

**Choose Optimistic Locking When:**
- Reads far outnumber writes
- Conflicts are rare
- User can tolerate retry scenarios
- Performance is critical

**Choose Pessimistic Locking When:**
- Conflicts are frequent enough that retries dominate
- Data consistency is critical
- Retry logic is complex to implement
- Lock duration is short

**Choose Hybrid Strategy When:**
- Variable load patterns
- Mixed consistency requirements
- Need adaptive behavior
- Want to optimize for both scenarios

**Choose 2PC When:**
- Strong consistency across services required
- ACID properties are mandatory
- Can tolerate increased latency
- Have robust failure recovery mechanisms

Where one strategy overtakes another depends on your schema, transaction length and hardware, so load-test your own workload at several contention levels before choosing on throughput alone.

## 🛠️ Implementation Best Practices

### 🔧 Configuration and Monitoring

**Application Configuration:**
```yaml
# application.yml
spring:
  datasource:
    hikari:
      maximum-pool-size: 50
      minimum-idle: 10
      connection-timeout: 30000
      idle-timeout: 600000
      max-lifetime: 1800000
      # PostgreSQL: fail a lock wait after 5 seconds instead of blocking until the transaction timeout
      connection-init-sql: SET lock_timeout = '5s'

  jpa:
    properties:
      hibernate:
        format_sql: true
        show_sql: false

management:
  endpoints:
    web:
      exposure:
        include: health, metrics, prometheus
  prometheus:
    metrics:
      export:
        enabled: true # Spring Boot 3 key; Boot 2 used management.metrics.export.prometheus.enabled
```

**Monitoring and Alerting:**
```java
@Component
public class ConsistencyMetrics {

    private final MeterRegistry meterRegistry;

    public void recordTransactionAttempt(String strategy) {
        meterRegistry.counter("transaction.attempts", "strategy", strategy).increment();
    }

    public void recordTransactionSuccess(String strategy, Duration duration) {
        meterRegistry.timer("transaction.duration", "strategy", strategy).record(duration);
        meterRegistry.counter("transaction.success", "strategy", strategy).increment();
    }

    public void recordTransactionFailure(String strategy, String reason) {
        meterRegistry.counter("transaction.failures",
            "strategy", strategy,
            "reason", reason).increment();
    }

    public void recordLockContention(String resourceType, long waitTime) {
        meterRegistry.timer("lock.contention.wait",
            "resource", resourceType).record(waitTime, TimeUnit.MILLISECONDS);
    }
}
```

### 🧪 Testing Strategies

**Concurrency Testing:**
```java
@SpringBootTest
class ConcurrencyIntegrationTest {

    @Autowired
    private AdaptiveBookingService bookingService;

    @Autowired
    private RoomRepository roomRepository;

    @Test
    void onlyOneOfTenConcurrentBookingsSucceeds() throws InterruptedException {
        // Setup
        Room room = createTestRoom();
        int threadCount = 10;
        CountDownLatch latch = new CountDownLatch(threadCount);
        AtomicInteger successCount = new AtomicInteger(0);
        AtomicInteger failureCount = new AtomicInteger(0);

        // Execute concurrent bookings
        ExecutorService executor = Executors.newFixedThreadPool(threadCount);
        for (int i = 0; i < threadCount; i++) {
            final int threadId = i;
            executor.submit(() -> {
                try {
                    BookingRequest request = BookingRequest.builder()
                        .roomId(room.getId())
                        .guestName("Guest-" + threadId)
                        .checkInDate(LocalDateTime.now().plusDays(1))
                        .checkOutDate(LocalDateTime.now().plusDays(2))
                        .build();

                    bookingService.bookRoom(request);
                    successCount.incrementAndGet();

                } catch (Exception e) {
                    failureCount.incrementAndGet();
                } finally {
                    latch.countDown();
                }
            });
        }

        // Wait for completion
        assertTrue(latch.await(30, TimeUnit.SECONDS));
        executor.shutdown();

        // Assertions
        assertEquals(1, successCount.get(), "Only one booking should succeed");
        assertEquals(threadCount - 1, failureCount.get(), "Others should fail");
        assertFalse(roomRepository.findById(room.getId()).orElseThrow().getIsAvailable());
    }
}
```

## 🎯 Conclusion and Recommendations

Data consistency in Java enterprise applications requires careful consideration of trade-offs between consistency, availability, and performance. The choice of pattern depends on your specific use case, but here are key recommendations:

### 🏆 Summary of Patterns

1. **Optimistic Locking**: Best for low-contention, read-heavy scenarios
2. **Pessimistic Locking**: Ideal for high-contention, critical consistency needs
3. **Hybrid Strategy**: Optimal for variable load patterns and adaptive systems
4. **Two-Phase Commit**: Required for distributed ACID transactions

### 🚀 Future Considerations

- **Event Sourcing**: For audit trails and temporal consistency
- **CQRS**: For read/write separation and eventual consistency
- **Saga Pattern**: Alternative to 2PC for long-running processes
- **Reactive Patterns**: For high-throughput, low-latency requirements

By implementing these patterns correctly and monitoring their performance, you can build robust Java applications that maintain data consistency while meeting performance requirements. Remember to always test thoroughly under realistic load conditions and have proper monitoring in place to detect and respond to consistency issues quickly.

The key is to start with the simplest approach that meets your consistency requirements and gradually adopt more sophisticated patterns as your system scales and requirements become more complex.