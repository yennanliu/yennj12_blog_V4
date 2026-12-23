---
title: "Redis Sentinel: Complete High Availability Setup Guide with Java Integration and Monitoring"
date: 2025-09-29T07:54:22+08:00
draft: false
description: "Get automatic Redis failover with Sentinel: standalone vs replica vs Sentinel vs Cluster compared, a three-node setup, Spring Boot config and failover tests."
categories: ["all", "engineering", "architecture"]
tags: ["Redis", "High Availability", "Distributed Systems", "Java", "Spring Boot", "Caching", "Monitoring", "Database"]
authors: ["yen"]
readTime: "29 min"
---

> Commands and versions in this guide are as of 2025-09 (Redis 7, Spring Boot 3); check the official docs for changes.

## 🎯 Introduction

Redis Sentinel provides high availability and monitoring for Redis deployments. It's a distributed system that monitors Redis master and replica instances, performs automatic failover, and acts as a configuration provider for clients. This comprehensive guide covers Redis Sentinel architecture, setup procedures, Java integration, and production best practices.

Redis Sentinel solves critical production challenges including automatic failover, service discovery, and configuration management, making it essential for mission-critical applications that require high availability and minimal downtime.

## 🏗️ Redis Deployment Modes Comparison

### 📊 Deployment Modes Overview

```mermaid
graph TD
    A[Redis Deployment Options] --> B[Standalone Redis]
    A --> C[Master-Replica]
    A --> D[Redis Sentinel]
    A --> E[Redis Cluster]

    B --> F[Single Point of Failure<br/>Simple Setup<br/>No High Availability]
    C --> G[Manual Failover<br/>Read Scaling<br/>Limited Availability]
    D --> H[Automatic Failover<br/>Service Discovery<br/>High Availability]
    E --> I[Horizontal Scaling<br/>Data Sharding<br/>Complex Setup]

    style B fill:#ff6b6b
    style C fill:#feca57
    style D fill:#4ecdc4
    style E fill:#45b7d1
```

### 🔍 Detailed Comparison

| Feature | Standalone | Master-Replica | Redis Sentinel | Redis Cluster |
|---------|-----------|----------------|----------------|---------------|
| **High Availability** | ❌ No | ⚠️ Manual | ✅ Automatic | ✅ Automatic |
| **Automatic Failover** | ❌ No | ❌ No | ✅ Yes | ✅ Yes |
| **Data Sharding** | ❌ No | ❌ No | ❌ No | ✅ Yes |
| **Read Scaling** | ❌ No | ✅ Yes | ✅ Yes | ✅ Yes |
| **Write Scaling** | ❌ No | ❌ No | ❌ No | ✅ Yes |
| **Setup Complexity** | Simple | Medium | Medium | Complex |
| **Operational Overhead** | Low | Medium | Medium | High |
| **Data Consistency** | Strong | Eventual | Eventual | Eventual |
| **Network Partitions** | N/A | Poor | Good | Excellent |

## 🏛️ Redis Sentinel Architecture

### 🔧 Core Components

```mermaid
graph TD
    subgraph "Redis Sentinel Cluster"
        S1[Sentinel 1<br/>Port: 26379]
        S2[Sentinel 2<br/>Port: 26380]
        S3[Sentinel 3<br/>Port: 26381]
    end

    subgraph "Redis Data Nodes"
        M[Master Redis<br/>Port: 6379]
        R1[Replica 1<br/>Port: 6380]
        R2[Replica 2<br/>Port: 6381]
    end

    subgraph "Client Applications"
        A1[Java App 1]
        A2[Java App 2]
        A3[Java App 3]
    end

    S1 -.-> M
    S1 -.-> R1
    S1 -.-> R2
    S2 -.-> M
    S2 -.-> R1
    S2 -.-> R2
    S3 -.-> M
    S3 -.-> R1
    S3 -.-> R2

    M --> R1
    M --> R2

    A1 --> S1
    A2 --> S2
    A3 --> S3

    style M fill:#ff6b6b
    style R1 fill:#4ecdc4
    style R2 fill:#4ecdc4
    style S1 fill:#feca57
    style S2 fill:#feca57
    style S3 fill:#feca57
```

### 🎯 Sentinel Responsibilities

1. **Monitoring**: Continuously checks Redis master and replica instances
2. **Notification**: Alerts administrators about Redis instance issues
3. **Automatic Failover**: Promotes replicas to master when failures occur
4. **Configuration Provider**: Provides current master information to clients

## 🛠️ Redis Sentinel Setup

### 1. Basic Redis Configuration

**Master Redis Configuration (`redis-master.conf`):**

```bash
# Redis Master Configuration
port 6379
bind 0.0.0.0
# Name other nodes and clients use to reach this one (see the address trap below)
replica-announce-ip redis-master

# Persistence
save 900 1
save 300 10
save 60 10000

# Replication
replica-serve-stale-data yes
replica-read-only yes
min-replicas-to-write 1
min-replicas-max-lag 10

# Security: every node may become master, so all nodes share one password
requirepass "change_me_redis"
masterauth "change_me_redis"

# Memory management
maxmemory 2gb
maxmemory-policy allkeys-lru

# Logging (empty = stdout, read it with docker logs)
loglevel notice
logfile ""

# Network
timeout 0
tcp-keepalive 300

# Persistence tuning
rdbcompression yes
rdbchecksum yes
dbfilename "dump.rdb"
dir "/data"

# AOF
appendonly yes
appendfilename "appendonly.aof"
appendfsync everysec
no-appendfsync-on-rewrite no
auto-aof-rewrite-percentage 100
auto-aof-rewrite-min-size 64mb
```

**Replica Redis Configuration (`redis-replica-1.conf`):**

```bash
# Redis Replica Configuration
port 6380
bind 0.0.0.0
replica-announce-ip redis-replica-1

# Replication
replicaof redis-master 6379
replica-serve-stale-data yes
replica-read-only yes
min-replicas-to-write 1
min-replicas-max-lag 10

# Security: must match the master
requirepass "change_me_redis"
masterauth "change_me_redis"

# Memory management: same as the master, because this node may be promoted
maxmemory 2gb
maxmemory-policy allkeys-lru

# Logging
loglevel notice
logfile ""

# Persistence
save 900 1
save 300 10
save 60 10000

dbfilename "dump.rdb"
dir "/data"

# AOF
appendonly yes
appendfilename "appendonly.aof"
appendfsync everysec
```

`redis-replica-2.conf` is the same file with `port 6381` and `replica-announce-ip redis-replica-2`.

### 2. Sentinel Configuration

**Sentinel Configuration (`sentinel.conf`, shared by all three Sentinels):**

The last argument of `sentinel monitor` is the **quorum**: the number of Sentinels that must agree the master is unreachable before it is flagged objectively down (ODOWN). Quorum does not authorise the failover itself — the Sentinel that wants to run it must still win a leader election backed by a **majority of all known Sentinels** (2 of 3 here, regardless of the quorum value). With quorum 2 and three Sentinels the two thresholds coincide; with quorum 1 a single Sentinel could declare ODOWN but still could not fail over alone.

