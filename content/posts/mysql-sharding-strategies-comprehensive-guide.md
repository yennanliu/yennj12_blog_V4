---
title: "MySQL Sharding Strategies: A Comprehensive Guide to Horizontal Scaling, Partitioning Methods, and Implementation Patterns"
date: 2025-09-29T07:54:22+08:00
draft: false
description: "Shard MySQL without regret: range, hash and directory-based sharding compared, shard key selection, cross-shard queries and when you need it at all."
categories: ["all", "engineering", "architecture"]
tags: ["Database Architecture", "Distributed Systems", "Scalability", "Database"]
authors: ["yen"]
readTime: "22 min"
---

## 🎯 Introduction

Database sharding is a critical technique for achieving horizontal scalability in large-scale applications. As data volumes grow beyond what a single database instance can handle efficiently, sharding becomes essential for maintaining performance and availability. This comprehensive guide explores MySQL sharding strategies, comparing different approaches, implementation patterns, and real-world considerations.

Sharding involves distributing data across multiple database instances (shards), where each shard contains a subset of the total data. This approach enables applications to scale beyond the limitations of vertical scaling and provides better resource utilization across multiple servers.

## 📚 Understanding Database Sharding

### 🔍 What is Sharding?

```mermaid
graph TD
    A[Application Layer] --> B[Shard Router/Proxy]

    B --> C[Shard 1<br/>Users 1-1000]
    B --> D[Shard 2<br/>Users 1001-2000]
    B --> E[Shard 3<br/>Users 2001-3000]
    B --> F["Shard N<br/>Users (N-1)*1000+1 to N*1000"]

    C --> G[(MySQL Instance 1)]
    D --> H[(MySQL Instance 2)]
    E --> I[(MySQL Instance 3)]
    F --> J[(MySQL Instance N)]

    style A fill:#ff6b6b
    style B fill:#4ecdc4
    style G fill:#feca57
    style H fill:#feca57
    style I fill:#feca57
    style J fill:#feca57
```

Sharding splits a large database into smaller, more manageable pieces called shards. Each shard is an independent database that contains a subset of the application's data. The application uses a shard key to determine which shard should store or retrieve specific data.

### 🎯 When to Consider Sharding

**Consider sharding when:**
- Single database performance becomes a bottleneck
- Data size exceeds storage capacity of single instance
- Read/write operations exceed single server capabilities
- Data must stay in a region, for latency or legal reasons

**Avoid sharding if:**
- Application can scale vertically (more CPU/RAM/storage)
- Read replicas can solve read performance issues
- Data size is manageable for single instance
- Application complexity increase isn't justified

Sharding does not give you high availability. More shards mean more machines that can fail, and each one still needs its own replica and failover.

## 🛠️ MySQL Sharding Strategies

The examples share two building blocks. The strategies are alternatives: an application uses one of them. Entity classes (`User`, `Product`, `Order`) and their `RowMapper`s are left out.

```java
public interface ShardingStrategy {

    String determineShardKey(Object shardingValue);

    List<String> getAllShardKeys();
}

// One connection pool and one JdbcTemplate per shard, all created at startup.
// Never share a single JdbcTemplate and call setDataSource() per request: two
// concurrent requests would overwrite each other's shard.
public class ShardConnections implements AutoCloseable {

    private final Map<String, HikariDataSource> dataSources = new LinkedHashMap<>();
    private final Map<String, JdbcTemplate> templates = new LinkedHashMap<>();

    public ShardConnections(Map<String, HikariConfig> configs) {
        configs.forEach((shardKey, config) -> {
            HikariDataSource dataSource = new HikariDataSource(config);
            dataSources.put(shardKey, dataSource);
            templates.put(shardKey, new JdbcTemplate(dataSource));
        });
    }

    public JdbcTemplate jdbc(String shardKey) {
        JdbcTemplate jdbc = templates.get(shardKey);
        if (jdbc == null) {
            throw new IllegalArgumentException("Unknown shard: " + shardKey);
        }
        return jdbc;
    }

    public Map<String, HikariDataSource> dataSources() {
        return Collections.unmodifiableMap(dataSources);
    }

    @Override
    public void close() {
        dataSources.values().forEach(HikariDataSource::close);
    }
}
```

