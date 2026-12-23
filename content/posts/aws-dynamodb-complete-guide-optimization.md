---
title: "AWS DynamoDB Complete Guide: Architecture, Indexing & Performance Optimization"
date: 2025-09-29T10:02:35+08:00
draft: false
tags: ["AWS", "DynamoDB", "Database", "Performance", "Optimization", "Java", "Architecture", "Cloud Computing"]
categories: ["all", "engineering", "infrastructure"]
authors: ["yen"]
description: "Design DynamoDB tables that stay fast at scale: partition and sort key choices, GSI vs LSI tradeoffs, when DynamoDB is the wrong fit, capacity tuning in Java."
readTime: "25 min"
---

> Versions, APIs and prices in this guide are as of 2025-09 (the post date); AWS services and SDKs change frequently — verify against the current docs.

## Introduction

Amazon DynamoDB is a fully managed NoSQL database service that provides fast and predictable performance with seamless scalability. This comprehensive guide explores DynamoDB's architecture, data structures, indexing strategies, and advanced optimization techniques to achieve maximum performance for your applications.

## DynamoDB Architecture Overview

### Core Architecture Components

```mermaid
graph TB
    subgraph "DynamoDB Service Architecture"
        APP[Application Layer]
        SDK[AWS SDK]
        API[DynamoDB API]

        subgraph "DynamoDB Core"
            AUTH[Authentication & Authorization]
            ROUTER[Request Router]
            METADATA[Metadata Service]

            subgraph "Storage Layer"
                PARTITION1[Partition 1]
                PARTITION2[Partition 2]
                PARTITION3[Partition 3]
                PARTITIONN[Partition N]
            end

            subgraph "Index Layer"
                GSI[Global Secondary Indexes]
                LSI[Local Secondary Indexes]
            end
        end

        subgraph "Infrastructure"
            SSD[SSD Storage]
            REPLICATION[Multi-AZ Replication]
            BACKUP[Automated Backups]
        end
    end

    APP --> SDK
    SDK --> API
    API --> AUTH
    AUTH --> ROUTER
    ROUTER --> METADATA
    ROUTER --> PARTITION1
    ROUTER --> PARTITION2
    ROUTER --> PARTITION3
    ROUTER --> PARTITIONN

    PARTITION1 --> SSD
    PARTITION2 --> SSD
    PARTITION3 --> SSD
    PARTITIONN --> SSD

    SSD --> REPLICATION
    REPLICATION --> BACKUP
```

### DynamoDB vs Traditional Databases

| Feature | DynamoDB | Traditional RDBMS | MongoDB |
|---------|----------|-------------------|---------|
| **Data Model** | Key-Value & Document | Relational Tables | Document |
| **Schema** | Schema-less | Fixed Schema | Flexible Schema |
| **Scaling** | Horizontal (Auto) | Vertical (Manual) | Horizontal (Manual) |
| **Consistency** | Eventually consistent reads by default; strongly consistent reads and ACID transactions (`TransactWriteItems`) available | ACID Transactions | Configurable |
| **Query Language** | PartiQL & APIs | SQL | MongoDB Query Language |
| **Performance** | Single-digit millisecond | Variable | Variable |
| **Management** | Fully Managed | Self-Managed | Self/Managed Options |

## DynamoDB Data Structures

> The Java snippets use AWS SDK for Java 2.x. They leave out imports, constructors that only assign injected clients, and loggers; where getters and setters are also left out, a comment says so. The enhanced client needs them, because it maps an attribute only when the bean has both.

### Primary Key Structures

DynamoDB supports two types of primary keys:

1. **Partition Key (Simple Primary Key)**
2. **Composite Primary Key (Partition Key + Sort Key)**

```java
@Service
public class DynamoDBDataStructureDemo {

    private final DynamoDbClient dynamoDbClient;
    private final DynamoDbEnhancedClient enhancedClient;

    public DynamoDBDataStructureDemo() {
        this.dynamoDbClient = DynamoDbClient.builder()
            .region(Region.US_EAST_1)
            .credentialsProvider(DefaultCredentialsProvider.create())
            .build();

        this.enhancedClient = DynamoDbEnhancedClient.builder()
            .dynamoDbClient(dynamoDbClient)
            .build();
    }

    // Example 1: Simple Primary Key (Partition Key Only)
    @DynamoDbBean
    public static class UserProfile {
        private String userId;        // Partition Key
        private String username;
        private String email;
        private Instant createdAt;
        private Map<String, String> metadata;

        @DynamoDbPartitionKey
        public String getUserId() { return userId; }
        public void setUserId(String userId) { this.userId = userId; }

        public String getUsername() { return username; }
        public void setUsername(String username) { this.username = username; }

        public String getEmail() { return email; }
        public void setEmail(String email) { this.email = email; }

        @DynamoDbAttribute("created_at")
        public Instant getCreatedAt() { return createdAt; }
        public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }

        public Map<String, String> getMetadata() { return metadata; }
        public void setMetadata(Map<String, String> metadata) { this.metadata = metadata; }
    }

    // Example 2: Composite Primary Key (Partition Key + Sort Key)
    @DynamoDbBean
    public static class OrderItem {
        private String orderId;       // Partition Key
        private String itemId;        // Sort Key
        private String productName;
        private Integer quantity;
        private BigDecimal price;
        private Instant timestamp;

        @DynamoDbPartitionKey
        public String getOrderId() { return orderId; }
        public void setOrderId(String orderId) { this.orderId = orderId; }

        @DynamoDbSortKey
        public String getItemId() { return itemId; }
        public void setItemId(String itemId) { this.itemId = itemId; }

        public String getProductName() { return productName; }
        public void setProductName(String productName) { this.productName = productName; }

        public Integer getQuantity() { return quantity; }
        public void setQuantity(Integer quantity) { this.quantity = quantity; }

        public BigDecimal getPrice() { return price; }
        public void setPrice(BigDecimal price) { this.price = price; }

        public Instant getTimestamp() { return timestamp; }
        public void setTimestamp(Instant timestamp) { this.timestamp = timestamp; }
    }

    public void demonstrateDataStructures() {
        // Working with Simple Primary Key
        DynamoDbTable<UserProfile> userTable = enhancedClient.table("UserProfiles",
                                                    TableSchema.fromBean(UserProfile.class));

        UserProfile user = new UserProfile();
        user.setUserId("user-12345");
        user.setUsername("johndoe");
        user.setEmail("john@example.com");
        user.setCreatedAt(Instant.now());
        user.setMetadata(Map.of("department", "engineering", "level", "senior"));

        userTable.putItem(user);

        // Working with Composite Primary Key
        DynamoDbTable<OrderItem> orderTable = enhancedClient.table("OrderItems",
                                                 TableSchema.fromBean(OrderItem.class));

        OrderItem orderItem = new OrderItem();
        orderItem.setOrderId("order-67890");
        orderItem.setItemId("item-001");
        orderItem.setProductName("Laptop");
        orderItem.setQuantity(1);
        orderItem.setPrice(new BigDecimal("999.99"));
        orderItem.setTimestamp(Instant.now());

        orderTable.putItem(orderItem);
    }
}
```

