---
title: "Kubernetes 完整指南（三）：進階功能與生產環境實踐"
date: 2025-10-11T13:00:00+08:00
draft: false
weight: 3
description: "深入探討 Kubernetes 進階主題，包含自動擴展、RBAC 權限管理、Network Policy、Helm 套件管理、監控告警、日誌收集、CI/CD 整合與生產環境最佳實踐，打造企業級 K8S 平台。"
categories: ["all", "engineering", "infrastructure"]
tags: ["Kubernetes", "HPA", "RBAC", "Prometheus", "Grafana", "CI/CD", "最佳實踐", "DevOps"]
authors: ["yen"]
readTime: "30 min"
series: ["kubernetes-complete-guide"]
---

> 本文的指令與版本於 2026-12 查核；Kubernetes 每季都有變動，請以官方文件為主。

## 🎯 前言

經過前兩篇的學習，我們已經掌握了 Kubernetes 的基礎概念與核心資源操作。本文將深入探討進階功能與生產環境實踐，幫助你建置企業級的容器平台。

**本文重點：**
- 自動擴展（HPA/VPA/CA）
- RBAC 權限管理
- Network Policy 網路策略
- Helm 套件管理
- 監控與告警系統
- 日誌收集方案
- CI/CD 整合
- 生產環境最佳實踐

## ⚡ 自動擴展機制

### 擴展類型對照

```mermaid
graph TB
    A[Kubernetes 自動擴展] --> B[HPA<br/>水平 Pod 擴展]
    A --> C[VPA<br/>垂直 Pod 擴展]
    A --> D[CA<br/>叢集自動擴展]

    B --> B1[根據 CPU/記憶體<br/>自動調整 Pod 數量]
    C --> C1[根據資源使用<br/>調整 Pod 資源限制]
    D --> D1[根據負載<br/>自動增減節點]

    style A fill:#326ce5
    style B fill:#4ecdc4
    style C fill:#feca57
    style D fill:#ff6b6b
```

### HPA (Horizontal Pod Autoscaler)

**基於 CPU 的 HPA：**

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: nginx-hpa
  namespace: default
spec:
  # 目標 Deployment
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: nginx

  # Pod 數量範圍
  minReplicas: 2
  maxReplicas: 10

  # 擴展行為
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 300  # 縮減穩定視窗
      policies:
      - type: Percent
        value: 50  # 每次最多縮減 50%
        periodSeconds: 60
      - type: Pods
        value: 2   # 每次最多縮減 2 個 Pod
        periodSeconds: 60
      selectPolicy: Min  # 選擇最小值

    scaleUp:
      stabilizationWindowSeconds: 0
      policies:
      - type: Percent
        value: 100  # 每次最多擴展 100%
        periodSeconds: 30
      - type: Pods
        value: 4    # 每次最多擴展 4 個 Pod
        periodSeconds: 30
      selectPolicy: Max  # 選擇最大值

  # 指標配置
  metrics:
  # CPU 使用率
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70  # 目標 CPU 使用率 70%

  # 記憶體使用率
  - type: Resource
    resource:
      name: memory
      target:
        type: Utilization
        averageUtilization: 80  # 目標記憶體使用率 80%

  # 自訂指標：需先安裝 custom.metrics.k8s.io 的 adapter（如 Prometheus Adapter、KEDA）
  - type: Pods
    pods:
      metric:
        name: http_requests_per_second
      target:
        type: AverageValue
        averageValue: "1000"

  # 外部指標：同樣需要 external.metrics.k8s.io 的 adapter
  - type: External
    external:
      metric:
        name: queue_length
        selector:
          matchLabels:
            queue: worker_tasks
      target:
        type: AverageValue
        averageValue: "30"
```

HPA 依 `requests` 計算使用率，因此目標 Deployment 必須設定 `resources.requests`，叢集也要安裝 metrics-server。更完整的實作見 [Kubernetes Autoscaling 系列](/posts/kubernetes-autoscaling-complete-guide-part1-horizontal-pod-autoscaler/)。

### HPA 操作指令

```bash
# 建立 HPA（簡單版）
kubectl autoscale deployment nginx --min=2 --max=10 --cpu=70%  # kubectl 1.34 之前用 --cpu-percent=70

# 建立 HPA（YAML）
kubectl apply -f hpa.yaml

# 查看 HPA
kubectl get hpa
kubectl describe hpa nginx-hpa

# 監視 HPA
kubectl get hpa --watch

# 手動測試（產生負載）
kubectl run -it --rm load-generator --restart=Never --image=busybox -- /bin/sh
while true; do wget -q -O- http://nginx-service; done

# 刪除 HPA
kubectl delete hpa nginx-hpa
```

### VPA (Vertical Pod Autoscaler)

VPA 不是 Kubernetes 內建元件，要另外安裝。不要讓 VPA 與依 CPU／記憶體擴展的 HPA 同時調整同一個 Deployment，兩者會互相拉扯；下例的對象與前面的 HPA 相同，所以設為 `Off`，只取得建議值。

```yaml
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: nginx-vpa
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: nginx

  # 更新策略
  updatePolicy:
    updateMode: "Off"  # Off, Initial, Recreate, InPlaceOrRecreate

  # 資源策略
  resourcePolicy:
    containerPolicies:
    - containerName: nginx
      minAllowed:
        cpu: 100m
        memory: 50Mi
      maxAllowed:
        cpu: 2
        memory: 1Gi
      mode: Auto
