---
title: "JVM 記憶體深度解析：堆疊與堆積記憶體完整指南"
date: 2025-09-29T09:50:40+08:00
draft: false
tags: ["JVM", "Java", "效能調優"]
categories: ["all", "engineering"]
authors: ["yen"]
description: "深入探討 JVM 記憶體結構，包含堆疊記憶體、堆積記憶體的運作原理、配置策略及效能最佳化技巧，搭配實際程式碼範例與圖解說明。"
readTime: "16 min"
---

## 前言

Java 虛擬機器（JVM）的記憶體管理是 Java 應用程式效能的核心關鍵。本文將深入探討 JVM 記憶體結構，特別是堆疊（Stack）與堆積（Heap）記憶體的運作機制，並提供實際的程式碼範例與最佳化策略。

> 本文以 JDK 17 的 HotSpot（預設 G1 GC）行為為準；不同 JDK 版本與 GC 演算法的世代劃分與觸發時機會有差異。文中的 Spring 範例省略了 import、Lombok 註解（`@Slf4j` 產生 `log`、`@Builder`）與單純的 DTO 類別。

## JVM 記憶體結構概覽

JVM 記憶體主要分為以下幾個區域：

```mermaid
graph TB
    subgraph "JVM 記憶體區域"
        PC[程式計數器<br/>Program Counter]
        STACK[虛擬機器堆疊<br/>VM Stack]
        NATIVE[本地方法堆疊<br/>Native Method Stack]
        HEAP[堆積記憶體<br/>Heap Memory]
        METHOD[方法區<br/>Method Area]
        DIRECT[直接記憶體<br/>Direct Memory]
    end

    subgraph "堆積記憶體詳細結構"
        YOUNG[年輕世代<br/>Young Generation]
        OLD[老年世代<br/>Old Generation]

        subgraph "年輕世代細分"
            EDEN[Eden 區]
            S0[Survivor 0]
            S1[Survivor 1]
        end
    end

    HEAP --> YOUNG
    HEAP --> OLD
    YOUNG --> EDEN
    YOUNG --> S0
    YOUNG --> S1
```

### JVM 記憶體區域比較表

| 記憶體區域 | 執行緒共享 | 生命週期 | 主要用途 | GC 影響 |
|------------|------------|----------|----------|---------|
| **程式計數器** | 否 | 執行緒生命週期 | 記錄當前執行指令位置 | 無 |
| **虛擬機器堆疊** | 否 | 執行緒生命週期 | 方法調用與局部變數 | 無 |
| **本地方法堆疊** | 否 | 執行緒生命週期 | 本地方法調用 | 無 |
| **堆積記憶體** | 是 | JVM 生命週期 | 物件實例與陣列 | 是 |
| **方法區** | 是 | JVM 生命週期 | 類別資訊與常數池 | 部分 |
| **直接記憶體** | 是 | 對應的 `DirectByteBuffer` 被回收時釋放 | NIO 操作緩衝區 | 間接 |

## 堆疊記憶體（Stack Memory）深度解析

### 堆疊記憶體的特性

堆疊記憶體是每個執行緒獨有的記憶體區域，採用 LIFO（Last In First Out）的結構。

```java
public class StackMemoryDemo {

    public static void main(String[] args) {
        // 在 main 方法的堆疊框架中
        int mainVariable = 10;
        System.out.println("主方法開始執行，堆疊深度：1");

        // 調用方法，增加堆疊深度
        methodA(mainVariable);

        System.out.println("主方法執行完畢");
    }

    public static void methodA(int parameter) {
        // 在 methodA 的堆疊框架中
        int localVariableA = 20;
        System.out.println("方法 A 執行，堆疊深度：2，參數值：" + parameter);

        // 再次調用方法，進一步增加堆疊深度
        methodB(localVariableA + parameter);
    }

    public static void methodB(int parameter) {
        // 在 methodB 的堆疊框架中
        int localVariableB = 30;
        System.out.println("方法 B 執行，堆疊深度：3，計算結果：" +
                          (localVariableB + parameter));

        // 方法結束時，堆疊框架被移除
        System.out.println("方法 B 執行完畢，準備返回");
    }
}
```

