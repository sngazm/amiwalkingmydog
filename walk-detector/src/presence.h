// Tileの受信状況から「在宅 / 散歩中」を決めるロジック。Arduinoに依存しない。
#pragma once
#include <stdint.h>

enum class WalkState { Unknown, Home, Walking };
enum class WalkEvent { None, Left, Returned };

class Presence {
 public:
  Presence(uint32_t awayMs, uint8_t returnHits, uint32_t returnWindowMs, uint32_t manualMs)
      : awayMs_(awayMs), returnHits_(returnHits), returnWindowMs_(returnWindowMs), manualMs_(manualMs) {}

  // 起動時とTile登録時に呼ぶ。
  void reset(uint32_t now) {
    state_ = WalkState::Unknown;
    hold_ = false;
    hits_ = 0;
    lastSeen_ = now;
  }

  // 登録したTileを受信するたびに呼ぶ。
  WalkEvent seen(uint32_t now) {
    if (hits_ == 0 || now - firstHit_ > returnWindowMs_) {
      firstHit_ = now;
      hits_ = 0;
    }
    if (hits_ < 255) hits_++;
    lastSeen_ = now;
    if (state_ == WalkState::Home) {
      hold_ = false;
      return WalkEvent::None;
    }
    // 手動で「散歩中」にした直後は、Tileが一度離れるまで在宅に戻さない。
    // 出かけないまま時間がたったら在宅に戻す。戻さないと、次の本当の出発に気づけない。
    if (hold_ && now - toggledAt_ >= manualMs_) hold_ = false;
    if (hold_ || hits_ < returnHits_) return WalkEvent::None;
    bool wasWalking = state_ == WalkState::Walking;
    state_ = WalkState::Home;
    return wasWalking ? WalkEvent::Returned : WalkEvent::None;
  }

  // 受信が途切れ、出発と判定する時間になったか。
  bool leaving(uint32_t now) const { return state_ == WalkState::Home && !hold_ && now - lastSeen_ >= awayMs_; }

  // 定期的に呼ぶ。successorNear は、Tileの新しい番号らしいものが近くから届いているか。その間は出発にしない。
  WalkEvent tick(uint32_t now, bool successorNear = false) {
    if (now - lastSeen_ < awayMs_) return WalkEvent::None;
    if (successorNear && state_ == WalkState::Home) return WalkEvent::None;
    hits_ = 0;
    if (state_ == WalkState::Walking) {
      hold_ = false;
      return WalkEvent::None;
    }
    // 手動で「在宅」にした後は、Tileをもう一度受信するまで散歩中にしない。
    if (hold_) return WalkEvent::None;
    bool wasHome = state_ == WalkState::Home;
    state_ = WalkState::Walking;
    return wasHome ? WalkEvent::Left : WalkEvent::None;
  }

  // ボタンによる手動切り替え。
  WalkEvent toggle(uint32_t now) {
    hold_ = true;
    toggledAt_ = now;
    hits_ = 0;
    if (state_ == WalkState::Walking) {
      state_ = WalkState::Home;
      return WalkEvent::Returned;
    }
    state_ = WalkState::Walking;
    return WalkEvent::Left;
  }

  WalkState state() const { return state_; }
  // 帰宅の判定に使う、数え途中の受信回数。
  uint8_t hits(uint32_t now) const { return now - firstHit_ > returnWindowMs_ ? 0 : hits_; }
  uint32_t lastSeenAgo(uint32_t now) const { return now - lastSeen_; }

 private:
  uint32_t awayMs_;
  uint8_t returnHits_;
  uint32_t returnWindowMs_;
  uint32_t manualMs_;
  WalkState state_ = WalkState::Unknown;
  bool hold_ = false;
  uint32_t toggledAt_ = 0;
  uint8_t hits_ = 0;
  uint32_t firstHit_ = 0;
  uint32_t lastSeen_ = 0;
};