Sentinel cannot prevent a partitioned old master from accepting writes that are later discarded. The guard for that lives on the Redis side: `min-replicas-to-write 1` and `min-replicas-max-lag 10` make a master refuse writes once it has fewer than one replica acknowledging within 10 seconds, which bounds the window of lost writes during a split-brain. The price is availability: if both replicas are down, the master stops accepting writes.

```bash
# Redis Sentinel Configuration
port 26379
bind 0.0.0.0

# Use hostnames instead of IPs: container IPs change on restart
sentinel resolve-hostnames yes
sentinel announce-hostnames yes

# Do not let SENTINEL SET change the scripts at runtime
sentinel deny-scripts-reconfig yes

# Monitor master - quorum 2: two Sentinels must agree before ODOWN is declared
sentinel monitor mymaster redis-master 6379 2

# Password for the master and all of its replicas (a single value)
sentinel auth-pass mymaster change_me_redis

# Mark a node subjectively down after 5 seconds without a valid reply
sentinel down-after-milliseconds mymaster 5000

# How many replicas can be reconfigured simultaneously during failover
sentinel parallel-syncs mymaster 1

# Failover timeout (3 minutes)
sentinel failover-timeout mymaster 180000

# Scripts must exist and be executable, or Sentinel refuses to start
sentinel notification-script mymaster /opt/redis-scripts/redis-notify.sh
sentinel client-reconfig-script mymaster /opt/redis-scripts/redis-reconfig.sh

# Logging
logfile ""
loglevel notice

# Password for clients and for the other Sentinels (same on all three)
requirepass "change_me_sentinel"
```

### 3. Docker Compose Setup

Redis and Sentinel **rewrite their own config file** during a failover (`replicaof`, the current master, known peers). A single file bind-mounted from the host cannot be replaced that way, so each container copies the read-only template into its `/data` volume on first start and runs from the copy. After editing a template, delete the copy (`/data/node.conf`) for the change to take effect.

Put the two passwords in a `.env` file next to the Compose file. They must match the values in the config templates, because they are only used for the health checks here:

```bash
# .env
REDIS_PASSWORD=change_me_redis
SENTINEL_PASSWORD=change_me_sentinel
```

**Complete Docker Compose Configuration:**

```yaml
x-redis-node: &redis-node
  image: redis:7-alpine
  user: redis
  command:
    - sh
    - -c
    - |
      [ -f /data/node.conf ] || cat /etc/redis-template/node.conf > /data/node.conf
      exec redis-server /data/node.conf
  networks:
    - redis-network
  healthcheck:
    test: ["CMD-SHELL", "redis-cli -p $$REDIS_PORT ping | grep -q PONG"]
    interval: 10s
    timeout: 5s
    retries: 3

x-sentinel-node: &sentinel-node
  image: redis:7-alpine
  user: redis
  command:
    - sh
    - -c
    - |
      [ -f /data/node.conf ] || cat /etc/redis-template/node.conf > /data/node.conf
      exec redis-sentinel /data/node.conf
  environment:
    REDISCLI_AUTH: ${SENTINEL_PASSWORD}
  depends_on:
    redis-master:
      condition: service_healthy
    redis-replica-1:
      condition: service_healthy
    redis-replica-2:
      condition: service_healthy
  networks:
    - redis-network
  healthcheck:
    test: ["CMD-SHELL", "redis-cli -p 26379 ping | grep -q PONG"]
    interval: 10s
    timeout: 5s
    retries: 3

services:
  redis-master:
    <<: *redis-node
    container_name: redis-master
    ports:
      - "127.0.0.1:6379:6379"
    environment:
      REDISCLI_AUTH: ${REDIS_PASSWORD}
      REDIS_PORT: 6379
    volumes:
      - ./config/redis-master.conf:/etc/redis-template/node.conf:ro
      - redis-master-data:/data

  redis-replica-1:
    <<: *redis-node
    container_name: redis-replica-1
    ports:
      - "127.0.0.1:6380:6380"
    environment:
      REDISCLI_AUTH: ${REDIS_PASSWORD}
      REDIS_PORT: 6380
    volumes:
      - ./config/redis-replica-1.conf:/etc/redis-template/node.conf:ro
      - redis-replica-1-data:/data

  redis-replica-2:
    <<: *redis-node
    container_name: redis-replica-2
    ports:
      - "127.0.0.1:6381:6381"
    environment:
      REDISCLI_AUTH: ${REDIS_PASSWORD}
      REDIS_PORT: 6381
    volumes:
      - ./config/redis-replica-2.conf:/etc/redis-template/node.conf:ro
      - redis-replica-2-data:/data

  redis-sentinel-1:
    <<: *sentinel-node
    container_name: redis-sentinel-1
    ports:
      - "127.0.0.1:26379:26379"
    volumes:
      - ./config/sentinel.conf:/etc/redis-template/node.conf:ro
      - ./scripts:/opt/redis-scripts:ro
      - redis-sentinel-1-data:/data

  redis-sentinel-2:
    <<: *sentinel-node
    container_name: redis-sentinel-2
    ports:
      - "127.0.0.1:26380:26379"
    volumes:
      - ./config/sentinel.conf:/etc/redis-template/node.conf:ro
      - ./scripts:/opt/redis-scripts:ro
      - redis-sentinel-2-data:/data

  redis-sentinel-3:
    <<: *sentinel-node
    container_name: redis-sentinel-3
    ports:
      - "127.0.0.1:26381:26379"
    volumes:
      - ./config/sentinel.conf:/etc/redis-template/node.conf:ro
      - ./scripts:/opt/redis-scripts:ro
      - redis-sentinel-3-data:/data

  # Web UI for browsing keys, http://localhost:5540
  redis-insight:
    image: redis/redisinsight:latest
    container_name: redis-insight
    ports:
      - "127.0.0.1:5540:5540"
    volumes:
      - redis-insight-data:/data
    networks:
      - redis-network
    depends_on:
      - redis-master

volumes:
  redis-master-data:
  redis-replica-1-data:
  redis-replica-2-data:
  redis-sentinel-1-data:
  redis-sentinel-2-data:
  redis-sentinel-3-data:
  redis-insight-data:

networks:
  redis-network:
    driver: bridge
```