### 堆疊框架（Stack Frame）結構

每個方法調用都會在堆疊中建立一個框架：

```java
@Component
public class StackFrameAnalyzer {

    public void demonstrateStackFrame() {
        // 1. 局部變數表（Local Variable Table）
        // 實例方法的 slot 0 固定是 this，可用 javap -v 查看
        int intValue = 100;           // slot 1
        long longValue = 200L;        // slot 2-3 (long 佔用兩個 slot)
        String stringValue = "測試";   // slot 4
        Object objValue = new Object(); // slot 5

        // 2. 運算元堆疊（Operand Stack）
        int result = calculateSum(intValue, (int)longValue);

        // 3. 動態連結（Dynamic Linking）
        System.out.println("計算結果：" + result);

        // 4. 方法返回位址（Return Address）
        // 當方法正常返回或異常返回時使用
    }

    private int calculateSum(int a, int b) {
        // 新的堆疊框架被創建
        int sum = a + b;

        // 運算元堆疊操作示例：
        // 1. 載入 a 到運算元堆疊
        // 2. 載入 b 到運算元堆疊
        // 3. 執行 iadd 指令
        // 4. 將結果存儲到 sum 變數

        return sum; // 返回值通過運算元堆疊傳遞
    }
}
```

### 堆疊記憶體配置與調優

```java
@Configuration
public class StackMemoryConfiguration {

    // JVM 參數設定範例
    // -Xss1m：設定每個執行緒的堆疊大小為 1MB
    // -Xlog:gc*：印出 GC 詳細資訊（JDK 9 起取代 -XX:+PrintGCDetails）

    @Bean
    public ThreadPoolExecutor customThreadPool() {
        return new ThreadPoolExecutor(
            5,  // 核心執行緒數
            10, // 最大執行緒數
            60L, TimeUnit.SECONDS, // 保持存活時間
            new LinkedBlockingQueue<>(100), // 工作佇列
            new ThreadFactory() {
                private AtomicInteger threadNumber = new AtomicInteger(1);

                @Override
                public Thread newThread(Runnable r) {
                    Thread thread = new Thread(r, "CustomThread-" +
                                             threadNumber.getAndIncrement());

                    // 只對 execute() 有效；submit() 會把例外（含 StackOverflowError）收進 Future
                    thread.setUncaughtExceptionHandler((t, e) -> {
                        if (e instanceof StackOverflowError) {
                            log.error("執行緒 {} 發生堆疊溢位：{}", t.getName(), e.getMessage());
                        }
                    });

                    return thread;
                }
            }
        );
    }

    @Component
    public static class StackMonitor {

        public void analyzeStackUsage() {
            ThreadMXBean threadBean = ManagementFactory.getThreadMXBean();

            for (ThreadInfo threadInfo : threadBean.dumpAllThreads(false, false)) {
                StackTraceElement[] stackTrace = threadInfo.getStackTrace();

                System.out.printf("執行緒 %s 堆疊深度：%d%n",
                                threadInfo.getThreadName(),
                                stackTrace.length);

                // 分析堆疊使用情況
                if (stackTrace.length > 100) {
                    System.out.printf("警告：執行緒 %s 堆疊深度過深！%n",
                                    threadInfo.getThreadName());
                }
            }
        }
    }
}
```

## 堆積記憶體（Heap Memory）深度解析

### 堆積記憶體結構與分代