### DynamoDB Data Types

The enhanced client has no converter for `Map<String, Object>`; a bean with such a property fails when its schema is built. Use a typed map, a nested bean, or `EnhancedDocument` for free-form data.

```java
@Component
public class DynamoDBDataTypesDemo {

    // Scalar Types
    @DynamoDbBean
    public static class ScalarTypeExample {
        private String stringValue;      // String (S)
        private Integer numberValue;     // Number (N)
        private byte[] binaryValue;      // Binary (B)
        private Boolean booleanValue;    // Boolean (BOOL)
        private String nullValue;        // Null (NULL)

        // Getters and Setters...
    }

    // Document Types
    @DynamoDbBean
    public static class DocumentTypeExample {
        private List<String> stringList;           // List (L)
        private Map<String, String> stringMap;     // Map (M)
        private Set<String> stringSet;             // String Set (SS)
        private Set<Integer> numberSet;            // Number Set (NS)
        private Set<SdkBytes> binarySet;             // Binary Set (BS)

        // Getters and Setters...
    }

    // Complex Nested Structure
    @DynamoDbBean
    public static class ProductCatalog {
        private String productId;
        private String title;
        private String description;
        private BigDecimal price;
        private List<String> categories;
        private Map<String, String> attributes;
        private ProductDetails details;
        private List<Review> reviews;

        @DynamoDbPartitionKey
        public String getProductId() { return productId; }
        public void setProductId(String productId) { this.productId = productId; }

        // Nested object as Map: nested classes need @DynamoDbBean too
        @DynamoDbBean
        public static class ProductDetails {
            private String brand;
            private String model;
            private Map<String, String> specifications;
            private List<String> images;

            // Getters and Setters...
        }

        @DynamoDbBean
        public static class Review {
            private String reviewId;
            private String userId;
            private Integer rating;
            private String comment;
            private Instant reviewDate;

            // Getters and Setters...
        }

        // Getters and Setters for all fields...
    }
}
```

## Indexing Strategies

### Global Secondary Indexes (GSI)

A key condition must fix the partition key with `=`; ranges only work on the sort key. So "top scores across all games" needs an index where `TopScore` is the **sort** key, under a partition key that has the same value for every entry. Here that is `LeaderboardPK = "GLOBAL"`.

One partition key value means one partition, which is limited to 1,000 write units and 3,000 read units per second. If the leaderboard writes more than that, spread it over `GLOBAL#0` to `GLOBAL#9`, query all ten and merge (see write sharding below).

```java
@Service
public class GlobalSecondaryIndexService {

    private final DynamoDbClient dynamoDbClient;

    public void createTableWithGSI() {
        // Create table with GSI
        CreateTableRequest createTableRequest = CreateTableRequest.builder()
            .tableName("GameScores")
            .keySchema(
                KeySchemaElement.builder()
                    .attributeName("UserId")
                    .keyType(KeyType.HASH)
                    .build(),
                KeySchemaElement.builder()
                    .attributeName("GameTitle")
                    .keyType(KeyType.RANGE)
                    .build()
            )
            .attributeDefinitions(
                AttributeDefinition.builder()
                    .attributeName("UserId")
                    .attributeType(ScalarAttributeType.S)
                    .build(),
                AttributeDefinition.builder()
                    .attributeName("GameTitle")
                    .attributeType(ScalarAttributeType.S)
                    .build(),
                AttributeDefinition.builder()
                    .attributeName("TopScore")
                    .attributeType(ScalarAttributeType.N)
                    .build(),
                AttributeDefinition.builder()
                    .attributeName("LeaderboardPK")
                    .attributeType(ScalarAttributeType.S)
                    .build()
            )
            .globalSecondaryIndexes(
                // GSI 1: Query by GameTitle and TopScore
                GlobalSecondaryIndex.builder()
                    .indexName("GameTitleIndex")
                    .keySchema(
                        KeySchemaElement.builder()
                            .attributeName("GameTitle")
                            .keyType(KeyType.HASH)
                            .build(),
                        KeySchemaElement.builder()
                            .attributeName("TopScore")
                            .keyType(KeyType.RANGE)
                            .build()
                    )
                    .projection(Projection.builder()
                        .projectionType(ProjectionType.ALL)
                        .build())
                    .provisionedThroughput(ProvisionedThroughput.builder()
                        .readCapacityUnits(5L)
                        .writeCapacityUnits(5L)
                        .build())
                    .build(),

                // GSI 2: Sparse index. Only items that have a LeaderboardPK attribute appear in it
                GlobalSecondaryIndex.builder()
                    .indexName("TopPlayerIndex")
                    .keySchema(
                        KeySchemaElement.builder()
                            .attributeName("LeaderboardPK")
                            .keyType(KeyType.HASH)
                            .build(),
                        KeySchemaElement.builder()
                            .attributeName("TopScore")
                            .keyType(KeyType.RANGE)
                            .build()
                    )
                    .projection(Projection.builder()
                        .projectionType(ProjectionType.INCLUDE)
                        .nonKeyAttributes("TopScoreDateTime")  // Table keys are always projected
                        .build())
                    .provisionedThroughput(ProvisionedThroughput.builder()
                        .readCapacityUnits(5L)
                        .writeCapacityUnits(5L)
                        .build())
                    .build()
            )
            .billingMode(BillingMode.PROVISIONED)
            .provisionedThroughput(ProvisionedThroughput.builder()
                .readCapacityUnits(5L)
                .writeCapacityUnits(5L)
                .build())
            .build();

        dynamoDbClient.createTable(createTableRequest);
    }

    // Query using GSI
    public List<Map<String, AttributeValue>> queryByGameTitle(String gameTitle) {
        QueryRequest queryRequest = QueryRequest.builder()
            .tableName("GameScores")
            .indexName("GameTitleIndex")
            .keyConditionExpression("GameTitle = :gameTitle")
            .expressionAttributeValues(Map.of(
                ":gameTitle", AttributeValue.builder().s(gameTitle).build()
            ))
            .scanIndexForward(false) // Descending order by TopScore
            .limit(10)
            .build();

        QueryResponse response = dynamoDbClient.query(queryRequest);
        return response.items();
    }

    // Query top scores across all games
    public List<Map<String, AttributeValue>> queryTopScores(int minScore) {
        QueryRequest queryRequest = QueryRequest.builder()
            .tableName("GameScores")
            .indexName("TopPlayerIndex")
            .keyConditionExpression("LeaderboardPK = :board AND TopScore >= :minScore")
            .expressionAttributeValues(Map.of(
                ":board", AttributeValue.builder().s("GLOBAL").build(),
                ":minScore", AttributeValue.builder().n(String.valueOf(minScore)).build()
            ))
            .scanIndexForward(false)
            .limit(20)
            .build();

        QueryResponse response = dynamoDbClient.query(queryRequest);
        return response.items();
    }
}
```

