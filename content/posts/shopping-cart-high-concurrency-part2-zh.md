---
title: "購物車系統的高並發改造（二）：Redisson 分散式鎖、讀寫分離路由與 Docker HA 水平擴展"
date: 2026-05-25T09:00:00+08:00
draft: false
weight: 2
description: "購物車吞吐量上去後怎麼保證正確性:Redisson 分散式鎖防止購物車重複與重複下單、AbstractRoutingDataSource + LazyConnectionDataSourceProxy 讀寫分離(含 @Transactional 的坑)、Nginx + MySQL 主從的 Docker HA 擴展。"
categories: ["all", "engineering", "architecture"]
tags: ["Spring Boot", "Java", "Docker", "High Concurrency", "Backend"]
authors: ["yen"]
readTime: "18 min"
series: ["shopping-cart-high-concurrency"]
---

## 前言

> 本文環境：Spring Boot 3.2.5 / JDK 21。程式碼以 PR #228 為基礎；與 PR 不同的地方（購物車的加量邏輯、結帳的鎖 key）會在文中說明。

[第一篇](/posts/shopping-cart-high-concurrency-part1-zh/)解決了系統的吞吐量問題：Virtual Threads 讓執行緒不再阻塞在 I/O 上，HikariCP 調校讓資料庫連線不再是瓶頸，Redis 快取讓熱點讀取從記憶體直接回傳。

但吞吐量提升後，反而暴露出一個更深層的問題：

> **並發請求同時寫入同一份資料，怎麼保證正確性？**

想像雙十一活動開始的那一秒，同一個用戶的兩個 Tab 同時按下「加入購物車」；或者同一個人網路不穩，重試了兩次「立即結帳」——這兩種場景都會導致重複訂單或資料不一致。

這篇介紹 PR #228 帶來的三個進階改造：

1. **Redisson 分散式鎖**：防止同一用戶的並發寫入互相干擾
2. **讀寫分離路由**：把讀請求分流到 Replica，Primary 只處理寫入
3. **Docker HA 水平擴展**：Nginx + 多個 App 實例 + MySQL 主從複製

---

## 方案四：Redisson 分散式鎖

### 為什麼需要分散式鎖？

第一篇的 `CartService.addToCart()` 在高並發下有一個隱患：

```java
// Part 1 的版本（沒有鎖）
public void addToCart(AddToCartDto addToCartDto, Product product, User user) {
    Cart cart = new Cart(product, addToCartDto.getQuantity(), user);
    cartRepository.save(cart);  // ← 多個執行緒可能同時執行這一行
}
```

當同一個用戶同時發出兩個「加入購物車」請求時：

```
Thread A: 查詢 → 沒有 productX → INSERT（productX, qty=1）
Thread B: 查詢 → 沒有 productX → INSERT（productX, qty=1）
結果：購物車出現兩列 productX，而不是一列 qty=2
```

上面的版本更直接，連查詢都沒有，每次都 INSERT。但就算補上「先查詢，有就加量、沒有才新增」，查詢和寫入之間仍有空隙，兩個並發請求會同時看到「沒有」。所以需要兩樣東西：「有則加量」的邏輯，以及讓查詢與寫入不被打斷的鎖。

`OrderService.placeOrder()` 的問題更嚴重：

```
Thread A 和 Thread B 同時呼叫 placeOrder：
  A: listCartItems → 看到 [iPhone, AirPods]
  B: listCartItems → 看到 [iPhone, AirPods]  ← 還沒被 A 清掉
  A: 建立 Order，清空購物車
  B: 建立 Order（相同商品！），清空購物車（已經空了，沒有報錯）
  結果：兩張一模一樣的訂單
```

### 分散式鎖的基本原則

本地的 `synchronized` 或 `ReentrantLock` 只能保護**同一個 JVM 內**的並發。在水平擴展（多個 App 實例）的環境下，不同實例各有自己的鎖，完全無效。

分散式鎖需要一個**所有實例共享的外部儲存**來協調，Redis 是最常見的選擇。

### RedissonConfig 設定

```java
@Configuration
public class RedissonConfig {

    @Value("${spring.data.redis.host:localhost}")
    private String redisHost;

    @Value("${spring.data.redis.port:6379}")
    private int redisPort;

    @Bean(destroyMethod = "shutdown")
    public RedissonClient redissonClient() {
        Config config = new Config();
        config.useSingleServer()
              .setAddress("redis://" + redisHost + ":" + redisPort)
              .setConnectionMinimumIdleSize(4)
              .setConnectionPoolSize(64);  // 太小的話，高並發下 Redis 連線池本身會成為瓶頸
        return Redisson.create(config);
    }
}
```

64 也是 Redisson 的預設值，這裡明確寫出來是為了不被改小：每次取得和釋放鎖都要一次 Redis 往返，連線不夠時，請求會先卡在 Redis 連線池，而不是卡在鎖上。

### CartService：加入購物車的鎖

順序是這段程式碼的重點：**先取得鎖，再開事務；事務 commit 之後才放鎖**。原因在下一節的 `OrderService` 詳細說明。類別上不能標 `@Transactional`，否則事務會包在鎖的外面，順序就反了。