```java
public class HeapMemoryDemo {

    // HotSpot 自 JDK 8 起，類別變數存放在堆積中的 Class 物件裡，方法區（Metaspace）只放類別中繼資料
    private static List<String> staticList = new ArrayList<>();
    private List<Integer> instanceList = new ArrayList<>();

    public void demonstrateHeapMemory() {

        // 1. Eden 區：新物件分配
        String newString = new String("新建字串"); // 分配到 Eden 區
        StringBuilder sb = new StringBuilder();    // 分配到 Eden 區

        // 2. 短生命週期物件（很快成為垃圾）
        for (int i = 0; i < 1000; i++) {
            String temp = "臨時字串" + i; // 這些物件很快就會被 GC
        }

        // 3. 長生命週期物件（可能晉升到老年世代）
        instanceList.add(100);
        staticList.add("持久字串");

        // 4. 大物件：G1 會把超過半個 region 的物件直接配置在 humongous region（計入老年世代）
        int[] largeArray = new int[1000000]; // 約 4 MB，是否算大物件取決於 region 大小

        demonstrateObjectLifecycle();
    }

    private void demonstrateObjectLifecycle() {
        // 物件生命週期追蹤
        Object youngObject = new Object();      // Eden 區

        // 注意：System.gc() 是「請求一次 Full GC」（整個堆積，含老年世代），不是 Minor GC；
        // 實際是否執行由 JVM 決定（-XX:+DisableExplicitGC 可關閉）
        System.gc();

        // 長期持有的引用，防止被回收
        staticList.add(youngObject.toString());
    }
}
```

### 垃圾回收機制詳解

```java
@Component
public class GarbageCollectionAnalyzer {

    private final List<MemoryPoolMXBean> memoryPools;
    private final GarbageCollectorMXBean youngGenGC;
    private final GarbageCollectorMXBean oldGenGC;

    public GarbageCollectionAnalyzer() {
        this.memoryPools = ManagementFactory.getMemoryPoolMXBeans();

        List<GarbageCollectorMXBean> gcBeans = ManagementFactory.getGarbageCollectorMXBeans();
        this.youngGenGC = findGCBean(gcBeans, "PS Scavenge", "G1 Young Generation");
        // G1 的這個 bean 只計 Full GC，並行標記週期不在內
        this.oldGenGC = findGCBean(gcBeans, "PS MarkSweep", "G1 Old Generation");
    }

    private static GarbageCollectorMXBean findGCBean(
            List<GarbageCollectorMXBean> beans, String... names) {
        return beans.stream()
            .filter(bean -> List.of(names).contains(bean.getName()))
            .findFirst()
            .orElse(null); // 其他 GC（如 ZGC）的名稱不同
    }

    private MemoryUsage getMemoryPoolUsage(String... names) {
        return memoryPools.stream()
            .filter(pool -> List.of(names).contains(pool.getName()))
            .findFirst()
            .map(MemoryPoolMXBean::getUsage)
            .orElse(null);
    }

    public GCAnalysisResult analyzeGCPerformance() {

        // 年輕世代記憶體分析
        MemoryUsage edenUsage = getMemoryPoolUsage("PS Eden Space", "G1 Eden Space");
        MemoryUsage survivorUsage = getMemoryPoolUsage("PS Survivor Space", "G1 Survivor Space");
        MemoryUsage oldGenUsage = getMemoryPoolUsage("PS Old Gen", "G1 Old Gen");

        // GC 統計資訊
        long youngGCCount = youngGenGC != null ? youngGenGC.getCollectionCount() : 0;
        long youngGCTime = youngGenGC != null ? youngGenGC.getCollectionTime() : 0;
        long oldGCCount = oldGenGC != null ? oldGenGC.getCollectionCount() : 0;
        long oldGCTime = oldGenGC != null ? oldGenGC.getCollectionTime() : 0;

        return GCAnalysisResult.builder()
            .edenSpaceUsage(calculateUsagePercentage(edenUsage))
            .survivorSpaceUsage(calculateUsagePercentage(survivorUsage))
            .oldGenUsage(calculateUsagePercentage(oldGenUsage))
            .youngGCCount(youngGCCount)
            .youngGCTime(youngGCTime)
            .oldGCCount(oldGCCount)
            .oldGCTime(oldGCTime)
            .avgYoungGCTime(youngGCCount > 0 ? (double)youngGCTime / youngGCCount : 0)
            .avgOldGCTime(oldGCCount > 0 ? (double)oldGCTime / oldGCCount : 0)
            .build();
    }

    @Scheduled(fixedRate = 60000) // 每分鐘執行一次
    public void monitorMemoryUsage() {
        GCAnalysisResult result = analyzeGCPerformance();

        log.info("=== JVM 記憶體使用情況 ===");
        // SLF4J 的 {} 不支援小數位格式，先用 String.format 處理
        log.info(String.format("Eden 區使用率：%.2f%%", result.getEdenSpaceUsage()));
        log.info(String.format("Survivor 區使用率：%.2f%%", result.getSurvivorSpaceUsage()));
        log.info(String.format("老年世代使用率：%.2f%%", result.getOldGenUsage()));
        log.info(String.format("年輕世代 GC 次數：%d，平均時間：%.2fms",
                result.getYoungGCCount(), result.getAvgYoungGCTime()));
        log.info(String.format("老年世代 GC 次數：%d，平均時間：%.2fms",
                result.getOldGCCount(), result.getAvgOldGCTime()));

        // 記憶體使用率過高時發出警告
        if (result.getOldGenUsage() > 80.0) {
            log.warn("警告：老年世代記憶體使用率過高！建議調整 JVM 參數或最佳化程式碼");
        }
    }

    private double calculateUsagePercentage(MemoryUsage usage) {
        if (usage == null) return 0.0;
        // G1 的 Eden / Survivor 沒有固定上限，getMax() 會回傳 -1，改以已配置大小為分母
        long limit = usage.getMax() > 0 ? usage.getMax() : usage.getCommitted();
        return limit > 0 ? (double) usage.getUsed() / limit * 100.0 : 0.0;
    }
}
```