### Local Secondary Indexes (LSI)

An LSI can only be created together with the table. It also caps each partition key value at 10 GB, counting the table items and their LSI copies together.

```java
@Service
public class LocalSecondaryIndexService {

    public void createTableWithLSI() {
        CreateTableRequest createTableRequest = CreateTableRequest.builder()
            .tableName("Music")
            .keySchema(
                KeySchemaElement.builder()
                    .attributeName("Artist")
                    .keyType(KeyType.HASH)
                    .build(),
                KeySchemaElement.builder()
                    .attributeName("SongTitle")
                    .keyType(KeyType.RANGE)
                    .build()
            )
            .attributeDefinitions(
                AttributeDefinition.builder()
                    .attributeName("Artist")
                    .attributeType(ScalarAttributeType.S)
                    .build(),
                AttributeDefinition.builder()
                    .attributeName("SongTitle")
                    .attributeType(ScalarAttributeType.S)
                    .build(),
                AttributeDefinition.builder()
                    .attributeName("AlbumTitle")
                    .attributeType(ScalarAttributeType.S)
                    .build(),
                AttributeDefinition.builder()
                    .attributeName("Genre")
                    .attributeType(ScalarAttributeType.S)
                    .build()
            )
            .localSecondaryIndexes(
                // LSI 1: Query songs by Artist and AlbumTitle
                LocalSecondaryIndex.builder()
                    .indexName("AlbumTitleIndex")
                    .keySchema(
                        KeySchemaElement.builder()
                            .attributeName("Artist")
                            .keyType(KeyType.HASH)
                            .build(),
                        KeySchemaElement.builder()
                            .attributeName("AlbumTitle")
                            .keyType(KeyType.RANGE)
                            .build()
                    )
                    .projection(Projection.builder()
                        .projectionType(ProjectionType.ALL)
                        .build())
                    .build(),

                // LSI 2: Query songs by Artist and Genre
                LocalSecondaryIndex.builder()
                    .indexName("GenreIndex")
                    .keySchema(
                        KeySchemaElement.builder()
                            .attributeName("Artist")
                            .keyType(KeyType.HASH)
                            .build(),
                        KeySchemaElement.builder()
                            .attributeName("Genre")
                            .keyType(KeyType.RANGE)
                            .build()
                    )
                    .projection(Projection.builder()
                        .projectionType(ProjectionType.KEYS_ONLY)
                        .build())
                    .build()
            )
            .billingMode(BillingMode.PAY_PER_REQUEST)
            .build();

        dynamoDbClient.createTable(createTableRequest);
    }

    // Query using LSI
    public List<Map<String, AttributeValue>> querySongsByAlbum(String artist, String albumTitle) {
        QueryRequest queryRequest = QueryRequest.builder()
            .tableName("Music")
            .indexName("AlbumTitleIndex")
            .keyConditionExpression("Artist = :artist AND AlbumTitle = :album")
            .expressionAttributeValues(Map.of(
                ":artist", AttributeValue.builder().s(artist).build(),
                ":album", AttributeValue.builder().s(albumTitle).build()
            ))
            .build();

        QueryResponse response = dynamoDbClient.query(queryRequest);
        return response.items();
    }
}
```

### Index Design Patterns

```java
@Component
public class IndexDesignPatterns {

    // Pattern 1: Inverted Index for Many-to-Many Relationships
    @DynamoDbBean
    public static class InvertedIndex {
        // One item per relationship. The table answers "which skills does this user have?",
        // the GSI swaps the keys and answers "which users have this skill?"
        private String pk;            // PK and GSI SK: "USER#123"
        private String sk;            // SK and GSI PK: "SKILL#java"
        private Map<String, String> metadata;

        @DynamoDbPartitionKey
        @DynamoDbSecondarySortKey(indexNames = "InvertedIndex")
        public String getPk() { return pk; }
        public void setPk(String pk) { this.pk = pk; }

        @DynamoDbSortKey
        @DynamoDbSecondaryPartitionKey(indexNames = "InvertedIndex")
        public String getSk() { return sk; }
        public void setSk(String sk) { this.sk = sk; }

        public Map<String, String> getMetadata() { return metadata; }
        public void setMetadata(Map<String, String> metadata) { this.metadata = metadata; }
    }

    // Pattern 2: Hierarchical Data with GSI
    @DynamoDbBean
    public static class HierarchicalData {
        private String pk;            // Partition Key
        private String sk;            // Sort Key
        private String gsi1pk;        // GSI1 Partition Key
        private String gsi1sk;        // GSI1 Sort Key
        private String dataType;      // Entity type
        private Map<String, String> attributes;

        @DynamoDbPartitionKey
        public String getPk() { return pk; }
        public void setPk(String pk) { this.pk = pk; }

        @DynamoDbSortKey
        public String getSk() { return sk; }
        public void setSk(String sk) { this.sk = sk; }

        @DynamoDbSecondaryPartitionKey(indexNames = "GSI1")
        public String getGsi1pk() { return gsi1pk; }
        public void setGsi1pk(String gsi1pk) { this.gsi1pk = gsi1pk; }

        @DynamoDbSecondarySortKey(indexNames = "GSI1")
        public String getGsi1sk() { return gsi1sk; }
        public void setGsi1sk(String gsi1sk) { this.gsi1sk = gsi1sk; }

        public String getDataType() { return dataType; }
        public void setDataType(String dataType) { this.dataType = dataType; }

        public Map<String, String> getAttributes() { return attributes; }
        public void setAttributes(Map<String, String> attributes) { this.attributes = attributes; }
    }

    // Pattern 3: Time Series Data with Sort Key
    @DynamoDbBean
    public static class TimeSeriesData {
        private String deviceId;      // Partition Key
        private String timestamp;     // Sort Key (ISO 8601 format)
        private String metricType;    // GSI Partition Key (few distinct values: shard it if hot)
        private String timeGSI;       // GSI Sort Key (same timestamp; scanIndexForward(false) = newest first)
        private Double value;
        private Map<String, String> tags;

        @DynamoDbPartitionKey
        public String getDeviceId() { return deviceId; }
        public void setDeviceId(String deviceId) { this.deviceId = deviceId; }

        @DynamoDbSortKey
        public String getTimestamp() { return timestamp; }
        public void setTimestamp(String timestamp) { this.timestamp = timestamp; }

        @DynamoDbSecondaryPartitionKey(indexNames = "MetricTypeIndex")
        public String getMetricType() { return metricType; }
        public void setMetricType(String metricType) { this.metricType = metricType; }

        @DynamoDbSecondarySortKey(indexNames = "MetricTypeIndex")
        public String getTimeGSI() { return timeGSI; }
        public void setTimeGSI(String timeGSI) { this.timeGSI = timeGSI; }

        public Double getValue() { return value; }
        public void setValue(Double value) { this.value = value; }

        public Map<String, String> getTags() { return tags; }
        public void setTags(Map<String, String> tags) { this.tags = tags; }
    }
}
```

