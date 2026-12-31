import { readFileSync } from "node:fs";
const { ADMIN_TOKEN } = JSON.parse(readFileSync(new URL("./secrets.json", import.meta.url)));
const url = process.env.SANPO_URL ?? "http://localhost:8787";
const show = (l) => console.log(new Date(l.at).toLocaleTimeString("ja-JP"), l.line);
let after = 0, started = false, recent = [];
for (;;) {
  try {
    const r = await fetch(`${url}/api/admin/logs?after=${after}`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rows = await r.json();
    if (rows.length) after = rows.at(-1).id;
    if (started) rows.forEach(show);
    else {
      recent = [...recent, ...rows].slice(-30);
      if (rows.length === 5000) continue;
      recent.forEach(show);
      started = true;
    }
  } catch (e) { console.error("取得できませんでした:", e.message); }
  await new Promise((ok) => setTimeout(ok, 10000));
}
