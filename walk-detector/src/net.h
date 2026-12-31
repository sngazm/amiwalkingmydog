// Wi-Fi、サーバーとの通信、無線でのプログラム更新。専用のタスクで動く。
#pragma once
#include <stdint.h>

struct Report {
  bool valid;  // 在宅か不在かが決まっているか
  bool away;
  bool manual;
  uint32_t lastSeenAt;  // millis()
  bool learned;         // Tileを登録済みか
  uint8_t hits;         // 帰宅の判定に使う、数え途中の受信回数
};

// 判定の基準。アプリに表示するために送る。
struct Rule {
  uint32_t awayMs;
  uint8_t returnHits;
  uint32_t returnWindowMs;
};

enum class NetStatus { Setup, Offline, Online };

void netBegin(const Rule& rule);
// 最新の状態を渡す。前回から変わっていればすぐに送信される。
void netUpdate(const Report& r);
// 登録したTileを受信するたびに、電波の強さを渡す。
void netSighting(int rssi);
// Wi-Fiなどの設定を消して再起動し、設定モードに入る。
void netResetConfig();
// たまったログを送ってから再起動する。
void netRestart();
NetStatus netStatus();
