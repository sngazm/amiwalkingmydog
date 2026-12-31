#include "net.h"

#include <DNSServer.h>
#include <HTTPClient.h>
#include <HTTPUpdate.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_ota_ops.h>

#include "log.h"

constexpr uint32_t HEARTBEAT_MS = 5 * 60 * 1000;
constexpr uint32_t LOG_FLUSH_MS = 60 * 1000;
constexpr uint32_t RETRY_MS = 10 * 1000;
constexpr uint32_t RECONNECT_MS = 30 * 1000;
constexpr uint32_t LIVE_IDLE_MS = 10 * 1000;  // アプリで見ていないとき
constexpr uint32_t LIVE_WATCH_MS = 2 * 1000;  // アプリで見ているとき
constexpr uint32_t TRIAL_MS = 5 * 60 * 1000;  // 更新直後、この時間内に通信できなければ前の版に戻す
constexpr char SETUP_SSID[] = "sanpo-setup";
constexpr char SETUP_PASS[] = "sanpo-atom";

// ルート証明書の一覧。ESP32のライブラリに入っている。
extern const uint8_t CERTS[] asm("_binary_x509_crt_bundle_start");

// 更新後のプログラムを、通信できるまで「お試し」の扱いにする。
extern "C" bool verifyRollbackLater() { return true; }

static volatile NetStatus status = NetStatus::Offline;
static portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;
static Report latest{};
static Preferences prefs;
static String ssid, pass, server, token;
static Rule rule;

struct Reading {
  uint32_t at;
  int rssi;
};
constexpr int MAX_READINGS = 32;
static Reading readings[MAX_READINGS];
static int readingCount = 0;

NetStatus netStatus() { return status; }

static volatile bool restartRequested = false;
void netRestart() { restartRequested = true; }

void netUpdate(const Report& r) {
  portENTER_CRITICAL(&lock);
  latest = r;
  portEXIT_CRITICAL(&lock);
}

void netSighting(int rssi) {
  portENTER_CRITICAL(&lock);
  if (readingCount == MAX_READINGS) {
    memmove(readings, readings + 1, sizeof(Reading) * (MAX_READINGS - 1));
    readingCount--;
  }
  readings[readingCount++] = {millis(), rssi};
  portEXIT_CRITICAL(&lock);
}

static Report current() {
  portENTER_CRITICAL(&lock);
  Report r = latest;
  portEXIT_CRITICAL(&lock);
  return r;
}

void netResetConfig() {
  Preferences p;
  p.begin("net");
  p.clear();
  p.end();
  ESP.restart();
}

// ---- 設定モード ----

static String escapeHtml(String s) {
  s.replace("&", "&amp;");
  s.replace("<", "&lt;");
  s.replace("\"", "&quot;");
  return s;
}

// 接続コードは「https://サーバー/#合言葉」の形。
static bool parseCode(String code) {
  code.trim();
  int hash = code.indexOf("/#");
  if (!code.startsWith("https://") || hash < 9 || (int)code.length() <= hash + 2) return false;
  server = code.substring(0, hash);
  token = code.substring(hash + 2);
  return true;
}

static void runSetup() {
  status = NetStatus::Setup;
  WiFi.mode(WIFI_AP_STA);
  int n = WiFi.scanNetworks();
  String options;
  for (int i = 0; i < n; i++) {
    if (WiFi.SSID(i).length()) options += "<option value=\"" + escapeHtml(WiFi.SSID(i)) + "\">";
  }
  WiFi.softAP(SETUP_SSID, SETUP_PASS);
  Serial.printf("設定モード: Wi-Fi「%s」につなぎ http://%s を開く\n", SETUP_SSID,
                WiFi.softAPIP().toString().c_str());

  DNSServer dns;
  dns.start(53, "*", WiFi.softAPIP());
  WebServer web(80);
  auto form = [&](const char* message) {
    String h =
        "<!DOCTYPE html><html lang=ja><meta charset=utf-8>"
        "<meta name=viewport content='width=device-width,initial-scale=1'><title>散歩の装置の設定</title>"
        "<style>body{font:17px/1.6 sans-serif;max-width:420px;margin:24px auto;padding:0 20px;color:#20302a}"
        "label{display:block;margin-top:16px}input,button{font:inherit;width:100%;box-sizing:border-box;"
        "padding:12px;border:1px solid #93a39b;border-radius:10px}"
        "button{margin-top:24px;background:#20302a;color:#fff}</style><h1>散歩の装置の設定</h1><p>";
    h += message;
    h += "<form method=post action=/save><label>自宅のWi-Fi名（2.4GHz）<input name=ssid list=l required "
         "autocapitalize=off autocorrect=off></label><datalist id=l>";
    h += options;
    h += "</datalist><label>Wi-Fiのパスワード<input name=pass type=password></label>"
         "<label>接続コード<input name=code required autocapitalize=off autocorrect=off></label>"
         "<button>保存して再起動</button></form></html>";
    web.send(200, "text/html; charset=utf-8", h);
  };
  web.on("/save", HTTP_POST, [&]() {
    if (!web.arg("ssid").length() || !parseCode(web.arg("code"))) {
      return form("接続コードの形が違います。コピーした全体を貼り付けてください。");
    }
    prefs.putString("ssid", web.arg("ssid"));
    prefs.putString("pass", web.arg("pass"));
    prefs.putString("server", server);
    prefs.putString("token", token);
    web.send(200, "text/html; charset=utf-8",
             "<meta charset=utf-8><p>保存しました。装置が再起動します。この画面は閉じてください。");
    delay(1500);
    ESP.restart();
  });
  web.onNotFound([&]() { form("家のWi-Fiと、サーバーへの接続コードを入れてください。"); });
  web.begin();
  for (;;) {
    dns.processNextRequest();
    web.handleClient();
    delay(5);
  }
}