> **Warning: the Sentinel-in-Docker address trap.** Sentinel tells clients where the current master is by returning the address it knows, which here is a container name such as `redis-master` (without `announce-hostnames yes` it would be a container-internal IP). That works for a client running inside `redis-network`. A Spring Boot app running on your host cannot reach either, so failover appears to "work" in the Sentinel logs while the client fails to connect. Two fixes:
>
> 1. **Run the application inside the same Docker network** (simplest, and what the `application.yml` below assumes). Inside the network every Sentinel listens on `26379`, so list `redis-sentinel-N:26379`, not the host-mapped ports.
> 2. **Announce host-reachable addresses.** Set `replica-announce-ip <host-ip>` / `replica-announce-port <host-port>` in each Redis config, `sentinel announce-ip <host-ip>` / `sentinel announce-port <host-port>` in each Sentinel config, and point `sentinel monitor` and `replicaof` at `<host-ip>` too. `<host-ip>` must be reachable from both the containers and the clients, so the ports have to be published on that address instead of `127.0.0.1`. Alternatively use `network_mode: host` on Linux.

### 4. Notification Scripts

Both scripts live in `./scripts` and need `chmod +x`. The `redis:7-alpine` image has neither bash nor curl, so they stick to `sh` and BusyBox `wget`. Sentinel passes different arguments to each script.

**Notification Script (`redis-notify.sh`)** runs on every warning-level event, such as `+sdown`, `+odown` and `+switch-master`:

```bash
#!/bin/sh
# Arguments: <event-type> <event-description>
EVENT_TYPE="$1"
EVENT_DESC="$2"
TIMESTAMP=$(date '+%Y-%m-%d %H:%M:%S')

echo "[$TIMESTAMP] $EVENT_TYPE $EVENT_DESC" >> /data/sentinel-events.log

# Send the critical ones to an alerting webhook, if one is configured
case "$EVENT_TYPE" in
    +odown|+switch-master)
        if [ -n "$ALERT_WEBHOOK_URL" ]; then
            wget -q -T 5 -O /dev/null \
                 --header="Content-Type: application/json" \
                 --post-data="{\"level\":\"critical\",\"event\":\"$EVENT_TYPE\",\"message\":\"$EVENT_DESC\"}" \
                 "$ALERT_WEBHOOK_URL"
        fi
        ;;
esac

# Exit code 1 makes Sentinel retry the script (up to 10 times)
exit 0
```

**Client Reconfiguration Script (`redis-reconfig.sh`)** runs when the master address changes:

```bash
#!/bin/sh
# Arguments: <master-name> <role> <state> <from-ip> <from-port> <to-ip> <to-port>
TIMESTAMP=$(date '+%Y-%m-%d %H:%M:%S')
echo "[$TIMESTAMP] $1: master moved from $4:$5 to $6:$7 (role=$2, state=$3)" >> /data/sentinel-events.log
exit 0
```

## ☕ Java Integration with Spring Boot

### 1. Dependencies and Configuration

**Maven Dependencies (`pom.xml`):**

```xml
<dependencies>
    <!-- Spring Boot Starter -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-data-redis</artifactId>
    </dependency>

    <!-- Lettuce Redis Client (supports Sentinel) -->
    <dependency>
        <groupId>io.lettuce</groupId>
        <artifactId>lettuce-core</artifactId>
    </dependency>

    <!-- JSON serialization, including java.time types -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-json</artifactId>
    </dependency>

    <!-- @Slf4j -->
    <dependency>
        <groupId>org.projectlombok</groupId>
        <artifactId>lombok</artifactId>
        <optional>true</optional>
    </dependency>

    <!-- Connection pooling -->
    <dependency>
        <groupId>org.apache.commons</groupId>
        <artifactId>commons-pool2</artifactId>
    </dependency>

    <!-- Monitoring -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-actuator</artifactId>
    </dependency>

    <!-- Metrics -->
    <dependency>
        <groupId>io.micrometer</groupId>
        <artifactId>micrometer-registry-prometheus</artifactId>
    </dependency>

    <!-- Tests -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-test</artifactId>
        <scope>test</scope>
    </dependency>
    <dependency>
        <groupId>org.testcontainers</groupId>
        <artifactId>junit-jupiter</artifactId>
        <scope>test</scope>
    </dependency>
</dependencies>
```

**Application Configuration (`application.yml`):**

> Spring Boot 3 reads `spring.data.redis.*`. The Boot 2 prefix `spring.redis.*` is silently ignored, and Lettuce then falls back to `localhost:6379`.

```yaml
spring:
  data:
    redis:
      sentinel:
        master: mymaster
        nodes:
          # Inside the Docker network all Sentinels listen on 26379
          # (26380/26381 are only the host-side port mappings)
          - redis-sentinel-1:26379
          - redis-sentinel-2:26379
          - redis-sentinel-3:26379
        password: ${SENTINEL_PASSWORD}
      password: ${REDIS_PASSWORD}
      timeout: 2000ms
      lettuce:
        pool:
          max-active: 20
          max-idle: 8
          min-idle: 2
          max-wait: 2000ms
        shutdown-timeout: 200ms

  # Application settings
  application:
    name: redis-sentinel-demo

# Actuator for health checks and metrics
management:
  endpoints:
    web:
      exposure:
        include: health,metrics,info,prometheus
  endpoint:
    health:
      show-details: when-authorized

# Logging
logging:
  level:
    com.example.redis: DEBUG
  pattern:
    console: "%d{HH:mm:ss.SSS} [%thread] %-5level %logger{36} - %msg%n"
```

### 2. Redis Configuration Classes

**Redis Sentinel Configuration:**

