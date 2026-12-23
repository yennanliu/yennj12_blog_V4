---
title: "Microservices Architecture Patterns: Lessons from Scale"
date: 2025-08-10T15:28:17+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture"]
tags: ["Microservices", "Distributed Systems", "Scalability"]
description: "The patterns you need when a monolith is split into microservices: API gateway, service discovery, circuit breakers, sagas, tracing, and the order to adopt them."
readTime: "12 min"
---

Microservices architecture is a common way to let many teams ship one large system independently. However, the transition from monolithic applications to microservices introduces complexity that requires careful consideration of architectural patterns and best practices.

## The Evolution to Microservices

The scenario below is a composite, illustrative one — a monolith that had grown large enough that the following problems appeared (no figures in this post come from a measured system). While the monolith served well initially, the challenges were:

- **Deployment bottlenecks**: Every change required deploying the entire application
- **Technology constraints**: Stuck with legacy technology stacks
- **Team scaling issues**: Multiple teams working on the same codebase
- **Resource inefficiency**: Over-provisioning due to mixed workload characteristics

## Key Architectural Patterns

### 1. API Gateway Pattern

The API Gateway serves as a single entry point for all client requests, providing:

```go
type APIGateway struct {
    routes     map[string]ServiceRoute
    middleware []Middleware
    lb         LoadBalancer
}

func (gw *APIGateway) Route(req *Request) (*Response, error) {
    // Apply middleware chain
    for _, mw := range gw.middleware {
        if err := mw.Process(req); err != nil {
            return nil, err
        }
    }
    
    // Route to appropriate service
    service, ok := gw.routes[req.Path]
    if !ok {
        return nil, ErrRouteNotFound
    }
    return gw.lb.Forward(req, service)
}
```

**Benefits:**
- Centralized authentication and authorization
- Request/response transformation
- Rate limiting and throttling
- Protocol translation

### 2. Database per Service

Each microservice owns its data and database schema:

```sql
-- User Service Database
CREATE TABLE users (
    id UUID PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
);

-- Order Service Database  
CREATE TABLE orders (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL, -- Reference, not foreign key
    total DECIMAL(10,2),
    status VARCHAR(50)
);
```

This pattern ensures:
- **Data isolation**: Services can evolve independently
- **Technology diversity**: Choose the right database for each use case
- **Fault isolation**: Database issues don't cascade across services

### 3. Event-Driven Communication

Asynchronous communication reduces coupling between services:

```go
type EventBus interface {
    Publish(event Event) error
    Subscribe(eventType string, handler EventHandler) error
}

type UserCreatedEvent struct {
    UserID    string    `json:"user_id"`
    Email     string    `json:"email"`
    Timestamp time.Time `json:"timestamp"`
}

func (us *UserService) CreateUser(req CreateUserRequest) error {
    user, err := us.repo.Create(req)
    if err != nil {
        return err
    }
    
    // Publish event for other services. If this fails, the user already exists
    // but nobody was told: see the note below.
    event := UserCreatedEvent{
        UserID:    user.ID,
        Email:     user.Email,
        Timestamp: time.Now(),
    }
    
    return us.eventBus.Publish(event)
}
```

The database write and the publish are two separate systems, so a crash between them loses the event. When consumers must not miss it, write the event to an `outbox` table in the same transaction as the user row and let a separate relay publish it (the transactional outbox pattern). The relay can publish the same event twice, so consumers must be idempotent.

### 4. Circuit Breaker Pattern

Prevent cascading failures in distributed systems. After `maxFailures` consecutive failures the breaker opens and rejects calls immediately; once `timeout` has passed it lets exactly one probe through, and that probe decides whether it closes or opens again. The mutex matters because every request goroutine shares the breaker, and it is released while `operation` runs so that one slow call does not block the others.

