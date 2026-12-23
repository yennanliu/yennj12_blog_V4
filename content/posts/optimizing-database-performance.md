---
title: "Database Performance Optimization: From Slow Queries to Predictable Latency"
date: 2025-08-10T15:28:17+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering"]
tags: ["Database", "Performance", "Optimization", "postgresql", "Redis"]
description: "Find and fix slow PostgreSQL queries: pg_stat_statements, composite and partial indexes, N+1 removal, caching, pool sizing, read replicas and alerts."
readTime: "15 min"
---

Database performance is often the bottleneck in web applications. This post works through the usual fixes for a PostgreSQL-backed service in the order they tend to pay off: find the expensive queries, index them, remove the queries you do not need, cache, then tune connections and replicas.

## The Performance Crisis

The symptoms usually arrive together:

- **Query timeouts**: some queries run for seconds instead of milliseconds
- **Connection pool exhaustion**: 503 errors during peak traffic
- **Cascading failures**: slow queries hold connections and block unrelated operations
- **Poor user experience**: pages wait on the slowest query they need

They share a cause: a slow query holds its connection for longer, so the pool runs dry sooner. That is why the order below starts with the queries and not with the pool size.

## Systematic Performance Analysis

### 1. Query Analysis and Profiling

The first step was understanding where time was being spent:

```sql
-- Log only the statements slower than 1s. (log_statement = 'all' would log
-- every statement, which is expensive on a busy server.)
ALTER SYSTEM SET log_min_duration_statement = 1000;
SELECT pg_reload_conf();

-- Needs shared_preload_libraries = 'pg_stat_statements' and a restart first
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- Where does the time go? (PostgreSQL 13+ column names;
-- before 13 they were total_time / mean_time)
SELECT 
    query,
    calls,
    total_exec_time,
    mean_exec_time,
    rows
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 10;
```

Sort by total time, not mean time: a fast query that runs thousands of times never appears in a "slowest queries" list, yet it can cost more than the slowest one. The two typical offenders are:

```sql
-- Problematic query #1: N+1 query pattern
SELECT * FROM users WHERE id = $1; -- Fast, but called once per row of another result

-- Problematic query #2: Missing index
SELECT * FROM orders 
WHERE created_at BETWEEN $1 AND $2 
AND status = 'pending'
ORDER BY created_at DESC; -- Scans the whole table, then sorts
```

Run the second one under `EXPLAIN (ANALYZE, BUFFERS)` before and after each change. The plan tells you whether the index is used; the timing tells you whether it was worth it.

### 2. Index Strategy Overhaul

Indexes come first because they need no application change:

```sql
-- Composite index for filtering and sorting
CREATE INDEX CONCURRENTLY idx_orders_status_created 
ON orders (status, created_at DESC) 
WHERE status IN ('pending', 'processing');

-- Partial index for looking up active users by email
CREATE INDEX CONCURRENTLY idx_users_active_email 
ON users (email) 
WHERE deleted_at IS NULL;

-- Expression index for case-insensitive searches
CREATE INDEX CONCURRENTLY idx_users_lower_email 
ON users (LOWER(email));
```

**What this changes:**
- The pending-orders query no longer scans and sorts the table. It walks one index range that is already in `created_at DESC` order.
- The partial indexes stay small, but PostgreSQL uses one only when the query's `WHERE` clause implies the index predicate. `status = 'pending'` as a literal qualifies; a generic prepared plan for `status = $3` does not.
- Write cost: every index is extra work for each INSERT, and for each UPDATE that cannot be done as a heap-only tuple (HOT) update. A partial index costs nothing for rows outside its predicate.

### 3. Query Optimization Techniques

#### Eliminating N+1 Queries

```go
// Before: N+1 queries
func GetUsersWithOrders(userIDs []string) ([]*User, error) {
    users := make([]*User, 0, len(userIDs))
    
    for _, id := range userIDs {
        user, err := db.GetUser(id) // 1 query per user
        if err != nil {
            return nil, err
        }
        
        orders, err := db.GetOrdersByUserID(id) // 1 query per user
        if err != nil {
            return nil, err
        }
        
        user.Orders = orders
        users = append(users, user)
    }
    
    return users, nil
}

// After: 2 queries total
func GetUsersWithOrders(userIDs []string) ([]*User, error) {
    // Single query to get all users
    users, err := db.GetUsersByIDs(userIDs)
    if err != nil {
        return nil, err
    }
    
    // Single query to get all orders
    orders, err := db.GetOrdersByUserIDs(userIDs)
    if err != nil {
        return nil, err
    }
    
    // Group orders by user ID in memory
    orderMap := groupOrdersByUserID(orders)
    
    for _, user := range users {
        user.Orders = orderMap[user.ID]
    }
    
    return users, nil
}
```