```java
@Configuration
@EnableCaching
@EnableRedisRepositories
public class RedisSentinelConfig {

    // Binds spring.data.redis.*, including the YAML list of Sentinel nodes
    // (@Value cannot bind a YAML list)
    private final RedisProperties properties;

    public RedisSentinelConfig(RedisProperties properties) {
        this.properties = properties;
    }

    @Bean
    public LettuceConnectionFactory redisConnectionFactory() {
        RedisProperties.Sentinel sentinel = properties.getSentinel();

        // Sentinel configuration
        RedisSentinelConfiguration sentinelConfiguration = new RedisSentinelConfiguration()
            .master(sentinel.getMaster());
        sentinel.getNodes().stream()
            .map(RedisNode::fromString)
            .forEach(sentinelConfiguration::addSentinel);

        if (StringUtils.hasText(properties.getPassword())) {
            sentinelConfiguration.setPassword(properties.getPassword());
        }

        if (StringUtils.hasText(sentinel.getPassword())) {
            sentinelConfiguration.setSentinelPassword(sentinel.getPassword());
        }

        // Connection pool configuration
        RedisProperties.Pool pool = properties.getLettuce().getPool();
        GenericObjectPoolConfig<StatefulConnection<?, ?>> poolConfig = new GenericObjectPoolConfig<>();
        poolConfig.setMaxTotal(pool.getMaxActive());
        poolConfig.setMaxIdle(pool.getMaxIdle());
        poolConfig.setMinIdle(pool.getMinIdle());
        poolConfig.setMaxWait(pool.getMaxWait());

        LettucePoolingClientConfiguration clientConfig = LettucePoolingClientConfiguration.builder()
            .poolConfig(poolConfig)
            .commandTimeout(properties.getTimeout())
            .shutdownTimeout(properties.getLettuce().getShutdownTimeout())
            .build();

        return new LettuceConnectionFactory(sentinelConfiguration, clientConfig);
    }

    @Bean
    public RedisTemplate<String, Object> redisTemplate(LettuceConnectionFactory connectionFactory) {
        RedisTemplate<String, Object> template = new RedisTemplate<>();
        template.setConnectionFactory(connectionFactory);

        // JSON serialization
        GenericJackson2JsonRedisSerializer jsonSerializer =
            new GenericJackson2JsonRedisSerializer(redisObjectMapper());

        // Key serialization
        template.setKeySerializer(new StringRedisSerializer());
        template.setHashKeySerializer(new StringRedisSerializer());

        // Value serialization
        template.setValueSerializer(jsonSerializer);
        template.setHashValueSerializer(jsonSerializer);

        template.afterPropertiesSet();
        return template;
    }

    @Bean
    public StringRedisTemplate stringRedisTemplate(LettuceConnectionFactory connectionFactory) {
        return new StringRedisTemplate(connectionFactory);
    }

    @Bean
    public CacheManager cacheManager(LettuceConnectionFactory connectionFactory) {
        RedisCacheConfiguration config = RedisCacheConfiguration.defaultCacheConfig()
            .entryTtl(Duration.ofMinutes(30))
            .serializeKeysWith(RedisSerializationContext.SerializationPair.fromSerializer(new StringRedisSerializer()))
            .serializeValuesWith(RedisSerializationContext.SerializationPair.fromSerializer(new GenericJackson2JsonRedisSerializer(redisObjectMapper())))
            .disableCachingNullValues();

        return RedisCacheManager.builder(connectionFactory)
            .cacheDefaults(config)
            .build();
    }

    private static ObjectMapper redisObjectMapper() {
        // The class name is stored next to the value so it can be read back as the
        // right type. Allow only known packages: accepting any type would let whoever
        // can write to Redis instantiate arbitrary classes in this application.
        PolymorphicTypeValidator allowedTypes = BasicPolymorphicTypeValidator.builder()
            .allowIfSubType("com.example.redis.")
            .allowIfSubType("java.util.")
            .allowIfSubType("java.math.")
            .allowIfSubType("java.time.")
            .build();

        ObjectMapper objectMapper = new ObjectMapper();
        objectMapper.registerModule(new JavaTimeModule());
        objectMapper.disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
        objectMapper.activateDefaultTyping(allowedTypes, ObjectMapper.DefaultTyping.NON_FINAL);
        return objectMapper;
    }
}
```

### 3. Redis Service Implementation

**Redis Service with Failover Handling:**

