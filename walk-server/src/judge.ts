/**
 * 本人の散歩かどうかの判定。
 * Tileが家を出た時刻と、本人のiPhoneが家を出た時刻がほぼ同じなら本人の散歩とみなす。
 * 両方が不在というだけでは、本人の外出中に家族が散歩した場合を区別できない。
 */

/** iPhoneが先に出たとみなせる限度。通勤の直後に家族が散歩へ出る場合を除くため短くする。 */
export const OWNER_EARLIER_MS = 3 * 60 * 1000;
/** iPhoneの外出検知は家から離れてから届くため、遅れは長めに許す。 */
export const OWNER_LATER_MS = 10 * 60 * 1000;

export function leftTogether(tileLeftAt: number, ownerLeftAt: number): boolean {
  const lag = ownerLeftAt - tileLeftAt;
  return lag >= -OWNER_EARLIER_MS && lag <= OWNER_LATER_MS;
}

/**
 * iPhoneのそばにTileがあると分かっているとき、Atomへの受信がこれだけ途切れたら出発とみなす。
 * 家にいても1〜2分の途切れはよくあり、Tileの番号が変わるときも1分ほど途切れる。
 */
export const NEAR_AWAY_MS = 2 * 60 * 1000;
/** Tileの最後の受信と、iPhoneの家のWi-Fiが切れた時刻の差がこれ以内なら、一緒に出たとみなす。 */
export const NEAR_MATCH_MS = 90 * 1000;
/** iPhoneからの「Tileがそばにある」を信じる時間。 */
export const NEAR_KEEP_MS = 10 * 60 * 1000;

/** Atomの出発の判定 (5分) を待たずに、本人がTileを持って出たと言えるか。 */
export function leftWithTile(now: number, tileSeenAt: number, wifiLostAt: number, nearAt: number): boolean {
  return (
    now - tileSeenAt >= NEAR_AWAY_MS && Math.abs(tileSeenAt - wifiLostAt) <= NEAR_MATCH_MS && now - nearAt <= NEAR_KEEP_MS
  );
}
