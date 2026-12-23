---
title: "Building Resilient Systems: Handling Failure at Scale"
date: 2025-08-10T15:28:17+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering", "architecture"]
tags: ["resilience", "Reliability", "Distributed Systems"]
description: "Timeouts, circuit breakers, retries, bulkheads, load shedding and fallbacks in Go: how each one stops a slow dependency from taking down its callers."
readTime: "12 min"
---

System failures are inevitable. The question isn't whether your system will fail, but how gracefully it handles those failures.

Most outages that spread do so by the same route: one dependency slows down, callers pile up waiting for it, and the callers run out of threads, connections or memory. The patterns in this post all cut that chain at a different point.

```
request
   │
   ▼
┌──────────────┐  too busy   ┌──────────────────┐
│ Load shedder │────────────▶│ 503 + Retry-After│
└──────┬───────┘             └──────────────────┘
       ▼
┌──────────────┐  pool full  ┌──────────────────┐
│ Bulkhead     │────────────▶│                  │
└──────┬───────┘             │                  │
       ▼                     │ Fallback         │
┌──────────────┐  exhausted  │ (cached, partial │
│ Retry        │────────────▶│  or simpler      │
└──────┬───────┘             │  answer)         │
       ▼                     │                  │
┌──────────────┐  open       │                  │
│ Breaker      │────────────▶│                  │
└──────┬───────┘             └──────────────────┘
       ▼
  dependency (always called with a timeout)
```

The examples are Go 1.22+ and use only the standard library. They form one package, so later snippets reuse earlier types. They are written to show the mechanism; for production, prefer a maintained library such as `sony/gobreaker` (Go) or resilience4j (Java).

## Start with Timeouts

Every pattern below assumes that a call to a dependency ends. A call without a timeout can hold its slot forever, and then no breaker opens and no pool drains. Go's `http.Client` has no timeout by default, so set one, or pass a `context` with a deadline to every remote call.

Make timeouts shrink as you go deeper. If the client gives up after 2 seconds, work that a backend does after that point is wasted.

## Circuit Breaker

A circuit breaker stops calling a dependency that keeps failing, so callers fail immediately instead of waiting for a timeout. It also gives the dependency room to recover.

```
          N consecutive failures
┌────────┐ ─────────────────────▶ ┌────────┐
│ CLOSED │                        │  OPEN  │ rejects calls
└────────┘                        └────────┘
     ▲                             │      ▲
     │ probe succeeds              │      │ probe fails
     │                  timeout    ▼      │
     │                  ┌───────────────┐ │
     └───────────────── │   HALF-OPEN   │─┘
                        │ one probe only│
                        └───────────────┘
```

```go
package resilience

import (
	"errors"
	"sync"
	"time"
)

var ErrCircuitOpen = errors.New("circuit breaker is open")

type state int

const (
	closed state = iota
	open
	halfOpen
)

type Breaker struct {
	maxFailures  int
	resetTimeout time.Duration

	mu         sync.Mutex
	state      state
	generation int // incremented on every state change
	failures   int // consecutive failures while closed
	openedAt   time.Time
}

func NewBreaker(maxFailures int, resetTimeout time.Duration) *Breaker {
	return &Breaker{maxFailures: maxFailures, resetTimeout: resetTimeout}
}

func (b *Breaker) Do(op func() error) error {
	generation, err := b.before()
	if err != nil {
		return err
	}

	succeeded := false
	// Deferred so that a panic in op counts as a failure
	defer func() { b.after(generation, succeeded) }()

	err = op()
	succeeded = err == nil
	return err
}

func (b *Breaker) before() (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	switch b.state {
	case open:
		if time.Since(b.openedAt) < b.resetTimeout {
			return 0, ErrCircuitOpen
		}
		b.transition(halfOpen) // this caller becomes the probe
	case halfOpen:
		return 0, ErrCircuitOpen // a probe is already running
	}
	return b.generation, nil
}

func (b *Breaker) after(generation int, succeeded bool) {
	b.mu.Lock()
	defer b.mu.Unlock()

	if generation != b.generation {
		return // a slow call from before the last state change
	}
	if succeeded {
		b.failures = 0
		if b.state == halfOpen {
			b.transition(closed)
		}
		return
	}
	b.failures++
	if b.state == halfOpen || b.failures >= b.maxFailures {
		b.transition(open)
	}
}

func (b *Breaker) transition(next state) {
	b.state = next
	b.generation++
	b.failures = 0
	if next == open {
		b.openedAt = time.Now()
	}
}
```

Two details are easy to miss. The state check and the state change happen under one lock, so only one goroutine can become the probe. And the generation counter discards results from calls that started before the breaker changed state; otherwise a slow success from before the outage could close it again.