```java
@Service
@Slf4j
public class RedisService {

    private final RedisTemplate<String, Object> redisTemplate;
    private final StringRedisTemplate stringRedisTemplate;
    private final MeterRegistry meterRegistry;

    public RedisService(RedisTemplate<String, Object> redisTemplate,
                       StringRedisTemplate stringRedisTemplate,
                       MeterRegistry meterRegistry) {
        this.redisTemplate = redisTemplate;
        this.stringRedisTemplate = stringRedisTemplate;
        this.meterRegistry = meterRegistry;

        // 1 while PING succeeds, 0 otherwise; evaluated on every scrape
        Gauge.builder("redis.up", this, service -> service.isHealthy() ? 1.0 : 0.0)
            .description("Whether Redis is reachable")
            .register(meterRegistry);
    }

    // Micrometer returns the existing meter when name and tags already exist
    private void count(String operation, String status) {
        meterRegistry.counter("redis.operations", "operation", operation, "status", status).increment();
    }

    private Timer timer(String operation) {
        return meterRegistry.timer("redis.operations.duration", "operation", operation);
    }

    // Basic operations with metrics and error handling
    public void setValue(String key, Object value) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            redisTemplate.opsForValue().set(key, value);
            count("set", "success");
            log.debug("Successfully set value for key: {}", key);
        } catch (Exception e) {
            count("set", "error");
            log.error("Failed to set value for key: {}", key, e);
            throw new RedisOperationException("Failed to set value for key: " + key, e);
        } finally {
            sample.stop(timer("set"));
        }
    }

    public void setValue(String key, Object value, Duration timeout) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            redisTemplate.opsForValue().set(key, value, timeout);
            count("setex", "success");
            log.debug("Successfully set value with TTL for key: {}, TTL: {}", key, timeout);
        } catch (Exception e) {
            count("setex", "error");
            log.error("Failed to set value with TTL for key: {}", key, e);
            throw new RedisOperationException("Failed to set value with TTL for key: " + key, e);
        } finally {
            sample.stop(timer("setex"));
        }
    }

    public <T> T getValue(String key, Class<T> type) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Object value = redisTemplate.opsForValue().get(key);
            count("get", "success");
            log.debug("Successfully retrieved value for key: {}", key);
            return type.cast(value);
        } catch (Exception e) {
            count("get", "error");
            log.error("Failed to get value for key: {}", key, e);
            throw new RedisOperationException("Failed to get value for key: " + key, e);
        } finally {
            sample.stop(timer("get"));
        }
    }

    public Boolean deleteKey(String key) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Boolean result = redisTemplate.delete(key);
            count("delete", "success");
            log.debug("Successfully deleted key: {}, result: {}", key, result);
            return result;
        } catch (Exception e) {
            count("delete", "error");
            log.error("Failed to delete key: {}", key, e);
            throw new RedisOperationException("Failed to delete key: " + key, e);
        } finally {
            sample.stop(timer("delete"));
        }
    }

    public Boolean exists(String key) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Boolean result = redisTemplate.hasKey(key);
            count("exists", "success");
            return result;
        } catch (Exception e) {
            count("exists", "error");
            log.error("Failed to check existence of key: {}", key, e);
            throw new RedisOperationException("Failed to check existence of key: " + key, e);
        } finally {
            sample.stop(timer("exists"));
        }
    }

    // Hash operations
    public void setHashValue(String key, String field, Object value) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            redisTemplate.opsForHash().put(key, field, value);
            count("hset", "success");
            log.debug("Successfully set hash value for key: {}, field: {}", key, field);
        } catch (Exception e) {
            count("hset", "error");
            log.error("Failed to set hash value for key: {}, field: {}", key, field, e);
            throw new RedisOperationException("Failed to set hash value", e);
        } finally {
            sample.stop(timer("hset"));
        }
    }

    public <T> T getHashValue(String key, String field, Class<T> type) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Object value = redisTemplate.opsForHash().get(key, field);
            count("hget", "success");
            return type.cast(value);
        } catch (Exception e) {
            count("hget", "error");
            log.error("Failed to get hash value for key: {}, field: {}", key, field, e);
            throw new RedisOperationException("Failed to get hash value", e);
        } finally {
            sample.stop(timer("hget"));
        }
    }

    public Map<Object, Object> getAllHashValues(String key) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Map<Object, Object> result = redisTemplate.opsForHash().entries(key);
            count("hgetall", "success");
            return result;
        } catch (Exception e) {
            count("hgetall", "error");
            log.error("Failed to get all hash values for key: {}", key, e);
            throw new RedisOperationException("Failed to get all hash values", e);
        } finally {
            sample.stop(timer("hgetall"));
        }
    }

    // List operations
    public void pushToList(String key, Object... values) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            redisTemplate.opsForList().rightPushAll(key, values);
            count("rpush", "success");
            log.debug("Successfully pushed {} values to list: {}", values.length, key);
        } catch (Exception e) {
            count("rpush", "error");
            log.error("Failed to push values to list: {}", key, e);
            throw new RedisOperationException("Failed to push values to list", e);
        } finally {
            sample.stop(timer("rpush"));
        }
    }

    public Object popFromList(String key) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Object result = redisTemplate.opsForList().rightPop(key);
            count("rpop", "success");
            return result;
        } catch (Exception e) {
            count("rpop", "error");
            log.error("Failed to pop value from list: {}", key, e);
            throw new RedisOperationException("Failed to pop value from list", e);
        } finally {
            sample.stop(timer("rpop"));
        }
    }

    public List<Object> getListRange(String key, long start, long end) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            List<Object> result = redisTemplate.opsForList().range(key, start, end);
            count("lrange", "success");
            return result != null ? result : Collections.emptyList();
        } catch (Exception e) {
            count("lrange", "error");
            log.error("Failed to get list range for key: {}", key, e);
            throw new RedisOperationException("Failed to get list range", e);
        } finally {
            sample.stop(timer("lrange"));
        }
    }

    // Set operations
    public void addToSet(String key, Object... values) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            redisTemplate.opsForSet().add(key, values);
            count("sadd", "success");
            log.debug("Successfully added {} values to set: {}", values.length, key);
        } catch (Exception e) {
            count("sadd", "error");
            log.error("Failed to add values to set: {}", key, e);
            throw new RedisOperationException("Failed to add values to set", e);
        } finally {
            sample.stop(timer("sadd"));
        }
    }

    public Set<Object> getSetMembers(String key) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Set<Object> result = redisTemplate.opsForSet().members(key);
            count("smembers", "success");
            return result != null ? result : Collections.emptySet();
        } catch (Exception e) {
            count("smembers", "error");
            log.error("Failed to get set members for key: {}", key, e);
            throw new RedisOperationException("Failed to get set members", e);
        } finally {
            sample.stop(timer("smembers"));
        }
    }

    // Sorted Set operations
    public void addToSortedSet(String key, Object value, double score) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            redisTemplate.opsForZSet().add(key, value, score);
            count("zadd", "success");
            log.debug("Successfully added value to sorted set: {}, score: {}", key, score);
        } catch (Exception e) {
            count("zadd", "error");
            log.error("Failed to add value to sorted set: {}", key, e);
            throw new RedisOperationException("Failed to add value to sorted set", e);
        } finally {
            sample.stop(timer("zadd"));
        }
    }

    public Set<Object> getSortedSetRange(String key, long start, long end) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Set<Object> result = redisTemplate.opsForZSet().range(key, start, end);
            count("zrange", "success");
            return result != null ? result : Collections.emptySet();
        } catch (Exception e) {
            count("zrange", "error");
            log.error("Failed to get sorted set range for key: {}", key, e);
            throw new RedisOperationException("Failed to get sorted set range", e);
        } finally {
            sample.stop(timer("zrange"));
        }
    }

    // Utility methods
    public void expire(String key, Duration timeout) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            redisTemplate.expire(key, timeout);
            count("expire", "success");
            log.debug("Successfully set expiration for key: {}, timeout: {}", key, timeout);
        } catch (Exception e) {
            count("expire", "error");
            log.error("Failed to set expiration for key: {}", key, e);
            throw new RedisOperationException("Failed to set expiration", e);
        } finally {
            sample.stop(timer("expire"));
        }
    }

    public Long getTimeToLive(String key) {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Long result = redisTemplate.getExpire(key);
            count("ttl", "success");
            return result;
        } catch (Exception e) {
            count("ttl", "error");
            log.error("Failed to get TTL for key: {}", key, e);
            throw new RedisOperationException("Failed to get TTL", e);
        } finally {
            sample.stop(timer("ttl"));
        }
    }

    // Connection health check
    public boolean isHealthy() {
        try {
            String pong = stringRedisTemplate.execute(RedisConnectionCommands::ping);
            return "PONG".equals(pong);
        } catch (Exception e) {
            log.error("Redis health check failed", e);
            return false;
        }
    }

    // INFO from the current master; the connection goes back to the pool afterwards
    public Properties serverInfo() {
        return stringRedisTemplate.execute(
            (RedisCallback<Properties>) connection -> connection.serverCommands().info());
    }

    // Number of keys in the selected database
    public long keyCount() {
        Long size = stringRedisTemplate.execute(
            (RedisCallback<Long>) connection -> connection.serverCommands().dbSize());
        return size != null ? size : 0L;
    }

    // Writes many values in one pipeline, with the same serializer as setValue
    // so that getValue can read them back
    @SuppressWarnings("unchecked")
    public void setValues(Map<String, ?> values, Duration ttl) {
        RedisSerializer<Object> serializer = (RedisSerializer<Object>) redisTemplate.getValueSerializer();
        redisTemplate.executePipelined((RedisCallback<Object>) connection -> {
            values.forEach((key, value) -> connection.stringCommands().setEx(
                key.getBytes(StandardCharsets.UTF_8), ttl.toSeconds(), serializer.serialize(value)));
            return null;
        });
    }

    // Custom exception for Redis operations
    public static class RedisOperationException extends RuntimeException {
        public RedisOperationException(String message) {
            super(message);
        }

        public RedisOperationException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
```

### 4. Caching Service with Sentinel Support

**Advanced Caching Service:**

