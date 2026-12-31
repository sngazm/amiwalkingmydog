// 番号(アドレス)が変わったTileを見つけ直すロジック。Arduinoに依存しない。
//
// 2026-12-28の夜から、犬のTileは番号を数十分ごとに変える (実測では15分の倍数)。
// 変わると、登録した番号が消え、入れ替わりに知らない番号が現れる。散歩中にも変わるので、帰宅したTileも知らない番号になる。
// そこで、登録した番号が消えたあとに現れ、しばらく続けて受信できた番号へ乗り換える。
// 登録した番号と同時に受信できていた番号は、別のTileなので選ばない。
#pragma once
#include <stdint.h>
#include <string.h>

class Successor {
 public:
  static constexpr int MAC_LEN = 18;
  static constexpr uint32_t RUN_GAP_MS = 4 * 60 * 1000;  // これより長く途切れたら、数え直す
  static constexpr uint32_t OVERLAP_MS = 30 * 1000;      // これより長く登録した番号と重なれば別のTile
  static constexpr uint32_t RUN_MS = 60 * 1000;          // 通りかかったTileと区別するための、受信を続ける時間
  static constexpr uint16_t RUN_HITS = 6;
  static constexpr int MIN_RSSI = -80;                   // 平均がこれより弱ければ家の外とみなす

  static constexpr uint32_t PENDING_MS = 2 * 60 * 1000;  // 候補の受信がこれより途切れたら、もう近くにないとみなす
  static constexpr uint16_t PENDING_HITS = 2;

  // 起動時、登録時、乗り換えたときに呼ぶ。
  void begin(uint32_t now) {
    memset(entries_, 0, sizeof(entries_));
    lastSeen_ = now;
  }

  // 登録した番号を受信するたびに呼ぶ。
  void registered(uint32_t now) { lastSeen_ = now; }

  // ほかの番号を受信するたびに呼ぶ。trueなら、その番号へ乗り換える。
  bool other(uint32_t now, const char* mac, int rssi) {
    Entry& e = find(now, mac);
    if (e.hits == 0 || now - e.last > RUN_GAP_MS) {
      e.first = now;
      e.hits = 0;
      e.sum = 0;
    }
    e.last = now;
    if (e.hits < 60000) {
      e.hits++;
      e.sum += rssi;
    }
    if (!candidate(e) || e.last - e.first < RUN_MS || e.hits < RUN_HITS) return false;
    begin(now);
    return true;
  }

  // 乗り換えるにはまだ足りないが、新しい番号らしいものが近くから届いているか。
  bool pending(uint32_t now) const {
    for (const Entry& e : entries_) {
      if (e.hits >= PENDING_HITS && now - e.last < PENDING_MS && candidate(e)) return true;
    }
    return false;
  }

 private:
  struct Entry {
    char mac[MAC_LEN];
    uint32_t first, last;
    uint16_t hits;
    int32_t sum;
  };

  // 登録した番号が消えたあとに現れ、家の中と言える強さで届いているか。
  bool candidate(const Entry& e) const {
    // 桁あふれしても正しいよう、差を符号付きで見る。
    return (int32_t)(e.first - lastSeen_) >= -(int32_t)OVERLAP_MS && e.sum / (int32_t)e.hits >= MIN_RSSI;
  }

  // 空きがなければ、いちばん長く受信していないものを捨てる。
  Entry& find(uint32_t now, const char* mac) {
    Entry* oldest = &entries_[0];
    for (Entry& e : entries_) {
      if (e.hits && !strcmp(e.mac, mac)) return e;
      if (!oldest->hits) continue;
      if (!e.hits || now - e.last > now - oldest->last) oldest = &e;
    }
    memset(oldest, 0, sizeof(Entry));
    strncpy(oldest->mac, mac, MAC_LEN - 1);
    return *oldest;
  }

  Entry entries_[8] = {};
  uint32_t lastSeen_ = 0;
};