```

**VPA 模式對照表：**

| 模式 | 說明 | 行為 |
|------|------|------|
| **Off** | 僅提供建議 | 不自動調整 |
| **Initial** | 建立時設定 | 只在建立時應用 |
| **Recreate** | 重建 Pod | 刪除並重建 Pod |
| **InPlaceOrRecreate** | 就地更新優先 | 需 K8s 1.33+ 的 in-place resize；無法就地調整才重建 |
| **Auto** | 已棄用 | 等同 Recreate（驅逐重建） |

`InPlaceOrRecreate` 在 VPA 1.4 是 alpha（需開啟 feature gate），1.5 為 beta，1.6 起正式可用。

### Cluster Autoscaler

以下只列出 Deployment。實際安裝還需要 ServiceAccount、RBAC 與雲端 IAM 權限，建議使用官方 Helm chart。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cluster-autoscaler
  namespace: kube-system
spec:
  replicas: 1
  selector:
    matchLabels:
      app: cluster-autoscaler
  template:
    metadata:
      labels:
        app: cluster-autoscaler
    spec:
      serviceAccountName: cluster-autoscaler
      containers:
      # CA 的次版本號要與叢集版本一致，此處以 1.34 叢集為例
      - image: registry.k8s.io/autoscaling/cluster-autoscaler:v1.34.1
        name: cluster-autoscaler
        command:
        - ./cluster-autoscaler
        - --v=4
        - --stderrthreshold=info
        - --cloud-provider=aws
        - --skip-nodes-with-local-storage=false
        - --expander=least-waste
        - --node-group-auto-discovery=asg:tag=k8s.io/cluster-autoscaler/enabled,k8s.io/cluster-autoscaler/my-cluster
        - --balance-similar-node-groups
        - --skip-nodes-with-system-pods=false
        env:
        - name: AWS_REGION
          value: us-west-2
```

## 🔐 RBAC 權限管理

### RBAC 架構

```mermaid
graph TB
    subgraph "主體 (Subject)"
        U[User<br/>使用者]
        G[Group<br/>群組]
        SA[ServiceAccount<br/>服務帳號]
    end

    subgraph "繫結 (Binding)"
        RB[RoleBinding<br/>命名空間級別]
        CRB[ClusterRoleBinding<br/>叢集級別]
    end

    subgraph "角色 (Role)"
        R[Role<br/>命名空間級別]
        CR[ClusterRole<br/>叢集級別]
    end

    subgraph "資源 (Resources)"
        P[Pods]
        D[Deployments]
        S[Services]
        N[Nodes]
    end

    U --> RB
    G --> RB
    SA --> RB

    U --> CRB
    G --> CRB
    SA --> CRB

    RB --> R
    CRB --> CR

    R -.->|存取| P
    R -.->|存取| D
    R -.->|存取| S

    CR -.->|存取| N
    CR -.->|存取| P
    CR -.->|存取| D

    style U fill:#326ce5
    style RB fill:#4ecdc4
    style R fill:#feca57
    style P fill:#ff6b6b
```

### Role 與 ClusterRole

**Role（命名空間級別）：**

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  namespace: default
  name: pod-reader
rules:
# Pod 資源
- apiGroups: [""]
  resources: ["pods"]
  verbs: ["get", "watch", "list"]

# Pod 日誌
- apiGroups: [""]
  resources: ["pods/log"]
  verbs: ["get"]

# Deployment 與 Service（唯讀）
- apiGroups: ["apps"]
  resources: ["deployments"]
  verbs: ["get", "watch", "list"]
- apiGroups: [""]
  resources: ["services"]
  verbs: ["get", "watch", "list"]
```

讀取 Secret 與寫入 Deployment 的權限不要放進唯讀角色。能建立或修改 Deployment 的人，可以讓 Pod 掛載同一個 namespace 內的任何 Secret，等於能讀到它們。

**ClusterRole（叢集級別）：**

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: node-metrics-reader
rules:
# 叢集級別資源
- apiGroups: [""]
  resources: ["nodes"]
  verbs: ["get", "watch", "list"]
- apiGroups: ["metrics.k8s.io"]
  resources: ["nodes", "pods"]
  verbs: ["get", "list"]

# 非資源 URL
- nonResourceURLs: ["/metrics", "/healthz"]
  verbs: ["get"]
```

避免在 `apiGroups`、`resources`、`verbs` 使用 `"*"`：那等同再造一個 `cluster-admin`，還會自動涵蓋日後新增的資源。

### RoleBinding 與 ClusterRoleBinding

**RoleBinding：**

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: read-pods
  namespace: default
subjects:
# 使用者
- kind: User
  name: jane
  apiGroup: rbac.authorization.k8s.io

# 群組
- kind: Group
  name: developers
  apiGroup: rbac.authorization.k8s.io

# ServiceAccount
- kind: ServiceAccount
  name: my-service-account
  namespace: default

roleRef:
  kind: Role
  name: pod-reader
  apiGroup: rbac.authorization.k8s.io
```

**ClusterRoleBinding：**

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: read-all-pods
subjects:
- kind: Group
  name: platform-viewers  # 不要綁定 system:authenticated，那包含所有通過驗證的使用者與 ServiceAccount
  apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: ClusterRole
  name: view
  apiGroup: rbac.authorization.k8s.io
```

### ServiceAccount

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: my-app-sa
  namespace: default