## When to Use DynamoDB

### Use Cases and Decision Matrix

| Scenario | DynamoDB | RDBMS | Document DB |
|----------|----------|-------|-------------|
| **High-scale web applications** | ✅ Excellent | ❌ Limited scaling | ⚠️ Good with effort |
| **Gaming leaderboards** | ✅ Perfect for real-time | ❌ Slow updates | ⚠️ Moderate |
| **IoT data ingestion** | ✅ Handles massive writes | ❌ Bottlenecks | ⚠️ Good |
| **Session management** | ✅ Fast key-value access | ❌ Overkill | ✅ Also good |
| **Complex reporting** | ❌ Limited analytics | ✅ Excellent SQL | ⚠️ Aggregation framework |
| **ACID transactions** | ✅ Supported (`TransactWriteItems`/`TransactGetItems`, up to 100 items) | ✅ Full ACID | ⚠️ Limited |
| **Ad-hoc queries** | ❌ Requires known access patterns | ✅ Flexible SQL | ✅ Flexible |

```java
@Service
public class DynamoDBUseCaseExamples {

    // Use Case 1: Gaming Leaderboard
    public void updatePlayerScore(String gameId, String playerId, int newScore) {
        UpdateItemRequest request = UpdateItemRequest.builder()
            .tableName("GameLeaderboard")
            .key(Map.of(
                "GameId", AttributeValue.builder().s(gameId).build(),
                "PlayerId", AttributeValue.builder().s(playerId).build()
            ))
            .updateExpression("SET #score = :newScore, #lastUpdated = :timestamp")
            .conditionExpression("attribute_not_exists(#score) OR #score < :newScore")
            .expressionAttributeNames(Map.of(
                "#score", "HighScore",
                "#lastUpdated", "LastUpdated"
            ))
            .expressionAttributeValues(Map.of(
                ":newScore", AttributeValue.builder().n(String.valueOf(newScore)).build(),
                ":timestamp", AttributeValue.builder().s(Instant.now().toString()).build()
            ))
            .build();

        try {
            dynamoDbClient.updateItem(request);
        } catch (ConditionalCheckFailedException e) {
            // Not an error: the stored score is already equal or higher
        }
    }

    // Use Case 2: IoT Sensor Data
    public void batchWriteIoTData(List<SensorReading> readings) {
        List<WriteRequest> writeRequests = readings.stream()
            .map(reading -> WriteRequest.builder()
                .putRequest(PutRequest.builder()
                    .item(Map.of(
                        "DeviceId", AttributeValue.builder().s(reading.getDeviceId()).build(),
                        "Timestamp", AttributeValue.builder().s(reading.getTimestamp().toString()).build(),
                        "Temperature", AttributeValue.builder().n(reading.getTemperature().toString()).build(),
                        "Humidity", AttributeValue.builder().n(reading.getHumidity().toString()).build(),
                        "Location", AttributeValue.builder().s(reading.getLocation()).build()
                    ))
                    .build())
                .build())
            .collect(Collectors.toList());

        // Process in batches of 25 (DynamoDB limit)
        Lists.partition(writeRequests, 25).forEach(batch -> {
            Map<String, List<WriteRequest>> pending = Map.of("IoTSensorData", batch);

            // A throttled batch still returns 200, with the rejected items in
            // unprocessedItems. Ignoring that list loses data
            for (int attempt = 0; !pending.isEmpty(); attempt++) {
                if (attempt == 8) {
                    throw new IllegalStateException("Items still unprocessed after 8 attempts");
                }
                if (attempt > 0) {
                    sleepWithBackoff(attempt);  // Exponential backoff with jitter
                }
                Map<String, List<WriteRequest>> toSend = pending;
                pending = dynamoDbClient.batchWriteItem(r -> r.requestItems(toSend)).unprocessedItems();
            }
        });
    }

    // Use Case 3: Session Management. Enable TTL on the "TTL" attribute first. TTL deletion runs
    // in the background, usually within a few days, so also check ExpiresAt when reading a session
    public void createUserSession(String sessionId, String userId, Duration ttl) {
        long expirationTime = Instant.now().plus(ttl).getEpochSecond();

        PutItemRequest request = PutItemRequest.builder()
            .tableName("UserSessions")
            .item(Map.of(
                "SessionId", AttributeValue.builder().s(sessionId).build(),
                "UserId", AttributeValue.builder().s(userId).build(),
                "CreatedAt", AttributeValue.builder().s(Instant.now().toString()).build(),
                "ExpiresAt", AttributeValue.builder().n(String.valueOf(expirationTime)).build(),
                "TTL", AttributeValue.builder().n(String.valueOf(expirationTime)).build()
            ))
            .build();

        dynamoDbClient.putItem(request);
    }

    public static class SensorReading {
        private String deviceId;
        private Instant timestamp;
        private Double temperature;
        private Double humidity;
        private String location;

        // Constructors, getters, and setters...
    }
}
```

## Performance Optimization Strategies

### Hot Partition Prevention

