---
title: "Spring Boot 多環境配置完整指南：開發、測試、生產環境管理"
date: 2025-10-15T10:00:00Z
draft: false
authors: ["yen"]
categories: ["all", "engineering", "infrastructure"]
tags: ["Spring Boot", "Docker", "Redis", "Database", "Production", "Backend", "DevOps"]
description: "深入探討 Spring Boot 多環境配置管理，包括資料庫切換、Redis 配置、以及 Docker 容器化部署的完整實作指南。"
readTime: "26 min"
---

## 🎯 為什麼需要多環境配置？

在現代軟體開發中，應用程式通常需要在多個環境中運行：

### 📋 常見環境類型與挑戰

**開發環境 (Development)**
- 開發人員本地機器
- 使用本地資料庫或輕量級資料庫
- 詳細的日誌輸出便於除錯
- 不需要 Redis 等快取服務

**測試環境 (Staging/UAT)**
- 模擬生產環境的配置
- 使用獨立的測試資料庫
- 啟用效能監控
- 測試與第三方服務的整合

**生產環境 (Production)**
- 正式對外服務的環境
- 高可用性資料庫叢集
- 啟用 Redis 快取提升效能
- 嚴格的安全性與日誌管理

### 🎯 核心需求分析

不同環境需要不同的配置：
- **資料庫連接**：開發環境用 H2 記憶體資料庫，生產環境用 MySQL（例如 RDS）
- **快取服務**：開發環境不用 Redis，生產環境必須啟用
- **日誌級別**：開發環境 DEBUG，生產環境 INFO/WARN
- **安全設定**：開發環境寬鬆，生產環境嚴格

## 🏗️ Spring Boot 多環境配置架構

### 🔧 Profile 機制原理

Spring Boot 使用 Profile 機制來管理不同環境的配置：

```text
src/main/resources/
├── application.yml                    # 基礎配置（所有環境共用）
├── application-dev.yml               # 開發環境專屬配置
├── application-stage.yml             # 測試環境專屬配置
└── application-prod.yml              # 生產環境專屬配置
```

**配置優先級順序**（由高到低，上面的會覆蓋下面的）：
```
1. 命令列參數（--server.port=9090）         ← 最高優先級
2. SPRING_APPLICATION_JSON
3. 作業系統環境變數（SERVER_PORT=9090）
4. application-{profile}.yml（jar 外優先於 jar 內）
5. application.yml（基礎配置，jar 外優先於 jar 內） ← 最低
```

也就是說，環境變數會覆蓋 `application-prod.yml` 裡的同名設定，這正是在容器或 K8s 中用環境變數注入正式環境密碼的原理。

### 🎨 配置文件結構設計

**基礎配置檔案 - `application.yml`**

```yaml
# ============================================
# 基礎配置 - 所有環境共用
# ============================================
spring:
  application:
    name: employee-management-system

  # JPA 基礎配置
  jpa:
    show-sql: false
    properties:
      hibernate:
        format_sql: true
        jdbc:
          batch_size: 25

  # 檔案上傳限制
  servlet:
    multipart:
      max-file-size: 5MB
      max-request-size: 5MB

# Server 基礎配置
server:
  port: 8080
  servlet:
    context-path: /api

# Actuator 監控端點
management:
  endpoints:
    web:
      exposure:
        include: health,info,metrics
  endpoint:
    health:
      show-details: when-authorized

# 應用程式基本資訊
info:
  app:
    name: ${spring.application.name}
    version: 1.0.0
    description: Employee Management System
```

**開發環境配置 - `application-dev.yml`**

```yaml
# ============================================
# 開發環境配置
# ============================================
spring:
  # H2 記憶體資料庫（快速啟動，無需安裝）
  datasource:
    url: jdbc:h2:mem:devdb
    driver-class-name: org.h2.Driver
    username: sa
    password:
    hikari:
      maximum-pool-size: 5
      minimum-idle: 2

  # JPA 開發設定
  jpa:
    hibernate:
      ddl-auto: create-drop  # 每次啟動重建資料表
    show-sql: true           # 顯示 SQL 語句
    properties:
      hibernate:
        format_sql: true     # SQL 格式化

  # H2 Console 啟用（方便查看資料庫）
  h2:
    console:
      enabled: true
      path: /h2-console       # 實際網址含 context-path：/api/h2-console

  # Redis 停用（開發環境不需要）
  cache:
    type: simple             # 使用簡單的記憶體快取

# 沒有 Redis 可連，關閉它的健康檢查，否則 /actuator/health 會是 DOWN
management:
  health:
    redis:
      enabled: false

# 日誌配置
logging:
  level:
    root: INFO
    com.employee.system: DEBUG        # 應用程式詳細日誌
    org.springframework.web: DEBUG    # Spring Web 詳細日誌
    org.springframework.security: DEBUG
    org.hibernate.SQL: DEBUG          # SQL 語句日誌
    org.hibernate.orm.jdbc.bind: TRACE  # SQL 參數值（Hibernate 6）
  pattern:
    console: "%d{yyyy-MM-dd HH:mm:ss} - %msg%n"

# JWT 開發配置（較短的有效期便於測試）
jwt:
  secret: dev-secret-key-change-in-production
  expiration: 3600000      # 1 小時
  refresh-expiration: 86400000  # 1 天

# 檔案上傳路徑
app:
  upload:
    dir: ./uploads/dev
  # 開發環境 CORS 設定（允許前端跨域），由下方的 CorsConfig 讀取
  cors:
    allowed-origins: "http://localhost:3000,http://localhost:8080"
    allowed-methods: "*"
```

