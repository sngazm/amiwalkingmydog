// 散歩検知 (M5Stack Atom S3 Lite)
// ボタン: 短押し=手動で出発/帰宅  3秒長押し=Tileを登録  10秒長押し=Wi-Fiの設定をやり直す
// LED: 水色=設定モード 紫=Tile未登録 青点滅=Tile登録中 白=判定中 緑=Tileが家にある 橙=Tileが外
//      赤が一瞬混ざる=サーバーと通信できていない
#include <Arduino.h>
#include <BLEDevice.h>
#include <BLEScan.h>
#include <Preferences.h>
#include <esp_system.h>

#include <atomic>

#include "log.h"
#include "net.h"
#include "presence.h"
#include "successor.h"

constexpr int PIN_BUTTON = 41;
constexpr int PIN_LED = 35;
constexpr uint32_t AWAY_MS = 5 * 60 * 1000;  // この時間受信が途切れたら出発
constexpr uint8_t RETURN_HITS = 3;           // この回数受信したら帰宅
constexpr uint32_t RETURN_WINDOW_MS = 30 * 1000;
constexpr uint32_t MANUAL_MS = 10 * 60 * 1000;  // ボタンで出発にしてもTileが家にあり続けたら在宅に戻す
constexpr uint32_t LEARN_MS = 10 * 1000;
constexpr uint32_t LEARN_PRESS_MS = 3000;
constexpr uint32_t RESET_PRESS_MS = 10000;
constexpr uint32_t SCAN_SEC = 5;
constexpr uint32_t SCAN_STUCK_MS = 60 * 1000;
constexpr uint32_t SUMMARY_MS = 60 * 1000;

struct Sighting {
  char mac[18];
  int rssi;
};

// 1分ごとに1行のログへまとめる受信状況。
struct Summary {
  uint32_t hits = 0;
  int rssiMin = 0, rssiMax = -999, rssiSum = 0;
  uint32_t others = 0;  // 登録したもの以外のTile
  uint32_t scans = 0;
  uint32_t longestGap = 0;
};

static QueueHandle_t sightings;
static volatile bool scanDone = true;
// Tile以外も含む、受信したBluetooth機器ののべ数。0が続けば受信自体が止まっている。
static std::atomic<uint32_t> heard{0};
static Preferences prefs;
static Presence presence(AWAY_MS, RETURN_HITS, RETURN_WINDOW_MS, MANUAL_MS);
static Successor successor;
static String tileMac;
static bool manualWalk = false;
static bool learning = false;
static uint32_t learnStart = 0;
static Sighting best;
static Summary summary;

static void led(uint8_t r, uint8_t g, uint8_t b) { neopixelWrite(PIN_LED, r, g, b); }

static bool isTile(BLEAdvertisedDevice& d) {
  static BLEUUID tile((uint16_t)0xFEED);
  if (d.haveServiceUUID() && d.isAdvertisingService(tile)) return true;
  for (int i = 0; i < d.getServiceDataUUIDCount(); i++) {
    if (d.getServiceDataUUID(i).equals(tile)) return true;
  }
  return false;
}

class ScanCallbacks : public BLEAdvertisedDeviceCallbacks {
  void onResult(BLEAdvertisedDevice d) override {
    heard++;
    if (!isTile(d)) return;
    Sighting s{};
    strlcpy(s.mac, d.getAddress().toString().c_str(), sizeof(s.mac));
    s.rssi = d.getRSSI();
    xQueueSend(sightings, &s, 0);
  }
};

static void onScanDone(BLEScanResults) { scanDone = true; }

static void onEvent(WalkEvent e, const char* cause) {
  if (e == WalkEvent::None) return;
  manualWalk = e == WalkEvent::Left && !strcmp(cause, "button");
  logLine("event %s cause=%s tile_seen_ago=%lus", e == WalkEvent::Left ? "left" : "returned", cause,
       (unsigned long)(presence.lastSeenAgo(millis()) / 1000));
}

static void startLearning() {
  learning = true;
  learnStart = millis();
  best = Sighting{};
  best.rssi = -999;
  logLine("learn start");
}

static void finishLearning() {
  learning = false;
  if (best.mac[0] == 0) {
    logLine("learn failed: no tile");
    return;
  }
  tileMac = best.mac;
  prefs.putString("mac", tileMac);
  successor.begin(millis());
  manualWalk = false;
  presence.reset(millis());
  logLine("learn done mac=%s rssi=%d", best.mac, best.rssi);
}

static void handleButton() {
  static bool raw = false, down = false, longDone = false;
  static uint32_t changedAt = 0, downAt = 0;
  uint32_t now = millis();
  bool r = digitalRead(PIN_BUTTON) == LOW;
  if (r != raw) {
    raw = r;
    changedAt = now;
  }
  if (raw != down && now - changedAt > 30) {
    down = raw;
    if (down) {
      downAt = now;
      longDone = false;
    } else if (!longDone && !learning && tileMac.length()) {
      onEvent(presence.toggle(millis()), "button");
    }
  }
  if (down && !longDone && !learning && now - downAt > LEARN_PRESS_MS) {
    longDone = true;
    startLearning();
  }
  if (down && now - downAt > RESET_PRESS_MS) netResetConfig();
}

