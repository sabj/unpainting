// Screenshots of the 0.6 Graphs page panels for the bench README (the same charts as Studio and Pages).
//   node scripts/readme/shoot-graphs.mjs   (needs playwright; writes docs/img/bench-06-<panel>.png)
import { chromium } from "playwright";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const page_ = "file://" + path.join(repo, "demos/bench-06/graphs.html");
const shots = [   // [file, hash view, chart id, its heading's parent level]
  ["leaderboard", "lvl=L4", "chLeaderboard"],
  ["pareto", "lvl=L4", "chPareto"],
  ["levels", "lvl=all", "chTrajL"],
  ["effort", "lvl=L4", "chTrajE"],
];
const browser = await chromium.launch({ channel: "chrome" });   // the installed Chrome
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
for (const [name, view, id] of shots) {
  await page.goto(`${page_}#ds=0.6&slice=core&${view}&open=1`);
  await page.waitForSelector(`#${id} svg`, { timeout: 20000 });
  // the page's sticky header and controls would sit on top of a scrolled chart
  await page.evaluate(() => document.querySelectorAll("*").forEach((el) => {
    const pos = getComputedStyle(el).position;
    if (pos === "sticky" || pos === "fixed") el.style.position = "static";
  }));
  // the chart with its own heading: the nearest block holding both
  const box = await page.evaluate((id) => {
    const el = document.getElementById(id);
    const holder = el.parentElement;
    holder.scrollIntoView();
    const r = holder.getBoundingClientRect();
    return { x: r.x, y: r.y + window.scrollY, width: r.width, height: r.height };
  }, id);
  await page.screenshot({ path: path.join(repo, `docs/img/bench-06-${name}.png`), fullPage: true,
    clip: { x: box.x - 8, y: box.y, width: box.width + 16, height: box.height + 8 } });
  console.log("wrote", `docs/img/bench-06-${name}.png`);
}
await browser.close();