### 類別在記憶體中的配置

```java
public class ClassMemoryAllocationDemo {

    // 類別變數（靜態變數）- 存放在堆積中的 Class 物件裡（HotSpot JDK 8+）
    private static int classVariable = 100;
    private static final String CONSTANT = "常數值";

    // 實例變數 - 存儲在堆積記憶體中
    private int instanceVariable;
    private String instanceString;
    private List<Integer> instanceList;

    public ClassMemoryAllocationDemo(int value, String text) {
        // 建構子中的賦值操作
        this.instanceVariable = value;        // 基本型別值存儲在物件中
        this.instanceString = text;           // 引用存儲在物件中；字串本體在堆積，只有字面值會進字串常數池
        this.instanceList = new ArrayList<>(); // 引用存儲在物件中，ArrayList 實例在堆積
    }

    public void demonstrateMemoryLayout() {
        // 局部變數 - 存儲在目前執行緒的堆疊記憶體中
        int localInt = 200;
        String localString = "局部字串";
        Object localObject = new Object();

        // 陣列記憶體配置示例
        demonstrateArrayMemory();

        // 物件引用關係示例
        demonstrateObjectReferences();
    }

    private void demonstrateArrayMemory() {
        // 一維陣列記憶體配置
        int[] intArray = new int[5];        // 陣列物件在堆積，連續記憶體配置
        String[] stringArray = new String[3]; // 陣列物件在堆積，元素引用在陣列中

        // 陣列初始化
        intArray[0] = 10;    // 直接在陣列記憶體位置存儲值
        intArray[1] = 20;
        intArray[2] = 30;

        stringArray[0] = "字串1"; // 存儲字串引用；字面值在字串常數池（同樣位於堆積）
        stringArray[1] = "字串2";
        stringArray[2] = "字串3";

        // 多維陣列記憶體配置
        int[][] multiArray = new int[3][4]; // 外層陣列存儲內層陣列的引用

        // identityHashCode 是物件的識別雜湊值，不是記憶體位址（GC 會搬移物件，雜湊值不變）
        System.out.println("一維陣列識別雜湊值：" + System.identityHashCode(intArray));
        System.out.println("字串陣列識別雜湊值：" + System.identityHashCode(stringArray));
        System.out.println("多維陣列識別雜湊值：" + System.identityHashCode(multiArray));
    }

    private void demonstrateObjectReferences() {
        // 物件引用關係和記憶體配置
        Person person = new Person("張三", 25);
        Address address = new Address("台北市", "信義區");

        person.setAddress(address); // person 物件持有 address 物件的引用

        // 循環引用示例：JVM 採可達性分析，外部不再引用後兩個節點都能回收，不會因此洩漏
        Node node1 = new Node("節點1");
        Node node2 = new Node("節點2");
        node1.setNext(node2);
        node2.setPrevious(node1); // 雙向引用

        System.out.println("物件記憶體配置完成");
    }

    // 內部類別示例
    public class Person {
        private String name;
        private int age;
        private Address address;

        public Person(String name, int age) {
            this.name = name;
            this.age = age;
        }

        // getter, setter 方法...
        public void setAddress(Address address) { this.address = address; }
    }

    public class Address {
        private String city;
        private String district;

        public Address(String city, String district) {
            this.city = city;
            this.district = district;
        }
    }

    public class Node {
        private String data;
        private Node next;
        private Node previous;

        public Node(String data) { this.data = data; }
        public void setNext(Node next) { this.next = next; }
        public void setPrevious(Node previous) { this.previous = previous; }
    }
}
```