**測試環境配置 - `application-stage.yml`**

```yaml
# ============================================
# 測試環境配置
# ============================================
spring:
  # 測試用 MySQL 資料庫
  datasource:
    url: jdbc:mysql://${DB_HOST:localhost}:${DB_PORT:3306}/${DB_NAME:employee_stage}?useSSL=false&serverTimezone=UTC&allowPublicKeyRetrieval=true
    driver-class-name: com.mysql.cj.jdbc.Driver
    username: ${DB_USER:stage_user}
    password: ${DB_PASSWORD}   # 不給預設值：漏設時啟動就失敗
    hikari:
      maximum-pool-size: 10
      minimum-idle: 5
      connection-timeout: 20000
      idle-timeout: 300000
      leak-detection-threshold: 60000

  # JPA 測試設定
  jpa:
    hibernate:
      ddl-auto: validate     # 驗證資料表結構，不自動建立
    show-sql: false
    properties:
      hibernate:
        format_sql: false

  # Redis 部分啟用（測試快取功能）
  # Spring Boot 3 的 key 是 spring.data.redis.*；2.x 的 spring.redis.* 會被忽略、不會報錯
  # lettuce.pool 需要 org.apache.commons:commons-pool2 依賴
  data:
    redis:
      host: ${REDIS_HOST:localhost}
      port: ${REDIS_PORT:6379}
      password: ${REDIS_PASSWORD:}
      lettuce:
        pool:
          max-active: 8
          max-idle: 8
          min-idle: 2

  cache:
    type: redis
    redis:
      time-to-live: 600000   # 10 分鐘快取

# 日誌配置（平衡詳細度與效能）
logging:
  level:
    root: INFO
    com.employee.system: INFO
    org.springframework.web: INFO
    org.springframework.security: WARN
    org.hibernate.SQL: DEBUG
  file:
    name: ./logs/stage/application.log
  logback:
    rollingpolicy:
      max-file-size: 10MB
      max-history: 7

# JWT 測試配置
jwt:
  secret: ${JWT_SECRET}
  expiration: 7200000      # 2 小時
  refresh-expiration: 604800000  # 7 天

# 檔案上傳配置
app:
  upload:
    dir: ${UPLOAD_DIR:/app/uploads/stage}
  cors:
    allowed-origins: ${CORS_ORIGINS:http://stage.example.com}
```

**生產環境配置 - `application-prod.yml`**

```yaml
# ============================================
# 生產環境配置
# ============================================
spring:
  # 生產 MySQL 資料庫（使用環境變數）
  datasource:
    url: jdbc:mysql://${DB_HOST}:${DB_PORT:3306}/${DB_NAME}?useSSL=true&requireSSL=true&serverTimezone=UTC
    driver-class-name: com.mysql.cj.jdbc.Driver
    username: ${DB_USER}
    password: ${DB_PASSWORD}
    hikari:
      maximum-pool-size: 20      # 較大的連接池
      minimum-idle: 10
      connection-timeout: 30000
      idle-timeout: 600000
      max-lifetime: 1800000
      leak-detection-threshold: 60000
      data-source-properties:    # 傳給 MySQL 驅動程式的參數
        cachePrepStmts: true
        prepStmtCacheSize: 250
        prepStmtCacheSqlLimit: 2048
        useServerPrepStmts: true

  # JPA 生產設定
  jpa:
    hibernate:
      ddl-auto: validate         # 僅驗證，絕不自動修改
    show-sql: false              # 不顯示 SQL（效能考量）
    properties:
      hibernate:
        format_sql: false
        jdbc:
          batch_size: 50         # 批次處理提升效能
        order_inserts: true
        order_updates: true

  # Redis 完整啟用（生產環境必須）
  data:
    redis:
      host: ${REDIS_HOST}
      port: ${REDIS_PORT:6379}
      password: ${REDIS_PASSWORD}
      ssl:
        enabled: ${REDIS_SSL:true}  # 預設啟用 SSL
      timeout: 2000ms
      lettuce:
        pool:
          max-active: 20
          max-idle: 10
          min-idle: 5
          max-wait: 2000ms
        shutdown-timeout: 100ms

  cache:
    type: redis
    redis:
      time-to-live: 1800000      # 30 分鐘快取
      cache-null-values: false   # 不快取 null 值

# 生產日誌配置（僅記錄重要資訊）
logging:
  level:
    root: WARN
    com.employee.system: INFO
    org.springframework.web: WARN
    org.springframework.security: WARN
    org.hibernate.SQL: WARN
  file:
    name: /var/log/employee-system/application.log
  logback:
    rollingpolicy:
      max-file-size: 100MB
      max-history: 30
  pattern:
    file: "%d{yyyy-MM-dd HH:mm:ss} [%thread] %-5level %logger{36} - %msg%n"

# JWT 生產配置（強安全性）
jwt:
  secret: ${JWT_SECRET}          # 必須從環境變數或密鑰管理服務讀取
  expiration: 3600000            # 1 小時
  refresh-expiration: 2592000000 # 30 天

# 檔案上傳配置
app:
  upload:
    dir: ${UPLOAD_DIR:/app/uploads/prod}
    max-size: 5242880            # 5MB
    allowed-extensions: jpg,jpeg,png,pdf
  # 安全的 CORS 設定
  cors:
    allowed-origins: ${CORS_ORIGINS}  # 必須從環境變數設定
    allowed-methods: GET,POST,PUT,DELETE
    allowed-headers: Authorization,Content-Type
    allow-credentials: true

# Actuator 安全配置
management:
  endpoints:
    web:
      exposure:
        include: health,info     # 僅暴露必要端點
  endpoint:
    health:
      show-details: never        # 不暴露詳細健康資訊

# Server 生產配置
server:
  port: ${SERVER_PORT:8080}
  error:
    include-stacktrace: never    # 不暴露堆疊追蹤
    include-message: never       # 不暴露錯誤訊息
  tomcat:
    threads:
      max: 200                   # 最大執行緒數
      min-spare: 10
    max-connections: 8192        # 最大連接數
    accept-count: 100
```