Each partition serves at most 3,000 read units and 1,000 write units per second, whatever the table's total capacity is. Adaptive capacity can move a hot item onto its own partition, but a single key can never exceed those limits. That is what the sharding below is for.

```java
@Service
public class HotPartitionOptimizer {

    // Strategy 1: Add Random Suffix to Distribute Load
    public String generateDistributedPartitionKey(String baseKey) {
        int suffix = ThreadLocalRandom.current().nextInt(0, 10);
        return baseKey + "#" + suffix;
    }

    // Strategy 2: Use Write Sharding for High-Volume Writes
    public void writeWithSharding(String baseKey, Map<String, AttributeValue> item) {
        String shardedKey = generateDistributedPartitionKey(baseKey);
        item.put("PK", AttributeValue.builder().s(shardedKey).build());

        PutItemRequest request = PutItemRequest.builder()
            .tableName("HighVolumeTable")
            .item(item)
            .build();

        dynamoDbClient.putItem(request);
    }

    // Strategy 3: Read from All Shards for Aggregated Data
    // (first page only: follow lastEvaluatedKey when a shard holds more than 1 MB)
    public List<Map<String, AttributeValue>> readFromAllShards(String baseKey) {
        List<CompletableFuture<QueryResponse>> futures = IntStream.range(0, 10)
            .mapToObj(i -> {
                String shardedKey = baseKey + "#" + i;
                QueryRequest request = QueryRequest.builder()
                    .tableName("HighVolumeTable")
                    .keyConditionExpression("PK = :pk")
                    .expressionAttributeValues(Map.of(
                        ":pk", AttributeValue.builder().s(shardedKey).build()
                    ))
                    .build();

                return CompletableFuture.supplyAsync(() -> dynamoDbClient.query(request));
            })
            .collect(Collectors.toList());

        return futures.stream()
            .map(CompletableFuture::join)
            .flatMap(response -> response.items().stream())
            .collect(Collectors.toList());
    }

    // Strategy 4: let Application Auto Scaling follow the load on a provisioned table.
    // Call once per table; repeat with WRITE and for each GSI, which scales separately
    public void enableReadAutoScaling(ApplicationAutoScalingClient autoScaling, String tableName) {
        String resourceId = "table/" + tableName;

        autoScaling.registerScalableTarget(r -> r
            .serviceNamespace(ServiceNamespace.DYNAMODB)
            .resourceId(resourceId)
            .scalableDimension(ScalableDimension.DYNAMODB_TABLE_READ_CAPACITY_UNITS)
            .minCapacity(5)
            .maxCapacity(1000));

        autoScaling.putScalingPolicy(r -> r
            .serviceNamespace(ServiceNamespace.DYNAMODB)
            .resourceId(resourceId)
            .scalableDimension(ScalableDimension.DYNAMODB_TABLE_READ_CAPACITY_UNITS)
            .policyName(tableName + "-read-target-70")
            .policyType(PolicyType.TARGET_TRACKING_SCALING)
            .targetTrackingScalingPolicyConfiguration(c -> c
                .targetValue(70.0)  // Percent of provisioned capacity
                .predefinedMetricSpecification(m -> m
                    .predefinedMetricType(MetricType.DYNAMO_DB_READ_CAPACITY_UTILIZATION))));
    }
}
```

Auto scaling reacts to CloudWatch alarms, so it lags a sudden spike by minutes. For unpredictable traffic, use on-demand billing (`PAY_PER_REQUEST`).

### Fast I/O Optimization Techniques