automountServiceAccountToken: false  # 應用程式需要呼叫 Kubernetes API 時才開啟
```

不需要建立長效的 Token Secret。Pod 內的 Token 由 kubelet 自動掛載並輪替；叢集外臨時使用則以 `kubectl create token` 取得有期限的 Token。

### RBAC 操作指令

```bash
# 查看角色
kubectl get roles
kubectl get clusterroles
kubectl describe role pod-reader

# 查看繫結
kubectl get rolebindings
kubectl get clusterrolebindings
kubectl describe rolebinding read-pods

# 查看 ServiceAccount
kubectl get serviceaccounts
kubectl get sa  # 簡寫
kubectl describe sa my-app-sa

# 檢查權限
kubectl auth can-i create deployments
kubectl auth can-i delete pods --namespace=default
kubectl auth can-i '*' '*' --all-namespaces

# 以特定使用者身分檢查
kubectl auth can-i list pods --as=jane
kubectl auth can-i create deployments --as=system:serviceaccount:default:my-app-sa

# 建立 ServiceAccount Token
kubectl create token my-app-sa --duration=24h

# 查看當前使用者
kubectl config view --minify -o jsonpath='{.contexts[0].context.user}'
```

### 預設 ClusterRole

| ClusterRole | 說明 | 權限範圍 |
|-------------|------|----------|
| **cluster-admin** | 超級管理員 | 完整權限 |
| **admin** | 命名空間管理員 | 命名空間內完整權限 |
| **edit** | 編輯者 | 讀寫大部分資源 |
| **view** | 檢視者 | 唯讀權限 |

## 🌐 Network Policy

### Network Policy 概念

```mermaid
graph TB
    subgraph "Frontend Namespace"
        WEB[Web Pod]
    end

    subgraph "Backend Namespace"
        API[API Pod]
        CACHE[Cache Pod]
    end

    subgraph "Database Namespace"
        DB[(Database Pod)]
    end

    WEB -->|允許| API
    API -->|允許| DB
    API -->|允許| CACHE
    WEB -.->|拒絕| DB
    WEB -.->|拒絕| CACHE

    INTERNET[網際網路] -->|允許| WEB
    INTERNET -.->|拒絕| API
    INTERNET -.->|拒絕| DB

    style WEB fill:#4ecdc4
    style API fill:#feca57
    style DB fill:#ff6b6b
```

### Network Policy 完整範例

NetworkPolicy 由 CNI 外掛執行。Calico、Cilium 等支援；若 CNI 不支援（例如單獨使用 Flannel），政策可以建立成功，但完全不會生效。

`kubernetes.io/metadata.name` 是 Kubernetes 自動加在每個 namespace 上的標籤，不必自行標記。

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-network-policy
  namespace: backend
spec:
  # 應用到哪些 Pod
  podSelector:
    matchLabels:
      app: api
      tier: backend

  # 策略類型
  policyTypes:
  - Ingress  # 入站流量
  - Egress   # 出站流量

  # 入站規則
  ingress:
  # 規則 1: 允許來自 frontend 的流量
  - from:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: frontend
      podSelector:
        matchLabels:
          app: web
    ports:
    - protocol: TCP
      port: 8080

  # 規則 2: 允許來自特定 IP 範圍
  - from:
    - ipBlock:
        cidr: 10.0.0.0/16
        except:
        - 10.0.1.0/24
    ports:
    - protocol: TCP
      port: 8080

  # 出站規則
  egress:
  # 規則 1: 允許存取資料庫
  - to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: database
      podSelector:
        matchLabels:
          app: postgres
    ports:
    - protocol: TCP
      port: 5432

  # 規則 2: 允許存取 Redis
  - to:
    - podSelector:
        matchLabels:
          app: redis
    ports:
    - protocol: TCP
      port: 6379

  # 規則 3: 允許 DNS 查詢
  - to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
      podSelector:
        matchLabels:
          k8s-app: kube-dns
    ports:
    - protocol: UDP
      port: 53
    - protocol: TCP
      port: 53

  # 規則 4: 允許存取外部 API
  - to:
    - ipBlock:
        cidr: 0.0.0.0/0
        except:
        - 10.0.0.0/8
        - 172.16.0.0/12
        - 192.168.0.0/16
    ports:
    - protocol: TCP
      port: 443
```

### Network Policy 常見模式

**1. 預設拒絕所有流量（連 DNS 也會被擋，需搭配第 3 項）：**

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-all
  namespace: production
spec:
  podSelector: {}
  policyTypes:
  - Ingress
  - Egress
```

**2. 允許特定命名空間：**

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-from-namespace
spec:
  podSelector:
    matchLabels:
      app: backend
  policyTypes:
  - Ingress
  ingress:
  - from:
    - namespaceSelector:
        matchLabels:
          environment: production  # 需自行為 namespace 加上此標籤
```

**3. 允許 DNS：**

兩個 selector 必須寫在同一個 `to:` 項目裡，語意才是 AND（kube-system 內的 kube-dns）；若 `podSelector` 前多一個 `-`，就變成 OR，範圍會大得多。

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns
spec:
  podSelector: {}
  policyTypes:
  - Egress  # 必須明寫；省略時預設含 Ingress，會連帶擋掉所有入站流量
  egress:
  - to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
      podSelector:
        matchLabels:
          k8s-app: kube-dns
    ports:
    - protocol: UDP
      port: 53
    - protocol: TCP
      port: 53
```

### Network Policy 操作指令

```bash
# 建立 Network Policy
kubectl apply -f network-policy.yaml

