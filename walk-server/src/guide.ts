// ホーム画面への追加を説明する、画面写真風の図。
// CSPでstyle属性が使えないので、見た目はSVGの属性とpage.tsのクラスで指定する。

const INK = "#20302a";
const MUTE = "#8b9992";
const PALE = "#e6ebe7";
const MARK = "#ffc94d";

const W = 320;
// 同じidが2つあると、隠れている側の切り抜きが使われて角が欠けるので、図ごとに番号を付ける。
let clipCount = 0;

function screen(height: number, label: string, body: string, edge: "top" | "bottom" | "both"): string {
  // 端末の一部だけを切り取った形にする。edgeは画面の端が見えている側。
  const r = 34;
  const top = edge !== "bottom";
  const bottom = edge !== "top";
  const h = height;
  const path =
    `M1 ${top ? r : 0} ` +
    (top ? `Q1 1 ${r} 1 H${W - r} Q${W - 1} 1 ${W - 1} ${r} ` : `M1 0 V0 M${W - 1} 0 `) +
    (bottom
      ? `V${h - r} Q${W - 1} ${h - 1} ${W - r} ${h - 1} H${r} Q1 ${h - 1} 1 ${h - r} `
      : `V${h} M1 ${h} `) +
    `V${top ? r : 0}`;
  const id = `clip${++clipCount}`;
  const clip =
    (top ? `M0 ${r} Q0 0 ${r} 0 H${W - r} Q${W} 0 ${W} ${r} ` : `M0 0 H${W} `) +
    (bottom ? `V${h - r} Q${W} ${h} ${W - r} ${h} H${r} Q0 ${h} 0 ${h - r} Z` : `V${h} H0 Z`);
  return `<svg viewBox="0 0 ${W} ${h}" role="img" aria-label="${label}"><clipPath id="${id}"><path d="${clip}"/></clipPath><g clip-path="url(#${id})"><rect width="${W}" height="${h}" fill="#fff"/>${body}</g><path d="${path}" fill="none" stroke="${INK}" stroke-width="2"/></svg>`;
}

const text = (x: number, y: number, s: string, o = "") =>
  `<text x="${x}" y="${y}" fill="${INK}" font-size="15" ${o}>${s}</text>`;
const bar = (x: number, y: number, w: number, h = 10) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${PALE}"/>`;
const stroke = (d: string, o = "") =>
  `<path d="${d}" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${o}/>`;

/** 四角から矢印が上へ出る、iPhoneの共有の印。中心が(x, y)。 */
const share = (x: number, y: number) =>
  stroke(`M${x - 4} ${y - 2} H${x - 8} V${y + 10} H${x + 8} V${y - 2} H${x + 4} M${x} ${y + 4} V${y - 11} M${x - 4} ${y - 7} L${x} ${y - 11} L${x + 4} ${y - 7}`);
const plusBox = (x: number, y: number) =>
  `<rect x="${x - 9}" y="${y - 9}" width="18" height="18" rx="4" fill="none" stroke="${INK}" stroke-width="2"/>` +
  stroke(`M${x - 4} ${y} H${x + 4} M${x} ${y - 4} V${y + 4}`);
const dots = (x: number, y: number, vertical: boolean) =>
  [-6, 0, 6]
    .map((d) => `<circle cx="${vertical ? x : x + d}" cy="${vertical ? y + d : y}" r="2" fill="${INK}"/>`)
    .join("");
/** Safariのアドレスバー左にある、ページのメニューの印。 */
const pageMenu = (x: number, y: number) =>
  `<rect x="${x - 8}" y="${y - 9}" width="16" height="11" rx="2" fill="none" stroke="${INK}" stroke-width="2"/>` +
  stroke(`M${x - 8} ${y + 6} H${x + 8} M${x - 8} ${y + 10} H${x + 3}`);
const mark = (x: number, y: number, r = 20) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${MARK}"/>`;

/** サイトのアイコンそのもの。絵を変えたときに図だけ古いまま残らないよう、同じ画像を使う。 */
function appIcon(x: number, y: number, size: number): string {
  const id = `clip${++clipCount}`;
  return `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${size * 0.24}"/></clipPath><image href="/icon-192.png" x="${x}" y="${y}" width="${size}" height="${size}" clip-path="url(#${id})"/>`;
}

interface Row {
  label: string;
  icon?: (x: number, y: number) => string;
  marked?: boolean;
}