```java
@Slf4j
@Service  // 注意：類別層級沒有 @Transactional
public class CartService {

    private final CartRepository cartRepository;
    private final RedissonClient redissonClient;
    private final TransactionTemplate transactionTemplate;

    public CartService(CartRepository cartRepository, RedissonClient redissonClient,
                       TransactionTemplate transactionTemplate) {
        this.cartRepository = cartRepository;
        this.redissonClient = redissonClient;
        this.transactionTemplate = transactionTemplate;
    }

    public void addToCart(AddToCartDto addToCartDto, Product product, User user) {

        // 鎖的粒度：per-user，而不是全局鎖
        // 不同用戶的操作互不干擾，可以完全並行
        RLock lock = redissonClient.getLock("cart:user:" + user.getId());
        try {
            // tryLock 而非 lock()：
            //   waitTime=3s：最多等 3 秒，等不到就直接拋例外（fail-fast）
            //   leaseTime=10s：鎖最多持有 10 秒，即使 JVM crash 也會自動釋放
            if (!lock.tryLock(3, 10, TimeUnit.SECONDS)) {
                throw new RuntimeException(
                    "Could not acquire cart lock for user " + user.getId()
                    + " — another request is already updating this cart");
            }
            transactionTemplate.executeWithoutResult(
                status -> addOrIncrease(addToCartDto.getQuantity(), product, user));  // commit
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException("Interrupted while acquiring cart lock", e);
        } finally {
            // 如果 leaseTime 到了，鎖可能已經屬於別人，
            // 此時 unlock() 會拋出 IllegalMonitorStateException
            if (lock.isHeldByCurrentThread()) lock.unlock();
        }
    }

    // 有則加量、無則新增
    private void addOrIncrease(int quantity, Product product, User user) {
        Cart cart = cartRepository.findByUserAndProduct(user, product)
                .orElseGet(() -> new Cart(product, 0, user));
        cart.setQuantity(cart.getQuantity() + quantity);
        cartRepository.save(cart);
    }

    // ... 其他方法
}
```

```java
public interface CartRepository extends JpaRepository<Cart, Integer> {
    Optional<Cart> findByUserAndProduct(User user, Product product);
}

// 最後防線：鎖有期限，Redis 也可能故障，資料庫的唯一約束不會
@Entity
@Table(name = "cart",
       uniqueConstraints = @UniqueConstraint(columnNames = {"user_id", "product_id"}))
public class Cart { /* ... */ }
```

PR #228 的 `addToCart` 在鎖內仍然是無條件 INSERT，所以同一個商品會出現多列；上面的版本補上了加量邏輯與唯一約束。既有資料要先合併重複的列，唯一約束才加得上去。

#### 關鍵設計決策：`tryLock` 而非 `lock`

`lock()` 是阻塞等待，直到獲得鎖為止。在 Redis 延遲偶發性升高時（網路抖動、慢指令卡住 Redis 主執行緒），可能有數百個執行緒同時阻塞在 `lock()` 等待，迅速耗盡執行緒池。

`tryLock(waitTime=3s)` 最多等 3 秒。如果 3 秒內拿不到鎖，立刻失敗並回傳錯誤。這是**fail-fast 策略**：對用戶的影響是看到一個錯誤訊息，但系統的整體可用性不受影響。

```
情境：Redis 短暫延遲，100 個請求同時加入購物車

lock() 行為：
  100 個執行緒全部阻塞等待 Redis 回應
  → 執行緒池耗盡 → 其他請求（包括讀取操作）也開始 timeout

tryLock(3s) 行為：
  每個請求等最多 3 秒
  → 3 秒後，還沒拿到鎖的請求直接失敗
  → 執行緒快速釋放 → 系統整體可用性維持
```

#### 鎖的粒度：per-user，不是 per-product

鎖的粒度是一個關鍵設計選擇：

```
全局鎖：一次只有一個操作，吞吐量極低
per-product 鎖：防止對同一商品的並發操作，但不能防止同一用戶的重複提交
per-user 鎖：防止同一用戶的並發操作，不同用戶完全並行 ← 選這個
```

對購物車場景，問題的根源是「同一用戶」的並發請求，所以 per-user 鎖是最合適的粒度。

### OrderService：結帳的鎖（更複雜的設計）

`placeOrder` 的鎖設計有一個關鍵的難點：**鎖和事務的交互順序**。

#### 錯誤設計：鎖在事務內部

```java
// ❌ 錯誤：鎖在事務內部取得
@Transactional
public void placeOrder(User user, String sessionId) {
    RLock lock = redissonClient.getLock("order:user:" + user.getId());
    lock.lock();
    try {
        // ... 業務邏輯
    } finally {
        lock.unlock();  // 鎖先釋放
    }
    // @Transactional 在方法結束後 commit → 問題！
}
```

問題：`unlock()` 在 finally 執行，但 `@Transactional` 的 commit 在方法結束後才發生。這意味著：

```
Thread A: unlock() → 鎖釋放
Thread B: 立刻取得鎖 → 讀到 A 還未 commit 的資料（舊資料）→ 重複下單
```