## 💻 Java 程式碼實作

### 🔧 配置類別設計

資料來源不需要自己寫配置類別。Spring Boot 會依 `spring.datasource.*` 自動建立 `HikariDataSource`；一旦自行宣告 `DataSource` Bean，自動配置就會退讓，YAML 裡的連接池設定也不再生效。

**1. CORS 配置類別 - `CorsConfig.java`**

Spring MVC 沒有內建的 CORS 屬性，所以上面的 `app.cors.*` 是自訂 key，由這個類別讀取：

```java
package com.employee.system.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * 依環境套用 app.cors.* 設定
 * 若有使用 Spring Security，還需在 HttpSecurity 啟用 cors()
 */
@Configuration
public class CorsConfig implements WebMvcConfigurer {

    @Value("${app.cors.allowed-origins}")
    private String[] allowedOrigins;

    @Value("${app.cors.allowed-methods:GET,POST,PUT,DELETE}")
    private String[] allowedMethods;

    @Value("${app.cors.allowed-headers:*}")
    private String[] allowedHeaders;

    @Value("${app.cors.allow-credentials:false}")
    private boolean allowCredentials;

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/**")
            .allowedOrigins(allowedOrigins)
            .allowedMethods(allowedMethods)
            .allowedHeaders(allowedHeaders)
            .allowCredentials(allowCredentials)
            .maxAge(3600);
    }
}
```

**2. Redis 配置類別 - `RedisConfig.java`**

連線與 CacheManager 同樣交給自動配置：`spring.cache.type` 決定用記憶體（`simple`）還是 Redis，連線參數與 SSL 來自 `spring.data.redis.*`。這裡只調整序列化與各快取的過期時間。

```java
package com.employee.system.config;

import org.springframework.boot.autoconfigure.cache.RedisCacheManagerBuilderCustomizer;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.data.redis.cache.RedisCacheConfiguration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.RedisTemplate;
import org.springframework.data.redis.serializer.RedisSerializationContext.SerializationPair;
import org.springframework.data.redis.serializer.RedisSerializer;

import java.time.Duration;

/**
 * Redis 快取配置
 * 開發環境停用，測試/生產環境啟用
 */
@Configuration
@EnableCaching
public class RedisConfig {

    /**
     * Redis Template 配置：Key 用字串，Value 用 JSON
     */
    @Bean
    @Profile({"stage", "prod"})
    public RedisTemplate<String, Object> redisTemplate(
            RedisConnectionFactory connectionFactory) {

        RedisTemplate<String, Object> template = new RedisTemplate<>();
        template.setConnectionFactory(connectionFactory);
        template.setKeySerializer(RedisSerializer.string());
        template.setHashKeySerializer(RedisSerializer.string());
        template.setValueSerializer(RedisSerializer.json());
        template.setHashValueSerializer(RedisSerializer.json());
        return template;
    }

    /**
     * 在自動配置的 RedisCacheManager 上加入個別設定
     */
    @Bean
    @Profile({"stage", "prod"})
    public RedisCacheManagerBuilderCustomizer cacheCustomizer() {
        return builder -> {
            // cacheDefaults() 已含 spring.cache.redis.* 的 TTL 與 null 值設定。
            // RedisSerializer.json() 會把類別名稱寫進 JSON，讀取時才能還原成 DTO；
            // 若用 Jackson2JsonRedisSerializer<>(Object.class)，讀回來會是 LinkedHashMap，
            // 造成 ClassCastException
            RedisCacheConfiguration defaults = builder.cacheDefaults()
                .serializeValuesWith(SerializationPair.fromSerializer(RedisSerializer.json()));

            builder.cacheDefaults(defaults)
                // 員工資料快取：1 小時
                .withCacheConfiguration("employees", defaults.entryTtl(Duration.ofHours(1)))
                // 部門資料快取：2 小時（較少變動）
                .withCacheConfiguration("departments", defaults.entryTtl(Duration.ofHours(2)))
                // 使用者資料快取：30 分鐘
                .withCacheConfiguration("users", defaults.entryTtl(Duration.ofMinutes(30)))
                .transactionAware(); // 交易提交後才寫入快取
        };
    }
}
```

**3. 環境感知服務類別 - `EnvironmentService.java`**