## JVM 記憶體調優策略

### 記憶體參數配置

```java
@Component
public class JVMTuningGuide {

    /**
     * JVM 記憶體參數配置建議
     *
     * 堆積記憶體配置：
     * -Xms2g          # 初始堆積大小
     * -Xmx4g          # 最大堆積大小
     *
     * 僅 Parallel / Serial GC 需要考慮（用 G1 時不要設 -Xmn，
     * 固定年輕世代大小會讓 G1 無法依暫停目標自動調整）：
     * -Xmn1g          # 年輕世代大小
     * -XX:SurvivorRatio=8  # Eden : 單一 Survivor = 8:1
     *
     * 堆疊記憶體配置：
     * -Xss1m          # 每個執行緒堆疊大小
     *
     * 方法區配置（JDK 8+）：
     * -XX:MetaspaceSize=256m    # 首次觸發 Metaspace GC 的門檻，不是初始大小
     * -XX:MaxMetaspaceSize=512m # 最大 Metaspace 大小
     *
     * GC 配置：
     * -XX:+UseG1GC    # 使用 G1 垃圾回收器
     * -XX:MaxGCPauseMillis=200  # GC 暫停時間目標（盡力達成，不是上限保證）
     */

    public MemoryOptimizationReport generateOptimizationReport() {

        Runtime runtime = Runtime.getRuntime();
        long totalMemory = runtime.totalMemory();
        long freeMemory = runtime.freeMemory();
        long usedMemory = totalMemory - freeMemory;
        long maxMemory = runtime.maxMemory();

        // 記憶體使用率分析
        double usedPercentage = (double) usedMemory / maxMemory * 100;
        double allocatedPercentage = (double) totalMemory / maxMemory * 100;

        List<String> recommendations = new ArrayList<>();

        // 基於使用率提供建議
        if (usedPercentage > 85) {
            recommendations.add("記憶體使用率過高，建議增加 -Xmx 參數");
            recommendations.add("檢查是否存在記憶體洩漏");
        }

        if (allocatedPercentage < 50) {
            recommendations.add("已配置記憶體比例較低，考慮調整 -Xms 參數");
        }

        // GC 平均時間分析
        analyzeGCTime(recommendations);

        return MemoryOptimizationReport.builder()
            .totalMemory(totalMemory)
            .usedMemory(usedMemory)
            .freeMemory(freeMemory)
            .maxMemory(maxMemory)
            .usedPercentage(usedPercentage)
            .recommendations(recommendations)
            .timestamp(LocalDateTime.now())
            .build();
    }

    private void analyzeGCTime(List<String> recommendations) {
        List<GarbageCollectorMXBean> gcBeans = ManagementFactory.getGarbageCollectorMXBeans();

        for (GarbageCollectorMXBean gcBean : gcBeans) {
            long collectionCount = gcBean.getCollectionCount();
            long collectionTime = gcBean.getCollectionTime();

            if (collectionCount > 0) {
                double avgGCTime = (double) collectionTime / collectionCount;

                if (avgGCTime > 100) { // 平均 GC 時間超過 100ms
                    recommendations.add(String.format(
                        "%s GC 平均時間過長（%.2fms），建議最佳化物件生命週期",
                        gcBean.getName(), avgGCTime));
                }
            }
        }
    }
}
```