```java
@Service
@Slf4j
public class CacheService {

    private final RedisService redisService;
    private final MeterRegistry meterRegistry;

    // Cache configurations
    private static final Duration DEFAULT_TTL = Duration.ofMinutes(30);
    private static final Duration SHORT_TTL = Duration.ofMinutes(5);
    private static final Duration LONG_TTL = Duration.ofHours(2);

    // Cache prefixes for different data types
    private static final String USER_CACHE_PREFIX = "user:";
    private static final String SESSION_CACHE_PREFIX = "session:";
    private static final String PRODUCT_CACHE_PREFIX = "product:";
    private static final String ANALYTICS_CACHE_PREFIX = "analytics:";

    public CacheService(RedisService redisService, MeterRegistry meterRegistry) {
        this.redisService = redisService;
        this.meterRegistry = meterRegistry;
    }

    // Prometheus needs the same tag keys on every meter that shares a name
    private void count(String operation, String type, String result) {
        meterRegistry.counter("cache.operations",
            "operation", operation, "type", type, "result", result).increment();
    }

    // Generic cache operations with automatic serialization
    public <T> void cacheObject(String key, T object, Duration ttl) {
        try {
            redisService.setValue(key, object, ttl);
            count("set", "object", "success");
            log.debug("Cached object with key: {}, TTL: {}", key, ttl);
        } catch (Exception e) {
            count("set", "object", "error");
            log.error("Failed to cache object with key: {}", key, e);
        }
    }

    public <T> Optional<T> getCachedObject(String key, Class<T> type) {
        try {
            T cachedObject = redisService.getValue(key, type);
            boolean hit = cachedObject != null;

            count("get", "object", hit ? "hit" : "miss");

            if (hit) {
                log.debug("Cache hit for key: {}", key);
                return Optional.of(cachedObject);
            } else {
                log.debug("Cache miss for key: {}", key);
                return Optional.empty();
            }
        } catch (Exception e) {
            count("get", "object", "error");
            log.error("Failed to get cached object with key: {}", key, e);
            return Optional.empty();
        }
    }

    // User caching operations
    public void cacheUser(String userId, User user) {
        cacheObject(USER_CACHE_PREFIX + userId, user, DEFAULT_TTL);
    }

    public Optional<User> getCachedUser(String userId) {
        return getCachedObject(USER_CACHE_PREFIX + userId, User.class);
    }

    public void evictUser(String userId) {
        redisService.deleteKey(USER_CACHE_PREFIX + userId);
        count("evict", "user", "success");
    }

    // Session caching operations
    public void cacheSession(String sessionId, UserSession session) {
        cacheObject(SESSION_CACHE_PREFIX + sessionId, session, Duration.ofHours(8));
    }

    public Optional<UserSession> getCachedSession(String sessionId) {
        return getCachedObject(SESSION_CACHE_PREFIX + sessionId, UserSession.class);
    }

    public void extendSession(String sessionId, Duration additionalTime) {
        String key = SESSION_CACHE_PREFIX + sessionId;
        if (redisService.exists(key)) {
            redisService.expire(key, additionalTime);
            count("extend", "session", "success");
        }
    }

    // Product caching operations
    public void cacheProduct(String productId, Product product) {
        cacheObject(PRODUCT_CACHE_PREFIX + productId, product, LONG_TTL);
    }

    public Optional<Product> getCachedProduct(String productId) {
        return getCachedObject(PRODUCT_CACHE_PREFIX + productId, Product.class);
    }

    // Batch operations for better performance
    public void cacheProducts(Map<String, Product> products) {
        Map<String, Product> entries = new HashMap<>();
        products.forEach((id, product) -> entries.put(PRODUCT_CACHE_PREFIX + id, product));

        redisService.setValues(entries, LONG_TTL);
        count("batch_set", "product", "success");
    }

    // Analytics caching with sorted sets for rankings
    public void cacheProductRanking(String category, Map<String, Double> productScores) {
        String key = ANALYTICS_CACHE_PREFIX + "ranking:" + category;

        // Clear existing ranking
        redisService.deleteKey(key);

        // Add products with scores
        productScores.forEach((productId, score) ->
            redisService.addToSortedSet(key, productId, score));

        // Set expiration
        redisService.expire(key, SHORT_TTL);

        count("ranking_update", "analytics", "success");
        log.debug("Updated product ranking for category: {}", category);
    }

    public List<String> getTopProducts(String category, int limit) {
        String key = ANALYTICS_CACHE_PREFIX + "ranking:" + category;
        Set<Object> topProducts = redisService.getSortedSetRange(key, -limit, -1); // Get top scores (reversed)

        List<String> result = topProducts.stream()
            .map(Object::toString)
            .collect(Collectors.toList());

        Collections.reverse(result); // Reverse to get highest scores first

        count("ranking_get", "analytics", "success");
        return result;
    }

    // Multi-level caching with fallback
    public <T> T getOrCompute(String key, Class<T> type, Supplier<T> computeFunction, Duration ttl) {
        // Try cache first
        Optional<T> cached = getCachedObject(key, type);
        if (cached.isPresent()) {
            return cached.get();
        }

        // Compute value
        T computed = computeFunction.get();
        if (computed != null) {
            cacheObject(key, computed, ttl);
        }

        count("compute", "generic", "success");
        return computed;
    }

    // Cache warming operations
    @EventListener(ApplicationReadyEvent.class)
    public void warmUpCache() {
        log.info("Starting cache warm-up...");

        CompletableFuture.runAsync(() -> {
            try {
                // Warm up frequently accessed data
                warmUpUserCache();
                warmUpProductCache();

                log.info("Cache warm-up completed successfully");
                count("warmup", "all", "success");

            } catch (Exception e) {
                log.error("Cache warm-up failed", e);
                count("warmup", "all", "error");
            }
        });
    }

    private void warmUpUserCache() {
        // Implementation would load frequently accessed users
        log.debug("Warming up user cache...");
    }

    private void warmUpProductCache() {
        // Implementation would load popular products
        log.debug("Warming up product cache...");
    }

    // Cache statistics and monitoring
    public CacheStatistics getCacheStatistics() {
        double hits = getCount("hit");
        double misses = getCount("miss");
        double lookups = hits + misses;
        double hitRate = lookups == 0 ? 0.0 : hits / lookups;

        return new CacheStatistics(
            redisService.isHealthy(),
            redisService.keyCount(),
            hitRate,
            lookups == 0 ? 0.0 : 1.0 - hitRate
        );
    }

    // Lookups counted by this application instance since it started
    private double getCount(String result) {
        Counter counter = meterRegistry.find("cache.operations")
            .tag("operation", "get")
            .tag("result", result)
            .counter();
        return counter != null ? counter.count() : 0.0;
    }

    // Supporting classes
    public static class User {
        private String id;
        private String username;
        private String email;
        private LocalDateTime createdAt;

        // Constructors, getters, setters...
        public User() {}

        public User(String id, String username, String email) {
            this.id = id;
            this.username = username;
            this.email = email;
            this.createdAt = LocalDateTime.now();
        }

        // Getters and setters
        public String getId() { return id; }
        public void setId(String id) { this.id = id; }
        public String getUsername() { return username; }
        public void setUsername(String username) { this.username = username; }
        public String getEmail() { return email; }
        public void setEmail(String email) { this.email = email; }
        public LocalDateTime getCreatedAt() { return createdAt; }
        public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
    }

    public static class UserSession {
        private String sessionId;
        private String userId;
        private LocalDateTime createdAt;
        private LocalDateTime lastAccessedAt;
        private Map<String, Object> attributes;

        // Constructors, getters, setters...
        public UserSession() {
            this.attributes = new HashMap<>();
        }

        public UserSession(String sessionId, String userId) {
            this();
            this.sessionId = sessionId;
            this.userId = userId;
            this.createdAt = LocalDateTime.now();
            this.lastAccessedAt = LocalDateTime.now();
        }

        // Getters and setters
        public String getSessionId() { return sessionId; }
        public void setSessionId(String sessionId) { this.sessionId = sessionId; }
        public String getUserId() { return userId; }
        public void setUserId(String userId) { this.userId = userId; }
        public LocalDateTime getCreatedAt() { return createdAt; }
        public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
        public LocalDateTime getLastAccessedAt() { return lastAccessedAt; }
        public void setLastAccessedAt(LocalDateTime lastAccessedAt) { this.lastAccessedAt = lastAccessedAt; }
        public Map<String, Object> getAttributes() { return attributes; }
        public void setAttributes(Map<String, Object> attributes) { this.attributes = attributes; }
    }

    public static class Product {
        private String id;
        private String name;
        private String description;
        private BigDecimal price;
        private String category;
        private Integer stockQuantity;

        // Constructors, getters, setters...
        public Product() {}

        public Product(String id, String name, BigDecimal price, String category) {
            this.id = id;
            this.name = name;
            this.price = price;
            this.category = category;
        }

        // Getters and setters
        public String getId() { return id; }
        public void setId(String id) { this.id = id; }
        public String getName() { return name; }
        public void setName(String name) { this.name = name; }
        public String getDescription() { return description; }
        public void setDescription(String description) { this.description = description; }
        public BigDecimal getPrice() { return price; }
        public void setPrice(BigDecimal price) { this.price = price; }
        public String getCategory() { return category; }
        public void setCategory(String category) { this.category = category; }
        public Integer getStockQuantity() { return stockQuantity; }
        public void setStockQuantity(Integer stockQuantity) { this.stockQuantity = stockQuantity; }
    }

    public static class CacheStatistics {
        private final boolean healthy;
        private final long totalKeys;
        private final double hitRate;
        private final double missRate;

        public CacheStatistics(boolean healthy, long totalKeys, double hitRate, double missRate) {
            this.healthy = healthy;
            this.totalKeys = totalKeys;
            this.hitRate = hitRate;
            this.missRate = missRate;
        }

        // Getters
        public boolean isHealthy() { return healthy; }
        public long getTotalKeys() { return totalKeys; }
        public double getHitRate() { return hitRate; }
        public double getMissRate() { return missRate; }

        @Override
        public String toString() {
            return String.format("CacheStatistics{healthy=%s, totalKeys=%d, hitRate=%.2f%%, missRate=%.2f%%}",
                healthy, totalKeys, hitRate * 100, missRate * 100);
        }
    }
}
```