#### 正確設計：鎖在事務外部

```java
// ✅ 正確：鎖包在事務外面
@Service  // 注意：OrderService 類別本身沒有 @Transactional
public class OrderService {

    // 由 Spring Boot 自動配置提供（spring-boot-starter-data-jpa 會註冊 TransactionTemplate bean）
    private final TransactionTemplate transactionTemplate;
    // redissonClient、cartService、orderRepository、orderItemsRepository 與建構子省略

    // 1. 鎖的取得：在事務開始之前
    // 2. doPlaceOrder 執行（含事務 commit）
    // 3. 鎖釋放：在事務 commit 之後
    public void placeOrder(User user, String sessionId) {

        // 和 addToCart 用同一把鎖：結帳讀完購物車、還沒清空之前，不能讓商品加進來
        RLock lock = redissonClient.getLock("cart:user:" + user.getId());
        try {
            if (!lock.tryLock(3, 30, TimeUnit.SECONDS)) {
                throw new RuntimeException(
                    "Could not acquire order lock for user " + user.getId()
                    + " — a concurrent checkout is already in progress");
            }
            // 不能直接呼叫 this.doPlaceOrder()：同類別內的自我呼叫不經過 Spring 代理，
            // @Transactional 會被忽略。改用 TransactionTemplate 以程式方式開啟事務。
            transactionTemplate.executeWithoutResult(
                status -> doPlaceOrder(user, sessionId));  // 事務在這裡 commit
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException("Interrupted while acquiring order lock", e);
        } finally {
            if (lock.isHeldByCurrentThread()) lock.unlock();  // commit 之後才釋放
        }
    }

    // 實際的業務邏輯：由上面的 TransactionTemplate 包在事務裡執行
    // （刻意不標 @Transactional，因為自我呼叫時它不會生效）
    private void doPlaceOrder(User user, String sessionId) {

        CartDto cartDto = cartService.listCartItems(user);
        List<CartItemDto> cartItemDtoList = cartDto.getCartItems();

        // 冪等性防護：
        // 場景：A 和 B 同時呼叫 placeOrder，A 先拿到鎖並完成下單，清空購物車
        // B 拿到鎖後，購物車已空 → 不應該建立一張空訂單
        if (cartItemDtoList.isEmpty()) {
            log.warn("placeOrder called with empty cart for user {} — skipping (possible duplicate request)",
                    user.getId());
            return;
        }

        // 建立訂單、寫入訂單項目、清空購物車...
        Order newOrder = new Order();
        newOrder.setCreatedDate(new Date());
        newOrder.setSessionId(sessionId);
        newOrder.setUser(user);
        newOrder.setTotalPrice(cartDto.getTotalCost());
        orderRepository.save(newOrder);

        for (CartItemDto cartItemDto : cartItemDtoList) {
            OrderItem orderItem = new OrderItem();
            orderItem.setCreatedDate(new Date());
            orderItem.setPrice(cartItemDto.getProduct().getPrice());
            orderItem.setProduct(cartItemDto.getProduct());
            orderItem.setQuantity(cartItemDto.getQuantity());
            orderItem.setOrder(newOrder);
            orderItemsRepository.save(orderItem);
        }

        cartService.deleteUserCartItems(user);
        // ← 方法結束，TransactionTemplate 在這裡 commit
    }

    // 讀取操作標記 readOnly=true，讓讀寫分離路由把這些查詢導向 Replica
    @Transactional(readOnly = true)
    public List<Order> listOrders(User user) {
        return orderRepository.findAllByUserOrderByCreatedDateDesc(user);
    }

    @Transactional(readOnly = true)
    public Order getOrder(Integer orderId) throws OrderNotFoundException {
        Optional<Order> order = orderRepository.findById(orderId);
        if (order.isPresent()) return order.get();
        throw new OrderNotFoundException("Order not found");
    }
}
```

**為什麼不能在 `doPlaceOrder` 上標 `@Transactional` 就好？** Spring 的 `@Transactional` 是透過代理（proxy）實作的：只有「從外部經由代理呼叫」的方法才會被攔截並開啟事務。`placeOrder()` 裡的 `doPlaceOrder()` 其實是 `this.doPlaceOrder()`，直接呼叫目標物件、繞過代理，所以註解完全不會生效，每個 repository 呼叫各自獨立 commit，鎖也就保護不了「整筆訂單」這個單位。常見的三種解法：

1. **`TransactionTemplate`**（上面的寫法）：以程式方式界定事務邊界，最直觀。
2. **拆成另一個 bean**：把 `doPlaceOrder` 移到 `OrderTxService` 並標 `public @Transactional`，由 `OrderService` 注入呼叫，呼叫就會經過代理。
3. **自我注入**：注入自己的代理（`@Lazy OrderService self`）後呼叫 `self.doPlaceOrder()`，可行但較不直觀。

正確的執行順序：