/** メニューの一覧。押す行だけ色を付け、関係ない行は灰色の棒にする。 */
function menu(x: number, y: number, w: number, rows: (Row | null)[]): string {
  const rowH = 42;
  const h = rows.length * rowH;
  const inner = rows
    .map((row, i) => {
      const cy = y + i * rowH + rowH / 2;
      const line = i ? `<path d="M${x} ${cy - rowH / 2} H${x + w}" stroke="${PALE}" stroke-width="1"/>` : "";
      if (!row) return line + bar(x + 18, cy - 5, w * 0.45);
      const bg = row.marked
        ? `<rect x="${x + 4}" y="${cy - rowH / 2 + 4}" width="${w - 8}" height="${rowH - 8}" rx="9" fill="${MARK}"/>`
        : "";
      return line + bg + text(x + 18, cy + 5, row.label, `font-weight="700"`) + (row.icon?.(x + w - 26, cy) ?? "");
    })
    .join("");
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#fff" stroke="${MUTE}" stroke-width="1.5"/>${inner}`;
}

/** leftは、文字の左に置く印のための余白。 */
const address = (host: string, x: number, y: number, w: number, left = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="40" rx="20" fill="${PALE}"/>` +
  `<text x="${x + (w + left) / 2}" y="${y + 24}" fill="${INK}" font-size="11.5" text-anchor="middle">${host}</text>`;

function homeScreen(label: string, site: string): string {
  const cells = [0, 1, 2, 3, 4, 5, 6, 7]
    .map((i) => {
      const x = 28 + (i % 4) * 70;
      const y = 30 + Math.floor(i / 4) * 86;
      if (i === 5) {
        return (
          `<rect x="${x - 7}" y="${y - 7}" width="68" height="68" rx="18" fill="none" stroke="${INK}" stroke-width="2" stroke-dasharray="4 4"/>` +
          appIcon(x, y, 54) +
          `<text x="${x + 27}" y="${y + 74}" fill="${INK}" font-size="8.5" font-weight="700" text-anchor="middle">${site}</text>`
        );
      }
      return `<rect x="${x}" y="${y}" width="54" height="54" rx="13" fill="${PALE}"/>` + bar(x + 10, y + 62, 34, 6);
    })
    .join("");
  return screen(210, label, cells, "top");
}

function permission(label: string, deny: string, site: string): string {
  return screen(
    190,
    label,
    bar(24, 16, 150) +
      `<rect x="30" y="40" width="260" height="124" rx="22" fill="#fff" stroke="${MUTE}" stroke-width="1.5"/>` +
      text(W / 2, 74, `「${site}」からの通知`, `font-weight="700" text-anchor="middle"`) +
      bar(90, 88, 140, 8) +
      `<rect x="42" y="114" width="114" height="38" rx="19" fill="${PALE}"/><rect x="164" y="114" width="114" height="38" rx="19" fill="${MARK}"/>` +
      `<text x="99" y="138" fill="${INK}" font-size="14" text-anchor="middle">${deny}</text>` +
      text(221, 138, "許可", `font-weight="700" text-anchor="middle"`),
    "both",
  );
}

const step = (n: number, html: string, figure: string) =>
  `<li><p><span class="n">${n}</span><span>${html}</span></p>${figure}</li>`;

const iosShare = (host: string): Record<"27" | "26" | "18", { html: string; figure: string }> => ({
  "27": {
    html: "アドレスバーの左の印を押して、<b>共有</b>を選びます。",
    figure: screen(
      200,
      "Safariの下のアドレスバー。左の印を押すとメニューに共有がある",
      bar(24, 18, 130) +
        menu(20, 42, 200, [null, { label: "共有", icon: share, marked: true }]) +
        address(host, 20, 142, 214, 38) +
        mark(42, 162, 18) +
        pageMenu(42, 161) +
        `<circle cx="274" cy="162" r="20" fill="${PALE}"/>` +
        stroke("M267 158 h10 v10 h-10 z M271 154 h10 v10"),
      "bottom",
    ),
  },
  "26": {
    html: "右下の<b>…</b>を押して、<b>共有</b>を選びます。",
    figure: screen(
      200,
      "Safariの下のアドレスバー。右下の3つの点を押すとメニューに共有がある",
      bar(24, 18, 90) +
        menu(100, 42, 200, [{ label: "共有", icon: share, marked: true }, null]) +
        `<circle cx="40" cy="162" r="20" fill="${PALE}"/>` +
        stroke("M43 155 L36 162 L43 169") +
        address(host, 70, 142, 180) +
        mark(280, 162) +
        dots(280, 162, false),
      "bottom",
    ),
  },
  "18": {
    html: "画面の下にある<b>共有ボタン</b>を押します。",
    figure: screen(
      170,
      "Safariの下のツールバー。中央に共有ボタンがある",
      bar(24, 18, 180) +
        address(host, 20, 48, 280) +
        stroke("M40 118 L32 126 L40 134 M88 118 L96 126 L88 134", `opacity=".35"`) +
        mark(160, 126) +
        share(160, 127) +
        stroke("M214 117 h20 v18 h-20 z M224 119 v16 M270 119 h12 v12 h-12 z M275 114 h12 v12", `opacity=".35"`),
      "bottom",
    ),
  },
});

/** 集中モードはiPhoneの設定なので、サイトからは越えられない。 */
export const focusNote = (site: string) =>
  `集中モード中は、通知が来ても気づけないことがあります。「設定」→「集中モード」で使っているモードを選び、「アプリ」の「通知を許可」に「${site}」を追加してください。モードごとに必要です。`;

export const iosGuide = (site: string, host: string) => `<div id="guide-ios"><ol class="steps">${step(
  1,
  (["27", "26", "18"] as const).map((v) => `<span data-ios="${v}">${iosShare(host)[v].html}</span>`).join(""),
  (["27", "26", "18"] as const).map((v) => `<div data-ios="${v}">${iosShare(host)[v].figure}</div>`).join("") +
    `<p class="hint">共有が見つからないときは、アドレスバーを長押ししてみてください。</p>`,
)}${step(
  2,
  "<b>ホーム画面に追加</b>を選び、次の画面で<b>追加</b>を押します。",
  screen(
    190,
    "共有メニューの中の、ホーム画面に追加",
    `<rect x="140" y="12" width="40" height="5" rx="2.5" fill="${MUTE}"/>` +
      menu(20, 34, 280, [null, { label: "ホーム画面に追加", icon: plusBox, marked: true }, null]),
    "bottom",
  ) + `<p class="hint">見当たらないときは、下へスクロールするか「その他」を押します。</p>`,
)}${step(
  3,
  "ホーム画面にできた<b>" + site + "</b>を開きます。",
  homeScreen("iPhoneのホーム画面に、電話に犬の足あとが付いたアイコンが追加されている", site),
)}${step(
  4,
  "<b>散歩が始まったら通知を受け取る</b>を押し、確認が出たら<b>許可</b>を押します。",
  permission("通知の確認画面。許可を押す", "許可しない", site),
)}</ol><h3>集中モードを使っている場合</h3><p class="lead">${focusNote(site)}</p></div>`;

const androidInstall = (host: string) => `<h3>ホーム画面にも置く（しなくても通知は届きます）</h3><p class="lead">アイコンからすぐ開けるようになります。</p><ol class="steps">${step(
  1,
  "Chromeの右上にある<b>︙</b>を押します。",
  screen(
    130,
    "Chromeの上のアドレスバー。右端に縦の3つの点がある",
    address(host, 20, 30, 230) + mark(284, 50) + dots(284, 50, true) + bar(24, 92, 180) + bar(24, 112, 120),
    "top",
  ),
)}${step(
  2,
  "<b>ホーム画面に追加</b>を選び、<b>インストール</b>を押します。",
  screen(
    190,
    "Chromeのメニューの中の、ホーム画面に追加",
    bar(24, 40, 50) + menu(90, 24, 214, [null, { label: "ホーム画面に追加", marked: true }, null]),
    "top",
  ) + `<p class="hint">機種によっては「アプリをインストール」と表示されます。</p>`,
)}</ol>`;

export const androidGuide = (site: string, host: string) => `<div id="guide-android" hidden><ol class="steps">${step(
  1,
  "このページをChromeで開き、<b>通知をオンにする</b>を押します。",
  screen(
    130,
    "このページの、通知をオンにするボタン",
    bar(24, 24, 150) +
      `<rect x="20" y="56" width="280" height="48" rx="12" fill="${MARK}"/>` +
      text(W / 2, 85, "通知をオンにする", `font-weight="700" text-anchor="middle"`),
    "bottom",
  ),
)}${step(
  2,
  "確認が出たら<b>許可</b>を押します。これで完了です。",
  permission("通知の確認画面。許可を押す", "ブロック", site),
)}</ol>${androidInstall(host)}</div>`;