```java
package com.employee.system.service;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;

import jakarta.annotation.PostConstruct;
import java.util.Arrays;

/**
 * 環境資訊服務
 * 提供當前運行環境的資訊
 */
@Service
@Slf4j
public class EnvironmentService {

    @Autowired
    private Environment environment;

    @Value("${spring.datasource.url:N/A}")
    private String datasourceUrl;

    @Value("${spring.data.redis.host:N/A}")
    private String redisHost;

    @Value("${spring.cache.type:N/A}")
    private String cacheType;

    /**
     * 應用程式啟動時顯示環境資訊
     */
    @PostConstruct
    public void displayEnvironmentInfo() {
        String[] activeProfiles = environment.getActiveProfiles();
        String profile = activeProfiles.length > 0 ? activeProfiles[0] : "default";

        log.info("========================================");
        log.info("🚀 應用程式環境資訊");
        log.info("========================================");
        log.info("當前環境: {}", profile.toUpperCase());
        log.info("資料庫 URL: {}", maskSensitiveInfo(datasourceUrl));
        log.info("快取類型: {}", cacheType);
        log.info("Redis 主機: {}", redisHost);
        log.info("========================================");
    }

    /**
     * 檢查是否為開發環境
     */
    public boolean isDevelopment() {
        return Arrays.asList(environment.getActiveProfiles()).contains("dev");
    }

    /**
     * 檢查是否為測試環境
     */
    public boolean isStaging() {
        return Arrays.asList(environment.getActiveProfiles()).contains("stage");
    }

    /**
     * 檢查是否為生產環境
     */
    public boolean isProduction() {
        return Arrays.asList(environment.getActiveProfiles()).contains("prod");
    }

    /**
     * 檢查 Redis 是否啟用
     */
    public boolean isRedisEnabled() {
        return "redis".equalsIgnoreCase(cacheType);
    }

    /**
     * 取得當前環境名稱
     */
    public String getCurrentEnvironment() {
        String[] profiles = environment.getActiveProfiles();
        return profiles.length > 0 ? profiles[0] : "default";
    }

    /**
     * 遮蔽敏感資訊
     */
    private String maskSensitiveInfo(String info) {
        if (info.contains("password=")) {
            info = info.replaceAll("password=[^&]*", "password=****");
        }
        return info;
    }
}
```

**4. Service 層使用快取 - `EmployeeService.java`**

```java
package com.employee.system.service;

import com.employee.system.dto.EmployeeDto;
import com.employee.system.entity.Employee;
import com.employee.system.repository.EmployeeRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.cache.annotation.CacheEvict;
import org.springframework.cache.annotation.CachePut;
import org.springframework.cache.annotation.Cacheable;
import org.springframework.cache.annotation.Caching;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.stream.Collectors;

/**
 * 員工服務類別
 * 展示如何使用快取註解（EmployeeDto 需有無參數建構子，JSON 才能反序列化）
 */
@Service
@Slf4j
@Transactional
public class EmployeeService {

    @Autowired
    private EmployeeRepository employeeRepository;

    @Autowired
    private EnvironmentService environmentService;

    /**
     * 根據 ID 查詢員工（使用快取）
     * 開發環境：記憶體快取
     * 測試/生產環境：Redis 快取
     */
    @Cacheable(value = "employees", key = "#id", unless = "#result == null")
    public EmployeeDto getEmployeeById(Long id) {
        log.info("從資料庫查詢員工 ID: {} (環境: {})",
                 id, environmentService.getCurrentEnvironment());

        Employee employee = employeeRepository.findById(id)
            .orElseThrow(() -> new RuntimeException("員工不存在: " + id));

        return convertToDto(employee);
    }

    /**
     * 查詢所有員工（使用快取）
     */
    @Cacheable(value = "employees", key = "'all'")
    public List<EmployeeDto> getAllEmployees() {
        log.info("從資料庫查詢所有員工 (環境: {})",
                 environmentService.getCurrentEnvironment());

        return employeeRepository.findAll()
            .stream()
            .map(this::convertToDto)
            .collect(Collectors.toList());
    }

    /**
     * 更新員工資料（更新單筆快取，並清除列表快取）
     * 兩個動作都寫在註解上：在類別內部呼叫另一個 @CacheEvict 方法不會經過代理，註解不會生效
     */
    @Caching(
        put = @CachePut(value = "employees", key = "#id"),
        evict = @CacheEvict(value = "employees", key = "'all'")
    )
    public EmployeeDto updateEmployee(Long id, EmployeeDto employeeDto) {
        log.info("更新員工 ID: {} (環境: {})",
                 id, environmentService.getCurrentEnvironment());

        Employee employee = employeeRepository.findById(id)
            .orElseThrow(() -> new RuntimeException("員工不存在: " + id));

        // 更新邏輯...
        employee.setFirstName(employeeDto.getFirstName());
        employee.setLastName(employeeDto.getLastName());
        employee.setEmail(employeeDto.getEmail());

        return convertToDto(employeeRepository.save(employee));
    }

    /**
     * 刪除員工（清除快取）
     */
    @Caching(evict = {
        @CacheEvict(value = "employees", key = "#id"),
        @CacheEvict(value = "employees", key = "'all'")
    })
    public void deleteEmployee(Long id) {
        log.info("刪除員工 ID: {} (環境: {})",
                 id, environmentService.getCurrentEnvironment());

        employeeRepository.deleteById(id);
    }

    /**
     * Entity 轉 DTO
     */
    private EmployeeDto convertToDto(Employee employee) {
        return EmployeeDto.builder()
            .id(employee.getId())
            .firstName(employee.getFirstName())
            .lastName(employee.getLastName())
            .email(employee.getEmail())
            .build();
    }
}
```

## 🐳 Docker 容器化部署

### 📦 Dockerfile 設計

**多階段建置 Dockerfile**