## 📊 Monitoring and Health Checks

### 1. Health Check Implementation

```java
@Component
public class RedisSentinelHealthIndicator implements HealthIndicator {

    private final RedisService redisService;

    public RedisSentinelHealthIndicator(RedisService redisService) {
        this.redisService = redisService;
    }

    @Override
    public Health health() {
        try {
            // Test basic connectivity
            boolean isHealthy = redisService.isHealthy();

            if (!isHealthy) {
                return Health.down()
                    .withDetail("error", "Redis connectivity check failed")
                    .build();
            }

            // Get additional Redis info
            Properties info = redisService.serverInfo();
            String role = info.getProperty("role");
            String masterHost = info.getProperty("master_host");
            String masterPort = info.getProperty("master_port");

            Health.Builder healthBuilder = Health.up()
                .withDetail("role", role)
                .withDetail("connection", "available");

            if ("slave".equals(role) && masterHost != null) {
                healthBuilder
                    .withDetail("master_host", masterHost)
                    .withDetail("master_port", masterPort);
            }

            return healthBuilder.build();

        } catch (Exception e) {
            return Health.down()
                .withException(e)
                .build();
        }
    }
}
```

### 2. Metrics and Monitoring

```java
@Component
@Slf4j
public class RedisSentinelMonitor {

    private final RedisService redisService;
    private final MeterRegistry meterRegistry;

    // Latest INFO snapshot. The gauges below read it on every scrape, so each
    // one is registered once and never has to be updated by hand.
    private volatile Properties info = new Properties();

    public RedisSentinelMonitor(RedisService redisService, MeterRegistry meterRegistry) {
        this.redisService = redisService;
        this.meterRegistry = meterRegistry;

        gauge("redis.connected.clients", "Number of connected clients", "connected_clients");
        gauge("redis.connected.replicas", "Number of connected replicas", "connected_slaves");
        gauge("redis.memory.used", "Used memory in bytes", "used_memory");
        gauge("redis.memory.max", "Max memory in bytes (0 = unlimited)", "maxmemory");

        // total_commands_processed is already cumulative: expose it as is,
        // adding it to a Counter on every tick would count it again and again
        FunctionCounter.builder("redis.commands.processed", this, m -> m.infoValue("total_commands_processed"))
            .description("Commands processed by the current master")
            .register(meterRegistry);

        // INFO keyspace reports db0 as "keys=X,expires=Y,avg_ttl=Z"
        Gauge.builder("redis.keyspace.keys", this, m -> m.keyspaceValue("db0", "keys"))
            .tag("database", "db0")
            .description("Number of keys in database")
            .register(meterRegistry);
        Gauge.builder("redis.keyspace.expires", this, m -> m.keyspaceValue("db0", "expires"))
            .tag("database", "db0")
            .description("Number of keys with expiration")
            .register(meterRegistry);
    }

    // Needs @EnableScheduling on a configuration class
    @Scheduled(fixedRate = 30000) // Every 30 seconds
    public void collectRedisMetrics() {
        try {
            info = redisService.serverInfo();
        } catch (Exception e) {
            log.error("Failed to collect Redis metrics", e);
            meterRegistry.counter("redis.metrics.collection.errors").increment();
        }
    }

    private void gauge(String name, String description, String infoKey) {
        Gauge.builder(name, this, m -> m.infoValue(infoKey))
            .description(description)
            .register(meterRegistry);
    }

    private double infoValue(String key) {
        String value = info.getProperty(key);
        return value != null ? Double.parseDouble(value) : Double.NaN;
    }

    private double keyspaceValue(String database, String field) {
        for (String pair : info.getProperty(database, "").split(",")) {
            String[] parts = pair.split("=");
            if (parts.length == 2 && parts[0].equals(field)) {
                return Double.parseDouble(parts[1]);
            }
        }
        return 0.0; // INFO omits empty databases
    }
}
```

## 🔧 Testing Redis Sentinel

### 1. Integration Tests