```java
@Service
public class FastIOOptimizer {

    private final DynamoDbAsyncClient asyncClient;
    private final DynamoDbEnhancedAsyncClient enhancedAsyncClient;

    public FastIOOptimizer() {
        this.asyncClient = DynamoDbAsyncClient.builder()
            .region(Region.US_EAST_1)
            .credentialsProvider(DefaultCredentialsProvider.create())
            // Configure HTTP client for better performance
            .httpClientBuilder(NettyNioAsyncHttpClient.builder()
                .maxConcurrency(100)
                .maxPendingConnectionAcquires(1000)
                .connectionTimeout(Duration.ofSeconds(2))
                .readTimeout(Duration.ofSeconds(30))
                .writeTimeout(Duration.ofSeconds(30))
            )
            .overrideConfiguration(ClientOverrideConfiguration.builder()
                .apiCallTimeout(Duration.ofSeconds(30))
                .apiCallAttemptTimeout(Duration.ofSeconds(10))
                .retryPolicy(RetryPolicy.builder()
                    .numRetries(3)
                    .build())
                .build())
            .build();

        this.enhancedAsyncClient = DynamoDbEnhancedAsyncClient.builder()
            .dynamoDbClient(asyncClient)
            .build();
    }

    // Technique 1: Batch Operations for Better Throughput
    public CompletableFuture<Void> batchWriteOptimized(List<Map<String, AttributeValue>> items) {
        // Split items into optimal batch size (25 items per batch)
        List<List<Map<String, AttributeValue>>> batches = Lists.partition(items, 25);

        List<CompletableFuture<Void>> batchFutures = batches.stream()
            .map(batch -> {
                List<WriteRequest> writeRequests = batch.stream()
                    .map(item -> WriteRequest.builder()
                        .putRequest(PutRequest.builder().item(item).build())
                        .build())
                    .collect(Collectors.toList());

                return writeUntilDone(Map.of("FastTable", writeRequests), 0);
            })
            .collect(Collectors.toList());

        return CompletableFuture.allOf(batchFutures.toArray(new CompletableFuture[0]));
    }

    // Resend what DynamoDB reports as unprocessed, backing off between attempts
    private CompletableFuture<Void> writeUntilDone(Map<String, List<WriteRequest>> items, int attempt) {
        if (items.isEmpty()) {
            return CompletableFuture.completedFuture(null);
        }
        if (attempt == 8) {
            return CompletableFuture.failedFuture(
                new IllegalStateException("Items still unprocessed after 8 attempts"));
        }
        long delayMs = attempt == 0 ? 0 : 50L << attempt;
        return CompletableFuture
            .supplyAsync(() -> items, CompletableFuture.delayedExecutor(delayMs, TimeUnit.MILLISECONDS))
            .thenCompose(pending -> asyncClient.batchWriteItem(r -> r.requestItems(pending)))
            .thenCompose(response -> writeUntilDone(response.unprocessedItems(), attempt + 1));
    }

    // Technique 2: Parallel Query with Async
    public CompletableFuture<List<Map<String, AttributeValue>>> parallelQuery(
            List<String> partitionKeys) {

        List<CompletableFuture<QueryResponse>> queryFutures = partitionKeys.stream()
            .map(pk -> {
                QueryRequest request = QueryRequest.builder()
                    .tableName("FastTable")
                    .keyConditionExpression("PK = :pk")
                    .expressionAttributeValues(Map.of(
                        ":pk", AttributeValue.builder().s(pk).build()
                    ))
                    .consistentRead(false) // Eventually consistent: half the read cost
                    .build();

                return asyncClient.query(request);
            })
            .collect(Collectors.toList());

        return CompletableFuture.allOf(queryFutures.toArray(new CompletableFuture[0]))
            .thenApply(v -> queryFutures.stream()
                .map(CompletableFuture::join)
                .flatMap(response -> response.items().stream())
                .collect(Collectors.toList()));
    }

    // Technique 3: Connection Pooling and Reuse
    @Bean
    public DynamoDbClient optimizedDynamoDbClient() {
        return DynamoDbClient.builder()
            .region(Region.US_EAST_1)
            .httpClientBuilder(ApacheHttpClient.builder()
                .maxConnections(200)
                .connectionTimeout(Duration.ofSeconds(2))
                .socketTimeout(Duration.ofSeconds(30))
                .connectionTimeToLive(Duration.ofMinutes(5))
                .useIdleConnectionReaper(true)
            )
            .build();
    }

    // Technique 4: Projection to Minimize Data Transfer
    // (it saves network transfer only: read units are charged for the full item size)
    public CompletableFuture<List<Map<String, AttributeValue>>> queryWithProjection(
            String partitionKey) {

        QueryRequest request = QueryRequest.builder()
            .tableName("FastTable")
            .keyConditionExpression("PK = :pk")
            .projectionExpression("PK, SK, #name, #status, #timestamp")
            .expressionAttributeNames(Map.of(
                "#name", "Name",
                "#status", "Status",
                "#timestamp", "Timestamp"
            ))
            .expressionAttributeValues(Map.of(
                ":pk", AttributeValue.builder().s(partitionKey).build()
            ))
            .build();

        return asyncClient.query(request)
            .thenApply(QueryResponse::items);
    }

    // Technique 5: Optimistic Locking
    // Read the item with its version, change it, and write it back only if the version is unchanged
    public CompletableFuture<PutItemResponse> updateWithOptimisticLock(
            Map<String, AttributeValue> key,
            UnaryOperator<Map<String, AttributeValue>> change,
            int retriesLeft) {

        return asyncClient.getItem(r -> r.tableName("FastTable").key(key).consistentRead(true))
            .thenCompose(read -> {
                AttributeValue version = read.item().get("Version");  // null for a new item
                long next = version == null ? 1 : Long.parseLong(version.n()) + 1;

                Map<String, AttributeValue> item = new HashMap<>(change.apply(new HashMap<>(read.item())));
                item.putAll(key);
                item.put("Version", AttributeValue.builder().n(String.valueOf(next)).build());

                PutItemRequest.Builder put = PutItemRequest.builder().tableName("FastTable").item(item);
                if (version == null) {
                    put.conditionExpression("attribute_not_exists(Version)");
                } else {
                    put.conditionExpression("Version = :expected")
                       .expressionAttributeValues(Map.of(":expected", version));
                }
                return asyncClient.putItem(put.build());
            })
            .exceptionallyCompose(error -> {
                Throwable cause = error instanceof CompletionException ? error.getCause() : error;
                if (cause instanceof ConditionalCheckFailedException && retriesLeft > 0) {
                    // Somebody else wrote first: read the new state and apply the change again
                    return updateWithOptimisticLock(key, change, retriesLeft - 1);
                }
                return CompletableFuture.failedFuture(cause);
            });
    }
}
```

A timestamp does not work as the version. A condition such as `Version < :now` is true for almost every writer, so the last one silently overwrites the others.

### DynamoDB Streams for Real-time Processing

DynamoDB does not push stream records into a Spring application. The usual consumer is a Lambda function connected to the stream with an event source mapping. Records for one item arrive in order, so process them in order, and make the handlers idempotent: a failed batch is delivered again.

```java
// The AttributeValue class here is com.amazonaws.services.lambda.runtime.events.models.dynamodb.AttributeValue
public class DynamoDBStreamHandler implements RequestHandler<DynamodbEvent, StreamsEventResponse> {

    // Turn on ReportBatchItemFailures in the event source mapping, or this response is ignored
    @Override
    public StreamsEventResponse handleRequest(DynamodbEvent event, Context context) {
        for (DynamodbEvent.DynamodbStreamRecord record : event.getRecords()) {
            try {
                processRecord(record);
            } catch (Exception e) {
                log.error("Failed at {}", record.getDynamodb().getSequenceNumber(), e);
                // Lambda retries from this record on; the ones before it are done
                return StreamsEventResponse.builder()
                    .withBatchItemFailures(List.of(StreamsEventResponse.BatchItemFailure.builder()
                        .withItemIdentifier(record.getDynamodb().getSequenceNumber())
                        .build()))
                    .build();
            }
        }
        return StreamsEventResponse.builder().withBatchItemFailures(List.of()).build();
    }

    private void processRecord(DynamodbEvent.DynamodbStreamRecord record) {
        switch (record.getEventName()) {
            case "INSERT" -> handleInsertEvent(record);
            case "MODIFY" -> handleModifyEvent(record);
            case "REMOVE" -> handleRemoveEvent(record);
            default -> log.warn("Unknown event type: {}", record.getEventName());
        }
    }

    private void handleInsertEvent(DynamodbEvent.DynamodbStreamRecord record) {
        Map<String, AttributeValue> newImage = record.getDynamodb().getNewImage();

        // Example: Update search index
        updateSearchIndex(newImage, "ADD");

        // Example: Send notification
        sendNotification("NEW_ITEM", newImage);

        // Example: Update analytics
        updateAnalytics(newImage, "INSERT");
    }

    private void handleModifyEvent(DynamodbEvent.DynamodbStreamRecord record) {
        Map<String, AttributeValue> oldImage = record.getDynamodb().getOldImage();
        Map<String, AttributeValue> newImage = record.getDynamodb().getNewImage();

        // Compare and process changes
        Set<String> changedAttributes = findChangedAttributes(oldImage, newImage);

        if (changedAttributes.contains("status")) {
            handleStatusChange(oldImage, newImage);
        }

        if (changedAttributes.contains("priority")) {
            handlePriorityChange(oldImage, newImage);
        }
    }

    private void handleRemoveEvent(DynamodbEvent.DynamodbStreamRecord record) {
        Map<String, AttributeValue> oldImage = record.getDynamodb().getOldImage();

        // Clean up related resources
        cleanupRelatedData(oldImage);

        // Update search index
        updateSearchIndex(oldImage, "DELETE");

        // Update analytics
        updateAnalytics(oldImage, "DELETE");
    }

    private Set<String> findChangedAttributes(Map<String, AttributeValue> oldImage,
                                            Map<String, AttributeValue> newImage) {
        Set<String> changedAttributes = new HashSet<>();

        // Check all attributes in new image
        for (Map.Entry<String, AttributeValue> entry : newImage.entrySet()) {
            String attributeName = entry.getKey();
            AttributeValue newValue = entry.getValue();
            AttributeValue oldValue = oldImage.get(attributeName);

            if (oldValue == null || !oldValue.equals(newValue)) {
                changedAttributes.add(attributeName);
            }
        }

        // Check for removed attributes
        for (String attributeName : oldImage.keySet()) {
            if (!newImage.containsKey(attributeName)) {
                changedAttributes.add(attributeName);
            }
        }

        return changedAttributes;
    }

    // Placeholder methods for business logic
    private void updateSearchIndex(Map<String, AttributeValue> item, String operation) {
        log.info("Updating search index: {} - {}", operation, item.get("PK"));
    }

    private void sendNotification(String type, Map<String, AttributeValue> item) {
        log.info("Sending notification: {} - {}", type, item.get("PK"));
    }

    private void updateAnalytics(Map<String, AttributeValue> item, String operation) {
        log.info("Updating analytics: {} - {}", operation, item.get("PK"));
    }

    private void handleStatusChange(Map<String, AttributeValue> oldImage,
                                   Map<String, AttributeValue> newImage) {
        log.info("Status changed from {} to {}",
                oldImage.get("status"), newImage.get("status"));
    }

    private void handlePriorityChange(Map<String, AttributeValue> oldImage,
                                     Map<String, AttributeValue> newImage) {
        log.info("Priority changed from {} to {}",
                oldImage.get("priority"), newImage.get("priority"));
    }

    private void cleanupRelatedData(Map<String, AttributeValue> oldImage) {
        log.info("Cleaning up related data for: {}", oldImage.get("PK"));
    }
}
```