### 記憶體洩漏檢測與預防

判斷洩漏要看「回收之後還剩多少」，而不是當下的使用量。`MemoryPoolMXBean.getCollectionUsage()` 提供的正是最近一次回收後的老年世代用量，讀取它不會觸發 GC，因此不需要（也不應該）在監控程式裡呼叫 `System.gc()`。

```java
@Component
public class MemoryLeakDetector {

    // WeakHashMap 本身不是執行緒安全的；鍵只被弱引用，物件被回收後項目會自動消失
    private final Map<Object, String> objectTracker =
        Collections.synchronizedMap(new WeakHashMap<>());
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();

    private long lastUsedAfterGc = 0;
    private int consecutiveIncreases = 0;

    @PostConstruct
    public void startMonitoring() {
        // 每 30 秒檢查一次記憶體使用情況
        scheduler.scheduleAtFixedRate(this::checkMemoryLeak, 30, 30, TimeUnit.SECONDS);
    }

    public void trackObject(Object obj, String description) {
        objectTracker.put(obj, description);
    }

    private void checkMemoryLeak() {
        try {
            ManagementFactory.getMemoryPoolMXBeans().stream()
                .filter(pool -> pool.getName().endsWith("Old Gen"))
                .map(MemoryPoolMXBean::getCollectionUsage)
                .filter(usage -> usage != null && usage.getUsed() > 0) // 尚未回收過時為 0
                .findFirst()
                .ifPresent(usage -> checkTrend(usage.getUsed()));
        } catch (RuntimeException e) {
            // 例外若拋出，scheduleAtFixedRate 會停止後續所有執行
            log.warn("記憶體洩漏檢測失敗", e);
        }
    }

    private void checkTrend(long usedAfterGc) {
        if (usedAfterGc == lastUsedAfterGc) {
            return; // 上次檢查後沒有新的回收
        }
        consecutiveIncreases = usedAfterGc > lastUsedAfterGc ? consecutiveIncreases + 1 : 0;
        lastUsedAfterGc = usedAfterGc;

        log.info("回收後老年世代用量：{} MB，仍存活的追蹤物件：{}",
                usedAfterGc / 1024 / 1024, objectTracker.size());

        if (consecutiveIncreases >= 5) { // 門檻僅為示例
            log.warn("回收後用量連續 {} 次上升，可能有記憶體洩漏，請取得 heap dump 分析",
                    consecutiveIncreases);
        }
    }

    @PreDestroy
    public void cleanup() {
        scheduler.shutdown();
        try {
            if (!scheduler.awaitTermination(5, TimeUnit.SECONDS)) {
                scheduler.shutdownNow();
            }
        } catch (InterruptedException e) {
            scheduler.shutdownNow();
            Thread.currentThread().interrupt();
        }
    }
}
```

## 實際應用案例

### 高效能記憶體管理範例：池化 direct buffer

物件池只對昂貴的資源划算，例如連線、執行緒，或大型的 direct buffer。`StringBuilder` 這類小物件不要池化：在現代 JVM 上配置極快，借出與歸還反而要付出同步與清理成本，還會把短命物件變成長命物件，加重老年世代負擔。下面用 commons-pool2 池化 direct `ByteBuffer`，把資料分批寫入 channel：