// ---- サーバーとの通信 ----

// 接続のやり直しは電波と時間を使うので、1つの接続を使い回す。
static WiFiClientSecure tls;
static HTTPClient http;

static int post(const String& path, const char* type, const String& body) {
  int code = -1;
  // 使い回した接続が切れていることがあるので、失敗したら一度だけつなぎ直す。
  for (int i = 0; i < 2 && code < 0; i++) {
    bool reused = tls.connected();
    if (!http.begin(tls, server + path)) return -1;
    http.addHeader("Authorization", "Bearer " + token);
    http.addHeader("Content-Type", type);
    code = http.POST(body);
    http.end();
    if (code < 0) tls.stop();
    if (!reused) break;
  }
  return code;
}

static bool sendState(const Report& r) {
  char body[96];
  snprintf(body, sizeof(body), "{\"away\":%s,\"manual\":%s,\"lastSeenSec\":%lu}",
           r.away ? "true" : "false", r.manual ? "true" : "false",
           (unsigned long)((millis() - r.lastSeenAt) / 1000));
  int code = post("/api/device/state", "application/json", body);
  if (code != 200) logLine("state send failed code=%d", code);
  return code == 200;
}

// 成功したら、サーバーが配布している版の番号を返す。失敗は -1。
static int sendLogs() {
  String lines = logTake();
  int latestVersion = -1;
  int code = post(String("/api/device/logs?version=") + FW_VERSION + "&uptime=" + millis(),
                  "text/plain; charset=utf-8", lines);
  if (code == 204) latestVersion = http.header("x-firmware").toInt();
  if (code != 204) {
    logRestore(lines);
    logLine("log send failed code=%d", code);
  }
  return latestVersion;
}

// 判定の状態と電波の強さを送る。アプリで見ている人がいればtrueを返す。
static bool sendLive(const Report& r) {
  Reading copy[MAX_READINGS];
  portENTER_CRITICAL(&lock);
  int n = readingCount;
  memcpy(copy, readings, sizeof(Reading) * n);
  readingCount = 0;
  portEXIT_CRITICAL(&lock);
  uint32_t now = millis();
  char head[256];
  snprintf(head, sizeof(head),
           "{\"version\":%d,\"state\":\"%s\",\"learned\":%s,\"lastSeenMs\":%lu,\"hits\":%d,\"manual\":%s,\"wifiRssi\":%d,"
           "\"rule\":{\"awaySec\":%lu,\"returnHits\":%d,\"returnWindowSec\":%lu},\"seen\":[",
           FW_VERSION, !r.valid ? "unknown" : r.away ? "away" : "home", r.learned ? "true" : "false",
           (unsigned long)(now - r.lastSeenAt), r.hits, r.manual ? "true" : "false", WiFi.RSSI(), (unsigned long)(rule.awayMs / 1000),
           rule.returnHits, (unsigned long)(rule.returnWindowMs / 1000));
  String body = head;
  for (int i = 0; i < n; i++) {
    if (i) body += ',';
    body += "[" + String(now - copy[i].at) + "," + copy[i].rssi + "]";
  }
  body += "]}";
  return post("/api/device/live", "application/json", body) == 204 && http.header("x-watch") == "1";
}