```java
// The Sentinel settings in application.yml are bound but never used by this test
@SpringBootTest(properties = {"REDIS_PASSWORD=unused", "SENTINEL_PASSWORD=unused"})
@Testcontainers
class RedisServiceIntegrationTest {

    @Container
    static final GenericContainer<?> redis = new GenericContainer<>("redis:7-alpine")
        .withExposedPorts(6379);

    // One standalone Redis is enough here; Sentinel itself is covered by the script below
    @TestConfiguration
    static class StandaloneRedis {
        @Bean
        @Primary
        LettuceConnectionFactory testConnectionFactory() {
            return new LettuceConnectionFactory(redis.getHost(), redis.getMappedPort(6379));
        }
    }

    @Autowired
    private RedisService redisService;

    @Autowired
    private CacheService cacheService;

    @Test
    void testBasicRedisOperations() {
        redisService.setValue("test:key", "test-value");

        assertThat(redisService.getValue("test:key", String.class)).isEqualTo("test-value");
    }

    @Test
    void testCachingOperations() {
        CacheService.User user = new CacheService.User("123", "testuser", "test@example.com");

        cacheService.cacheUser(user.getId(), user);
        Optional<CacheService.User> cachedUser = cacheService.getCachedUser(user.getId());

        assertThat(cachedUser).isPresent();
        assertThat(cachedUser.get().getUsername()).isEqualTo("testuser");
    }

    @Test
    void testBatchWrittenProductsCanBeReadBack() {
        CacheService.Product product =
            new CacheService.Product("p1", "Keyboard", new BigDecimal("49.90"), "input");

        cacheService.cacheProducts(Map.of("p1", product));

        assertThat(cacheService.getCachedProduct("p1"))
            .get()
            .extracting(CacheService.Product::getPrice)
            .isEqualTo(new BigDecimal("49.90"));
    }
}
```

### 2. Failover Testing Script

**Bash Script for Failover Testing:**

```bash
#!/bin/bash

# Redis Sentinel Failover Test Script
# Runs redis-cli inside the containers, because the container names that
# Sentinel returns do not resolve on the host.

set -euo pipefail

SENTINEL=redis-sentinel-1
MASTER_NAME=mymaster
FAILOVER_TIMEOUT=60
TEST_KEY="failover:test"
TEST_VALUE="test-data-$(date +%s)"

# Each container already has its password in REDISCLI_AUTH.
# usage: node_cli <container> <port> <redis command...>
node_cli() {
    local container=$1 port=$2
    shift 2
    docker exec "$container" redis-cli -p "$port" "$@"
}

# Prints "<host> <port>" of the current master
get_master() {
    docker exec "$SENTINEL" redis-cli -p 26379 \
        SENTINEL get-master-addr-by-name "$MASTER_NAME" | tr -d '\r' | xargs
}

echo "=== Redis Sentinel Failover Test ==="

echo "1. Asking Sentinel for the current master..."
read -r OLD_HOST OLD_PORT <<< "$(get_master)"
echo "Current master: $OLD_HOST:$OLD_PORT"

echo "2. Writing test data and waiting for both replicas to acknowledge it..."
ACKED=$(docker exec -i "$OLD_HOST" redis-cli -p "$OLD_PORT" <<EOF | tail -1 | tr -d '\r'
SET $TEST_KEY $TEST_VALUE
WAIT 2 5000
EOF
)
if [ "$ACKED" -lt 2 ]; then
    echo "✗ Only $ACKED replica(s) acknowledged the write"
    exit 1
fi
echo "✓ Data replicated to $ACKED replicas"

echo "3. Stopping $OLD_HOST..."
docker stop "$OLD_HOST" > /dev/null
START=$(date +%s)

echo "4. Waiting for failover (up to $FAILOVER_TIMEOUT seconds)..."
while true; do
    read -r NEW_HOST NEW_PORT <<< "$(get_master)"
    ELAPSED=$(( $(date +%s) - START ))
    if [ "$NEW_HOST" != "$OLD_HOST" ]; then
        echo "✓ New master: $NEW_HOST:$NEW_PORT after ${ELAPSED}s"
        break
    fi
    if [ "$ELAPSED" -ge "$FAILOVER_TIMEOUT" ]; then
        echo "✗ Failover timed out"
        exit 1
    fi
    sleep 1
done

echo "5. Checking the data on the new master..."
RECOVERED_VALUE=$(node_cli "$NEW_HOST" "$NEW_PORT" GET "$TEST_KEY")
if [ "$RECOVERED_VALUE" != "$TEST_VALUE" ]; then
    echo "✗ Expected '$TEST_VALUE', got '$RECOVERED_VALUE'"
    exit 1
fi
echo "✓ Data survived the failover"

# With min-replicas-to-write 1 the new master refuses writes (NOREPLICAS)
# until the remaining replica has reconnected to it.
echo "6. Waiting for the new master to accept writes..."
until [ "$(node_cli "$NEW_HOST" "$NEW_PORT" SET "$TEST_KEY:new" ok 2>/dev/null)" = "OK" ]; do
    ELAPSED=$(( $(date +%s) - START ))
    if [ "$ELAPSED" -ge "$FAILOVER_TIMEOUT" ]; then
        echo "✗ New master still refuses writes"
        exit 1
    fi
    sleep 1
done
echo "✓ Writes accepted $(( $(date +%s) - START ))s after the master stopped"

echo "7. Bringing $OLD_HOST back; Sentinel should turn it into a replica..."
docker start "$OLD_HOST" > /dev/null
for _ in $(seq 1 "$FAILOVER_TIMEOUT"); do
    ROLE=$(node_cli "$OLD_HOST" "$OLD_PORT" ROLE 2>/dev/null | head -1 | tr -d '\r' || true)
    [ "$ROLE" = "slave" ] && break
    sleep 1
done
echo "$OLD_HOST role: $ROLE"

node_cli "$NEW_HOST" "$NEW_PORT" DEL "$TEST_KEY" "$TEST_KEY:new" > /dev/null
[ "$ROLE" = "slave" ] || { echo "✗ $OLD_HOST did not rejoin as a replica"; exit 1; }
echo "=== Failover Test Completed Successfully ==="
```

## 🎯 Conclusion

Redis Sentinel provides robust high availability for Redis deployments through automatic failover, service discovery, and monitoring capabilities. Key takeaways:

### 🔑 Key Benefits:
1. **Automatic Failover** - No manual intervention required during failures
2. **Service Discovery** - Clients automatically discover current master
3. **Monitoring** - Continuous health checks and alerting
4. **Configuration Management** - Dynamic configuration updates

### 📋 Best Practices:
1. **Odd Number of Sentinels** - Deploy 3, 5, or 7 sentinels for proper quorum
2. **Network Segregation** - Place sentinels in different network zones
3. **Proper Monitoring** - Implement comprehensive monitoring and alerting
4. **Regular Testing** - Test failover scenarios regularly
5. **Performance Tuning** - Optimize timeout and pool configurations

### 🔄 Comparison Summary:

| Aspect | Standalone | Master-Replica | Redis Sentinel | Redis Cluster |
|--------|-----------|----------------|----------------|---------------|
| **Best For** | Development | Read scaling | High availability | Horizontal scaling |
| **Complexity** | Low | Medium | Medium | High |
| **Failover** | Manual | Manual | Automatic | Automatic |
| **Data Sharding** | No | No | No | Yes |

Redis Sentinel strikes an excellent balance between high availability and operational complexity, making it ideal for production applications requiring automatic failover without the complexity of full clustering.