```java
@Service
public class HighPerformanceMemoryManager {

    private static final int BUFFER_SIZE = 1024 * 1024; // 1 MB

    // 直接記憶體的配置與釋放成本高，重複使用才有意義
    private final ObjectPool<ByteBuffer> byteBufferPool =
        new GenericObjectPool<>(new ByteBufferPooledObjectFactory());

    public void writeAll(List<byte[]> dataList, WritableByteChannel channel) throws Exception {
        ByteBuffer buffer = byteBufferPool.borrowObject();
        try {
            for (byte[] data : dataList) {
                int offset = 0;
                while (offset < data.length) { // 資料可能比緩衝區大，分批寫入
                    int length = Math.min(buffer.remaining(), data.length - offset);
                    buffer.put(data, offset, length);
                    offset += length;
                    if (!buffer.hasRemaining()) {
                        drain(buffer, channel);
                    }
                }
            }
            drain(buffer, channel);
        } finally {
            byteBufferPool.returnObject(buffer); // 歸還後不可再使用
        }
    }

    private void drain(ByteBuffer buffer, WritableByteChannel channel) throws IOException {
        buffer.flip();
        while (buffer.hasRemaining()) { // write() 不保證一次寫完
            channel.write(buffer);
        }
        buffer.clear();
    }

    private static class ByteBufferPooledObjectFactory
            extends BasePooledObjectFactory<ByteBuffer> {

        @Override
        public ByteBuffer create() {
            return ByteBuffer.allocateDirect(BUFFER_SIZE);
        }

        @Override
        public PooledObject<ByteBuffer> wrap(ByteBuffer obj) {
            return new DefaultPooledObject<>(obj);
        }

        @Override
        public void passivateObject(PooledObject<ByteBuffer> p) {
            p.getObject().clear(); // 歸還前重置 position 與 limit
        }
    }
}
```

## 效能監控與分析

### JVM 記憶體監控儀表板