# 查看 Network Policy
kubectl get networkpolicies
kubectl get netpol  # 簡寫
kubectl describe networkpolicy api-network-policy

# 測試網路連通性（從 Pod A 測試連到 Pod B）
kubectl exec -it pod-a -- curl -m 5 http://pod-b-service  # 被擋下時會逾時，而不是立即拒絕

# 刪除 Network Policy
kubectl delete networkpolicy api-network-policy
```

## 📦 Helm 套件管理

### Helm 架構

```mermaid
graph TB
    H[Helm CLI] --> CHART[Chart<br/>套件定義]
    CHART --> TEMPLATE[Templates<br/>YAML 範本]
    CHART --> VALUES[values.yaml<br/>配置值]
    CHART --> CHART_YAML[Chart.yaml<br/>元資料]

    H -->|helm install| K8S[Kubernetes API]
    K8S --> RELEASE[Release<br/>部署實例]

    REPO[Helm Repository] -.->|helm pull| CHART

    style H fill:#326ce5
    style CHART fill:#4ecdc4
    style K8S fill:#feca57
    style RELEASE fill:#ff6b6b
```

### Helm Chart 結構

```
my-app/
├── Chart.yaml          # Chart 元資料
├── values.yaml         # 預設值
├── values-dev.yaml     # 開發環境值
├── values-prod.yaml    # 生產環境值
├── templates/          # K8s 資源範本
│   ├── deployment.yaml
│   ├── service.yaml
│   ├── ingress.yaml
│   ├── configmap.yaml
│   ├── secret.yaml
│   ├── hpa.yaml
│   ├── _helpers.tpl   # 輔助函式
│   ├── NOTES.txt      # 安裝說明
│   └── tests/         # 測試
│       └── test-connection.yaml
├── charts/            # 相依 Chart
├── .helmignore        # 忽略檔案
└── README.md
```

### Chart.yaml 範例

```yaml
apiVersion: v2
name: my-app
description: My Application Helm Chart
type: application
version: 1.0.0
appVersion: "1.24.0"
keywords:
  - web
  - application
home: https://example.com
sources:
  - https://github.com/example/my-app
maintainers:
  - name: DevOps Team
    email: devops@example.com
dependencies:
  - name: postgresql
    version: "18.12.34"
    repository: "https://charts.bitnami.com/bitnami"
    condition: postgresql.enabled
  - name: redis
    version: "28.3.20"
    repository: "https://charts.bitnami.com/bitnami"
    condition: redis.enabled
```

Bitnami 自 2025 年 8 月起，免費目錄只保留 `latest` 標籤的映像，舊版 chart 引用的固定版本映像已無法拉取。上面的版本可用於開發；生產環境請改用自己鏡像的映像、付費目錄，或其他維護中的 chart／operator。

### values.yaml 範例

```yaml
# 副本數
replicaCount: 3

# 映像配置
image:
  repository: myapp
  pullPolicy: IfNotPresent
  tag: "1.24.0"

imagePullSecrets: []
nameOverride: ""
fullnameOverride: ""

# ServiceAccount
serviceAccount:
  create: true
  annotations: {}
  name: ""

# Pod 註解
podAnnotations:
  prometheus.io/scrape: "true"
  prometheus.io/port: "9090"

# Pod 安全上下文
podSecurityContext:
  runAsNonRoot: true
  runAsUser: 1000
  fsGroup: 2000

securityContext:
  capabilities:
    drop:
    - ALL
  readOnlyRootFilesystem: true  # 應用程式若要寫暫存檔，需另掛 emptyDir
  allowPrivilegeEscalation: false

# Service 配置
service:
  type: ClusterIP
  port: 80
  targetPort: 8080

# Ingress 配置
ingress:
  enabled: true
  className: nginx
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
  hosts:
    - host: app.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: app-tls
      hosts:
        - app.example.com

# 資源限制
resources:
  limits:
    cpu: 500m
    memory: 512Mi
  requests:
    cpu: 250m
    memory: 256Mi

# HPA
autoscaling:
  enabled: true
  minReplicas: 2
  maxReplicas: 10
  targetCPUUtilizationPercentage: 70
  targetMemoryUtilizationPercentage: 80

# NodeSelector
nodeSelector: {}

# Tolerations
tolerations: []

# Affinity
affinity: {}

# 環境變數
env:
  - name: ENVIRONMENT
    value: "production"
  - name: LOG_LEVEL
    value: "info"

# ConfigMap
configMap:
  data:
    app.properties: |
      server.port=8080
      server.host=0.0.0.0

# Secret：真實值不要寫進 values 檔，部署時由 CI 或 External Secrets 注入
secret:
  data:
    database-password: ""
    api-key: ""

# PostgreSQL 相依 Chart
postgresql:
  enabled: true
  auth:
    username: myapp
    password: ""
    database: myapp
  primary:
    persistence:
      enabled: true
      size: 10Gi

# Redis 相依 Chart
redis:
  enabled: true
  auth:
    enabled: true
    password: ""
  master:
    persistence:
      enabled: true
      size: 8Gi