The configuration that creates the `ShardConnections` bean is in [Connection Pool Management](#2-connection-pool-management).

### 1. Range-Based Sharding

Range-based sharding distributes data based on ranges of the shard key values.

```mermaid
graph TD
    A[Shard Key: User ID] --> B{Range Check}

    B -->|1-10000| C[Shard 1]
    B -->|10001-20000| D[Shard 2]
    B -->|20001-30000| E[Shard 3]
    B -->|30001+| F[Shard N]

    C --> G[MySQL Server 1<br/>user_id: 1-10000]
    D --> H[MySQL Server 2<br/>user_id: 10001-20000]
    E --> I[MySQL Server 3<br/>user_id: 20001-30000]
    F --> J[MySQL Server N<br/>user_id: 30001+]

    style A fill:#ff6b6b
    style B fill:#4ecdc4
    style G fill:#feca57
    style H fill:#feca57
    style I fill:#feca57
    style J fill:#feca57
```

#### 🛠️ Range-Based Implementation

```java
@Component
public class RangeBasedShardingStrategy implements ShardingStrategy {

    public record ShardRange(long min, long max) {
        boolean contains(long value) { return value >= min && value <= max; }
        boolean overlaps(long from, long to) { return from <= max && to >= min; }
    }

    private final Map<String, ShardRange> shardRanges = new LinkedHashMap<>();

    public RangeBasedShardingStrategy() {
        shardRanges.put("shard1", new ShardRange(1L, 10_000L));
        shardRanges.put("shard2", new ShardRange(10_001L, 20_000L));
        shardRanges.put("shard3", new ShardRange(20_001L, 30_000L));
        shardRanges.put("shard4", new ShardRange(30_001L, Long.MAX_VALUE));
    }

    @Override
    public String determineShardKey(Object shardingValue) {
        long value = ((Number) shardingValue).longValue();

        return shardRanges.entrySet().stream()
            .filter(entry -> entry.getValue().contains(value))
            .map(Map.Entry::getKey)
            .findFirst()
            .orElseThrow(() -> new IllegalArgumentException("No shard found for value: " + value));
    }

    @Override
    public List<String> getAllShardKeys() {
        return List.copyOf(shardRanges.keySet());
    }

    // Range queries only touch the shards that overlap the range
    public List<String> getShardsForRange(long minValue, long maxValue) {
        return shardRanges.entrySet().stream()
            .filter(entry -> entry.getValue().overlaps(minValue, maxValue))
            .map(Map.Entry::getKey)
            .toList();
    }
}

// User service with range-based sharding
@Service
public class UserService {

    private static final String INSERT_SQL =
        "INSERT INTO users (id, username, email, created_at) VALUES (?, ?, ?, ?)";

    private final RangeBasedShardingStrategy shardingStrategy;
    private final ShardConnections shards;

    public UserService(RangeBasedShardingStrategy shardingStrategy, ShardConnections shards) {
        this.shardingStrategy = shardingStrategy;
        this.shards = shards;
    }

    private JdbcTemplate jdbcFor(Long userId) {
        return shards.jdbc(shardingStrategy.determineShardKey(userId));
    }

    public User findById(Long userId) {
        return jdbcFor(userId).queryForObject(
            "SELECT * FROM users WHERE id = ?", new UserRowMapper(), userId);
    }

    public List<User> findByIdRange(Long minId, Long maxId) {
        List<User> allUsers = new ArrayList<>();
        for (String shardKey : shardingStrategy.getShardsForRange(minId, maxId)) {
            allUsers.addAll(shards.jdbc(shardKey).query(
                "SELECT * FROM users WHERE id BETWEEN ? AND ?", new UserRowMapper(), minId, maxId));
        }
        allUsers.sort(Comparator.comparing(User::getId));
        return allUsers;
    }

    public void save(User user) {
        jdbcFor(user.getId()).update(INSERT_SQL,
            user.getId(), user.getUsername(), user.getEmail(), user.getCreatedAt());
    }

    // One batch per shard. There is no transaction across shards: if the second
    // shard fails, the rows on the first one stay.
    public void saveBatch(List<User> users) {
        Map<String, List<User>> usersByShard = users.stream()
            .collect(Collectors.groupingBy(user -> shardingStrategy.determineShardKey(user.getId())));

        usersByShard.forEach((shardKey, shardUsers) -> {
            List<Object[]> batchArgs = shardUsers.stream()
                .map(user -> new Object[]{
                    user.getId(), user.getUsername(), user.getEmail(), user.getCreatedAt()})
                .toList();
            shards.jdbc(shardKey).batchUpdate(INSERT_SQL, batchArgs);
        });
    }
}
```

#### ✅ Range-Based Sharding Pros and Cons

**✅ Advantages:**
- Simple to understand and implement
- Efficient for range queries
- Easy to add new shards for growing data
- Sequential data stays together

**❌ Disadvantages:**
- Hot spots with uneven data distribution
- Difficult to balance load across shards
- Range boundaries may become outdated
- Sequential access patterns can overload single shards

**🎯 Use Cases:**
- Time-series data (timestamps)
- Sequential IDs or auto-increment keys
- Geographic data distribution
- Log data partitioned by date

### 2. Hash-Based Sharding

Hash-based sharding uses a hash function to distribute data evenly across shards.

```mermaid
graph TD
    A[Shard Key: User ID] --> B["Hash Function<br/>hash(user_id) % num_shards"]

    B --> C[Result: 0<br/>Shard 1]
    B --> D[Result: 1<br/>Shard 2]
    B --> E[Result: 2<br/>Shard 3]
    B --> F[Result: 3<br/>Shard 4]

    C --> G[MySQL Server 1<br/>Hash Result: 0]
    D --> H[MySQL Server 2<br/>Hash Result: 1]
    E --> I[MySQL Server 3<br/>Hash Result: 2]
    F --> J[MySQL Server 4<br/>Hash Result: 3]

    style A fill:#ff6b6b
    style B fill:#4ecdc4
    style G fill:#feca57
    style H fill:#feca57
    style I fill:#feca57
    style J fill:#feca57
```

#### 🛠️ Hash-Based Implementation

The class shows two ways to map a key to a shard: plain modulo, and a consistent hash ring. Use one of them, because they place the same key on different shards. Averages need care when they are combined across shards: the average of per-shard averages is wrong unless every shard has the same number of rows, so `getProductStatistics` adds up sums and counts and divides at the end.

```java
@Component
public class HashBasedShardingStrategy implements ShardingStrategy {

    // The order is part of the routing: changing it moves data
    private final List<String> shardKeys = List.of("shard0", "shard1", "shard2", "shard3");

    public HashBasedShardingStrategy() {
        buildRing();
    }

    @Override
    public String determineShardKey(Object shardingValue) {
        int hash = hashFunction(shardingValue);
        // Math.floorMod, not Math.abs(hash) % n: Math.abs(Integer.MIN_VALUE) is negative
        int shardIndex = Math.floorMod(hash, shardKeys.size());
        return shardKeys.get(shardIndex);
    }

    private int hashFunction(Object value) {
        if (value == null) {
            return 0;
        }

        // Plain modulo hashing (see determineShardKeyConsistent for a hash ring)
        return value.hashCode();
    }

    // Real consistent hashing: a hash ring with virtual nodes. When a shard is
    // added, only ~1/N of the keys move. (MD5 followed by "% number of shards" is
    // still modulo hashing: changing N remaps most keys.)
    private static final int VIRTUAL_NODES_PER_SHARD = 160;
    private final TreeMap<Long, String> ring = new TreeMap<>();

    private void buildRing() {
        for (String shardKey : shardKeys) {
            for (int v = 0; v < VIRTUAL_NODES_PER_SHARD; v++) {
                ring.put(md5Hash(shardKey + "#vn" + v), shardKey);
            }
        }
    }

    public String determineShardKeyConsistent(Object shardingValue) {
        if (shardingValue == null) {
            return shardKeys.get(0);
        }
        long hash = md5Hash(String.valueOf(shardingValue));
        // First virtual node clockwise from the key's position; wrap around at the end
        Map.Entry<Long, String> entry = ring.ceilingEntry(hash);
        return (entry != null ? entry : ring.firstEntry()).getValue();
    }

    private static long md5Hash(String input) {
        try {
            byte[] digest = MessageDigest.getInstance("MD5")
                    .digest(input.getBytes(StandardCharsets.UTF_8));
            long hash = 0;
            for (int i = 0; i < 8; i++) {
                hash = (hash << 8) | (digest[i] & 0xff);
            }
            return hash;
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("MD5 not available", e);
        }
    }

    @Override
    public List<String> getAllShardKeys() {
        return shardKeys;
    }

    // Shard distribution analysis
    public Map<String, Integer> analyzeDistribution(List<Object> sampleKeys) {
        return sampleKeys.stream()
            .collect(Collectors.groupingBy(
                this::determineShardKey,
                Collectors.collectingAndThen(
                    Collectors.counting(),
                    Math::toIntExact
                )
            ));
    }
}

// Product service with hash-based sharding
@Service
public class ProductService {

    private final HashBasedShardingStrategy shardingStrategy;
    private final ShardConnections shards;

    public ProductService(HashBasedShardingStrategy shardingStrategy, ShardConnections shards) {
        this.shardingStrategy = shardingStrategy;
        this.shards = shards;
    }

    private JdbcTemplate jdbcFor(String productId) {
        return shards.jdbc(shardingStrategy.determineShardKey(productId));
    }

    public Optional<Product> findById(String productId) {
        return jdbcFor(productId).query(
            "SELECT * FROM products WHERE id = ?", new ProductRowMapper(), productId)
            .stream().findFirst();
    }

    public List<Product> findByIds(List<String> productIds) {
        // Group by shard: one query per shard instead of one per product
        Map<String, List<String>> idsByShard = productIds.stream()
            .collect(Collectors.groupingBy(shardingStrategy::determineShardKey));

        List<Product> allProducts = new ArrayList<>();
        idsByShard.forEach((shardKey, ids) -> {
            // Only "?" placeholders are concatenated; the ids are bound as parameters
            String placeholders = String.join(",", Collections.nCopies(ids.size(), "?"));
            allProducts.addAll(shards.jdbc(shardKey).query(
                "SELECT * FROM products WHERE id IN (" + placeholders + ")",
                new ProductRowMapper(), ids.toArray()));
        });
        return allProducts;
    }

    public void save(Product product) {
        jdbcFor(product.getId()).update(
            "INSERT INTO products (id, name, price, category_id, created_at) VALUES (?, ?, ?, ?, ?) " +
            "ON DUPLICATE KEY UPDATE name = VALUES(name), price = VALUES(price), " +
            "category_id = VALUES(category_id), updated_at = NOW()",
            product.getId(),
            product.getName(),
            product.getPrice(),
            product.getCategoryId(),
            product.getCreatedAt()
        );
    }

    // For operations that need to query all shards. As slow as the slowest shard.
    private <T> List<T> queryAllShards(Function<JdbcTemplate, List<T>> query) {
        return shardingStrategy.getAllShardKeys().parallelStream()
            .map(shardKey -> query.apply(shards.jdbc(shardKey)))
            .flatMap(List::stream)
            .toList();
    }

    // Global search across all shards. Each shard must return its own first rows
    // in the global sort order; LIMIT without ORDER BY would drop arbitrary ones.
    public List<Product> searchByName(String text, int limit) {
        return queryAllShards(jdbc -> jdbc.query(
                "SELECT * FROM products WHERE name LIKE ? ORDER BY name LIMIT ?",
                new ProductRowMapper(), "%" + text + "%", limit))
            .stream()
            .sorted(Comparator.comparing(Product::getName))
            .limit(limit)
            .toList();
    }

    public record ProductStatistics(long total, BigDecimal avgPrice, BigDecimal minPrice, BigDecimal maxPrice) {}

    // Analytics query across all shards
    public ProductStatistics getProductStatistics() {
        List<Map<String, Object>> stats = queryAllShards(jdbc -> jdbc.queryForList(
            "SELECT COUNT(*) AS total, SUM(price) AS sum_price, " +
            "MIN(price) AS min_price, MAX(price) AS max_price FROM products"));

        long total = stats.stream().mapToLong(row -> ((Number) row.get("total")).longValue()).sum();
        if (total == 0) {
            return new ProductStatistics(0, null, null, null);
        }
        BigDecimal sum = prices(stats, "sum_price").reduce(BigDecimal.ZERO, BigDecimal::add);
        return new ProductStatistics(
            total,
            sum.divide(BigDecimal.valueOf(total), 2, RoundingMode.HALF_UP),
            prices(stats, "min_price").min(Comparator.naturalOrder()).orElseThrow(),
            prices(stats, "max_price").max(Comparator.naturalOrder()).orElseThrow());
    }

    // SUM, MIN and MAX are NULL on a shard without rows
    private static Stream<BigDecimal> prices(List<Map<String, Object>> stats, String column) {
        return stats.stream().map(row -> (BigDecimal) row.get(column)).filter(Objects::nonNull);
    }
}
```

#### ✅ Hash-Based Sharding Pros and Cons

**✅ Advantages:**
- Even data distribution
- No range hot spots (a single very active key still loads one shard)
- Simple to implement
- Good performance for point queries

**❌ Disadvantages:**
- Difficult to perform range queries
- Complex resharding when adding/removing shards
- Cross-shard joins are expensive
- No data locality for related records

**🎯 Use Cases:**
- User data sharded by user ID
- Product catalogs
- Session data
- Cache-like access patterns

### 3. Directory-Based Sharding

Directory-based sharding uses a lookup service to determine the shard location.

```mermaid
graph TD
    A[Application] --> B[Shard Directory/Router]
    B --> C[(Directory Database)]

    B --> D[Shard 1<br/>Customer A, D, G]
    B --> E[Shard 2<br/>Customer B, E, H]
    B --> F[Shard 3<br/>Customer C, F, I]

    C --> G[Mapping Table<br/>tenant_id -> shard_id]

    style A fill:#ff6b6b
    style B fill:#4ecdc4
    style C fill:#feca57
    style D fill:#45b7d1
    style E fill:#45b7d1
    style F fill:#45b7d1
```

#### 🛠️ Directory-Based Implementation

The directory lives in its own small database:

```sql
CREATE TABLE shards (
    shard_key    VARCHAR(64) PRIMARY KEY,
    max_capacity INT NOT NULL              -- how many tenants this shard should take
);

CREATE TABLE tenant_shard_mapping (
    tenant_id   VARCHAR(64) PRIMARY KEY,   -- one shard per tenant, enforced here
    shard_key   VARCHAR(64) NOT NULL,
    state       VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',  -- ACTIVE or MOVING
    assigned_at TIMESTAMP NOT NULL,
    moved_at    TIMESTAMP NULL
);
```

The hard part is moving a tenant while the application is running. No transaction covers two MySQL servers, and every application instance caches the mapping. The code therefore moves a tenant in small steps, each of which is safe to stop after:

```
 1. state = MOVING      writes for this tenant are refused, reads continue
 2. wait                until writes that had already started are finished
 3. copy + verify       old shard is still the owner; a failure here changes nothing
 4. switch mapping      new shard is the owner, state = ACTIVE
 5. clean up later      delete from the old shard once all cached mappings expired
```

```java
// Shard directory service
@Service
public class ShardDirectoryService {

    public static final Duration CACHE_TTL = Duration.ofMinutes(1);

    // Parents before children, so foreign keys hold while copying
    private static final List<String> TENANT_TABLES =
        List.of("customers", "orders", "order_items", "payments");

    private final JdbcTemplate directory;
    private final ShardConnections shards;
    private final Duration writeDrainTime;
    private final Cache<String, String> shardCache = Caffeine.newBuilder()
        .maximumSize(10_000)
        .expireAfterWrite(CACHE_TTL)
        .build();

    // writeDrainTime must be longer than the longest write transaction
    public ShardDirectoryService(@Qualifier("directoryDataSource") DataSource directoryDataSource,
                                 ShardConnections shards,
                                 @Value("${sharding.write-drain-time:30s}") Duration writeDrainTime) {
        this.directory = new JdbcTemplate(directoryDataSource);
        this.shards = shards;
        this.writeDrainTime = writeDrainTime;
    }

    // For reads: may be up to CACHE_TTL out of date after a move
    public String shardForRead(String tenantId) {
        return shardCache.get(tenantId, id -> loadOrAssign(id).shardKey());
    }

    // For writes: always ask the directory, because a stale answer loses data
    public String shardForWrite(String tenantId) {
        Mapping mapping = loadOrAssign(tenantId);
        if (!mapping.state().equals("ACTIVE")) {
            throw new IllegalStateException("Tenant " + tenantId + " is being moved, retry later");
        }
        return mapping.shardKey();
    }

    private record Mapping(String shardKey, String state) {}

    private Mapping loadOrAssign(String tenantId) {
        return find(tenantId).orElseGet(() -> {
            // Two first requests can arrive together. The primary key lets one INSERT
            // win; both then read the winner's row.
            directory.update(
                "INSERT IGNORE INTO tenant_shard_mapping (tenant_id, shard_key, assigned_at) " +
                "VALUES (?, ?, NOW())",
                tenantId, leastLoadedShard());
            return find(tenantId).orElseThrow();
        });
    }

    private Optional<Mapping> find(String tenantId) {
        return directory.query(
            "SELECT shard_key, state FROM tenant_shard_mapping WHERE tenant_id = ?",
            (rs, rowNum) -> new Mapping(rs.getString("shard_key"), rs.getString("state")),
            tenantId).stream().findFirst();
    }

    // Lowest share of its capacity in use
    private String leastLoadedShard() {
        return directory.queryForObject(
            "SELECT s.shard_key FROM shards s " +
            "LEFT JOIN tenant_shard_mapping m ON m.shard_key = s.shard_key " +
            "GROUP BY s.shard_key, s.max_capacity " +
            "ORDER BY COUNT(m.tenant_id) / s.max_capacity, s.shard_key LIMIT 1",
            String.class);
    }

    // Move tenant to different shard (steps 1 to 4)
    public void moveTenant(String tenantId, String newShardKey) {
        String oldShardKey = shardForWrite(tenantId);
        if (oldShardKey.equals(newShardKey)) {
            return;
        }

        int claimed = directory.update(
            "UPDATE tenant_shard_mapping SET state = 'MOVING' " +
            "WHERE tenant_id = ? AND shard_key = ? AND state = 'ACTIVE'",
            tenantId, oldShardKey);
        if (claimed == 0) {
            throw new IllegalStateException("Tenant " + tenantId + " is already being moved");
        }

        try {
            Thread.sleep(writeDrainTime.toMillis());
            deleteTenantData(tenantId, newShardKey); // leftovers of an earlier failed attempt
            copyTenantData(tenantId, oldShardKey, newShardKey);
            verifyCopy(tenantId, oldShardKey, newShardKey);
        } catch (Exception e) {
            // The old shard never stopped being the owner: accept writes again
            directory.update(
                "UPDATE tenant_shard_mapping SET state = 'ACTIVE' WHERE tenant_id = ?", tenantId);
            throw new IllegalStateException("Move of tenant " + tenantId + " aborted", e);
        }

        directory.update(
            "UPDATE tenant_shard_mapping SET shard_key = ?, state = 'ACTIVE', moved_at = NOW() " +
            "WHERE tenant_id = ?",
            newShardKey, tenantId);
        shardCache.invalidate(tenantId);
    }

    // Step 5: run this later, for example from a scheduled job
    public void cleanUpOldShard(String tenantId, String oldShardKey) {
        Integer safe = directory.queryForObject(
            "SELECT COUNT(*) FROM tenant_shard_mapping WHERE tenant_id = ? AND shard_key <> ? " +
            "AND state = 'ACTIVE' AND moved_at < ?",
            Integer.class, tenantId, oldShardKey,
            Timestamp.from(Instant.now().minus(CACHE_TTL.multipliedBy(2))));
        if (safe == null || safe == 0) {
            throw new IllegalStateException("Old copy of tenant " + tenantId + " may still be in use");
        }
        deleteTenantData(tenantId, oldShardKey);
    }

    // Loads one table of one tenant into memory; page by primary key for large tenants.
    // The concatenated names come from TENANT_TABLES and the result set, not from users.
    private void copyTenantData(String tenantId, String sourceShardKey, String targetShardKey) {
        for (String table : TENANT_TABLES) {
            List<Map<String, Object>> rows = shards.jdbc(sourceShardKey).queryForList(
                "SELECT * FROM " + table + " WHERE tenant_id = ?", tenantId);
            if (rows.isEmpty()) {
                continue;
            }
            List<String> columns = List.copyOf(rows.get(0).keySet());
            String sql = "INSERT INTO " + table + " (" + String.join(", ", columns) + ") VALUES ("
                + String.join(", ", Collections.nCopies(columns.size(), "?")) + ")";
            List<Object[]> batchArgs = rows.stream()
                .map(row -> columns.stream().map(row::get).toArray())
                .toList();
            shards.jdbc(targetShardKey).batchUpdate(sql, batchArgs);
        }
    }

    // Row counts catch a partial copy; compare checksums too if the data is critical
    private void verifyCopy(String tenantId, String sourceShardKey, String targetShardKey) {
        for (String table : TENANT_TABLES) {
            long source = countRows(table, tenantId, sourceShardKey);
            long target = countRows(table, tenantId, targetShardKey);
            if (source != target) {
                throw new IllegalStateException(
                    table + ": " + source + " rows in source, " + target + " in target");
            }
        }
    }

    private long countRows(String table, String tenantId, String shardKey) {
        return shards.jdbc(shardKey).queryForObject(
            "SELECT COUNT(*) FROM " + table + " WHERE tenant_id = ?", Long.class, tenantId);
    }

    private void deleteTenantData(String tenantId, String shardKey) {
        for (int i = TENANT_TABLES.size() - 1; i >= 0; i--) { // children before parents
            shards.jdbc(shardKey).update(
                "DELETE FROM " + TENANT_TABLES.get(i) + " WHERE tenant_id = ?", tenantId);
        }
    }

    // Health check for shards
    public Map<String, Boolean> checkShardHealth() {
        Map<String, Boolean> healthStatus = new ConcurrentHashMap<>(); // filled in parallel
        shards.dataSources().keySet().parallelStream().forEach(shardKey -> {
            try {
                shards.jdbc(shardKey).queryForObject("SELECT 1", Integer.class);
                healthStatus.put(shardKey, true);
            } catch (DataAccessException e) {
                healthStatus.put(shardKey, false);
            }
        });
        return healthStatus;
    }
}

// Multi-tenant order service using directory-based sharding
@Service
public class OrderService {

    private final ShardDirectoryService shardDirectory;
    private final ShardConnections shards;

    public OrderService(ShardDirectoryService shardDirectory, ShardConnections shards) {
        this.shardDirectory = shardDirectory;
        this.shards = shards;
    }

    public Optional<Order> findById(String tenantId, Long orderId) {
        return shards.jdbc(shardDirectory.shardForRead(tenantId)).query(
            "SELECT * FROM orders WHERE tenant_id = ? AND id = ?",
            new OrderRowMapper(), tenantId, orderId).stream().findFirst();
    }

    public List<Order> findByTenant(String tenantId, int limit, int offset) {
        return shards.jdbc(shardDirectory.shardForRead(tenantId)).query(
            "SELECT * FROM orders WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
            new OrderRowMapper(), tenantId, limit, offset);
    }

    public void save(Order order) {
        shards.jdbc(shardDirectory.shardForWrite(order.getTenantId())).update(
            "INSERT INTO orders (tenant_id, id, customer_id, total_amount, status, created_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)",
            order.getTenantId(),
            order.getId(),
            order.getCustomerId(),
            order.getTotalAmount(),
            order.getStatus(),
            order.getCreatedAt()
        );
    }

    public record GlobalOrderStatistics(long orders, BigDecimal revenue, BigDecimal avgOrderValue,
                                        int healthyShards, int totalShards) {}

    // Cross-tenant analytics (admin function). A tenant that was moved and not yet
    // cleaned up exists on two shards and is counted twice.
    @PreAuthorize("hasRole('ADMIN')")
    public GlobalOrderStatistics getGlobalOrderStatistics() {
        Map<String, Boolean> health = shardDirectory.checkShardHealth();
        List<String> healthy = health.entrySet().stream()
            .filter(Map.Entry::getValue).map(Map.Entry::getKey).toList();

        List<Map<String, Object>> stats = healthy.parallelStream()
            .map(shardKey -> shards.jdbc(shardKey).queryForMap(
                "SELECT COUNT(*) AS orders, COALESCE(SUM(total_amount), 0) AS revenue FROM orders"))
            .toList();

        long orders = stats.stream().mapToLong(row -> ((Number) row.get("orders")).longValue()).sum();
        BigDecimal revenue = stats.stream()
            .map(row -> (BigDecimal) row.get("revenue"))
            .reduce(BigDecimal.ZERO, BigDecimal::add);
        // Weighted correctly: total revenue over total orders, not an average of averages
        BigDecimal average = orders == 0 ? BigDecimal.ZERO
            : revenue.divide(BigDecimal.valueOf(orders), 2, RoundingMode.HALF_UP);

        return new GlobalOrderStatistics(orders, revenue, average, healthy.size(), health.size());
    }
}
```

If the process dies in the middle of `moveTenant`, the tenant stays in `MOVING` and its writes are refused until an operator sets it back to `ACTIVE`. The old shard is still complete at that point, so this is an outage for one tenant and not a loss of data.

#### ✅ Directory-Based Sharding Pros and Cons

**✅ Advantages:**
- Flexible shard assignment
- Easy to rebalance data
- Support for complex routing logic
- Can optimize based on access patterns

**❌ Disadvantages:**
- Additional lookup overhead
- Directory service becomes a bottleneck
- More complex architecture
- Potential single point of failure

**🎯 Use Cases:**
- Multi-tenant applications
- Geographic data distribution
- Load-based shard assignment
- Complex business logic routing

## 📊 Sharding Strategy Comparison

### 🎯 Comparison Matrix

| Aspect | Range-Based | Hash-Based | Directory-Based |
|--------|-------------|------------|-----------------|
| **Data Distribution** | Can be uneven | Even distribution | Configurable |
| **Range Queries** | Excellent | Poor | Good |
| **Point Queries** | Good | Excellent | Good |
| **Resharding** | Moderate | Difficult | Easy |
| **Hot Spots** | Possible | Rare | Preventable |
| **Complexity** | Low | Low | High |
| **Lookup Overhead** | None | None | Yes |
| **Cross-Shard Queries** | Limited | All shards | Selective |

## 🛠️ Implementation Best Practices

### 1. Shard Key Selection

A good shard key has many more distinct values than you have shards, no single value that dominates, and appears in the `WHERE` clause of most queries. It should never change, because changing it means moving the row. The first two can be measured on existing data. The ratio of distinct values to rows is not a useful measure: `user_id` in an `orders` table repeats often and is still a good key.

```java
public class ShardKeyAnalysis {

    // Column and table names cannot be bound as parameters, so check them first
    private static final Pattern IDENTIFIER = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*");

    // Many distinct values, and none that holds a large share of the rows.
    // Scans the whole table: run it on a replica.
    public void analyzeCardinality(String tableName, String columnName, DataSource dataSource) {
        if (!IDENTIFIER.matcher(tableName).matches() || !IDENTIFIER.matcher(columnName).matches()) {
            throw new IllegalArgumentException("Not a plain identifier");
        }
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);

        long totalRows = jdbc.queryForObject("SELECT COUNT(*) FROM " + tableName, Long.class);
        long distinctValues = jdbc.queryForObject(
            "SELECT COUNT(DISTINCT " + columnName + ") FROM " + tableName, Long.class);
        long largestGroup = jdbc.queryForObject(
            "SELECT COALESCE(MAX(cnt), 0) FROM (SELECT COUNT(*) AS cnt FROM " + tableName
                + " GROUP BY " + columnName + ") AS value_counts", Long.class);

        System.out.printf("%s: %d distinct values, largest one holds %.1f%% of the rows%n",
            columnName, distinctValues, totalRows == 0 ? 0.0 : 100.0 * largestGroup / totalRows);
    }

    // Even distribution analysis
    public void analyzeDistribution(List<Object> sampleKeys, ShardingStrategy strategy) {
        Map<String, Integer> distribution = new TreeMap<>();
        strategy.getAllShardKeys().forEach(shard -> distribution.put(shard, 0)); // show empty shards too
        sampleKeys.forEach(key -> distribution.merge(strategy.determineShardKey(key), 1, Integer::sum));

        double mean = distribution.values().stream().mapToInt(Integer::intValue).average().orElse(0);
        double variance = distribution.values().stream()
            .mapToDouble(count -> Math.pow(count - mean, 2))
            .average()
            .orElse(0);

        System.out.println("Distribution analysis:");
        System.out.println("Mean: " + mean);
        System.out.println("Variance: " + variance);
        System.out.println("Standard Deviation: " + Math.sqrt(variance));

        distribution.forEach((shard, count) ->
            System.out.println(shard + ": " + count + " (" + (count/mean)*100 + "% of average)")
        );
    }
}
```

Primary keys need a decision at the same time. Each shard counts its `AUTO_INCREMENT` independently, so two shards will hand out the same number. Generate IDs that are unique across shards instead, for example time-ordered UUIDs or a Snowflake-style 64-bit ID.

### 2. Connection Pool Management

This creates the connections for the range-based example; for the other strategies, use their shard names and hosts.

```java
@Configuration
public class ShardingDataSourceConfig {

    // A dedicated type, not a Map<String, DataSource> bean: Spring fills an injected
    // Map<String, DataSource> with every DataSource bean, not with your map.
    @Bean(destroyMethod = "close")
    public ShardConnections shardConnections(@Value("${sharding.username}") String username,
                                             @Value("${sharding.password}") String password) {
        Map<String, HikariConfig> configs = new LinkedHashMap<>();
        for (int i = 1; i <= 4; i++) {
            HikariConfig config = new HikariConfig();
            config.setPoolName("shard" + i + "-pool"); // shows up in logs and metrics
            config.setJdbcUrl("jdbc:mysql://db" + i + ":3306/shard" + i);
            config.setUsername(username);
            config.setPassword(password); // from the environment or a secret store
            config.setMaximumPoolSize(20);
            config.setConnectionTimeout(30_000);
            config.setMaxLifetime(1_800_000);
            config.setLeakDetectionThreshold(60_000);
            configs.put("shard" + i, config);
        }
        return new ShardConnections(configs);
    }
}
```

Every application instance opens a pool to every shard. With 20 connections per pool, 4 shards and 30 instances, one instance holds up to 80 connections, and each shard has to accept up to 600. Adding instances raises the load on all shards at once, so check that number against `max_connections` before scaling out.

### 3. Monitoring and Alerting

Micrometer keeps only a weak reference to the object behind a gauge. The table sizes are therefore stored in `AtomicLong`s that this component owns; a gauge on a short-lived `Number` turns into `NaN` at the next garbage collection.

```java
@Component
public class ShardingMonitor {

    private final MeterRegistry meterRegistry;
    private final ShardConnections shards;
    private final Map<String, AtomicLong> tableGauges = new ConcurrentHashMap<>();

    public ShardingMonitor(MeterRegistry meterRegistry, ShardConnections shards) {
        this.meterRegistry = meterRegistry;
        this.shards = shards;

        // Connection pool metrics: registered once, read on every scrape
        shards.dataSources().forEach((shardKey, dataSource) -> {
            HikariPoolMXBean pool = dataSource.getHikariPoolMXBean();
            Gauge.builder("shard.connection.active", pool, HikariPoolMXBean::getActiveConnections)
                .tag("shard", shardKey).register(meterRegistry);
            Gauge.builder("shard.connection.idle", pool, HikariPoolMXBean::getIdleConnections)
                .tag("shard", shardKey).register(meterRegistry);
            Gauge.builder("shard.connection.waiting", pool, HikariPoolMXBean::getThreadsAwaitingConnection)
                .tag("shard", shardKey).register(meterRegistry);
        });
    }

    @Scheduled(fixedRate = 60000) // Every minute; needs @EnableScheduling
    public void collectShardMetrics() {
        shards.dataSources().keySet().forEach(this::collectQueryMetrics);
    }

    private void collectQueryMetrics(String shardKey) {
        try {
            JdbcTemplate jdbc = shards.jdbc(shardKey);

            // Round trip to the shard
            Timer.builder("shard.query.response_time")
                .tag("shard", shardKey)
                .register(meterRegistry)
                .record(() -> jdbc.queryForObject("SELECT 1", Integer.class));

            // Table metrics. For InnoDB, table_rows is an estimate.
            jdbc.queryForList(
                "SELECT table_name, table_rows, data_length FROM information_schema.tables " +
                "WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'"
            ).forEach(row -> {
                String table = (String) row.get("table_name");
                setTableGauge("shard.table.rows", shardKey, table, (Number) row.get("table_rows"));
                setTableGauge("shard.table.size_bytes", shardKey, table, (Number) row.get("data_length"));
            });

        } catch (DataAccessException e) {
            meterRegistry.counter("shard.health_check.errors", "shard", shardKey).increment();
        }
    }

    private void setTableGauge(String name, String shardKey, String table, Number value) {
        tableGauges.computeIfAbsent(name + "|" + shardKey + "|" + table, key ->
            meterRegistry.gauge(name, Tags.of("shard", shardKey, "table", table), new AtomicLong())
        ).set(value == null ? 0 : value.longValue());
    }
}
```

## 🚀 Advanced Considerations

### 1. Cross-Shard Transactions

> **Warning:** The code below is **not** a distributed transaction. It commits each shard in sequence, so if shard 2's commit fails after shard 1 has already committed, shard 1's changes stay and the data is inconsistent; the rollback in the `catch` block can no longer undo them. For real atomicity across shards use XA (MySQL supports `XA START/PREPARE/COMMIT`, driven by a JTA manager such as Atomikos or Narayana, or by Apache ShardingSphere's XA mode). More commonly, design to avoid cross-shard writes and use a SAGA or transactional outbox with compensating actions. Treat this as a best-effort sketch only.

```java
// Best-effort multi-shard commit (NOT atomic, see warning above)
@Service
public class BestEffortMultiShardExecutor {

    private final ShardConnections shards;

    public BestEffortMultiShardExecutor(ShardConnections shards) {
        this.shards = shards;
    }

    public void execute(List<ShardOperation> operations) {
        Map<String, Connection> connections = new LinkedHashMap<>();

        try {
            // Step 1: Open one connection per shard, even if a shard has several
            // operations (this is not an XA "prepare")
            for (ShardOperation operation : operations) {
                String shardKey = operation.getShardKey();
                if (!connections.containsKey(shardKey)) {
                    Connection connection = shards.dataSources().get(shardKey).getConnection();
                    connections.put(shardKey, connection);
                    connection.setAutoCommit(false);
                }
            }

            // Step 2: Execute operations
            for (ShardOperation operation : operations) {
                Connection connection = connections.get(operation.getShardKey());
                operation.execute(connection);
            }

            // Step 3: Commit shard by shard. A failure here after an earlier
            // commit succeeded leaves the shards inconsistent.
            for (Connection connection : connections.values()) {
                connection.commit();
            }

        } catch (Exception e) {
            // Rolls back the shards that have not committed yet
            connections.values().forEach(connection -> {
                try {
                    connection.rollback();
                } catch (SQLException rollbackException) {
                    System.err.println("Rollback failed: " + rollbackException.getMessage());
                }
            });
            throw new RuntimeException("Multi-shard write failed", e);

        } finally {
            // Close all connections
            connections.values().forEach(connection -> {
                try {
                    connection.close();
                } catch (SQLException closeException) {
                    System.err.println("Connection close failed: " + closeException.getMessage());
                }
            });
        }
    }

    public interface ShardOperation {
        String getShardKey();
        void execute(Connection connection) throws SQLException;
    }
}
```

### 2. Data Migration and Resharding

Moving a range or a hash bucket follows the same steps as `moveTenant` above: stop writes to the affected keys, let running writes finish, copy, verify, switch the routing, and delete the old copy last. Copying while writes continue, and deleting right after a check, silently loses every row that changed in between. If a pause in writes is not acceptable, you need to replay changes during the copy, which is what tools built on the MySQL binlog do; Vitess and Apache ShardingSphere both ship online resharding.

For hash-based sharding, plan for this on the first day. Hash into a fixed, large number of logical buckets, for example 1,024, and keep a small table that maps each bucket to a server. Adding a server then moves whole buckets and never changes the hash function.

## 🎯 Conclusion

MySQL sharding is a powerful technique for horizontal scaling, but it requires careful planning and implementation. Each sharding strategy has its own trade-offs:

### Key Takeaways:

1. **Range-Based Sharding**: Best for time-series and sequential data
2. **Hash-Based Sharding**: Provides even distribution but complicates range queries
3. **Directory-Based Sharding**: Offers flexibility at the cost of complexity

### Best Practices:

1. **Choose the right shard key** - High cardinality, even distribution
2. **Plan for growth** - Design resharding strategy from the beginning
3. **Monitor actively** - Track performance, distribution, and health
4. **Test thoroughly** - Especially cross-shard operations and failure scenarios
5. **Keep it simple** - Start with simpler strategies and evolve

Remember that sharding adds significant complexity to your application. Consider alternatives like read replicas, vertical scaling, or managed database solutions before implementing sharding.