#### Query Restructuring

```sql
-- Before: the function hides created_at from any index on it
SELECT id, total FROM orders
WHERE DATE(created_at) = '2025-08-01';

-- After: a plain range on the column can use the index
SELECT id, total FROM orders
WHERE created_at >= '2025-08-01'
  AND created_at <  '2025-08-02';
```

The same applies to `LIKE '%electronics%'`: a leading wildcard rules out a B-tree index, and a `pg_trgm` GIN index is the usual fix. Rewriting `IN (SELECT …)` as a join, on the other hand, rarely helps in PostgreSQL, because the planner already turns the subquery into a join.

## Caching Architecture

### Multi-Level Caching Strategy

```go
type CacheHierarchy struct {
    l1 *LocalCache    // Application-level cache
    l2 *RedisCache    // Distributed cache
    l3 *Database      // Source of truth
}

func (ch *CacheHierarchy) GetUser(id string) (*User, error) {
    // L1: Check local cache
    if user, found := ch.l1.Get("user:" + id); found {
        return user.(*User), nil
    }
    
    // L2: Check Redis
    if userData, err := ch.l2.Get("user:" + id); err == nil {
        user := &User{}
        // An entry that does not parse is treated as a miss
        if err := json.Unmarshal(userData, user); err == nil {
            ch.l1.Set("user:"+id, user, time.Minute*5) // Populate L1 cache
            return user, nil
        }
    }
    
    // L3: Query database
    user, err := ch.l3.GetUser(id)
    if err != nil {
        return nil, err
    }
    
    // Populate both cache levels
    if userData, err := json.Marshal(user); err == nil {
        ch.l2.Set("user:"+id, userData, time.Hour)
    }
    ch.l1.Set("user:"+id, user, time.Minute*5)
    
    return user, nil
}
```

### Cache Invalidation Strategy

```go
type CacheInvalidator struct {
    redis *redis.Client // github.com/redis/go-redis/v9
    local *cache.Cache  // github.com/patrickmn/go-cache
}

// Call this after the database transaction has committed. Invalidating earlier
// lets a concurrent reader put the old row straight back into the cache.
func (ci *CacheInvalidator) InvalidateUser(ctx context.Context, userID string) error {
    keys := []string{
        "user:" + userID,
        "user_orders:" + userID,
        "user_preferences:" + userID,
    }

    for _, key := range keys {
        ci.local.Delete(key)
    }
    return ci.redis.Del(ctx, keys...).Err()
}
```

This clears Redis and the local cache of the instance that ran the write. Every other instance keeps its own L1 copy until the TTL expires, up to five minutes with the settings above. If that is too stale, shorten the L1 TTL or broadcast the invalidated keys, for example over Redis pub/sub.

## Connection Pool Optimization

### Database Connection Management

```go
func configurePool(db *sql.DB) {
    db.SetMaxOpenConns(50) // Per process: multiply by the number of instances
    db.SetMaxIdleConns(25)
    db.SetConnMaxLifetime(30 * time.Minute)
    db.SetConnMaxIdleTime(10 * time.Minute)
}
```

The numbers are a starting point, not a recommendation. Two constraints decide them: the sum over all instances must stay below the server's `max_connections`, and past the point where the database's CPUs and disks are busy, more connections only add queueing inside the database.

### Connection Pool Monitoring

`database/sql` already tracks the pool, and the Prometheus Go client ships a collector that exports it, so there is no polling loop to write:

```go
import (
    "database/sql"

    "github.com/prometheus/client_golang/prometheus"
    "github.com/prometheus/client_golang/prometheus/collectors"
)

func monitorConnectionPool(db *sql.DB) {
    // Exports go_sql_in_use_connections, go_sql_max_open_connections,
    // go_sql_wait_count_total and more, labelled db_name="app"
    prometheus.MustRegister(collectors.NewDBStatsCollector(db, "app"))
}
```