```dockerfile
# ============================================
# Stage 1: Build Stage (Maven 編譯)
# ============================================
FROM maven:3.8.6-eclipse-temurin-17 AS build

WORKDIR /app

# 複製 pom.xml 並下載依賴（利用 Docker 快取）
COPY pom.xml .
RUN mvn dependency:go-offline -B

# 複製原始碼並編譯
COPY src ./src
RUN mvn clean package -DskipTests -B

# ============================================
# Stage 2: Runtime Stage (執行環境)
# ============================================
FROM eclipse-temurin:17-jre-alpine

WORKDIR /app

# 建立非 root 使用者（安全性）
RUN addgroup -g 1001 appuser && \
    adduser -D -u 1001 -G appuser appuser

# 複製編譯好的 JAR 檔案
COPY --from=build /app/target/*.jar app.jar

# 建立日誌和上傳目錄
RUN mkdir -p /app/logs /app/uploads/prod /var/log/employee-system && \
    chown -R appuser:appuser /app /var/log/employee-system

# 切換到非 root 使用者
USER appuser

# 暴露埠號
EXPOSE 8080

# 健康檢查
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:8080/api/actuator/health || exit 1

# 預設 Profile，執行時可用環境變數覆蓋；JVM 參數用 JAVA_TOOL_OPTIONS 傳入
ENV SPRING_PROFILES_ACTIVE=prod

# exec 形式不經過 shell，不會展開 ${...}，所以不要在這裡放變數
ENTRYPOINT ["java", "-jar", "app.jar"]
```

### 🎯 Docker Compose 配置

**完整的多環境 Docker Compose 配置**

**`docker-compose.dev.yml` - 開發環境**

```yaml
services:
  # Spring Boot 應用（開發環境）
  app:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: employee-system-dev
    environment:
      - SPRING_PROFILES_ACTIVE=dev
    ports:
      - "8080:8080"
    volumes:
      - ./logs:/app/logs
      - ./uploads:/app/uploads
    networks:
      - employee-network
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "wget", "--no-verbose", "--tries=1", "--spider", "http://localhost:8080/api/actuator/health"]
      interval: 30s
      timeout: 10s
      retries: 3

networks:
  employee-network:
    driver: bridge
```

**`docker-compose.stage.yml` - 測試環境**

```yaml
services:
  # MySQL 資料庫
  mysql:
    image: mysql:8.0
    container_name: employee-mysql-stage
    environment:
      MYSQL_ROOT_PASSWORD: ${DB_ROOT_PASSWORD}
      MYSQL_DATABASE: ${DB_NAME:-employee_stage}
      MYSQL_USER: ${DB_USER:-stage_user}
      MYSQL_PASSWORD: ${DB_PASSWORD}
    ports:
      - "127.0.0.1:3306:3306"  # 只開放本機除錯用
    volumes:
      - mysql_stage_data:/var/lib/mysql
      - ./sql/init:/docker-entrypoint-initdb.d
    networks:
      - employee-network
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]
      timeout: 10s
      retries: 5

  # Redis 快取
  redis:
    image: redis:7-alpine
    container_name: employee-redis-stage
    command: redis-server --requirepass ${REDIS_PASSWORD}
    environment:
      REDISCLI_AUTH: ${REDIS_PASSWORD}  # redis-cli 會自動使用這個密碼
    ports:
      - "127.0.0.1:6379:6379"
    volumes:
      - redis_stage_data:/data
    networks:
      - employee-network
    restart: unless-stopped
    healthcheck:
      test: ["CMD-SHELL", "redis-cli ping | grep -q PONG"]
      interval: 10s
      timeout: 3s
      retries: 5

  # Spring Boot 應用（測試環境）
  app:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: employee-system-stage
    environment:
      - SPRING_PROFILES_ACTIVE=stage
      - DB_HOST=mysql
      - DB_PORT=3306
      - DB_NAME=${DB_NAME:-employee_stage}
      - DB_USER=${DB_USER:-stage_user}
      - DB_PASSWORD=${DB_PASSWORD}
      - REDIS_HOST=redis
      - REDIS_PORT=6379
      - REDIS_PASSWORD=${REDIS_PASSWORD}
      - JWT_SECRET=${JWT_SECRET}
      - CORS_ORIGINS=${CORS_ORIGINS}
    ports:
      - "8080:8080"
    depends_on:
      mysql:
        condition: service_healthy
      redis:
        condition: service_healthy
    volumes:
      - ./logs:/app/logs
      - ./uploads:/app/uploads
    networks:
      - employee-network
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "wget", "--no-verbose", "--tries=1", "--spider", "http://localhost:8080/api/actuator/health"]
      interval: 30s
      timeout: 10s
      retries: 3

volumes:
  mysql_stage_data:
    driver: local
  redis_stage_data:
    driver: local

networks:
  employee-network:
    driver: bridge
```

**`docker-compose.prod.yml` - 生產環境**

資料庫與 Redis 不發布任何埠號，只有同一個 Docker 網路裡的應用程式連得到。