```

### templates/deployment.yaml 範例

`my-app.fullname` 等輔助範本定義在 `_helpers.tpl`，`helm create` 會自動產生；此範本也假設 `templates/configmap.yaml` 存在。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "my-app.fullname" . }}
  labels:
    {{- include "my-app.labels" . | nindent 4 }}
spec:
  {{- if not .Values.autoscaling.enabled }}
  replicas: {{ .Values.replicaCount }}
  {{- end }}
  selector:
    matchLabels:
      {{- include "my-app.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      annotations:
        checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
        {{- with .Values.podAnnotations }}
        {{- toYaml . | nindent 8 }}
        {{- end }}
      labels:
        {{- include "my-app.selectorLabels" . | nindent 8 }}
    spec:
      {{- with .Values.imagePullSecrets }}
      imagePullSecrets:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      serviceAccountName: {{ include "my-app.serviceAccountName" . }}
      securityContext:
        {{- toYaml .Values.podSecurityContext | nindent 8 }}
      containers:
      - name: {{ .Chart.Name }}
        securityContext:
          {{- toYaml .Values.securityContext | nindent 12 }}
        image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
        imagePullPolicy: {{ .Values.image.pullPolicy }}
        ports:
        - name: http
          containerPort: {{ .Values.service.targetPort }}
          protocol: TCP
        livenessProbe:
          httpGet:
            path: /health
            port: http
          initialDelaySeconds: 30
          periodSeconds: 10
        readinessProbe:
          httpGet:
            path: /ready
            port: http
          initialDelaySeconds: 5
          periodSeconds: 5
        env:
          {{- toYaml .Values.env | nindent 12 }}
        resources:
          {{- toYaml .Values.resources | nindent 12 }}
      {{- with .Values.nodeSelector }}
      nodeSelector:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- with .Values.affinity }}
      affinity:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- with .Values.tolerations }}
      tolerations:
        {{- toYaml . | nindent 8 }}
      {{- end }}
```

### Helm 操作指令

```bash
# 安裝 Helm
curl https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash

# 新增儲存庫（其他 chart 可在 Artifact Hub 搜尋）
helm repo add podinfo https://stefanprodan.github.io/podinfo
helm repo update

# 搜尋 Chart
helm search repo podinfo
helm search hub wordpress

# 查看 Chart 資訊
helm show chart podinfo/podinfo
helm show values podinfo/podinfo
helm show readme podinfo/podinfo

# 安裝 Chart
helm install my-release podinfo/podinfo
helm install my-app ./my-app-chart
helm install my-app ./my-app-chart -f values-prod.yaml
helm install my-app ./my-app-chart --set replicaCount=5
helm install my-app ./my-app-chart --namespace production --create-namespace

# 查看 Release
helm list
helm list -A  # 所有命名空間
helm status my-app
helm get values my-app
helm get manifest my-app

# 升級 Release
helm upgrade my-app ./my-app-chart
helm upgrade my-app ./my-app-chart -f values-prod.yaml
helm upgrade my-app ./my-app-chart --set image.tag=1.25.0
helm upgrade --install my-app ./my-app-chart  # 不存在則安裝

# 回滾 Release
helm rollback my-app
helm rollback my-app 2  # 回滾到版本 2
helm history my-app

# 刪除 Release
helm uninstall my-app
helm uninstall my-app --keep-history

# 驗證 Chart
helm lint ./my-app-chart
helm template my-app ./my-app-chart
helm install --dry-run --debug my-app ./my-app-chart

# 打包 Chart
helm package ./my-app-chart
helm package ./my-app-chart --version 1.0.1

# 建立 Chart
helm create my-new-chart

# 相依管理
helm dependency update ./my-app-chart
helm dependency build ./my-app-chart
helm dependency list ./my-app-chart
```

## 📊 監控與告警系統

### Prometheus + Grafana 架構

```mermaid
graph TB
    subgraph "資料收集"
        NE[Node Exporter<br/>節點指標]
        KSM[Kube State Metrics<br/>K8s 資源狀態]
        CA[cAdvisor<br/>容器指標]
        APP[Application<br/>自訂指標]
    end

    subgraph "Prometheus"
        PROM[Prometheus Server<br/>時序資料庫]
        ALERT[Alertmanager<br/>告警管理]
    end

    subgraph "視覺化"
        GRAF[Grafana<br/>儀表板]
    end

    NE -->|metrics| PROM
    KSM -->|metrics| PROM
    CA -->|metrics| PROM
    APP -->|metrics| PROM

    PROM -->|alerts| ALERT
    ALERT -->|通知| EMAIL[Email]
    ALERT -->|通知| SLACK[Slack]
    ALERT -->|通知| WEBHOOK[Webhook]

    GRAF -->|查詢| PROM

    style PROM fill:#326ce5
    style GRAF fill:#ff6b6b
    style ALERT fill:#feca57
```

### Prometheus 安裝（Helm）

```bash
# 新增 Prometheus 社群 Helm 儲存庫
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update

# 安裝 kube-prometheus-stack（先在 shell 設定 GRAFANA_ADMIN_PASSWORD；未指定儲存類別時使用叢集預設值）
helm install prometheus prometheus-community/kube-prometheus-stack \
  --namespace monitoring \
  --create-namespace \
  --set prometheus.prometheusSpec.retention=30d \
  --set prometheus.prometheusSpec.storageSpec.volumeClaimTemplate.spec.resources.requests.storage=50Gi \
  --set grafana.adminPassword="$GRAFANA_ADMIN_PASSWORD"

# 查看安裝的資源
kubectl get all -n monitoring

# 存取 Prometheus
kubectl port-forward -n monitoring svc/prometheus-kube-prometheus-prometheus 9090:9090

# 存取 Grafana
kubectl port-forward -n monitoring svc/prometheus-grafana 3000:80
```