The one to watch is `go_sql_wait_count_total`. It is a counter that only grows, so look at its rate: a sustained non-zero rate means requests are waiting for a connection.

## Read Replica Strategy

### Load Balancing Reads and Writes

```go
type DatabaseCluster struct {
    primary  *sql.DB
    replicas []*sql.DB
    next     atomic.Uint64
}

// Writes always go to the primary
func (dc *DatabaseCluster) Exec(ctx context.Context, query string, args ...any) (sql.Result, error) {
    return dc.primary.ExecContext(ctx, query, args...)
}

// Reads go to a replica, unless the caller needs data it has just written
func (dc *DatabaseCluster) Query(ctx context.Context, needFresh bool, query string, args ...any) (*sql.Rows, error) {
    if needFresh || len(dc.replicas) == 0 {
        return dc.primary.QueryContext(ctx, query, args...)
    }
    return dc.nextReplica().QueryContext(ctx, query, args...)
}

// Round-robin; the atomic counter makes it safe for concurrent requests
func (dc *DatabaseCluster) nextReplica() *sql.DB {
    n := dc.next.Add(1) - 1
    return dc.replicas[n%uint64(len(dc.replicas))]
}
```

`needFresh` exists because replication is asynchronous by default: a user who saves a form and is redirected to a page read from a replica may not see the change yet. Reads inside a transaction must also stay on the primary. What this sketch leaves out is health checking: a dead replica keeps receiving its share of the reads.

## Query Result Optimization

### Pagination Best Practices

```sql
-- Inefficient: OFFSET becomes slow with large offsets
SELECT * FROM posts 
ORDER BY created_at DESC 
LIMIT 20 OFFSET 10000;

-- Efficient: Cursor-based pagination
SELECT * FROM posts 
WHERE (created_at, id) < ($1, $2)  -- last row of the previous page
ORDER BY created_at DESC, id DESC
LIMIT 20;

-- The index that lets it start reading at the cursor
CREATE INDEX CONCURRENTLY idx_posts_created_id ON posts (created_at DESC, id DESC);
```

The `id` is not decoration. `created_at` is not unique, so a cursor on the timestamp alone skips the rows that share the boundary timestamp. For the same reason the cursor must keep the full precision of the column: PostgreSQL stores microseconds, and `time.RFC3339` would cut them off.

```go
type CursorPagination struct {
    Cursor string `json:"cursor"`
    Limit  int    `json:"limit"`
}

const postColumns = `SELECT id, title, content, created_at FROM posts `

func (p *PostService) GetPosts(ctx context.Context, page CursorPagination) (*PostsResponse, error) {
    limit := min(max(page.Limit, 1), 100) // Never trust the client's page size

    // Fetch one extra row to learn whether there is a next page
    query := postColumns + `ORDER BY created_at DESC, id DESC LIMIT $1`
    args := []any{limit + 1}

    if page.Cursor != "" {
        createdAt, id, err := decodeCursor(page.Cursor)
        if err != nil {
            return nil, err
        }
        query = postColumns + `WHERE (created_at, id) < ($2, $3)
            ORDER BY created_at DESC, id DESC LIMIT $1`
        args = append(args, createdAt, id)
    }

    rows, err := p.db.QueryContext(ctx, query, args...)
    if err != nil {
        return nil, err
    }
    defer rows.Close()

    posts := make([]*Post, 0, limit+1)
    for rows.Next() {
        post := &Post{}
        if err := rows.Scan(&post.ID, &post.Title, &post.Content, &post.CreatedAt); err != nil {
            return nil, err
        }
        posts = append(posts, post)
    }
    if err := rows.Err(); err != nil {
        return nil, err
    }

    resp := &PostsResponse{Posts: posts}
    if len(posts) > limit {
        resp.Posts = posts[:limit]
        // The last row we return, not the extra one: that row starts the next page
        last := resp.Posts[limit-1]
        resp.NextCursor = encodeCursor(last.CreatedAt, last.ID)
    }
    return resp, nil
}

func encodeCursor(createdAt time.Time, id int64) string {
    return fmt.Sprintf("%s_%d", createdAt.UTC().Format(time.RFC3339Nano), id)
}

func decodeCursor(cursor string) (time.Time, int64, error) {
    ts, idStr, ok := strings.Cut(cursor, "_")
    if !ok {
        return time.Time{}, 0, errors.New("invalid cursor")
    }
    createdAt, err := time.Parse(time.RFC3339Nano, ts)
    if err != nil {
        return time.Time{}, 0, fmt.Errorf("invalid cursor: %w", err)
    }
    id, err := strconv.ParseInt(idStr, 10, 64)
    if err != nil {
        return time.Time{}, 0, fmt.Errorf("invalid cursor: %w", err)
    }
    return createdAt, id, nil
}
```