```
Thread A 呼叫 placeOrder：
  1. tryLock("cart:user:7") → 成功，取得鎖
  2. TransactionTemplate 開始事務，執行 doPlaceOrder()
  3. 讀取購物車 → 有商品
  4. 建立訂單、清空購物車
  5. doPlaceOrder() 返回 → TransactionTemplate commit 事務
  6. finally: unlock() → 釋放鎖

Thread B 同時呼叫 placeOrder（在 A 持有鎖期間）：
  1. tryLock("cart:user:7") → 等待
  2. A 釋放鎖（已 commit）→ B 取得鎖
  3. doPlaceOrder() 執行
  4. 讀取購物車 → 已空（A 已清空）
  5. 空購物車防護：log.warn + return
  6. 沒有重複訂單 ✅
```

#### 為什麼結帳和購物車要共用一把鎖

PR #228 的結帳用的是另一個 key（`order:user:<id>`）。它擋得住兩次結帳，卻擋不住結帳途中的 `addToCart`：

```
結帳：讀取購物車 [iPhone]
加入購物車：INSERT AirPods，commit       ← 不同的鎖，不會等待
結帳：依 [iPhone] 建立訂單，清空整個購物車  ← AirPods 消失，也不在訂單裡
```

兩邊都會改動同一份購物車，就必須用同一把鎖。

#### `leaseTime=30s` 的選擇

`placeOrder` 的 leaseTime 設為 30 秒（比 addToCart 的 10 秒長），因為它需要：
- 多次資料庫操作（讀購物車 + N 次 INSERT + 清空購物車）
- 可能的網路延遲

如果擔心 JVM crash 導致鎖永遠不釋放，Redisson 的 watchdog 機制會在 `leaseTime` 到期前自動續期（但只有使用 `lock()` 而非 `tryLock(leaseTime)` 時才會啟動 watchdog）。使用固定 leaseTime 的 `tryLock`，鎖會在 leaseTime 後自動過期，不依賴 watchdog，但需要確認業務操作能在 leaseTime 內完成。萬一事務拖得比 leaseTime 久，第二個請求就會拿到鎖，所以訂單同樣需要資料庫的最後防線：在 `orders.session_id` 加上唯一約束，同一個付款 session 就不可能產生兩張訂單。

### 鎖的單元測試設計

```java
@ExtendWith(MockitoExtension.class)
class CartServiceLockTest {

    @Mock CartRepository cartRepository;
    @Mock RedissonClient redissonClient;
    @Mock RLock rLock;

    CartService cartService;

    @BeforeEach
    void setUp() throws InterruptedException {
        // 真的 TransactionTemplate，配上假的 transaction manager：callback 會執行，但不碰 DB
        cartService = new CartService(cartRepository, redissonClient,
                new TransactionTemplate(mock(PlatformTransactionManager.class)));
        when(redissonClient.getLock(anyString())).thenReturn(rLock);
        // lenient：「拿不到鎖」的測試會覆寫或用不到這兩個 stub
        lenient().when(rLock.tryLock(anyLong(), anyLong(), any(TimeUnit.class))).thenReturn(true);
        lenient().when(rLock.isHeldByCurrentThread()).thenReturn(true);
    }

    // 驗證鎖的 key 是 per-user 的
    @Test
    void addToCart_shouldAcquireLockWithUserScopedKey() {
        cartService.addToCart(dto, product, user);  // user.getId() = 42
        verify(redissonClient).getLock("cart:user:42");
    }

    // 驗證 tryLock 在 save 之前呼叫（順序很重要）
    @Test
    void addToCart_shouldCallTryLockBeforeSave() throws InterruptedException {
        InOrder order = inOrder(rLock, cartRepository);
        cartService.addToCart(dto, product, user);
        order.verify(rLock).tryLock(anyLong(), anyLong(), eq(TimeUnit.SECONDS));
        order.verify(cartRepository).save(any(Cart.class));
    }

    // 驗證拿不到鎖時，DB 操作完全不執行
    @Test
    void addToCart_shouldThrow_whenTryLockFails() throws InterruptedException {
        when(rLock.tryLock(anyLong(), anyLong(), any(TimeUnit.class))).thenReturn(false);
        assertThrows(RuntimeException.class, () -> cartService.addToCart(dto, product, user));
        verify(cartRepository, never()).save(any());  // ← DB 完全不觸碰
    }

    // 驗證已經在購物車裡的商品是加量，而不是多一列
    @Test
    void addToCart_shouldIncreaseQuantity_whenProductAlreadyInCart() {
        Cart existing = new Cart(product, 2, user);
        when(cartRepository.findByUserAndProduct(user, product)).thenReturn(Optional.of(existing));
        cartService.addToCart(dto, product, user);  // dto.getQuantity() = 1
        verify(cartRepository).save(existing);
        assertEquals(3, existing.getQuantity());
    }

    // 驗證不同用戶使用不同的鎖
    @Test
    void addToCart_differentUsers_shouldAcquireDifferentLocks() throws InterruptedException {
        User user2 = new User(); user2.setId(99);
        RLock lock2 = mock(RLock.class);
        when(redissonClient.getLock("cart:user:99")).thenReturn(lock2);
        when(lock2.tryLock(anyLong(), anyLong(), any())).thenReturn(true);
        when(lock2.isHeldByCurrentThread()).thenReturn(true);

        cartService.addToCart(dto, product, user);   // user id=42
        cartService.addToCart(dto, product, user2);  // user id=99

        // 兩個不同的鎖，各自 lock/unlock，互不影響
        verify(rLock).unlock();
        verify(lock2).unlock();
    }
}
```