### ServiceMonitor 配置

`selector` 比對的是 **Service** 的標籤，`port` 則是 Service 埠的名稱（不是數字）。`release` 標籤要與 Helm release 名稱相同，Prometheus 才會採用。

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: my-app-metrics
  namespace: monitoring
  labels:
    release: prometheus
spec:
  selector:
    matchLabels:
      app: my-app
  endpoints:
  - port: metrics
    interval: 30s
    path: /metrics
  namespaceSelector:
    matchNames:
    - default
```

### PrometheusRule 告警規則

CPU 與記憶體都以「用量 ÷ limit」計算，因此沒有設定 limit 的 Pod 不會觸發這兩條告警。門檻值是起點，請依服務調整。

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: my-app-alerts
  namespace: monitoring
  labels:
    release: prometheus
spec:
  groups:
  - name: my-app
    interval: 30s
    rules:
    # Pod 重啟過多
    - alert: PodRestarting
      expr: |
        increase(kube_pod_container_status_restarts_total[15m]) > 3
      labels:
        severity: warning
      annotations:
        summary: "Pod {{ $labels.namespace }}/{{ $labels.pod }} restarting"
        description: "Pod has restarted about {{ $value | humanize }} times in the last 15 minutes"

    # CPU 使用率過高
    - alert: HighCPUUsage
      expr: |
        sum(rate(container_cpu_usage_seconds_total{namespace="default", container!=""}[5m])) by (pod) /
        sum(kube_pod_container_resource_limits{namespace="default", resource="cpu"}) by (pod) > 0.8
      for: 5m
      labels:
        severity: warning
      annotations:
        summary: "High CPU usage detected"
        description: "Pod {{ $labels.pod }} CPU usage is {{ $value | humanizePercentage }}"

    # 記憶體使用率過高
    - alert: HighMemoryUsage
      expr: |
        sum(container_memory_working_set_bytes{namespace="default", container!=""}) by (pod) /
        sum(kube_pod_container_resource_limits{namespace="default", resource="memory"}) by (pod) > 0.9
      for: 5m
      labels:
        severity: critical
      annotations:
        summary: "High memory usage detected"
        description: "Pod {{ $labels.pod }} memory usage is {{ $value | humanizePercentage }}"

    # 服務不可用
    - alert: ServiceDown
      expr: |
        up{job="my-app"} == 0
      for: 1m
      labels:
        severity: critical
      annotations:
        summary: "Service is down"
        description: "The service {{ $labels.job }} has been down for more than 1 minute"

    # HTTP 錯誤率過高
    - alert: HighErrorRate
      expr: |
        sum(rate(http_requests_total{status=~"5.."}[5m])) by (service) /
        sum(rate(http_requests_total[5m])) by (service) > 0.05
      for: 5m
      labels:
        severity: warning
      annotations:
        summary: "High HTTP error rate"
        description: "Service {{ $labels.service }} error rate is {{ $value | humanizePercentage }}"
```

## 📝 日誌收集方案

### EFK Stack 架構

```mermaid
graph TB
    subgraph "日誌來源"
        POD1[Pod 1]
        POD2[Pod 2]
        POD3[Pod 3]
        NODE[Node Logs]
    end

    subgraph "日誌收集"
        FB[Fluent Bit<br/>DaemonSet]
    end

    subgraph "日誌處理"
        ES[Elasticsearch<br/>儲存與索引]
    end

    subgraph "日誌視覺化"
        KB[Kibana<br/>查詢與分析]
    end

    POD1 -->|stdout/stderr| FB
    POD2 -->|stdout/stderr| FB
    POD3 -->|stdout/stderr| FB
    NODE -->|/var/log| FB

    FB -->|轉發| ES
    KB -->|查詢| ES

    style FB fill:#326ce5
    style ES fill:#4ecdc4
    style KB fill:#ff6b6b
```

### Fluent Bit 配置

以下只有設定檔；還需要一個掛載 `/var/log` 的 DaemonSet，以及能讀取 Pod 與 namespace 資訊的 ServiceAccount。

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: fluent-bit-config
  namespace: logging