Decide what counts as a failure. Timeouts and 5xx responses do. A 404 or a validation error means the dependency is working, so handle it outside `op`.

Counting consecutive failures works for low traffic. Under high traffic a dependency can fail half its calls and never fail N in a row, so use a failure *rate* over a time window instead.

## Retries with Backoff and Jitter

```go
package resilience

import (
	"context"
	"fmt"
	"math/rand/v2"
	"time"
)

type RetryPolicy struct {
	MaxAttempts int
	BaseDelay   time.Duration
	MaxDelay    time.Duration
	Retryable   func(error) bool
}

func Retry(ctx context.Context, p RetryPolicy, op func(context.Context) error) error {
	var err error
	for attempt := 1; ; attempt++ {
		if err = op(ctx); err == nil {
			return nil
		}
		if !p.Retryable(err) {
			return err
		}
		if attempt >= p.MaxAttempts {
			return fmt.Errorf("gave up after %d attempts: %w", attempt, err)
		}
		select {
		case <-time.After(p.delay(attempt)):
		case <-ctx.Done():
			return fmt.Errorf("%w (last error: %w)", ctx.Err(), err)
		}
	}
}

// delay picks a random point between 0 and the exponential ceiling.
func (p RetryPolicy) delay(attempt int) time.Duration {
	ceiling := p.BaseDelay
	for i := 1; i < attempt && ceiling < p.MaxDelay; i++ {
		ceiling *= 2
	}
	ceiling = min(ceiling, p.MaxDelay)
	return rand.N(ceiling + 1)
}
```

The jitter covers the whole range, not a small percentage on top. When a thousand clients fail at the same moment, adding 10% of noise still sends them back in one wave; spreading them from zero to the ceiling does not.

Retries can also cause outages:

- **Retry at one layer only.** If three nested services each make 3 attempts, one user request can become 3 × 3 × 3 = 27 calls to the deepest one, exactly when it is struggling.
- **Retry only idempotent operations**, or send an idempotency key. A payment that timed out may still have gone through.
- **Do not retry an open breaker.** Make `Retryable` return `false` for `ErrCircuitOpen`.

## Bulkheads and Load Shedding

Both patterns are the same mechanism, a limit on concurrent work, applied in different places. A bulkhead limits calls to *one dependency*, so a slow recommendation service cannot take every goroutine and connection that checkout needs. A load shedder limits work accepted by *the whole server*.

```go
package resilience

import (
	"context"
	"errors"
	"time"
)

var ErrOverloaded = errors.New("concurrency limit reached")

type Limiter struct {
	slots   chan struct{}
	maxWait time.Duration
}

func NewLimiter(maxConcurrent int, maxWait time.Duration) *Limiter {
	return &Limiter{slots: make(chan struct{}, maxConcurrent), maxWait: maxWait}
}

func (l *Limiter) Do(ctx context.Context, op func(context.Context) error) error {
	if err := l.acquire(ctx); err != nil {
		return err
	}
	defer func() { <-l.slots }()
	return op(ctx)
}

func (l *Limiter) acquire(ctx context.Context) error {
	select {
	case l.slots <- struct{}{}:
		return nil
	default: // no free slot right now
	}

	timer := time.NewTimer(l.maxWait)
	defer timer.Stop()
	select {
	case l.slots <- struct{}{}:
		return nil
	case <-timer.C:
		return ErrOverloaded
	case <-ctx.Done():
		return ctx.Err()
	}
}
```

As a load shedder, it sits in front of the handlers:

```go
package resilience

import (
	"context"
	"errors"
	"net/http"
)

func Shed(l *Limiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := l.Do(r.Context(), func(context.Context) error {
			next.ServeHTTP(w, r)
			return nil
		})
		if errors.Is(err, ErrOverloaded) {
			w.Header().Set("Retry-After", "1")
			http.Error(w, "overloaded", http.StatusServiceUnavailable)
		}
	})
}
```

Keep `maxWait` short. A long queue does not add capacity, it only makes every request slow, and many will be answered after the client has gone. To choose the limit, use Little's law: concurrent requests = arrival rate × average latency. At 200 requests per second and 50 ms each, about 10 are in flight, so a limit of 20 to 30 leaves headroom while still stopping a pile-up.

To protect important traffic, give it its own limiter. When the server is full, batch jobs are then refused before checkouts are. Health check endpoints must bypass the shedder, or the orchestrator will restart servers for being busy.

## Graceful Degradation

When a call fails, some answer is often better than none: results without personalisation, a price from a cache, a page without its reviews.