這些測試只驗證呼叫順序。要確認「真的不會重複」，還需要一個整合測試：用真的 Redis 與資料庫，讓多個執行緒同時對同一個用戶呼叫 `addToCart`，最後檢查只有一列，而且數量等於請求數。

---

## 方案五：讀寫分離路由（AbstractRoutingDataSource）

### 為什麼需要讀寫分離？

當寫入請求（addToCart、placeOrder）被鎖序列化後，DB 的寫入壓力可控。但讀取操作（listProducts、listOrders、getUser）依然是大量並發的，這些都打在 Primary MySQL 上。

**讀寫分離**讓讀取請求走 Replica，寫入請求走 Primary：
- Primary 的負載大幅降低，對寫入吞吐量的影響最小化
- Replica 可以部署在不同硬體，甚至不同地區（降低讀取延遲）
- Primary 故障時，可以提升 Replica 為 Primary（HA）

### DataSourceConfig 深入解析

```java
@Configuration
@ConditionalOnProperty(name = "app.datasource.replica.enabled", havingValue = "true")
public class DataSourceConfig {

    static final String KEY_PRIMARY = "primary";
    static final String KEY_REPLICA = "replica";

    @Bean("primaryDataSource")
    @ConfigurationProperties(prefix = "app.datasource.primary")
    public DataSource primaryDataSource() {
        return DataSourceBuilder.create().build();  // 從 app.datasource.primary.* 讀設定
    }

    @Bean("replicaDataSource")
    @ConfigurationProperties(prefix = "app.datasource.replica")
    public DataSource replicaDataSource() {
        return DataSourceBuilder.create().build();
    }

    @Primary
    @Bean
    public DataSource dataSource(
            @Qualifier("primaryDataSource") DataSource primary,
            @Qualifier("replicaDataSource") DataSource replica) {

        RoutingDataSource routing = new RoutingDataSource();
        Map<Object, Object> targets = new HashMap<>();
        targets.put(KEY_PRIMARY, primary);
        targets.put(KEY_REPLICA, replica);
        routing.setTargetDataSources(targets);
        routing.setDefaultTargetDataSource(primary);
        routing.afterPropertiesSet();  // 必須呼叫，初始化路由表

        // 關鍵：用 LazyConnectionDataSourceProxy 包裝（詳見下方說明）
        return new LazyConnectionDataSourceProxy(routing);
    }

    static class RoutingDataSource extends AbstractRoutingDataSource {
        @Override
        protected Object determineCurrentLookupKey() {
            // 根據當前事務的 readOnly 標記決定路由
            return TransactionSynchronizationManager.isCurrentTransactionReadOnly()
                    ? KEY_REPLICA
                    : KEY_PRIMARY;
        }
    }
}
```

#### `@ConditionalOnProperty` 的設計意圖

```properties
# 預設不啟用讀寫分離（單機開發環境不需要 Replica）
# app.datasource.replica.enabled=false  ← 默認

# 生產環境才啟用
app.datasource.replica.enabled=true
app.datasource.primary.jdbc-url=jdbc:mysql://primary-host:3306/shopping_cart
app.datasource.primary.username=${DB_USER}
app.datasource.primary.password=${DB_PASSWORD}
app.datasource.primary.maximum-pool-size=20
app.datasource.replica.jdbc-url=jdbc:mysql://replica-host:3306/shopping_cart
app.datasource.replica.username=${DB_USER}
app.datasource.replica.password=${DB_PASSWORD}
app.datasource.replica.maximum-pool-size=20

# 必須關閉，原因見下方 LazyConnectionDataSourceProxy 一節
spring.jpa.open-in-view=false
```

兩個容易漏掉的細節：Hikari 的屬性名稱是 `jdbc-url`，不是 `url`；而且這兩個 DataSource 是自己建立的，**不會繼承** `spring.datasource.hikari.*`，第一篇調好的連線池參數要在這裡重寫一次，否則會回到預設的 10 條。

用功能開關（feature flag）控制是否啟用讀寫分離，讓開發環境和生產環境使用同一份程式碼，而不需要修改任何業務邏輯。

### LazyConnectionDataSourceProxy：解決路由時機的關鍵

這是這個實作中最容易踩坑的地方。

**問題：Spring 的 transaction manager 何時取得 DB 連線？**

```
沒有 LazyConnectionDataSourceProxy 的執行順序：

1. 請求進入 @Transactional 方法
2. Spring 的 TransactionManager：立刻呼叫 DataSource.getConnection()
   → 此時 TransactionSynchronizationManager.isCurrentTransactionReadOnly() = false（還沒設！）
   → 路由到 PRIMARY
3. TransactionManager 設定 readOnly 標記
4. SQL 開始執行（但已經在 PRIMARY 連線上了）
```

`AbstractRoutingDataSource.determineCurrentLookupKey()` 在 `getConnection()` 時被呼叫，但 `readOnly` 標記在 `getConnection()` 之後才被設定，所以路由永遠返回 PRIMARY。