data:
  fluent-bit.conf: |
    [SERVICE]
        Daemon Off
        Flush 1
        Log_Level info
        Parsers_File parsers.conf
        HTTP_Server On
        HTTP_Listen 0.0.0.0
        HTTP_Port 2020
        Health_Check On

    [INPUT]
        Name              tail
        Path              /var/log/containers/*.log
        multiline.parser  docker, cri
        Tag               kube.*
        Mem_Buf_Limit     5MB
        Skip_Long_Lines   On

    [FILTER]
        Name                kubernetes
        Match               kube.*
        Kube_URL            https://kubernetes.default.svc:443
        Kube_CA_File        /var/run/secrets/kubernetes.io/serviceaccount/ca.crt
        Kube_Token_File     /var/run/secrets/kubernetes.io/serviceaccount/token
        Kube_Tag_Prefix     kube.var.log.containers.
        Merge_Log           On
        Keep_Log            Off
        K8S-Logging.Parser  On
        K8S-Logging.Exclude On

    [OUTPUT]
        Name            es
        Match           *
        # Elasticsearch 8 起預設啟用 TLS 與認證，需另外加上 tls、HTTP_User、HTTP_Passwd
        Host            elasticsearch.logging.svc.cluster.local
        Port            9200
        Logstash_Format On
        Retry_Limit     False
        Suppress_Type_Name On

  parsers.conf: |
    [PARSER]
        Name   json
        Format json
        Time_Key time
        Time_Format %d/%b/%Y:%H:%M:%S %z

    [PARSER]
        Name        docker
        Format      json
        Time_Key    time
        Time_Format %Y-%m-%dT%H:%M:%S.%L
        Time_Keep   On

    [PARSER]
        Name        syslog
        Format      regex
        Regex       ^\<(?<pri>[0-9]+)\>(?<time>[^ ]* {1,2}[^ ]* [^ ]*) (?<host>[^ ]*) (?<ident>[a-zA-Z0-9_\/\.\-]*)(?:\[(?<pid>[0-9]+)\])?(?:[^\:]*\:)? *(?<message>.*)$
        Time_Key    time
        Time_Format %b %d %H:%M:%S
```

## 🚀 CI/CD 整合

### GitLab CI/CD Pipeline

```yaml
# .gitlab-ci.yml
variables:
  IMAGE_NAME: $CI_REGISTRY_IMAGE  # GitLab 內建的 Container Registry
  KUBE_NAMESPACE: production
  # KUBECONFIG 請在 Settings → CI/CD → Variables 設為 File 類型的變數，不要放進儲存庫

stages:
  - test
  - build
  - deploy

# 測試階段
test:
  stage: test
  image: node:22
  script:
    - npm ci
    - npm run lint
    - npm run test
    - npm run test:coverage
  coverage: '/Statements\s+:\s+(\d+\.\d+)%/'
  artifacts:
    reports:
      coverage_report:
        coverage_format: cobertura
        path: coverage/cobertura-coverage.xml
    paths:
      - coverage/
  only:
    - branches

# 建立映像
build:
  stage: build
  image: docker:29
  services:
    - docker:29-dind
  before_script:
    - echo "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"
  script:
    - docker build
        --build-arg VERSION=${CI_COMMIT_SHORT_SHA}
        -t ${IMAGE_NAME}:${CI_COMMIT_SHORT_SHA}
        -t ${IMAGE_NAME}:latest
        .
    - docker push ${IMAGE_NAME}:${CI_COMMIT_SHORT_SHA}
    - docker push ${IMAGE_NAME}:latest
  only:
    - main
    - develop

# 部署到開發環境
deploy:dev:
  stage: deploy
  image: alpine/k8s:1.34.1  # 內含 kubectl 與 helm
  script:
    - kubectl config use-context dev-cluster
    - kubectl set image deployment/myapp myapp=${IMAGE_NAME}:${CI_COMMIT_SHORT_SHA} -n development
    - kubectl rollout status deployment/myapp -n development
  environment:
    name: development
    url: https://dev.example.com
  only:
    - develop

# 部署到生產環境
deploy:prod:
  stage: deploy
  image: alpine/k8s:1.34.1  # 內含 kubectl 與 helm
  script:
    - kubectl config use-context prod-cluster
    - |
      helm upgrade --install myapp ./helm/myapp \
        --namespace ${KUBE_NAMESPACE} \
        --set image.tag=${CI_COMMIT_SHORT_SHA} \
        --set replicaCount=3 \
        --values ./helm/myapp/values-prod.yaml \
        --wait \
        --timeout 5m
    - kubectl get pods -n ${KUBE_NAMESPACE} -l app=myapp
  environment:
    name: production
    url: https://example.com
  when: manual
  only:
    - main
```

### GitHub Actions Workflow

```yaml
# .github/workflows/deploy.yml
name: Build and Deploy to Kubernetes

on:
  push:
    branches: [main, develop]
  pull_request:
    branches: [main]

env:
  REGISTRY: ghcr.io
  IMAGE_NAME: ${{ github.repository }}

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'

      - name: Install dependencies
        run: npm ci

      - name: Run tests
        run: |
          npm run lint
          npm run test
          npm run test:coverage

      - name: Upload coverage
        uses: codecov/codecov-action@v5
        with:
          token: ${{ secrets.CODECOV_TOKEN }}
          files: ./coverage/lcov.info

  build:
    needs: test
    if: github.event_name == 'push'  # PR 只跑測試，不推送映像
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - uses: actions/checkout@v4

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Log in to Container Registry
        uses: docker/login-action@v3
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Extract metadata
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}
          tags: |
            type=ref,event=branch
            type=sha,format=long,prefix={{branch}}-

      - name: Build and push
        uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          cache-from: type=gha
          cache-to: type=gha,mode=max

  deploy:
    needs: build
    runs-on: ubuntu-latest
    if: github.ref == 'refs/heads/main'
    steps:
      - uses: actions/checkout@v4

      - name: Setup kubectl
        uses: azure/setup-kubectl@v4

      - name: Configure kubectl
        run: |
          echo "$KUBECONFIG_B64" | base64 -d > "$RUNNER_TEMP/kubeconfig"
          chmod 600 "$RUNNER_TEMP/kubeconfig"
          # export 只在同一個 step 有效，要寫入 GITHUB_ENV 才能給後續 step 使用
          echo "KUBECONFIG=$RUNNER_TEMP/kubeconfig" >> "$GITHUB_ENV"
        env:
          KUBECONFIG_B64: ${{ secrets.KUBECONFIG }}

      - name: Deploy to Kubernetes
        run: |
          # 標籤需與 build job 的 type=sha,format=long 一致；映像名稱必須全小寫
          kubectl set image deployment/myapp \
            myapp=${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:main-${{ github.sha }} \
            -n production

          kubectl rollout status deployment/myapp -n production

      - name: Verify deployment
        run: |
          kubectl get pods -n production -l app=myapp
          kubectl get svc -n production -l app=myapp
```

## 🎯 生產環境最佳實踐

### 安全性最佳實踐清單

| 類別 | 最佳實踐 | 實施方法 |
|------|----------|----------|
| **映像安全** | 使用最小化基礎映像 | Alpine, Distroless |
| | 定期掃描漏洞 | Trivy, Clair |
| | 使用私有 Registry | Harbor, ECR |
| **RBAC** | 最小權限原則 | Role, RoleBinding |
| | 避免使用 cluster-admin | 自訂 ClusterRole |
| **網路** | 使用 Network Policy | 限制 Pod 通訊 |
| | 使用服務網格 | Istio, Linkerd |
| **資源** | 設定資源限制 | requests/limits |
| | 使用 LimitRange | 預設限制 |
| **金鑰** | 加密 Secrets | KMS, Sealed Secrets |
| | 輪換金鑰 | 定期更新 |
| **審計** | 啟用審計日誌 | Audit Policy |
| | 監控異常行為 | Falco |

### 高可用性配置

**多副本部署：**

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: critical-app
spec:
  replicas: 5
  selector:
    matchLabels:
      app: critical-app
  strategy:
    rollingUpdate:
      maxSurge: 2
      maxUnavailable: 1
  template:
    metadata:
      labels:
        app: critical-app
    spec:
      containers:
      - name: app
        image: critical-app:1.0.0
      # Pod 反親和性：required 代表每個節點最多一個副本，至少需要 5 個可用節點，
      # 滾動更新多出的 Pod 還需要更多；節點不足時請改用 preferred
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
          - labelSelector:
              matchExpressions:
              - key: app
                operator: In
                values:
                - critical-app
            topologyKey: kubernetes.io/hostname
      # 優先級：需先建立同名的 PriorityClass
      priorityClassName: high-priority
      # 終止寬限期（中斷預算由下方的 PDB 設定）
      terminationGracePeriodSeconds: 60
```

**Pod Disruption Budget：**

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: critical-app-pdb
spec:
  minAvailable: 3
  selector:
    matchLabels:
      app: critical-app
```

### 資源配額管理

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: production-quota
  namespace: production
spec:
  hard:
    requests.cpu: "100"
    requests.memory: 200Gi
    limits.cpu: "200"
    limits.memory: 400Gi
    persistentvolumeclaims: "20"
    pods: "100"
    services: "50"
    configmaps: "50"
    secrets: "50"

---
apiVersion: v1
kind: LimitRange
metadata:
  name: production-limits
  namespace: production
spec:
  limits:
  # Pod 限制
  - max:
      cpu: "4"
      memory: 8Gi
    min:
      cpu: 100m
      memory: 128Mi
    type: Pod
  # Container 限制
  - default:
      cpu: 500m
      memory: 512Mi
    defaultRequest:
      cpu: 250m
      memory: 256Mi
    max:
      cpu: "2"
      memory: 4Gi
    min:
      cpu: 50m
      memory: 64Mi
    type: Container
  # PVC 限制
  - max:
      storage: 100Gi
    min:
      storage: 1Gi
    type: PersistentVolumeClaim
```

### 備份與災難恢復

**Velero 備份：**

```bash
# 安裝 Velero（<VERSION> 依外掛 README 的相容表，選擇與 Velero 對應的版本）
velero install \
  --provider aws \
  --plugins velero/velero-plugin-for-aws:<VERSION> \
  --bucket velero-backups \
  --backup-location-config region=us-west-2 \
  --snapshot-location-config region=us-west-2 \
  --secret-file ./credentials-velero

# 建立備份
velero backup create full-backup --include-namespaces production
velero schedule create daily-backup --schedule="0 2 * * *"

# 還原備份
velero restore create --from-backup full-backup

# 查看備份
velero backup get
velero restore get
```

## 📊 總結與檢查清單

### 生產環境檢查清單

#### 📋 部署前檢查

- [ ] 配置 RBAC 權限
- [ ] 設定 Network Policy
- [ ] 配置資源限制（requests/limits）
- [ ] 設定 PodDisruptionBudget
- [ ] 配置健康檢查（liveness/readiness）
- [ ] 設定 HPA 自動擴展
- [ ] 配置多副本高可用
- [ ] 使用 Pod 反親和性

#### 🔐 安全性檢查

- [ ] 掃描映像漏洞
- [ ] 加密 Secrets
- [ ] 限制特權容器
- [ ] 配置安全上下文
- [ ] 啟用審計日誌
- [ ] 定期輪換金鑰
- [ ] 使用私有 Registry

#### 📊 監控與日誌

- [ ] 部署 Prometheus + Grafana
- [ ] 配置告警規則
- [ ] 部署日誌收集系統
- [ ] 設定日誌保留策略
- [ ] 配置儀表板
- [ ] 設定告警通知

#### 🔄 備份與恢復

- [ ] 配置 etcd 備份
- [ ] 設定資源備份策略
- [ ] 測試災難恢復流程
- [ ] 文件化恢復步驟

### 學習資源推薦

**認證考試：**
- CKA（管理員）
- CKAD（開發者）
- CKS（安全專家）

**進階學習：**
- Service Mesh（Istio、Linkerd）
- Operator Pattern
- GitOps（ArgoCD、Flux）
- Serverless（Knative）