static bool onTrial() {
  esp_ota_img_states_t s;
  return esp_ota_get_state_partition(esp_ota_get_running_partition(), &s) == ESP_OK &&
         s == ESP_OTA_IMG_PENDING_VERIFY;
}

static void updateFirmware(int version) {
  // 失敗した版を何度も試さないよう、始める前に記録する。
  prefs.putInt("tried", version);
  logLine("ota start from=%d to=%d", FW_VERSION, version);
  tls.stop();  // メモリを空ける
  WiFiClientSecure download;
  download.setCACertBundle(CERTS);
  httpUpdate.rebootOnUpdate(false);
  auto result = httpUpdate.update(download, server + "/api/device/firmware", "", [](HTTPClient* http) {
    http->addHeader("Authorization", "Bearer " + token);
  });
  if (result == HTTP_UPDATE_OK) {
    logLine("ota written, rebooting");
    sendLogs();
    ESP.restart();
  }
  logLine("ota failed error=%d %s", httpUpdate.getLastError(), httpUpdate.getLastErrorString().c_str());
}

static void runClient() {
  bool trial = onTrial();
  if (trial) logLine("ota trial version=%d", FW_VERSION);
  else if (prefs.getInt("tried", 0) > FW_VERSION) logLine("ota previous attempt did not stay tried=%d", prefs.getInt("tried", 0));

  tls.setCACertBundle(CERTS);
  http.setReuse(true);
  http.setTimeout(10000);
  http.setConnectTimeout(10000);
  static const char* keep[] = {"x-firmware", "x-watch"};
  http.collectHeaders(keep, 2);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(ssid.c_str(), pass.c_str());

  Report sent{};
  uint32_t stateAt = 0, logAt = 0, liveAt = 0, joinAt = millis();
  bool stateOk = false, wasConnected = false, logTried = false, watched = false;
  for (;; delay(100)) {
    uint32_t now = millis();
    if (restartRequested) {
      if (WiFi.status() == WL_CONNECTED) sendLogs();
      ESP.restart();
    }
    if (trial && now > TRIAL_MS) {
      Serial.println("更新後に通信できないため、前の版に戻します");
      esp_ota_mark_app_invalid_rollback_and_reboot();
    }
    bool connected = WiFi.status() == WL_CONNECTED;
    if (connected != wasConnected) {
      wasConnected = connected;
      if (connected) logLine("wifi up rssi=%d", WiFi.RSSI());
      else logLine("wifi down");
    }
    if (!connected) {
      status = NetStatus::Offline;
      if (now - joinAt > RECONNECT_MS) {
        joinAt = now;
        WiFi.disconnect();
        WiFi.begin(ssid.c_str(), pass.c_str());
      }
      continue;
    }
    joinAt = now;

    Report r = current();
    bool changed = r.valid && (!sent.valid || r.away != sent.away || r.manual != sent.manual);
    uint32_t wait = !stateOk ? RETRY_MS : HEARTBEAT_MS;
    if (r.valid && ((changed && stateOk) || stateAt == 0 || now - stateAt > wait)) {
      stateOk = sendState(r);
      stateAt = millis();
      status = stateOk ? NetStatus::Online : NetStatus::Offline;
      if (stateOk) sent = r;
    }

    if (!logTried || now - logAt > LOG_FLUSH_MS) {
      logTried = true;
      int available = sendLogs();
      logAt = millis();
      if (available >= 0) {
        if (!r.valid) status = NetStatus::Online;
        if (trial) {
          trial = false;
          esp_ota_mark_app_valid_cancel_rollback();
          logLine("ota confirmed version=%d", FW_VERSION);
        }
        if (available > FW_VERSION && available != prefs.getInt("tried", 0)) updateFirmware(available);
      } else if (!r.valid) {
        status = NetStatus::Offline;
      }
    }

    if (millis() - liveAt > (watched ? LIVE_WATCH_MS : LIVE_IDLE_MS)) {
      watched = sendLive(current());
      liveAt = millis();
    }
  }
}

void netBegin(const Rule& r) {
  rule = r;
  prefs.begin("net");
  ssid = prefs.getString("ssid", "");
  pass = prefs.getString("pass", "");
  server = prefs.getString("server", "");
  token = prefs.getString("token", "");
  bool configured = ssid.length() && server.length() && token.length();
  if (!configured) status = NetStatus::Setup;
  TaskFunction_t task = configured ? [](void*) { runClient(); } : [](void*) { runSetup(); };
  xTaskCreatePinnedToCore(task, "net", 12 * 1024, nullptr, 1, nullptr, 0);
}