**解法：**

```
有 LazyConnectionDataSourceProxy 的執行順序：

1. 請求進入 @Transactional 方法
2. TransactionManager：呼叫 DataSource.getConnection()
   → LazyConnectionDataSourceProxy 返回一個「假」的 Proxy Connection，不實際建立連線
3. TransactionManager 設定 readOnly 標記
4. 第一個 SQL 執行時，Proxy 才真正呼叫底層的 getConnection()
   → 此時 readOnly 已設定 → 路由到 REPLICA ✅
```

```java
// LazyConnectionDataSourceProxy 把真實的 getConnection() 延遲到第一個 SQL 執行時
return new LazyConnectionDataSourceProxy(routing);
```

**還有一個前提：`spring.jpa.open-in-view=false`。** Spring Boot 預設是 `true`，整個 HTTP 請求共用一個 Hibernate Session，而 Session 會一直握著第一次拿到的連線。結果是同一個請求裡的第一個事務決定了後面所有事務的去向：先讀寫、後唯讀，唯讀查詢全部留在 Primary；先唯讀、後讀寫更嚴重，**寫入會送到 Replica**。關掉之後，每個事務才會各自取得連線、各自路由。代價是 Controller 裡不能再觸發 lazy loading，需要的關聯要在 Service 的事務內載入完。

另外，Replica 的 MySQL 帳號應該只給唯讀權限，或在 Replica 設定 `super_read_only=ON`。路由萬一出錯，寫入會直接報錯，而不是悄悄讓兩邊資料分岔。

### `jakarta.transaction.Transactional` 的坑

這是一個很容易踩到的細節。Jakarta EE 的 `@Transactional` 不支援 `readOnly` 屬性：

```java
// ❌ 這個不支援 readOnly — jakarta.transaction.Transactional 沒有 readOnly
import jakarta.transaction.Transactional;

@Transactional(readOnly = true)  // 編譯錯誤：readOnly 不存在
public List<Order> listOrders(User user) { ... }

// ✅ 必須用 Spring 的 @Transactional
import org.springframework.transaction.annotation.Transactional;

@Transactional(readOnly = true)  // 正確：Spring 版本支援 readOnly
public List<Order> listOrders(User user) { ... }
```

當你在 Spring Boot 3.x 從 `javax.*` 遷移到 `jakarta.*` 時，很容易不小心把 `@Transactional` 也一起換成 `jakarta` 版本，導致讀寫分離路由失效。

### 複製延遲：哪些讀取不能走 Replica

MySQL 的複製預設是非同步的，Replica 會落後 Primary，通常很短，但寫入量大時可能到數秒。用戶剛加入商品，馬上重新整理購物車，如果這個查詢走 Replica，就可能看不到剛加的東西。

所以 `readOnly = true` 不是「所有查詢都標」。購物車內容、剛下完單的訂單頁這類「讀自己剛寫的資料」要留在 Primary，也就是用一般的 `@Transactional`；商品列表、分類這類晚幾秒也沒關係的資料才導向 Replica。上面的 `listOrders` 走 Replica，代表訂單列表接受短暫的延遲，下單成功頁則應該直接用剛建立的訂單，不要再查一次。`doPlaceOrder` 裡讀購物車不受影響：它在讀寫事務裡執行，內層的 `readOnly` 不會改變路由。

### 路由的單元測試

```java
// 與 DataSourceConfig 放在同一個 package
class DataSourceRoutingTest {

    private final DataSourceConfig.RoutingDataSource routing = new DataSourceConfig.RoutingDataSource();

    // readOnly 標記存在 ThreadLocal，不清掉會影響同一條執行緒上的下一個測試
    @AfterEach
    void tearDown() {
        TransactionSynchronizationManager.clear();
    }

    @Test
    void readOnlyTransaction_shouldRouteToReplica() {
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
        assertEquals(DataSourceConfig.KEY_REPLICA, routing.determineCurrentLookupKey());
    }

    @Test
    void writeTransaction_shouldRouteToPrimary() {
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(false);
        assertEquals(DataSourceConfig.KEY_PRIMARY, routing.determineCurrentLookupKey());
    }

    @Test
    void toggleBetweenReadAndWrite_shouldSwitchCorrectly() {
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
        assertEquals(DataSourceConfig.KEY_REPLICA, routing.determineCurrentLookupKey());

        TransactionSynchronizationManager.setCurrentTransactionReadOnly(false);
        assertEquals(DataSourceConfig.KEY_PRIMARY, routing.determineCurrentLookupKey());
    }
}
```

這個測試直接操作 `TransactionSynchronizationManager`，驗證路由邏輯本身，不需要任何資料庫或 Spring Context。它測不到上一節的時機問題：`LazyConnectionDataSourceProxy` 有沒有生效，要用兩個真的資料庫（例如兩個 H2）各放不同的資料，再從 `readOnly` 方法讀出來確認。`open-in-view` 的問題也一樣，要在同一個請求裡連續跑唯讀和讀寫兩個事務才看得到。

---

