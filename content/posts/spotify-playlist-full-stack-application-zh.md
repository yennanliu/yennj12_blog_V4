---
title: "Building a Spotify Playlist Application with Spring Boot and Vue.js"
date: 2025-09-06T14:13:59+08:00
draft: false
authors: ["yen"]
categories: ["all", "engineering"]
tags: ["OAuth", "Java", "Spring Boot", "Vue.js"]
description: "使用 Spring Boot 後端與 Vue.js 前端，整合 Spotify Web API：OAuth 登入、每位使用者各自的 token、由使用者自己調整參數的歌曲推薦，以及建立播放清單。"
readTime: "15 min"
aliases: ["/posts/spotify-playlist-full-stack-application/"]
---

## 🎯 專案動機與背景

> ⚠️ **2026 年補充：** Spotify 已於 2024 年 11 月對新註冊的應用程式停用 Web API 的 Recommendations、Audio Features 等端點，本文核心功能依賴的 `/recommendations`（`getRecommendations`）因此無法在新建立的應用程式上重現，只有當時已經取得 extended mode 的應用程式不受影響（[官方公告](https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api)）。OAuth、搜尋、最近播放與建立播放清單仍然可用。另外，本專案的推薦結果來自把種子參數轉交給 Spotify API，並沒有自行訓練機器學習模型。
>
> 文中程式碼是把[原始專案](https://github.com/yennanliu/SpringPlayground/tree/main/springSpotifyPlayList)的想法重新整理過的版本，以 Java 17、Spring Boot 3 與 `spotify-web-api-java` 8.3.6 撰寫，和 repo 裡的檔案不會逐行相同。最大的差別是登入：repo 用一個全站共用的 `SpotifyApi` 物件，本文改成每位使用者各自一份 token。

Spotify 作為全球最受歡迎的音樂串流平台之一，雖然擁有強大的推薦演算法，但往往會陷入**推薦相似歌曲**的循環中，使用者缺乏**主動探索新音樂**的有效途徑。因此，我開發了這個全端應用程式，讓使用者能夠更主動地控制音樂發現過程。

> 💡 **核心理念**: "讓使用者主動參與音樂推薦過程，而不是被動接受演算法的建議"

## 🏗️ 系統架構總覽

### 🔧 技術堆疊

```text
Frontend (前端)
├── Vue.js 2.6
├── Vue Router 3
└── Axios (HTTP Client)

Backend (後端)  
├── Spring Boot（repo 為 2.4.5，本文程式碼為 3.x）
├── Spring Web MVC
├── spotify-web-api-java 8.3.6（OAuth 與 API 呼叫）
└── Maven

External Services (外部服務)
├── Spotify Web API
├── Spotify OAuth 2.0
└── Spotify Recommendations API（seed 推薦，非自訓模型）
```

### 🗺️ 系統架構流程圖

```mermaid
graph TD
    A[使用者] --> B[Vue.js Frontend]
    B --> C[Spring Boot Backend]
    C --> D[Spotify OAuth Server]
    C --> E[Spotify Web API]
    C --> F[Spotify Recommendations API seed 推薦]
    D --> G[Access Token]
    G --> C
    E --> H[音樂資料]
    H --> C
    F --> I[推薦歌曲]
    I --> C
    C --> B
    B --> A
    style A fill:#e1f5fe
    style B fill:#f3e5f5
    style C fill:#e8f5e8
    style D fill:#fff3e0
    style E fill:#fff3e0
    style F fill:#fce4ec
```

## ⭐ 核心功能特色

### 🎵 1. 由使用者控制的推薦
- **選擇種子藝人**，搭配能量感、情感傾向、舞蹈性、原聲比例四個參數
- 沒有調整的參數，用**最近播放歌曲的平均值**補上
- 過濾最近聽過的歌，並限制同一位藝人出現的次數

### 🔍 2. 音樂探索
- **藝人搜尋**，結果用來當推薦的種子

### 🔐 3. Spotify 帳號整合
- **OAuth 2.0 Authorization Code Flow**，token 只留在後端
- 把推薦結果**存成使用者自己的播放清單**

## 🖥️ 後端核心實作

### 🔐 Spotify OAuth 認證流程

登入用整頁跳轉完成，不開彈出視窗：前端拿到授權網址後直接跳過去，Spotify 授權完導回後端的 `/callback`，後端換到 token 再把瀏覽器導回前端頁面。這樣就不需要 `postMessage`，也不需要輪詢視窗有沒有關掉。

```java
@Slf4j
@RestController
@RequestMapping("/api/spotify")
@RequiredArgsConstructor
public class SpotifyController {

    private static final String STATE = "spotify_state";

    private final SpotifyClientProvider clients;
    private final SpotifySearchService searchService;

    @Value("${app.frontend-url}")
    private String frontendUrl;

    /** 產生授權網址，由前端跳轉過去 */
    @GetMapping("/auth")
    public Map<String, String> authenticateSpotify(HttpSession session) {
        // 隨機 state 綁定在這個 session 上，防止 CSRF
        String state = UUID.randomUUID().toString();
        session.setAttribute(STATE, state);
        return Map.of("authUrl", clients.authorizationUrl(state));
    }

    /** Spotify 授權完成後導回這裡。使用者按「取消」時會帶 error 而沒有 code */
    @GetMapping("/callback")
    public ResponseEntity<Void> handleCallback(
            @RequestParam(required = false) String code,
            @RequestParam(required = false) String state,
            HttpServletRequest request) {

        HttpSession session = request.getSession();
        String expectedState = (String) session.getAttribute(STATE);
        session.removeAttribute(STATE);  // state 只能用一次

        if (code == null || expectedState == null || !expectedState.equals(state)) {
            return redirectToFrontend("denied");
        }
        try {
            clients.connect(session, code);
            request.changeSessionId();   // 登入後換 session id，防止 session fixation
            return redirectToFrontend("ok");
        } catch (IOException | SpotifyWebApiException | ParseException e) {
            log.error("Spotify 授權碼交換失敗", e);  // 細節只進日誌，不回給瀏覽器
            return redirectToFrontend("failed");
        }
    }

    /** 前端用這個端點確認是否已登入；未登入回 401 */
    @GetMapping("/me")
    public Map<String, String> me(HttpSession session)
            throws IOException, SpotifyWebApiException, ParseException {
        User user = clients.forSession(session).getCurrentUsersProfile().build().execute();
        String name = user.getDisplayName() != null ? user.getDisplayName() : user.getId();
        return Map.of("displayName", name);
    }

    @GetMapping("/artists")
    public List<ArtistOption> searchArtists(@RequestParam("q") String query, HttpSession session)
            throws IOException, SpotifyWebApiException, ParseException {
        return searchService.searchArtists(clients.forSession(session), query);
    }

    @PostMapping("/logout")
    public void logout(HttpSession session) {
        session.invalidate();
    }

    private ResponseEntity<Void> redirectToFrontend(String result) {
        return ResponseEntity.status(HttpStatus.FOUND)
            .location(URI.create(frontendUrl + "/?auth=" + result))
            .build();
    }
}
```

#### 每位使用者一份 token

`SpotifyApi` 物件裡面存著 access token。如果把它做成單例的 Spring bean，最後一個登入的人的 token 會被所有人共用：A 建立的播放清單會跑到 B 的帳號裡。所以 token 要放在各自的 `HttpSession`，每次請求再組出一個 `SpotifyApi`：

```java
public record SpotifyTokens(String accessToken, String refreshToken, Instant expiresAt)
        implements Serializable {

    // Spotify 刷新時不一定會給新的 refresh token，沒有就沿用舊的
    static SpotifyTokens from(AuthorizationCodeCredentials c, String previousRefreshToken) {
        String refresh = c.getRefreshToken() != null ? c.getRefreshToken() : previousRefreshToken;
        return new SpotifyTokens(c.getAccessToken(), refresh,
            Instant.now().plusSeconds(c.getExpiresIn()));
    }

    // 提前 60 秒視為過期，避免請求送到一半才失效
    boolean needsRefresh() {
        return Instant.now().isAfter(expiresAt.minusSeconds(60));
    }

    // record 預設的 toString() 會印出 token，覆寫掉以免寫進日誌
    @Override
    public String toString() {
        return "SpotifyTokens[expiresAt=" + expiresAt + "]";
    }
}
```

```java
@Component
public class SpotifyClientProvider {

    private static final String TOKENS = "spotify_tokens";

    @Value("${spotify.client-id}")
    private String clientId;
    @Value("${spotify.client-secret}")
    private String clientSecret;
    @Value("${spotify.redirect-uri}")
    private String redirectUri;
    @Value("${spotify.scope}")
    private String scope;

    protected SpotifyApi.Builder newClient() {
        return SpotifyApi.builder()
            .setClientId(clientId)
            .setClientSecret(clientSecret)
            .setRedirectUri(SpotifyHttpManager.makeUri(redirectUri));
    }

    public String authorizationUrl(String state) {
        return newClient().build().authorizationCodeUri()
            .state(state)
            .scope(scope)
            .build().execute().toString();
    }

    /** 用授權碼換 token，存進這位使用者的 session */
    public void connect(HttpSession session, String code)
            throws IOException, SpotifyWebApiException, ParseException {
        AuthorizationCodeCredentials credentials =
            newClient().build().authorizationCode(code).build().execute();
        session.setAttribute(TOKENS, SpotifyTokens.from(credentials, null));
    }

    /** 取得代表這位使用者的 client，access token 快過期就先刷新 */
    public SpotifyApi forSession(HttpSession session)
            throws IOException, SpotifyWebApiException, ParseException {
        SpotifyTokens tokens = (SpotifyTokens) session.getAttribute(TOKENS);
        if (tokens == null) {
            throw new SpotifyNotConnectedException();
        }
        if (tokens.needsRefresh()) {
            try {
                AuthorizationCodeCredentials credentials = newClient()
                    .setRefreshToken(tokens.refreshToken()).build()
                    .authorizationCodeRefresh().build().execute();
                tokens = SpotifyTokens.from(credentials, tokens.refreshToken());
                session.setAttribute(TOKENS, tokens);
            } catch (BadRequestException e) {
                // invalid_grant：使用者撤銷了授權，或 refresh token 已失效，只能重新登入
                session.removeAttribute(TOKENS);
                throw new SpotifyNotConnectedException();
            }
        }
        return newClient().setAccessToken(tokens.accessToken()).build();
    }
}

class SpotifyNotConnectedException extends RuntimeException {
}
```

錯誤統一在一個地方轉成 HTTP 狀態碼，例外訊息不會出現在回應裡：

```java
@Slf4j
@RestControllerAdvice
public class ApiErrorHandler {

    @ExceptionHandler(SpotifyNotConnectedException.class)
    public ResponseEntity<Map<String, String>> notConnected() {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
            .body(Map.of("error", "請先連接 Spotify 帳戶"));
    }

    // 要明確處理：它的 cause 是 Jackson 的 IOException，否則會被下面的處理器接走、變成 502
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, String>> badRequest() {
        return ResponseEntity.badRequest().body(Map.of("error", "請求內容不正確"));
    }

    @ExceptionHandler({SpotifyWebApiException.class, ParseException.class,
        IOException.class, RestClientException.class})
    public ResponseEntity<Map<String, String>> spotifyFailed(Exception e) {
        log.error("Spotify API 呼叫失敗", e);
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
            .body(Map.of("error", "Spotify 服務暫時無法使用"));
    }
}
```

### 🎵 推薦的組合方式

推薦本身由 Spotify 的端點計算，後端負責決定送什麼參數進去，以及怎麼篩選回來的結果。`/recommendations` 的種子（藝人、歌曲、曲風）**合計**最多 5 個，所以藝人沒選滿時才用最近播放的歌曲補上。

```java
public record RecommendationRequest(
        List<String> seedArtists,
        Map<String, Float> audioFeatures,   // 只包含使用者實際調整過的參數
        DiversityLevel diversityLevel) {

    public RecommendationRequest {
        if (seedArtists == null || seedArtists.isEmpty() || seedArtists.size() > 5) {
            throw new IllegalArgumentException("seedArtists 必須是 1 到 5 個");
        }
        audioFeatures = audioFeatures == null ? Map.of() : audioFeatures;
        if (audioFeatures.values().stream().anyMatch(v -> v == null || v < 0 || v > 1)) {
            throw new IllegalArgumentException("audioFeatures 必須介於 0 和 1");
        }
        diversityLevel = diversityLevel == null ? DiversityLevel.MEDIUM : diversityLevel;
    }
}

enum DiversityLevel {
    LOW(Integer.MAX_VALUE), MEDIUM(2), HIGH(1);

    final int maxTracksPerArtist;

    DiversityLevel(int maxTracksPerArtist) {
        this.maxTracksPerArtist = maxTracksPerArtist;
    }
}
```

```java
@Service
public class MusicRecommendationService {

    private static final int RESULT_SIZE = 20;
    private static final int MAX_SEEDS = 5;

    public List<Track> generateRecommendations(SpotifyApi api, RecommendationRequest request)
            throws IOException, SpotifyWebApiException, ParseException {

        // 1. 最近播放的歌曲（需要 user-read-recently-played 權限）
        PlayHistory[] history = api.getCurrentUsersRecentlyPlayedTracks()
            .limit(50).build().execute().getItems();
        List<String> recentTrackIds = Arrays.stream(history)
            .map(play -> play.getTrack().getId())
            .distinct()
            .toList();

        // 2. 目標參數：先用歷史平均，再以使用者調整過的值覆蓋
        Map<String, Float> targets = averageFeatures(api, recentTrackIds);
        targets.putAll(request.audioFeatures());

        // 3. 多要一些候選，後面還要過濾
        GetRecommendationsRequest.Builder builder = api.getRecommendations()
            .limit(100)
            .seed_artists(String.join(",", request.seedArtists()));

        String seedTracks = recentTrackIds.stream()
            .limit(MAX_SEEDS - request.seedArtists().size())
            .collect(Collectors.joining(","));
        if (!seedTracks.isEmpty()) {
            builder.seed_tracks(seedTracks);
        }
        applyTarget(targets, "energy", builder::target_energy);
        applyTarget(targets, "valence", builder::target_valence);
        applyTarget(targets, "danceability", builder::target_danceability);
        applyTarget(targets, "acousticness", builder::target_acousticness);

        Track[] candidates = builder.build().execute().getTracks();

        // 4. 去掉最近聽過的，並限制同一位藝人的歌曲數
        return diversify(candidates, Set.copyOf(recentTrackIds), request.diversityLevel());
    }

    private void applyTarget(Map<String, Float> targets, String name, Consumer<Float> setter) {
        Float value = targets.get(name);
        if (value != null) {
            setter.accept(value);
        }
    }

    private Map<String, Float> averageFeatures(SpotifyApi api, List<String> trackIds)
            throws IOException, SpotifyWebApiException, ParseException {
        Map<String, Float> averages = new HashMap<>();
        if (trackIds.isEmpty()) {
            return averages;  // 沒有聆聽紀錄：只用使用者自己設定的參數
        }
        AudioFeatures[] response = api
            .getAudioFeaturesForSeveralTracks(trackIds.toArray(String[]::new)).build().execute();
        // 有些歌曲沒有分析資料，API 會在對應位置回傳 null
        List<AudioFeatures> features = Arrays.stream(response).filter(Objects::nonNull).toList();

        putAverage(averages, "energy", features, AudioFeatures::getEnergy);
        putAverage(averages, "valence", features, AudioFeatures::getValence);
        putAverage(averages, "danceability", features, AudioFeatures::getDanceability);
        putAverage(averages, "acousticness", features, AudioFeatures::getAcousticness);
        return averages;
    }

    private void putAverage(Map<String, Float> averages, String name,
                            List<AudioFeatures> features, ToDoubleFunction<AudioFeatures> getter) {
        features.stream().mapToDouble(getter).average()
            .ifPresent(avg -> averages.put(name, (float) avg));
    }

    /** 依 Spotify 回傳的順序挑選，同一位主要藝人不超過 maxTracksPerArtist 首 */
    private List<Track> diversify(Track[] candidates, Set<String> recentTrackIds, DiversityLevel level) {
        List<Track> result = new ArrayList<>();
        Map<String, Integer> tracksByArtist = new HashMap<>();

        for (Track track : candidates) {
            if (result.size() == RESULT_SIZE) break;
            if (recentTrackIds.contains(track.getId())) continue;

            String primaryArtist = track.getArtists()[0].getId();
            if (tracksByArtist.merge(primaryArtist, 1, Integer::sum) <= level.maxTracksPerArtist) {
                result.add(track);
            }
        }
        return result;
    }
}
```

多樣性只看藝人，不看曲風：Spotify 的 `Track` 沒有 genres 欄位（曲風掛在 `Artist` 上），要用曲風篩選就得再查一次每位藝人。

### 🔌 搜尋與建立播放清單

```java
@Service
public class SpotifySearchService {

    public List<ArtistOption> searchArtists(SpotifyApi api, String query)
            throws IOException, SpotifyWebApiException, ParseException {
        Paging<Artist> page = api.searchArtists(query)
            .limit(10)
            .build().execute();
        return Arrays.stream(page.getItems())
            .map(artist -> new ArtistOption(artist.getId(), artist.getName()))
            .toList();
    }
}

record ArtistOption(String id, String name) {
}
```

`limit(10)` 是 Spotify 目前的上限：[2026 年 2 月的 API 變更](https://developer.spotify.com/personal/documentation/web-api/references/changes/february-2026)把 development mode 應用程式的搜尋上限從 50 降到 10，同時移除了 `POST /users/{user_id}/playlists` 和 `POST /playlists/{id}/tracks`，改用 `/me/playlists` 和 `/playlists/{id}/items`。`spotify-web-api-java` 8.3.6 的 `createPlaylist()` 還是呼叫舊路徑，所以這裡直接用 Spring 的 `RestClient` 呼叫新的：

```java
@RestController
@RequestMapping("/api")
public class RecommendationController {

    private final SpotifyClientProvider clients;
    private final MusicRecommendationService recommendationService;
    private final RestClient spotify;

    public RecommendationController(
            SpotifyClientProvider clients,
            MusicRecommendationService recommendationService,
            @Value("${spotify.api-url:https://api.spotify.com/v1}") String apiUrl) {
        this.clients = clients;
        this.recommendationService = recommendationService;
        this.spotify = RestClient.create(apiUrl);
    }

    public record TrackView(String id, String name, String artist, String uri) {
    }

    public record CreatePlaylistRequest(String name, List<String> tracks) {
        public CreatePlaylistRequest {
            if (name == null || name.isBlank()) {
                throw new IllegalArgumentException("name 不可為空");
            }
            // Spotify 一次最多加入 100 首
            if (tracks == null || tracks.isEmpty() || tracks.size() > 100) {
                throw new IllegalArgumentException("tracks 必須是 1 到 100 首");
            }
        }
    }

    record PlaylistCreated(String id) {
    }

    @PostMapping("/recommendations")
    public Map<String, List<TrackView>> recommend(
            @RequestBody RecommendationRequest request, HttpSession session)
            throws IOException, SpotifyWebApiException, ParseException {
        List<TrackView> tracks = recommendationService
            .generateRecommendations(clients.forSession(session), request).stream()
            .map(t -> new TrackView(t.getId(), t.getName(), t.getArtists()[0].getName(), t.getUri()))
            .toList();
        return Map.of("tracks", tracks);
    }

    @PostMapping("/playlists")
    public Map<String, String> createPlaylist(
            @RequestBody CreatePlaylistRequest request, HttpSession session)
            throws IOException, SpotifyWebApiException, ParseException {
        String token = clients.forSession(session).getAccessToken();

        PlaylistCreated playlist = spotify.post().uri("/me/playlists")
            .headers(h -> h.setBearerAuth(token))
            .contentType(MediaType.APPLICATION_JSON)
            .body(Map.of("name", request.name(), "public", false))
            .retrieve().body(PlaylistCreated.class);

        spotify.post().uri("/playlists/{id}/items", playlist.id())
            .headers(h -> h.setBearerAuth(token))
            .contentType(MediaType.APPLICATION_JSON)
            .body(Map.of("uris", request.tracks()))
            .retrieve().toBodilessEntity();

        return Map.of("id", playlist.id());
    }
}
```

兩個 `record` 的建構子負責檢查輸入。檢查失敗時，Spring 會丟出 `HttpMessageNotReadableException`，由上面的 `ApiErrorHandler` 轉成 400。

## 💻 前端實作重點

### 🧩 Vue.js 主要元件架構

前端與後端走同一個 origin：開發時由 Vue 的 dev server 把 `/api` 轉給後端，瀏覽器只看得到 `http://127.0.0.1:8080`。session cookie 因此直接可用，後端不需要開 CORS。

```js
// vue.config.js
module.exports = {
  devServer: {
    port: 8080,
    proxy: {
      '/api': { target: process.env.API_TARGET || 'http://127.0.0.1:8888' }
    }
  }
}
```

`SpotifyAuth.vue`（認證元件）：

```vue
<template>
  <div class="spotify-auth">
    <div v-if="!profile" class="auth-container">
      <h2>連接您的 Spotify 帳戶</h2>
      <p>授權後即可開始探索音樂推薦</p>
      <p v-if="error" class="error">{{ error }}</p>
      <button @click="initiateAuth" class="auth-button" :disabled="loading">
        {{ loading ? '連接中...' : '連接 Spotify' }}
      </button>
    </div>

    <div v-else class="auth-success">
      <h3>✓ Spotify 帳戶已連接</h3>
      <p>歡迎回來，{{ profile.displayName }}！</p>
      <button @click="logout" class="logout-button">登出</button>
    </div>
  </div>
</template>

<script>
import axios from 'axios'

export default {
  name: 'SpotifyAuth',
  data() {
    return {
      loading: false,
      profile: null,
      error: ''
    }
  },
  async created() {
    // 從 Spotify 導回來時，網址會帶 ?auth=ok / denied / failed
    const result = new URLSearchParams(window.location.search).get('auth')
    if (result === 'denied' || result === 'failed') {
      this.error = 'Spotify 授權沒有完成，請再試一次'
    }
    try {
      this.profile = (await axios.get('/api/spotify/me')).data
    } catch (e) {
      // 401 代表還沒登入，屬於正常狀況
      if (!e.response || e.response.status !== 401) {
        this.error = '無法取得 Spotify 帳戶狀態'
      }
    }
  },
  methods: {
    async initiateAuth() {
      this.loading = true
      try {
        const { data } = await axios.get('/api/spotify/auth')
        window.location.assign(data.authUrl)  // 整頁跳轉到 Spotify
      } catch (e) {
        this.error = '認證初始化失敗，請稍後再試'
        this.loading = false
      }
    },

    async logout() {
      await axios.post('/api/spotify/logout')
      this.profile = null
    }
  }
}
</script>
```

### 🎛️ 音樂推薦介面元件

`MusicRecommendations.vue`（推薦主介面）。`ArtistSelector`、`FeatureSlider`、`TrackCard` 是單純的顯示元件，這裡省略：前兩個用 `value` 接收目前的值、用 `input` 事件回傳新值，`ArtistSelector` 內部呼叫 `/api/spotify/artists?q=` 搜尋。參數的初始值是 `null`，代表「使用者沒動過」，送出時會略過，由後端用聆聽紀錄的平均值補上。

```vue
<template>
  <div class="recommendations-container">
    <!-- 推薦參數控制面板 -->
    <div class="recommendation-controls">
      <h2>音樂推薦</h2>

      <form @submit.prevent="generateRecommendations" class="controls-form">
        <!-- 種子藝人選擇 -->
        <div class="form-group">
          <label>喜愛的藝人 (最多 5 位)</label>
          <ArtistSelector 
            v-model="seedArtists"
            :max-selections="5"
          />
        </div>
        
        <!-- 音樂特徵調整 -->
        <div class="form-group">
          <label>音樂風格偏好</label>
          <div class="feature-sliders">
            <FeatureSlider
              v-for="feature in audioFeatures"
              :key="feature.key"
              :label="feature.label"
              :value="feature.value"
              :description="feature.description"
              @input="updateFeature(feature.key, $event)"
            />
          </div>
        </div>
        
        <!-- 多樣性控制 -->
        <div class="form-group">
          <label>推薦多樣性</label>
          <select v-model="diversityLevel" class="diversity-select">
            <option value="LOW">相似風格為主</option>
            <option value="MEDIUM">平衡探索</option>
            <option value="HIGH">最大化多樣性</option>
          </select>
        </div>
        
        <button type="submit" class="generate-btn" :disabled="generating">
          {{ generating ? '生成中...' : '生成推薦清單' }}
        </button>
      </form>
    </div>
    
    <!-- 推薦結果展示 -->
    <div v-if="recommendations.length > 0" class="recommendations-results">
      <h3>為您推薦的音樂</h3>
      <div class="tracks-grid">
        <TrackCard
          v-for="track in recommendations"
          :key="track.id"
          :track="track"
        />
      </div>
      
      <!-- 批次操作 -->
      <div class="batch-actions">
        <button @click="createPlaylist" class="create-playlist-btn">
          建立為新播放清單
        </button>
      </div>
    </div>
    
    <p v-if="message" class="message">{{ message }}</p>

    <!-- 載入中狀態 -->
    <div v-if="generating" class="loading-container">
      <div class="loading-spinner"></div>
      <p>正在分析您的音樂偏好，請稍候...</p>
    </div>
  </div>
</template>

<script>
import axios from 'axios'
import ArtistSelector from '@/components/ArtistSelector.vue'
import FeatureSlider from '@/components/FeatureSlider.vue'
import TrackCard from '@/components/TrackCard.vue'

export default {
  name: 'MusicRecommendations',
  components: {
    ArtistSelector,
    FeatureSlider,
    TrackCard
  },
  data() {
    return {
      seedArtists: [],
      diversityLevel: 'MEDIUM',
      generating: false,
      recommendations: [],
      message: '',
      audioFeatures: [
        {
          key: 'energy',
          label: '能量感',
          value: null,
          description: '音樂的強度與活力程度'
        },
        {
          key: 'valence',
          label: '情感傾向',
          value: null,
          description: '正面情感 vs 憂鬱情感'
        },
        {
          key: 'danceability',
          label: '舞蹈性',
          value: null,
          description: '適合跳舞的程度'
        },
        {
          key: 'acousticness',
          label: '原聲比例',
          value: null,
          description: '原聲樂器 vs 電子音樂'
        }
      ]
    }
  },
  methods: {
    async generateRecommendations() {
      if (this.seedArtists.length === 0) {
        this.message = '請至少選擇一位喜愛的藝人'
        return
      }
      
      try {
        this.generating = true
        this.message = ''

        const requestData = {
          seedArtists: this.seedArtists.map(artist => artist.id),
          audioFeatures: this.getAudioFeaturesValues(),
          diversityLevel: this.diversityLevel
        }

        const response = await axios.post('/api/recommendations', requestData)
        this.recommendations = response.data.tracks
        if (this.recommendations.length === 0) {
          this.message = '找不到符合條件的歌曲，試試看調整參數或換一位藝人'
        }
      } catch (error) {
        this.message = '推薦生成失敗，請稍後再試'
      } finally {
        this.generating = false
      }
    },
    
    getAudioFeaturesValues() {
      return this.audioFeatures.reduce((features, feature) => {
        if (feature.value !== null) {
          features[feature.key] = Number(feature.value)
        }
        return features
      }, {})
    },
    
    updateFeature(key, value) {
      const feature = this.audioFeatures.find(f => f.key === key)
      if (feature) {
        feature.value = value
      }
    },
    
    async createPlaylist() {
      try {
        const trackUris = this.recommendations.map(track => track.uri)
        const playlistName = `個人推薦 - ${new Date().toLocaleDateString()}`
        
        await axios.post('/api/playlists', {
          name: playlistName,
          tracks: trackUris
        })

        this.message = '播放清單建立成功！'
      } catch (error) {
        this.message = '播放清單建立失敗'
      }
    }
  }
}
</script>
```

## 🚀 部署與配置

### ⚙️ 環境配置檔案

```properties
# application.properties
server.port=8888

# 沒有預設值：漏設環境變數時直接啟動失敗，不會帶著假的憑證上線
spotify.client-id=${SPOTIFY_CLIENT_ID}
spotify.client-secret=${SPOTIFY_CLIENT_SECRET}
spotify.redirect-uri=${SPOTIFY_REDIRECT_URI:http://127.0.0.1:8080/api/spotify/callback}
spotify.scope=user-read-recently-played,playlist-modify-private

app.frontend-url=${FRONTEND_URL:http://127.0.0.1:8080}

# session cookie 就是登入憑證
server.servlet.session.cookie.http-only=true
server.servlet.session.cookie.same-site=lax
# 正式環境走 HTTPS 時一定要開
# server.servlet.session.cookie.secure=true
```

`spotify.redirect-uri` 必須和 Spotify Dashboard 上登記的網址**完全相同**，包含埠號。Spotify 已經[不接受 `localhost`](https://developer.spotify.com/personal/documentation/web-api/concepts/redirect_uri)，本機開發要用 `127.0.0.1`，其他網址一律要 HTTPS。瀏覽器也要從 `http://127.0.0.1:8080` 開啟網站：如果開的是 `localhost:8080`，session cookie 屬於另一個主機名稱，回到 callback 時 `state` 會對不上。

### 🐳 用 Docker Compose 啟動開發環境

```yaml
# docker-compose.yml（開發用：直接掛載原始碼，前端跑 dev server）
services:
  backend:
    image: maven:3.9-eclipse-temurin-17
    working_dir: /app
    command: mvn spring-boot:run
    volumes:
      - ./backend/SpotifyPlayList:/app
      - maven-cache:/root/.m2
    environment:
      SPOTIFY_CLIENT_ID: ${SPOTIFY_CLIENT_ID:?set it in .env}
      SPOTIFY_CLIENT_SECRET: ${SPOTIFY_CLIENT_SECRET:?set it in .env}

  frontend:
    image: node:20-slim
    working_dir: /app
    command: sh -c "npm install && npm run serve"
    volumes:
      - ./frontend/spotify-playlist-ui:/app
    environment:
      API_TARGET: http://backend:8888
    ports:
      - "127.0.0.1:8080:8080"
    depends_on:
      - backend

volumes:
  maven-cache:
```

只有前端對外開埠，後端由 dev server 轉發。正式環境則應該把 `npm run build` 產生的靜態檔和 `/api` 放在同一個網域後面，維持同一個 origin。

Token 存在 session，而 session 在後端的記憶體裡：後端重啟後使用者要重新登入，跑多個實例時則需要共用的 session 儲存（例如 Spring Session）。

## 🎉 總結

這個專案把「選什麼種子、參數往哪邊調」交回使用者手上，推薦的計算仍由 Spotify 負責。實作上最值得注意的是三件事：

- **OAuth 的 state 要綁定 session 且只用一次**，登入後更換 session id
- **每位使用者的 token 必須分開**，`SpotifyApi` 不能做成共用的單例
- **第三方 API 會變**：推薦端點在 2024 年 11 月對新應用程式關閉，部分播放清單端點在 2026 年 2 月換了路徑，依賴它們之前要先確認自己的應用程式還能不能呼叫

---

## 🔗 相關連結

| 項目 | 連結 |
|------|------|
| 📂 **專案原始碼** | [GitHub - SpringPlayground/springSpotifyPlayList](https://github.com/yennanliu/SpringPlayground/tree/main/springSpotifyPlayList) |
| 📖 **Spotify 官方文件** | [Web API](https://developer.spotify.com/personal/documentation/web-api) |