## Advanced Features

### DynamoDB Transactions

```java
@Service
public class DynamoDBTransactionService {

    private final DynamoDbClient dynamoDbClient;

    // ACID Transaction Example: Bank Transfer
    // transferId comes from the caller and stays the same when the caller retries,
    // so a retried transfer cannot move the money twice
    public void transferFunds(String transferId, String fromAccountId, String toAccountId, BigDecimal amount) {
        if (amount.signum() <= 0) {
            throw new IllegalArgumentException("Amount must be positive");
        }

        List<TransactWriteItem> transactItems = Arrays.asList(
            // Debit from source account
            TransactWriteItem.builder()
                .update(Update.builder()
                    .tableName("BankAccounts")
                    .key(Map.of(
                        "AccountId", AttributeValue.builder().s(fromAccountId).build()
                    ))
                    .updateExpression("SET Balance = Balance - :amount, " +
                                    "LastUpdated = :timestamp, " +
                                    "#version = #version + :one")
                    .conditionExpression("Balance >= :amount AND " +
                                       "AccountStatus = :active")
                    .expressionAttributeNames(Map.of("#version", "Version"))
                    .expressionAttributeValues(Map.of(
                        ":amount", AttributeValue.builder().n(amount.toString()).build(),
                        ":timestamp", AttributeValue.builder().s(Instant.now().toString()).build(),
                        ":one", AttributeValue.builder().n("1").build(),
                        ":active", AttributeValue.builder().s("ACTIVE").build()
                    ))
                    .build())
                .build(),

            // Credit to destination account
            TransactWriteItem.builder()
                .update(Update.builder()
                    .tableName("BankAccounts")
                    .key(Map.of(
                        "AccountId", AttributeValue.builder().s(toAccountId).build()
                    ))
                    .updateExpression("SET Balance = Balance + :amount, " +
                                    "LastUpdated = :timestamp, " +
                                    "#version = #version + :one")
                    .conditionExpression("AccountStatus = :active")
                    .expressionAttributeNames(Map.of("#version", "Version"))
                    .expressionAttributeValues(Map.of(
                        ":amount", AttributeValue.builder().n(amount.toString()).build(),
                        ":timestamp", AttributeValue.builder().s(Instant.now().toString()).build(),
                        ":one", AttributeValue.builder().n("1").build(),
                        ":active", AttributeValue.builder().s("ACTIVE").build()
                    ))
                    .build())
                .build(),

            // Create transaction log
            TransactWriteItem.builder()
                .put(Put.builder()
                    .tableName("TransactionLog")
                    .item(Map.of(
                        "TransactionId", AttributeValue.builder().s(transferId).build(),
                        "FromAccount", AttributeValue.builder().s(fromAccountId).build(),
                        "ToAccount", AttributeValue.builder().s(toAccountId).build(),
                        "Amount", AttributeValue.builder().n(amount.toString()).build(),
                        "Timestamp", AttributeValue.builder()
                            .s(Instant.now().toString()).build(),
                        "Status", AttributeValue.builder().s("COMPLETED").build()
                    ))
                    .conditionExpression("attribute_not_exists(TransactionId)")
                    .build())
                .build()
        );

        TransactWriteItemsRequest request = TransactWriteItemsRequest.builder()
            .transactItems(transactItems)
            .build();

        try {
            dynamoDbClient.transactWriteItems(request);
            log.info("Transfer completed: {} -> {}, Amount: {}",
                    fromAccountId, toAccountId, amount);
        } catch (TransactionCanceledException e) {
            log.error("Transaction failed: {}", e.getMessage());
            // Codes are per item: ConditionalCheckFailed means a business rule said no (or the
            // transfer already exists); TransactionConflict is safe to retry with the same transferId
            handleTransactionFailure(e, fromAccountId, toAccountId, amount);
        }
    }

    // Transaction Read Example
    public Map<String, Object> getAccountSummary(String accountId) {
        List<TransactGetItem> transactItems = Arrays.asList(
            TransactGetItem.builder()
                .get(Get.builder()
                    .tableName("BankAccounts")
                    .key(Map.of(
                        "AccountId", AttributeValue.builder().s(accountId).build()
                    ))
                    .build())
                .build(),

            TransactGetItem.builder()
                .get(Get.builder()
                    .tableName("AccountPreferences")
                    .key(Map.of(
                        "AccountId", AttributeValue.builder().s(accountId).build()
                    ))
                    .build())
                .build()
        );

        TransactGetItemsRequest request = TransactGetItemsRequest.builder()
            .transactItems(transactItems)
            .build();

        TransactGetItemsResponse response = dynamoDbClient.transactGetItems(request);

        Map<String, Object> summary = new HashMap<>();
        summary.put("account", response.responses().get(0).item());
        summary.put("preferences", response.responses().get(1).item());

        return summary;
    }

    private void handleTransactionFailure(TransactionCanceledException e,
                                        String fromAccountId, String toAccountId,
                                        BigDecimal amount) {
        // Log failure details
        List<CancellationReason> reasons = e.cancellationReasons();
        for (int i = 0; i < reasons.size(); i++) {
            CancellationReason reason = reasons.get(i);
            log.error("Transaction item {} failed: Code={}, Message={}",
                     i, reason.code(), reason.message());
        }

        // Nothing to undo: a cancelled transaction wrote none of its items
        createFailedTransactionRecord(fromAccountId, toAccountId, amount, e.getMessage());
    }

    private void createFailedTransactionRecord(String fromAccountId, String toAccountId,
                                             BigDecimal amount, String failureReason) {
        PutItemRequest request = PutItemRequest.builder()
            .tableName("FailedTransactions")
            .item(Map.of(
                "TransactionId", AttributeValue.builder()
                    .s(UUID.randomUUID().toString()).build(),
                "FromAccount", AttributeValue.builder().s(fromAccountId).build(),
                "ToAccount", AttributeValue.builder().s(toAccountId).build(),
                "Amount", AttributeValue.builder().n(amount.toString()).build(),
                "FailureReason", AttributeValue.builder().s(failureReason).build(),
                "Timestamp", AttributeValue.builder().s(Instant.now().toString()).build()
            ))
            .build();

        dynamoDbClient.putItem(request);
    }
}
```