## 方案六：Docker HA 水平擴展

### 生產架構設計

```
                         Internet
                             ↓
                       Nginx (反向代理)
                    /         |          \
           App Instance 1  App 2      App 3
                    \         |          /
                      Redis (快取 + 鎖)
                             ↓
                    MySQL Primary (讀寫)
                             ↓
                    MySQL Replica (唯讀)
```

### docker-compose-ha.yml 架構

```yaml
services:
  # Nginx 作為 L7 負載均衡器
  nginx:
    image: nginx:alpine
    ports:
      - "80:80"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
    depends_on:
      - app1
      - app2

  # 多個 App 實例（水平擴展）
  app1:
    build: .
    environment:
      - SPRING_PROFILES_ACTIVE=docker
      - APP_DATASOURCE_REPLICA_ENABLED=true
      - APP_DATASOURCE_PRIMARY_JDBC_URL=jdbc:mysql://mysql-primary:3306/shopping_cart
      - APP_DATASOURCE_REPLICA_JDBC_URL=jdbc:mysql://mysql-replica:3306/shopping_cart
      # 兩個 DataSource 的 USERNAME / PASSWORD 從 .env 帶入（省略）
      - SPRING_JPA_OPEN_IN_VIEW=false   # 讀寫分離路由的前提
      - SPRING_DATA_REDIS_HOST=redis

  app2:
    build: .
    environment:
      - SPRING_PROFILES_ACTIVE=docker
      # ... 相同設定

  # Redis（單節點，生產環境考慮 Redis Sentinel 或 Cluster）
  redis:
    image: redis:7-alpine
    command: redis-server --save 60 1 --loglevel warning

  # MySQL Primary（接受讀寫）
  mysql-primary:
    image: mysql:8.0
    environment:
      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD:?set it in .env}
      MYSQL_DATABASE: shopping_cart
    command:
      - --server-id=1
      - --log-bin=mysql-bin
      - --binlog-format=ROW
      - --gtid-mode=ON            # 啟用 GTID 複製，比傳統 binlog position 更可靠
      - --enforce-gtid-consistency=ON
      - --max-connections=200     # 每個實例 20 條，留空間給更多實例與維運工具

  # MySQL Replica（唯讀，只接受從 Primary 複製的寫入）
  mysql-replica:
    image: mysql:8.0
    environment:
      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD:?set it in .env}
      MYSQL_DATABASE: shopping_cart
    command:
      - --server-id=2
      - --read-only=ON            # 拒絕一般帳號的寫入（root 不受限制，App 不要用 root 連線）
      - --gtid-mode=ON
      - --enforce-gtid-consistency=ON
```

只啟動這兩個 MySQL 容器還**不會**開始複製，Replica 會一直是空的。要先在 Primary 建立複製用的帳號，再讓 Replica 指向它（MySQL 8.0.23 以上的語法；PR #228 用 init script 自動執行同樣的步驟）：

```sql
-- 在 Primary 執行
CREATE USER 'repl'@'%' IDENTIFIED BY '<複製帳號密碼>';
GRANT REPLICATION SLAVE ON *.* TO 'repl'@'%';

-- 在 Replica 執行
CHANGE REPLICATION SOURCE TO
    SOURCE_HOST = 'mysql-primary',
    SOURCE_USER = 'repl',
    SOURCE_PASSWORD = '<複製帳號密碼>',
    SOURCE_AUTO_POSITION = 1,        -- 用 GTID 自動定位
    GET_SOURCE_PUBLIC_KEY = 1;       -- caching_sha2_password 在非 TLS 連線下需要
START REPLICA;
SHOW REPLICA STATUS;                 -- Replica_IO_Running 與 Replica_SQL_Running 都要是 Yes
```

### Nginx 設定

`limit_req_zone` 只能放在 `http` 區塊，`limit_req` 才放在 `server` 或 `location`。這個檔案會整個取代容器裡的 `/etc/nginx/nginx.conf`，所以 `events` 和 `http` 都要寫。

```nginx
events {
    worker_connections 4096;
}

http {
    # 限速：每個 IP 每秒最多 100 個請求（防止單一 IP 的惡意攻擊或 bug 導致的請求風暴）
    limit_req_zone $binary_remote_addr zone=api_limit:10m rate=100r/s;

    upstream shopping_cart_backend {
        least_conn;                     # 把請求導到連線數最少的實例
        server app1:9999;
        server app2:9999;
        keepalive 32;                   # 每個 worker 保留最多 32 條閒置長連線，避免每次請求都重新 TCP 握手
    }

    server {
        listen 80;

        location / {
            limit_req          zone=api_limit burst=200 nodelay;
            proxy_pass         http://shopping_cart_backend;
            proxy_http_version 1.1;
            proxy_set_header   Connection "";             # 支援 HTTP/1.1 keepalive
            proxy_set_header   Host $host;
            proxy_set_header   X-Real-IP $remote_addr;    # 傳遞真實 IP（用於日誌）
            proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_read_timeout 30s;
        }
    }
}
```

### Session 一致性：無狀態設計的重要性

當有多個 App 實例時，用戶的同一個 Session 可能打到不同的實例。如果 Session 存在本地記憶體（默認設定），就會出現：