```yaml
services:
  # MySQL 資料庫（生產配置）
  mysql:
    image: mysql:8.0
    container_name: employee-mysql-prod
    environment:
      MYSQL_ROOT_PASSWORD: ${DB_ROOT_PASSWORD}
      MYSQL_DATABASE: ${DB_NAME}
      MYSQL_USER: ${DB_USER}
      MYSQL_PASSWORD: ${DB_PASSWORD}
    volumes:
      - mysql_prod_data:/var/lib/mysql
      - ./sql/init:/docker-entrypoint-initdb.d
      - ./mysql/conf:/etc/mysql/conf.d  # 自定義 MySQL 配置
    command:
      - --character-set-server=utf8mb4
      - --collation-server=utf8mb4_unicode_ci
      - --max_connections=500
      - --innodb_buffer_pool_size=2G
    networks:
      - employee-network
    restart: always
    healthcheck:
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]
      timeout: 10s
      retries: 5

  # Redis 快取（生產配置）
  redis:
    image: redis:7-alpine
    container_name: employee-redis-prod
    command: >
      redis-server
      --requirepass ${REDIS_PASSWORD}
      --maxmemory 512mb
      --maxmemory-policy allkeys-lru
      --save 900 1
      --save 300 10
      --save 60 10000
    environment:
      REDISCLI_AUTH: ${REDIS_PASSWORD}  # redis-cli 會自動使用這個密碼
    volumes:
      - redis_prod_data:/data
    networks:
      - employee-network
    restart: always
    healthcheck:
      test: ["CMD-SHELL", "redis-cli ping | grep -q PONG"]
      interval: 10s
      timeout: 3s
      retries: 5

  # Spring Boot 應用（生產環境）
  app:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: employee-system-prod
    environment:
      - SPRING_PROFILES_ACTIVE=prod
      - DB_HOST=mysql
      - DB_PORT=3306
      - DB_NAME=${DB_NAME}
      - DB_USER=${DB_USER}
      - DB_PASSWORD=${DB_PASSWORD}
      - REDIS_HOST=redis
      - REDIS_PORT=6379
      - REDIS_PASSWORD=${REDIS_PASSWORD}
      - REDIS_SSL=false  # 這個 Redis 只在內部網路且未啟用 TLS；改用託管服務時請移除
      - JWT_SECRET=${JWT_SECRET}
      - UPLOAD_DIR=/app/uploads/prod
      - CORS_ORIGINS=${CORS_ORIGINS}
      - JAVA_TOOL_OPTIONS=${JAVA_TOOL_OPTIONS}  # JVM 會自動讀取
    ports:
      - "127.0.0.1:8080:8080"  # 對外流量一律走 Nginx
    depends_on:
      mysql:
        condition: service_healthy
      redis:
        condition: service_healthy
    volumes:
      - ./logs:/var/log/employee-system
      - uploads_prod_data:/app/uploads/prod
    networks:
      - employee-network
    restart: always
    healthcheck:
      test: ["CMD", "wget", "--no-verbose", "--tries=1", "--spider", "http://localhost:8080/api/actuator/health"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 60s
    deploy:
      resources:
        limits:
          cpus: '2'
          memory: 2048M
        reservations:
          cpus: '1'
          memory: 512M

  # Nginx 反向代理
  nginx:
    image: nginx:alpine
    container_name: employee-nginx-prod
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx/nginx.conf:/etc/nginx/nginx.conf:ro
      - ./nginx/ssl:/etc/nginx/ssl:ro
      - uploads_prod_data:/var/www/uploads:ro
    depends_on:
      - app
    networks:
      - employee-network
    restart: always

volumes:
  mysql_prod_data:
    driver: local
  redis_prod_data:
    driver: local
  uploads_prod_data:
    driver: local

networks:
  employee-network:
    driver: bridge
```

### 🔐 環境變數管理

**`.env.dev` - 開發環境變數**

```bash
# 開發環境配置
SPRING_PROFILES_ACTIVE=dev
```

**`.env.stage` - 測試環境變數**

```bash
# 測試環境配置
SPRING_PROFILES_ACTIVE=stage

# 資料庫配置
DB_ROOT_PASSWORD=stage_root_password
DB_NAME=employee_stage
DB_USER=stage_user
DB_PASSWORD=stage_db_password

# Redis 配置
REDIS_PASSWORD=stage_redis_password

# JWT 配置
JWT_SECRET=stage_jwt_secret_key_minimum_256_bits

# CORS 配置
CORS_ORIGINS=http://stage-frontend.example.com
```

**`.env.prod` - 生產環境變數**

```bash
# 生產環境配置
SPRING_PROFILES_ACTIVE=prod

# 資料庫配置（使用強密碼）
DB_ROOT_PASSWORD=<strong-root-password>
DB_NAME=employee_prod
DB_USER=prod_user
DB_PASSWORD=<strong-db-password>

# Redis 配置
REDIS_PASSWORD=<strong-redis-password>

# JWT 配置（使用密鑰管理服務）
JWT_SECRET=<strong-jwt-secret-minimum-256-bits>

# CORS 配置
CORS_ORIGINS=https://app.example.com,https://www.example.com

# 檔案上傳配置
UPLOAD_DIR=/app/uploads/prod

# Java 記憶體配置：依容器上限的比例設定 heap，留空間給 Metaspace、執行緒堆疊等
# （-Xmx 若等於容器上限 2048M，總用量會超標而被 OOM kill）
JAVA_TOOL_OPTIONS=-XX:MaxRAMPercentage=70 -XX:+UseG1GC
```

### 🚀 Docker 部署指令

容器以 uid 1001 執行。在 Linux 主機上請先建立並授權掛載目錄，否則寫不進日誌檔，應用程式會啟動失敗：

```bash
mkdir -p logs uploads
sudo chown -R 1001:1001 logs uploads
```

**開發環境啟動**

```bash
# 使用開發環境配置啟動
docker compose -f docker-compose.dev.yml --env-file .env.dev up -d

# 查看日誌
docker compose -f docker-compose.dev.yml logs -f app

# 停止
docker compose -f docker-compose.dev.yml down
```