static void updateLed() {
  static uint32_t last = 0;
  uint32_t now = millis();
  if (now - last < 100) return;
  last = now;
  if (learning) return led(0, 0, (now / 300) % 2 ? 40 : 0);
  if (netStatus() == NetStatus::Setup) return led(0, 20, 20);
  if (netStatus() == NetStatus::Offline && now % 3000 < 200) return led(40, 0, 0);
  if (!tileMac.length()) return led(20, 0, 20);
  switch (presence.state()) {
    case WalkState::Home: return led(0, 20, 0);
    case WalkState::Walking: return led(40, 12, 0);
    default: return led(12, 12, 12);
  }
}

static void logSummary() {
  static uint32_t last = 0;
  if (millis() - last < SUMMARY_MS) return;
  last = millis();
  static const char* names[] = {"unknown", "home", "away"};
  logLine("scan state=%s hits=%lu rssi=%d/%d/%d gap=%lus others=%lu heard=%lu scans=%lu heap=%lu min=%lu",
       names[(int)presence.state()], (unsigned long)summary.hits, summary.hits ? summary.rssiMin : 0,
       summary.hits ? summary.rssiSum / (int)summary.hits : 0, summary.hits ? summary.rssiMax : 0,
       (unsigned long)(max(summary.longestGap, presence.lastSeenAgo(millis())) / 1000),
       (unsigned long)summary.others, (unsigned long)heard.exchange(0),
       (unsigned long)summary.scans, (unsigned long)ESP.getFreeHeap(),
       (unsigned long)ESP.getMinFreeHeap());
  summary = Summary{};
}

// Tileの番号が変わっていれば、新しい番号に乗り換える。
static bool followTile(const Sighting& s) {
  if (learning || !tileMac.length()) return false;
  uint32_t now = millis();
  if (!successor.other(now, s.mac, s.rssi)) return false;
  logLine("tile changed from=%s to=%s rssi=%d tile_seen_ago=%lus", tileMac.c_str(), s.mac, s.rssi,
          (unsigned long)(presence.lastSeenAgo(now) / 1000));
  tileMac = s.mac;
  prefs.putString("mac", tileMac);
  return true;
}

// 出発と判定するはずのところで、新しい番号らしい電波が近くにあるため待っているか。
static bool holdLeft(uint32_t now) {
  static bool held = false;
  bool hold = presence.leaving(now) && successor.pending(now);
  if (hold && !held) logLine("left held: new tile number nearby tile_seen_ago=%lus", (unsigned long)(presence.lastSeenAgo(now) / 1000));
  held = hold;
  return hold;
}

static void onSighting(const Sighting& s) {
  if (learning && s.rssi > best.rssi) best = s;
  if (tileMac != s.mac && !followTile(s)) {
    summary.others++;
    return;
  }
  uint32_t now = millis();
  successor.registered(now);
  summary.longestGap = max(summary.longestGap, presence.lastSeenAgo(now));
  summary.hits++;
  netSighting(s.rssi);
  summary.rssiSum += s.rssi;
  summary.rssiMin = min(summary.rssiMin, s.rssi);
  summary.rssiMax = max(summary.rssiMax, s.rssi);
  if (!learning) onEvent(presence.seen(now), "tile");
}

void setup() {
  Serial.begin(115200);
  logBegin();
  logLine("boot version=%d reset_reason=%d", FW_VERSION, (int)esp_reset_reason());
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  sightings = xQueueCreate(32, sizeof(Sighting));
  prefs.begin("walk");
  tileMac = prefs.getString("mac", "");
  presence.reset(millis());
  successor.begin(millis());
  logLine("tile registered mac=%s", tileMac.c_str());

  BLEDevice::init("");
  BLEScan* scan = BLEDevice::getScan();
  scan->setAdvertisedDeviceCallbacks(new ScanCallbacks());
  scan->setActiveScan(false);
  // Wi-Fiとアンテナを共用するので、半分の時間はWi-Fiに譲る。
  scan->setInterval(100);
  scan->setWindow(50);
  netBegin({AWAY_MS, RETURN_HITS, RETURN_WINDOW_MS});
}

void loop() {
  static uint32_t scanStartedAt = 0;
  if (scanDone) {
    scanDone = false;
    scanStartedAt = millis();
    summary.scans++;
    BLEDevice::getScan()->clearResults();
    if (!BLEDevice::getScan()->start(SCAN_SEC, onScanDone, false)) {
      scanDone = true;
      logLine("scan start failed");
      delay(1000);
    }
  }

  // 5秒で終わるはずの受信が終わらなければ、Bluetoothが固まっているので再起動する。
  static bool stuck = false;
  if (!stuck && millis() - scanStartedAt > SCAN_STUCK_MS) {
    stuck = true;
    logLine("scan stuck, restarting");
    netRestart();
  }

  Sighting s;
  while (xQueueReceive(sightings, &s, 0)) onSighting(s);

  if (learning && millis() - learnStart > LEARN_MS) finishLearning();
  if (tileMac.length() && !learning) {
    uint32_t now = millis();
    onEvent(presence.tick(now, holdLeft(now)), "tile");
  }
  handleButton();
  netUpdate({tileMac.length() && presence.state() != WalkState::Unknown,
             presence.state() == WalkState::Walking, manualWalk,
             millis() - presence.lastSeenAgo(millis()), tileMac.length() > 0,
             presence.hits(millis())});
  logSummary();
  updateLed();
  delay(10);
}