## Performance Monitoring and Optimization

### CloudWatch Metrics and Alarms

Throttling shows up in `ReadThrottleEvents` and `WriteThrottleEvents`. `UserErrors` and `SystemErrors` count HTTP 400 and 500 responses instead. A GSI has its own throttle metrics, under the extra dimension `GlobalSecondaryIndexName`.

```java
@Component
public class DynamoDBMonitoring {

    private final CloudWatchClient cloudWatchClient;

    public DynamoDBMonitoring(CloudWatchClient cloudWatchClient) {
        this.cloudWatchClient = cloudWatchClient;
    }

    public void createPerformanceAlarms(String tableName, long provisionedReadUnits) {
        // High read throttling alarm
        createAlarm(
            tableName + "-HighReadThrottles",
            "High read throttling detected",
            "AWS/DynamoDB",
            "ReadThrottleEvents",
            Dimension.builder().name("TableName").value(tableName).build(),
            Statistic.SUM,
            300, // 5 minutes
            2,   // 2 evaluation periods
            10.0, // threshold
            ComparisonOperator.GREATER_THAN_THRESHOLD
        );

        // High write throttling alarm
        createAlarm(
            tableName + "-HighWriteThrottles",
            "High write throttling detected",
            "AWS/DynamoDB",
            "WriteThrottleEvents",
            Dimension.builder().name("TableName").value(tableName).build(),
            Statistic.SUM,
            300,
            2,
            5.0,
            ComparisonOperator.GREATER_THAN_THRESHOLD
        );

        // High consumed read capacity alarm. The metric is a sum over the period, so
        // 80% of the provisioned rate is units/second x 300 seconds x 0.8
        createAlarm(
            tableName + "-HighReadCapacity",
            "High consumed read capacity",
            "AWS/DynamoDB",
            "ConsumedReadCapacityUnits",
            Dimension.builder().name("TableName").value(tableName).build(),
            Statistic.SUM,
            300,
            3,
            provisionedReadUnits * 300 * 0.8,
            ComparisonOperator.GREATER_THAN_THRESHOLD
        );
    }

    private void createAlarm(String alarmName, String description, String namespace,
                           String metricName, Dimension dimension, Statistic statistic,
                           int period, int evaluationPeriods, double threshold,
                           ComparisonOperator comparisonOperator) {

        PutMetricAlarmRequest request = PutMetricAlarmRequest.builder()
            .alarmName(alarmName)
            .alarmDescription(description)
            .comparisonOperator(comparisonOperator)
            .evaluationPeriods(evaluationPeriods)
            .metricName(metricName)
            .namespace(namespace)
            .period(period)
            .statistic(statistic)
            .threshold(threshold)
            .dimensions(dimension)
            .treatMissingData("notBreaching")
            .build();

        cloudWatchClient.putMetricAlarm(request);
    }
}
```

To chart utilization, use CloudWatch metric math on the built-in metrics: `100 * SUM(ConsumedReadCapacityUnits) / PERIOD / ProvisionedReadCapacityUnits`. There is no need to publish a custom metric.

## Conclusion

Amazon DynamoDB is a powerful NoSQL database service that excels in high-scale, low-latency applications. Key takeaways:

### Architecture Benefits
- **Fully managed**: No infrastructure management required
- **Scaling**: On-demand tables adapt to traffic; provisioned tables need auto scaling and follow with a delay
- **High availability**: Multi-AZ replication built-in
- **Consistent performance**: Single-digit millisecond latency

### Design Best Practices
- **Plan access patterns**: Design tables around query requirements
- **Avoid hot partitions**: Use techniques like write sharding
- **Optimize indexes**: Use GSI and LSI strategically
- **Leverage batch operations**: Maximize throughput efficiency

### Performance Optimization
- **Use async clients**: Better concurrency and resource utilization
- **Implement connection pooling**: Reduce connection overhead
- **Monitor key metrics**: Proactive capacity management
- **Consider DynamoDB Streams**: Real-time data processing

### When to Choose DynamoDB
- **High-scale web applications** requiring fast, predictable performance
- **Gaming applications** with real-time leaderboards and session management
- **IoT workloads** with massive write throughput requirements
- **Mobile applications** with simple, high-volume access patterns (offline sync itself comes from AppSync/Amplify DataStore on top of DynamoDB, not from DynamoDB)

Understanding these concepts and implementing the optimization techniques discussed will help you build high-performance applications that can scale to millions of users while maintaining consistent, fast response times.