**測試環境啟動**

```bash
# 使用測試環境配置啟動
docker compose -f docker-compose.stage.yml --env-file .env.stage up -d

# 查看所有服務狀態
docker compose -f docker-compose.stage.yml --env-file .env.stage ps

# 查看特定服務日誌
docker compose -f docker-compose.stage.yml --env-file .env.stage logs -f app

# 重新建置並啟動
docker compose -f docker-compose.stage.yml --env-file .env.stage up -d --build

# 停止並刪除資料卷（慎用）
docker compose -f docker-compose.stage.yml --env-file .env.stage down -v
```

**生產環境啟動**

```bash
# 使用生產環境配置啟動
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d

# 檢查健康狀態
docker compose -f docker-compose.prod.yml --env-file .env.prod ps

# 查看資源使用情況
docker stats

# 查看應用程式日誌（不使用 -f 避免阻塞）
docker compose -f docker-compose.prod.yml --env-file .env.prod logs --tail=100 app

# 執行資料庫備份
# 單引號讓變數在容器內展開，主機的 shell 不需要知道密碼
docker exec employee-mysql-prod sh -c \
  'exec mysqldump -u root -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' > backup.sql

# 更新應用程式（只有一個實例，重建容器期間會短暫中斷）
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --no-deps --build app

# 停止（保留資料卷）
docker compose -f docker-compose.prod.yml --env-file .env.prod down
```

### 🔄 一次建置，多環境執行

不要為每個環境各建一個映像。環境差異全部在執行時注入，才能保證上線的就是測試過的那一個映像：

```bash
# 只建置一次
docker build -t employee-system:1.0.0 .

# 同一個映像，用不同的 Profile 與環境變數執行
docker run -d --name employee-system-dev \
  -p 8080:8080 \
  --env-file .env.dev \
  employee-system:1.0.0

# 不使用 Compose 時，資料庫與 Redis 的位址要自行提供（以下為示意主機名稱）
docker run -d --name employee-system-prod \
  -p 127.0.0.1:8081:8080 \
  --env-file .env.prod \
  -e DB_HOST=db.internal.example.com \
  -e REDIS_HOST=redis.internal.example.com \
  employee-system:1.0.0
```

## 📊 監控與驗證

### 🔍 驗證配置載入

**建立監控端點 - `ConfigController.java`**

```java
package com.employee.system.controller;

import com.employee.system.service.EnvironmentService;
import lombok.AllArgsConstructor;
import lombok.Data;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Arrays;

/**
 * 配置資訊監控端點
 * 僅在開發/測試環境啟用
 */
@RestController
@Profile("!prod")            // 生產環境根本不建立這個 Bean，端點回應 404
@RequestMapping("/config")   // context-path 已是 /api，完整路徑為 /api/config
public class ConfigController {

    @Autowired
    private Environment environment;

    @Autowired
    private EnvironmentService environmentService;

    @Value("${spring.datasource.url:N/A}")
    private String datasourceUrl;

    @Value("${spring.cache.type:N/A}")
    private String cacheType;

    /**
     * 取得當前配置資訊
     */
    @GetMapping("/info")
    public ConfigInfo getConfigInfo() {
        ConfigInfo info = new ConfigInfo();
        info.setEnvironment(environmentService.getCurrentEnvironment());
        info.setActiveProfiles(Arrays.asList(environment.getActiveProfiles()));
        info.setDatasourceUrl(maskSensitiveInfo(datasourceUrl));
        info.setCacheType(cacheType);
        info.setRedisEnabled(environmentService.isRedisEnabled());

        return info;
    }

    /**
     * 遮蔽敏感資訊
     */
    private String maskSensitiveInfo(String info) {
        if (info.contains("password=")) {
            info = info.replaceAll("password=[^&]*", "password=****");
        }
        return info;
    }

    @Data
    @AllArgsConstructor
    private static class ConfigInfo {
        private String environment;
        private java.util.List<String> activeProfiles;
        private String datasourceUrl;
        private String cacheType;
        private boolean redisEnabled;

        public ConfigInfo() {}
    }
}
```

### 📈 測試不同環境

**測試腳本 - `test-environments.sh`**

```bash
#!/bin/bash

# 顏色定義
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

echo -e "${YELLOW}========================================${NC}"
echo -e "${YELLOW}Spring Boot 多環境配置測試${NC}"
echo -e "${YELLOW}========================================${NC}"

# 測試開發環境
echo -e "\n${GREEN}1. 測試開發環境 (dev)${NC}"
docker compose -f docker-compose.dev.yml --env-file .env.dev up -d
sleep 10

echo -e "檢查配置..."
curl -s http://localhost:8080/api/config/info | jq '.'

echo -e "檢查健康狀態..."
curl -s http://localhost:8080/api/actuator/health | jq '.'

docker compose -f docker-compose.dev.yml down

# 測試測試環境
echo -e "\n${GREEN}2. 測試測試環境 (stage)${NC}"
docker compose -f docker-compose.stage.yml --env-file .env.stage up -d
sleep 30

echo -e "檢查配置..."
curl -s http://localhost:8080/api/config/info | jq '.'

echo -e "檢查 Redis 連接..."
docker exec employee-redis-stage redis-cli ping

docker compose -f docker-compose.stage.yml --env-file .env.stage down

# 測試生產環境
echo -e "\n${GREEN}3. 測試生產環境 (prod)${NC}"
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d
sleep 30

echo -e "檢查健康狀態..."
curl -s http://localhost:8080/api/actuator/health | jq '.'

echo -e "檢查 Redis 連接..."
docker exec employee-redis-prod redis-cli ping

docker compose -f docker-compose.prod.yml --env-file .env.prod down

echo -e "\n${YELLOW}========================================${NC}"
echo -e "${YELLOW}所有環境測試完成！${NC}"
echo -e "${YELLOW}========================================${NC}"
```