```
請求 1 → App 1：登入成功，Session 存在 App 1 記憶體
請求 2 → App 2（Nginx 負載均衡）：找不到 Session → 要求重新登入
```

這個系統用 Token（一個隨機 UUID，本身不帶任何資訊）做驗證，Token 存在 MySQL 並快取在 Redis，**沒有本地 Session**，天然支援水平擴展。這是微服務和容器化部署的基本前提。

### 多階段 Docker Build

兩個 stage 都用 JDK 21，第一篇的 Virtual Threads 設定才會生效。

```dockerfile
# Stage 1：用 Maven 編譯
FROM maven:3.9-eclipse-temurin-21 AS builder
WORKDIR /build
COPY pom.xml .
# 先下載依賴：只要 pom.xml 沒變，這一層就能重用快取
RUN mvn dependency:go-offline -q
COPY src ./src
RUN mvn package -DskipTests -q

# Stage 2：只複製 JAR，不帶 Maven 工具和源碼
FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
# 不要用 root 執行
RUN addgroup -S spring && adduser -S spring -G spring
USER spring
COPY --from=builder /build/target/*.jar app.jar

# JVM 調校（針對容器環境）
ENV JAVA_OPTS="-XX:MaxRAMPercentage=75.0 -XX:+ExitOnOutOfMemoryError"
# JVM 預設就會讀取容器的 cgroup 限制（UseContainerSupport），不需要另外開啟
# MaxRAMPercentage：heap 最多用容器記憶體的 75%（剩餘給 metaspace、執行緒與 off-heap）
# ExitOnOutOfMemoryError：OOM 時讓 container 重啟，而不是讓 JVM 在殭屍狀態繼續跑

# exec 讓 java 取代 sh 成為 PID 1，docker stop 的 SIGTERM 才會送到 JVM
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar app.jar"]
```

---

## 三個方案的整合視角

把 Part 1 和 Part 2 的所有方案放在一起看：

```
用戶請求
   ↓
Nginx（限速 + 負載均衡）
   ↓
App Instance（Virtual Threads 處理 I/O 密集操作）
   ├── 讀取操作
   │   ├── Redis 快取命中 → 直接回傳
   │   └── 快取未命中
   │       ├── @Transactional(readOnly=true)
   │       └── LazyProxy + RoutingDataSource → MySQL Replica
   │
   └── 寫入操作
       ├── Redisson 分散式鎖（per-user，fail-fast）
       │   └── tryLock 成功 → 繼續
       │       tryLock 失敗 → 立刻返回錯誤（保護執行緒池）
       ├── TransactionTemplate → MySQL Primary（每個實例 pool size=20）
       └── Commit 後釋放鎖；商品等有快取的資料另外 @CacheEvict
```

### 各層故障的影響分析

| 元件故障 | 影響範圍 | 降級策略 |
|---------|---------|---------|
| Nginx 單點 | 全站不可用 | 多 Nginx 實例 + VIP（Keepalived） |
| App 一個實例 | 進行中的請求失敗，之後 Nginx 改送其他實例 | 開源版 Nginx 只有被動檢查（`max_fails`）：請求失敗後才暫時剔除 |
| Redis 故障 | `@Cacheable` 預設會直接拋例外，不會自動改查 DB；取不到鎖，加入購物車與結帳都失敗 | 設定 `LoggingCacheErrorHandler` 讓快取錯誤退回查 DB；Redis Sentinel / Cluster |
| MySQL Replica 故障 | 走 Replica 的讀取失敗，不會自動改走 Primary | 把 `app.datasource.replica.enabled` 改回 `false` 並重啟，或在路由層加健康檢查 |
| MySQL Primary 故障 | 寫入不可用 | 手動或自動 promote Replica |

---

## 小結：兩篇的演進路徑

```
出發點：默認的 Spring Boot + MySQL
  ↓ PR #227
方案 1：Virtual Threads（吞吐量）
方案 2：HikariCP 調校（連線池）
方案 3：Redis 快取（熱點讀取）
  ↓ PR #228
方案 4：Redisson 分散式鎖（寫入正確性）
方案 5：讀寫分離路由（讀取擴展性）
方案 6：Docker HA（水平擴展 + 可用性）
```

每個改造都是為了解決上一個改造暴露的新問題：

- 吞吐量提升 → 並發寫入問題浮現 → 加分散式鎖
- 鎖序列化寫入 → 讀取仍是瓶頸 → 讀寫分離
- 單機容量見頂 → 水平擴展

這就是高並發系統演進的典型路徑：**不是一開始就設計「完美」的架構，而是根據實際瓶頸逐步演進。**

完整程式碼見：[PR #228 - ShoppingCart-dev-009-high-concurrency-pt-2](https://github.com/yennanliu/SpringPlayground/pull/228)

---

**系列導覽**

- [第一篇](/posts/shopping-cart-high-concurrency-part1-zh/)：Virtual Threads、HikariCP、Redis 快取
- **第二篇（本篇）**：Redisson 分散式鎖、讀寫分離路由、水平擴展與 Docker HA