### Selective Field Loading

```go
// Don't load unnecessary data
type UserSummary struct {
    ID    string `json:"id"`
    Name  string `json:"name"`
    Email string `json:"email"`
}

func (us *UserService) GetUserSummaries(ids []string) ([]*UserSummary, error) {
    query := `
        SELECT id, name, email 
        FROM users 
        WHERE id = ANY($1) 
        AND deleted_at IS NULL`
    
    rows, err := us.db.Query(query, pq.Array(ids))
    if err != nil {
        return nil, err
    }
    defer rows.Close()
    
    summaries := make([]*UserSummary, 0, len(ids))
    for rows.Next() {
        summary := &UserSummary{}
        if err := rows.Scan(&summary.ID, &summary.Name, &summary.Email); err != nil {
            return nil, err
        }
        summaries = append(summaries, summary)
    }
    
    return summaries, rows.Err()
}
```

## Monitoring and Alerting

### Key Metrics Dashboard

Record the duration of every query in a histogram. An average hides the slow tail, and percentiles cannot be recovered from it later.

```go
var (
    queryDuration = promauto.NewHistogramVec(prometheus.HistogramOpts{
        Name:    "db_query_duration_seconds",
        Help:    "Duration of database queries.",
        Buckets: []float64{.001, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10},
    }, []string{"query"})

    cacheRequests = promauto.NewCounterVec(prometheus.CounterOpts{
        Name: "cache_requests_total",
        Help: "Cache lookups by result.",
    }, []string{"result"})
)

// observeQuery takes a short fixed name such as "orders_pending", never the SQL
// text: every distinct label value creates new time series.
func observeQuery(name string, run func() error) error {
    start := time.Now()
    err := run()
    queryDuration.WithLabelValues(name).Observe(time.Since(start).Seconds())
    return err
}

func recordCacheLookup(hit bool) {
    result := "miss"
    if hit {
        result = "hit"
    }
    cacheRequests.WithLabelValues(result).Inc()
}
```

### Automated Performance Alerting

```yaml
# Prometheus alerting rules
groups:
  - name: database_performance
    rules:
      - alert: HighQueryLatency
        expr: histogram_quantile(0.95, sum(rate(db_query_duration_seconds_bucket[5m])) by (le)) > 1
        for: 2m
        annotations:
          summary: "p95 database query latency is above 1s"
          
      - alert: LowCacheHitRate
        expr: |
          sum(rate(cache_requests_total{result="hit"}[5m]))
            / sum(rate(cache_requests_total[5m])) < 0.8
        for: 5m
        annotations:
          summary: "Cache hit rate is below 80%"
          
      - alert: DatabaseConnectionsHigh
        expr: go_sql_in_use_connections / go_sql_max_open_connections > 0.8
        for: 1m
        annotations:
          summary: "Database connection pool is over 80% in use"
```

The thresholds are examples. Set them from your own baseline, measured before the first change, so that you can also show what each change achieved.

## Key Takeaways

1. **Measure first**: Use profiling tools to identify actual bottlenecks
2. **Index strategically**: Create indexes that support your most common query patterns
3. **Cache intelligently**: Implement multi-level caching with proper invalidation
4. **Optimize connections**: Right-size connection pools and monitor utilization
5. **Read replicas**: Distribute read load to improve overall performance
6. **Monitor continuously**: Set up comprehensive metrics and alerting

Database performance optimization is an iterative process. Start with the biggest impact changes (usually indexing and caching), then progressively optimize based on monitoring data and changing usage patterns.

The investment in database performance pays dividends not just in user experience, but also in system reliability, development velocity, and infrastructure costs.