## 🎯 最佳實踐與注意事項

### ✅ 配置管理最佳實踐

**1. 安全性**
- ❌ **絕對不要**將敏感資訊（密碼、金鑰）寫在配置檔案中
- ✅ **必須**使用環境變數或密鑰管理服務
- ✅ 生產環境使用 AWS Secrets Manager 或 HashiCorp Vault
- ✅ `.env` 檔案加入 `.gitignore`

**2. 配置分離**
- ✅ 基礎配置放在 `application.yml`
- ✅ 環境特定配置放在 `application-{profile}.yml`
- ✅ 敏感配置使用環境變數
- ✅ 使用 `@Value` 和 `@ConfigurationProperties` 注入配置

**3. 資料庫管理**
- ✅ 開發環境使用 H2/SQLite 記憶體資料庫
- ✅ 測試環境使用獨立的測試資料庫
- ✅ 生產環境使用 RDS 或資料庫叢集
- ✅ 使用 Flyway/Liquibase 管理資料庫版本

**4. 快取策略**
- ✅ 開發環境不使用 Redis（減少依賴）
- ✅ 測試環境使用 Redis 測試快取功能
- ✅ 生產環境使用 Redis Cluster（高可用）
- ✅ 設定合理的快取過期時間

### ⚠️ 常見陷阱與解決方案

**問題 1：Profile 沒有正確載入**
```bash
# 解決方案：明確指定 Profile
java -jar app.jar --spring.profiles.active=prod

# Docker 環境
docker run -e SPRING_PROFILES_ACTIVE=prod app:latest
```

**問題 2：環境變數沒有生效**
```yaml
# 寫死的值：DB_HOST 不會被讀取（只能用 SPRING_DATASOURCE_URL 整串覆蓋）
spring:
  datasource:
    url: jdbc:mysql://localhost:3306/db

# 正確寫法（使用環境變數）
spring:
  datasource:
    url: jdbc:mysql://${DB_HOST:localhost}:${DB_PORT:3306}/${DB_NAME:db}
```

**問題 3：Redis 連接失敗**
```yaml
# application-stage.yml / application-prod.yml：確認 key 是 spring.data.redis.*（Spring Boot 3）
# 舊的 spring.redis.* 會被忽略，並退回預設的 localhost:6379
spring:
  data:
    redis:
      host: ${REDIS_HOST}

# application-dev.yml：不使用 Redis，改用記憶體快取，並關閉 Redis 健康檢查
spring:
  cache:
    type: simple
management:
  health:
    redis:
      enabled: false
```

**問題 4：Docker 容器內連接資料庫失敗**
```yaml
# 錯誤：使用 localhost
DB_HOST=localhost

# 正確：使用 Docker Compose 服務名稱
DB_HOST=mysql
```

## 🎉 總結

### 📊 多環境配置架構優勢

**1. 開發效率提升**
- 開發人員無需安裝 MySQL、Redis 等服務
- 使用 H2 記憶體資料庫快速啟動
- 詳細的日誌輸出便於除錯

**2. 測試環境隔離**
- 獨立的測試資料庫避免污染生產資料
- 模擬生產環境配置提前發現問題
- 支援自動化測試和持續整合

**3. 生產環境安全**
- 敏感資訊完全隔離
- 效能優化配置（連接池、快取）
- 完整的監控和日誌管理

**4. 維護成本降低**
- 統一的配置管理方式
- 清晰的環境區分
- 容易的新環境建立

### 🚀 延伸學習

**進階主題**：
1. **Spring Cloud Config**：集中化配置管理
2. **Kubernetes ConfigMap**：容器編排環境配置
3. **AWS Parameter Store**：雲端配置管理
4. **Vault Integration**：密鑰管理整合

**相關資源**：
- [Spring Boot 官方文檔](https://spring.io/projects/spring-boot)
- [Docker Compose 文檔](https://docs.docker.com/compose/)
- [Redis 最佳實踐](https://redis.io/docs/manual/patterns/)

### 💡 核心要點回顧

1. ✅ 使用 Spring Profile 管理不同環境配置
2. ✅ 敏感資訊必須使用環境變數
3. ✅ 開發環境簡化配置，生產環境強化安全
4. ✅ Docker Compose 統一管理容器化部署
5. ✅ Redis 快取視環境需求啟用/停用
6. ✅ 完整的健康檢查和監控機制

透過本文的完整指南，你可以建立一個專業、安全、易維護的 Spring Boot 多環境配置架構，無論是本地開發、測試環境還是生產部署，都能游刃有餘！

---

## 🔗 相關資源

| 資源 | 連結 |
|------|------|
| 📂 **完整範例程式碼** | [GitHub - SpringPlayground](https://github.com/yennanliu/SpringPlayground) |
| 📖 **Spring Boot 文檔** | [官方文檔](https://spring.io/projects/spring-boot) |
| 🐳 **Docker 文檔** | [Docker 官方文檔](https://docs.docker.com/) |
| 📚 **相關文章** | [Spring Boot 相關文章](/tags/spring-boot/) |