```go
type State int

const (
    Closed State = iota
    Open
    HalfOpen
)

var ErrCircuitOpen = errors.New("circuit breaker is open")

type CircuitBreaker struct {
    maxFailures int
    timeout     time.Duration

    mu       sync.Mutex
    failures int
    state    State
    openedAt time.Time
}

func (cb *CircuitBreaker) Call(operation func() error) error {
    if err := cb.allow(); err != nil {
        return err
    }

    success := false
    // Deferred so that a panic in operation also counts as a failure
    defer func() { cb.record(success) }()

    err := operation()
    success = err == nil
    return err
}

func (cb *CircuitBreaker) allow() error {
    cb.mu.Lock()
    defer cb.mu.Unlock()

    switch cb.state {
    case Open:
        if time.Since(cb.openedAt) < cb.timeout {
            return ErrCircuitOpen
        }
        cb.state = HalfOpen // this caller becomes the single probe
        return nil
    case HalfOpen:
        return ErrCircuitOpen // the probe is still in flight
    default:
        return nil
    }
}

func (cb *CircuitBreaker) record(success bool) {
    cb.mu.Lock()
    defer cb.mu.Unlock()

    if cb.state == Open {
        return // late result of a call that started before the breaker opened
    }
    if success {
        cb.state = Closed
        cb.failures = 0
        return
    }
    cb.failures++
    if cb.state == HalfOpen || cb.failures >= cb.maxFailures {
        cb.state = Open
        cb.openedAt = time.Now()
    }
}
```

This shows the mechanism. In production, a tested library such as `sony/gobreaker` adds rolling windows, failure ratios and state-change hooks.

## Implementation Challenges and Solutions

### Service Discovery

Dynamic service discovery is crucial in containerized environments, because instances come and go and their addresses change. Setting an address in an environment variable registers nothing by itself: the service (or a sidecar agent) has to register with Consul on startup, with a health check, and deregister on shutdown.

```yaml
# docker-compose.yml
services:
  consul:
    image: hashicorp/consul:1.20
    command: agent -dev -client=0.0.0.0   # dev mode: in-memory, single node

  user-service:
    image: user-service:latest
    ports:
      - "8080:8080"
    environment:
      - CONSUL_HTTP_ADDR=consul:8500   # the service registers itself here at startup
    depends_on:
      - consul
```

On Kubernetes you rarely need this: a `Service` object plus cluster DNS already does the registration and lookup.

### Distributed Tracing

Understanding request flows across services. The example uses OpenTelemetry (`go.opentelemetry.io/otel`); the older OpenTracing API was archived in 2022.

```go
var tracer = otel.Tracer("order-service")

func (h *Handler) ProcessOrder(w http.ResponseWriter, r *http.Request) {
    ctx, span := tracer.Start(r.Context(), "process_order")
    defer span.End()

    var req OrderRequest
    if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
        http.Error(w, "invalid request body", http.StatusBadRequest)
        return
    }

    // Passing ctx on is what links the child spans to this one
    order, err := h.placeOrder(ctx, req)
    if err != nil {
        span.RecordError(err)
        span.SetStatus(codes.Error, "order failed")
        http.Error(w, "could not process order", http.StatusBadGateway)
        return
    }

    w.Header().Set("Content-Type", "application/json")
    json.NewEncoder(w).Encode(order)
}

func (h *Handler) placeOrder(ctx context.Context, req OrderRequest) (*Order, error) {
    user, err := h.userClient.GetUser(ctx, req.UserID)
    if err != nil {
        return nil, fmt.Errorf("get user: %w", err)
    }

    payment, err := h.paymentClient.ProcessPayment(ctx, user, req.Amount)
    if err != nil {
        return nil, fmt.Errorf("process payment: %w", err)
    }

    return &Order{UserID: user.ID, PaymentID: payment.ID}, nil
}
```

### Data Consistency

Implementing the Saga pattern for distributed transactions:

```go
type OrderSaga struct {
    steps []SagaStep
}

type SagaStep struct {
    Action     func() error
    Compensate func() error
}

func (s *OrderSaga) Execute() error {
    for i, step := range s.steps {
        if err := step.Action(); err != nil {
            // Undo the completed steps, newest first
            errs := []error{err}
            for j := i - 1; j >= 0; j-- {
                if cerr := s.steps[j].Compensate(); cerr != nil {
                    errs = append(errs, fmt.Errorf("compensate step %d: %w", j, cerr))
                }
            }
            return errors.Join(errs...)
        }
    }

    return nil
}
```

This in-memory version stops at the first crash: if the process dies halfway, nothing runs the compensations. A real saga persists its progress after every step, retries failed compensations, and therefore needs every action and compensation to be idempotent.

## Monitoring and Observability

Comprehensive monitoring is essential:

### Metrics to Track
- **Service-level metrics**: Response time, throughput, error rate
- **Business metrics**: User registration rate, order completion rate
- **Infrastructure metrics**: CPU, memory, network utilization

### Centralized Logging
```json
{
  "timestamp": "2024-08-10T10:00:00Z",
  "service": "user-service",
  "trace_id": "abc123",
  "span_id": "def456",
  "level": "info",
  "message": "User created successfully",
  "user_id": "user-789"
}
```

## Performance Considerations

### Caching Strategies

Implement multi-level caching:

```go
var ErrCacheMiss = errors.New("cache miss")

type CacheManager struct {
    local *cache.Cache  // github.com/patrickmn/go-cache
    redis *redis.Client // github.com/redis/go-redis/v9
}

func (cm *CacheManager) Get(ctx context.Context, key string) (string, error) {
    // Check local cache first
    if val, found := cm.local.Get(key); found {
        return val.(string), nil
    }

    // Check Redis
    val, err := cm.redis.Get(ctx, key).Result()
    switch {
    case err == nil:
        cm.local.Set(key, val, time.Minute)
        return val, nil
    case errors.Is(err, redis.Nil):
        return "", ErrCacheMiss
    default:
        return "", err // Redis is unreachable, which is not the same as a miss
    }
}
```

### Connection Pooling

Manage database connections efficiently. In Go the pool limits are set on the `*sql.DB` after opening it:

```go
db := sql.OpenDB(connector) // connector is a driver.Connector

db.SetMaxOpenConns(25)
db.SetMaxIdleConns(25)
db.SetConnMaxLifetime(5 * time.Minute)
db.SetConnMaxIdleTime(5 * time.Minute)
```

The limit is per process: 20 instances with 25 connections each can open 500 connections, so check the total against the database's `max_connections`.

## Lessons Learned

### 1. Start Simple
Don't try to implement all patterns at once. Begin with:
- API Gateway for routing
- Basic service discovery
- Centralized logging

### 2. Invest in Tooling
Build or adopt tools for:
- Service mesh (Istio, Linkerd)
- Monitoring (Prometheus, Grafana)
- Tracing (Jaeger, Zipkin)

### 3. Team Organization
Align team structure with service boundaries (Conway's Law):
- Each team owns end-to-end responsibility for their services
- Clear service contracts and SLAs
- Regular cross-team communication

### 4. Gradual Migration
Use the Strangler Fig pattern to gradually migrate from monolith:

1. Identify bounded contexts
2. Extract read-only services first
3. Migrate write operations carefully
4. Maintain backward compatibility

## Conclusion

Microservices architecture offers significant benefits for scalable systems, but success depends on carefully implementing proven patterns and practices. Focus on:

- **Clear service boundaries** based on business domains
- **Robust communication patterns** with proper error handling
- **Comprehensive observability** for debugging and monitoring
- **Gradual adoption** to minimize risk

The journey to microservices is complex, but with the right patterns and tooling, organizations can build systems that scale effectively while maintaining developer productivity and system reliability.

Remember: microservices are not a silver bullet. Evaluate whether the benefits justify the added complexity for your specific use case and organization maturity.