```go
package resilience

import "context"

// WithFallback reports degraded=true when the fallback produced the value.
func WithFallback[T any](
	ctx context.Context,
	primary, fallback func(context.Context) (T, error),
) (value T, degraded bool, err error) {
	if value, err = primary(ctx); err == nil {
		return value, false, nil
	}
	if ctx.Err() != nil {
		return value, false, err // the caller is gone; do no more work
	}
	value, err = fallback(ctx)
	return value, true, err
}
```

For example, a search service can fall back from ML ranking to plain text search:

```go
package resilience

import "context"

type SearchService struct {
	breaker  *Breaker
	mlRank   func(ctx context.Context, query string) ([]string, error)
	textOnly func(ctx context.Context, query string) ([]string, error)
}

func (s *SearchService) Search(ctx context.Context, query string) ([]string, bool, error) {
	return WithFallback(ctx,
		func(ctx context.Context) (results []string, err error) {
			err = s.breaker.Do(func() error {
				results, err = s.mlRank(ctx, query)
				return err
			})
			return results, err
		},
		func(ctx context.Context) ([]string, error) { return s.textOnly(ctx, query) },
	)
}
```

The breaker decides when to stop trying ML ranking, so no separate health check is needed in the request path. Return and record the `degraded` flag, because a fallback that nobody notices can hide a broken feature for weeks. Test the fallback regularly too: code that runs only during incidents tends to be broken when it is needed.

Not everything has a safe fallback. An authorisation check that fails must deny the request, not assume yes.

## Health Checks

Orchestrators ask two different questions, and mixing them up is a common way to turn a small failure into a full outage:

| Probe | Question | On failure | Check dependencies? |
|-------|----------|------------|---------------------|
| **Liveness** | Is this process stuck? | Restart it | No |
| **Readiness** | Should it receive traffic now? | Stop routing to it | Only those it cannot serve anything without |

If liveness pings the database, a database blip restarts every instance at once, and they all come back cold and reconnect together.

```go
package resilience

import (
	"context"
	"net/http"
	"time"
)

func Liveness(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
}

// Readiness runs one check, e.g. db.PingContext, with its own timeout.
func Readiness(check func(context.Context) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), time.Second)
		defer cancel()
		if err := check(ctx); err != nil {
			http.Error(w, "not ready", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	}
}
```

Even readiness needs care with shared dependencies. If all instances fail readiness together, the load balancer has nowhere to send traffic, and users get errors instead of a degraded page.

## Test It by Breaking It

None of this is trustworthy until it has been exercised. Wrapping the HTTP transport is enough to inject faults in a test environment:

```go
package resilience

import (
	"errors"
	"math/rand/v2"
	"net/http"
	"time"
)

type FaultInjector struct {
	Next      http.RoundTripper
	ErrorRate float64 // 0 to 1
	Delay     time.Duration
}

func (f FaultInjector) RoundTrip(r *http.Request) (*http.Response, error) {
	select {
	case <-time.After(f.Delay):
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
	if rand.Float64() < f.ErrorRate {
		return nil, errors.New("injected fault")
	}
	return f.Next.RoundTrip(r)
}
```

Inject delay before you inject errors. Fast errors are easy to survive; slow responses are what fill pools. State the expectation first ("search stays under one second with text-only results when ranking takes 10 seconds"), then check it.

## What to Alert On

The patterns hide failures by design, so they need their own signals. Export a breaker state gauge and counters for calls, retries, shed requests and degraded responses, then alert on them. The metric names below are the ones you would define in your service:

```yaml
groups:
  - name: resilience
    rules:
      - alert: CircuitBreakerOpen
        expr: circuit_breaker_state == 2   # 0 closed, 1 half-open, 2 open
        for: 1m
        annotations:
          summary: "Breaker open for {{ $labels.dependency }}"

      - alert: RetryRatioHigh
        expr: |
          sum by (dependency) (rate(retries_total[5m]))
            / sum by (dependency) (rate(calls_total[5m])) > 0.1
        for: 5m
        annotations:
          summary: "More than 10% of calls to {{ $labels.dependency }} are retries"

      - alert: SheddingLoad
        expr: sum(rate(requests_shed_total[5m])) > 1
        for: 5m
        annotations:
          summary: "Server is rejecting requests to protect itself"
```

The thresholds are starting points; set yours from normal traffic.

## Which One First?

| Symptom | Add |
|---------|-----|
| Requests hang when a dependency is slow | Timeouts, then a bulkhead |
| Occasional brief errors reach users | Retries with jitter, at one layer |
| A dependency is down and everything is slow | Circuit breaker with a fallback |
| The service itself falls over at peak | Load shedding |
| Instances restart in waves during incidents | Separate liveness from readiness |

Add them in response to a failure you have seen or tested for. Each one is more state to configure and one more thing that can be wrong during an incident.