```java
@RestController
@RequestMapping("/api/memory")
public class MemoryMonitoringController {

    private final MemoryMXBean memoryBean = ManagementFactory.getMemoryMXBean();
    private final RuntimeMXBean runtimeBean = ManagementFactory.getRuntimeMXBean();

    @GetMapping("/status")
    public ResponseEntity<MemoryStatusResponse> getMemoryStatus() {

        // 堆積記憶體使用情況
        MemoryUsage heapUsage = memoryBean.getHeapMemoryUsage();

        // 非堆積記憶體使用情況（方法區等）
        MemoryUsage nonHeapUsage = memoryBean.getNonHeapMemoryUsage();

        // 詳細記憶體池資訊
        List<MemoryPoolInfo> memoryPools = ManagementFactory.getMemoryPoolMXBeans()
            .stream()
            .map(pool -> MemoryPoolInfo.builder()
                .name(pool.getName())
                .type(pool.getType().toString())
                .usage(pool.getUsage())
                .peakUsage(pool.getPeakUsage())
                .collectionUsage(pool.getCollectionUsage())
                .build())
            .collect(Collectors.toList());

        // GC 資訊
        List<GCInfo> gcInfos = ManagementFactory.getGarbageCollectorMXBeans()
            .stream()
            .map(gc -> GCInfo.builder()
                .name(gc.getName())
                .collectionCount(gc.getCollectionCount())
                .collectionTime(gc.getCollectionTime())
                .memoryPoolNames(Arrays.asList(gc.getMemoryPoolNames()))
                .build())
            .collect(Collectors.toList());

        MemoryStatusResponse response = MemoryStatusResponse.builder()
            .heapUsage(convertMemoryUsage(heapUsage))
            .nonHeapUsage(convertMemoryUsage(nonHeapUsage))
            .memoryPools(memoryPools)
            .gcInfos(gcInfos)
            .uptime(runtimeBean.getUptime())
            .vmName(runtimeBean.getVmName())
            .vmVersion(runtimeBean.getVmVersion())
            .timestamp(LocalDateTime.now())
            .build();

        return ResponseEntity.ok(response);
    }

    @GetMapping("/analysis")
    public ResponseEntity<MemoryAnalysisResponse> analyzeMemoryUsage() {

        MemoryAnalysisResponse analysis = performMemoryAnalysis();
        return ResponseEntity.ok(analysis);
    }

    private MemoryAnalysisResponse performMemoryAnalysis() {
        // 實作記憶體分析邏輯
        List<String> warnings = new ArrayList<>();
        List<String> recommendations = new ArrayList<>();

        // 分析堆積記憶體使用率
        MemoryUsage heapUsage = memoryBean.getHeapMemoryUsage();
        double heapUsagePercentage = (double) heapUsage.getUsed() / heapUsage.getMax() * 100;

        if (heapUsagePercentage > 85) {
            warnings.add("堆積記憶體使用率過高：" + String.format("%.2f%%", heapUsagePercentage));
            recommendations.add("考慮增加 JVM 堆積記憶體大小");
            recommendations.add("檢查應用程式是否存在記憶體洩漏");
        }

        // 分析 GC 時間佔比
        analyzeGCOverhead(warnings);

        return MemoryAnalysisResponse.builder()
            .heapUsagePercentage(heapUsagePercentage)
            .warnings(warnings)
            .recommendations(recommendations)
            .analysisTime(LocalDateTime.now())
            .build();
    }

    private void analyzeGCOverhead(List<String> warnings) {
        ManagementFactory.getGarbageCollectorMXBeans().forEach(gc -> {
            long collectionCount = gc.getCollectionCount();
            long collectionTime = gc.getCollectionTime();
            long uptime = runtimeBean.getUptime();

            if (collectionCount > 0 && uptime > 0) {
                double gcTimePercentage = (double) collectionTime / uptime * 100;
                double avgGCTime = (double) collectionTime / collectionCount;

                // 看 GC 佔用的時間比例，而不是次數：頻繁但極短的 Minor GC 是正常現象
                if (gcTimePercentage > 10) { // 門檻僅為示例
                    warnings.add(String.format("%s 佔用過多時間：%.2f%%",
                                              gc.getName(), gcTimePercentage));
                }

                if (avgGCTime > 100) { // 平均 GC 時間超過 100ms
                    warnings.add(String.format("%s GC 時間過長，平均時間：%.2f ms",
                                              gc.getName(), avgGCTime));
                }
            }
        });
    }

    private MemoryUsageInfo convertMemoryUsage(MemoryUsage usage) {
        return MemoryUsageInfo.builder()
            .init(usage.getInit())
            .used(usage.getUsed())
            .committed(usage.getCommitted())
            .max(usage.getMax())
            .usagePercentage(usage.getMax() > 0 ?
                           (double) usage.getUsed() / usage.getMax() * 100 : 0)
            .build();
    }
}
```

## 總結

JVM 記憶體管理是 Java 應用程式效能的核心基礎。透過深入理解堆疊記憶體與堆積記憶體的運作機制，我們能夠：

### 關鍵要點
- **堆疊記憶體**：執行緒私有，用於方法調用和局部變數，採用 LIFO 結構
- **堆積記憶體**：執行緒共享，用於物件實例和陣列，分為年輕世代和老年世代
- **垃圾回收**：自動記憶體管理機制，需要根據應用特性選擇合適的 GC 策略
- **記憶體調優**：透過 JVM 參數調整和程式碼最佳化提升效能

### 最佳實踐建議
- 合理設定 JVM 記憶體參數
- 避免記憶體洩漏和過度物件建立
- 使用物件池管理昂貴物件
- 定期監控記憶體使用情況
- 根據 GC 日誌調整參數

掌握這些記憶體管理技巧，有助於開發高效能、穩定的 Java 應用程式。