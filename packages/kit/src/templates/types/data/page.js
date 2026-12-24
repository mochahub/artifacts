const { weeks, teams } = JSON.parse(document.querySelector("#snapshot").textContent);
const number = new Intl.NumberFormat();
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const total = teams.reduce((sum, team) => sum + team.value, 0);
// The team the headline is about: mark it with "claim" in the snapshot.
const claim = teams.find((team) => team.claim) ?? teams[0];

document.querySelector("#total").textContent = number.format(total);
document.querySelector("#share").textContent = total ? percent.format(claim.value / total) : "—";
if (claim) document.querySelector("#share-label").textContent = `Share sent to ${claim.label}`;

function draw(chart, tag, attributes, value = "") {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, setting] of Object.entries(attributes)) element.setAttribute(name, setting);
  element.textContent = value;
  chart.append(element);
}

const weeklyChart = document.querySelector("#weekly");
const weeklyMax = Math.max(1, ...weeks.map(({ value }) => value));
const points = weeks.map(({ value }, index) => ({
  x: 32 + (266 * index) / Math.max(1, weeks.length - 1),
  y: 141 - (104 * value) / weeklyMax,
}));
draw(weeklyChart, "line", { x1: 8, x2: 322, y1: 141, y2: 141, class: "guide" });
draw(weeklyChart, "polyline", {
  points: points.map(({ x, y }) => `${x},${y}`).join(" "),
  fill: "none",
  stroke: "currentColor",
  "stroke-width": 2,
});
for (const [index, { x, y }] of points.entries()) {
  const { label, value } = weeks[index];
  draw(weeklyChart, "circle", { cx: x, cy: y, r: index === points.length - 1 ? 5 : 3 });
  draw(weeklyChart, "text", { x, y: y - 9, "text-anchor": "middle" }, number.format(value));
  draw(weeklyChart, "text", { x, y: 163, "text-anchor": "middle" }, label);
}

const teamChart = document.querySelector("#teams");
const teamMax = Math.max(1, ...teams.map(({ value }) => value));
// Taller with each team, so none falls off the end.
teamChart.setAttribute("viewBox", `0 0 330 ${45 + 43 * teams.length}`);
draw(teamChart, "line", { x1: 84, x2: 84, y1: 17, y2: 28 + 43 * teams.length, class: "guide" });
for (const [index, team] of teams.entries()) {
  const { label, value } = team;
  const y = 33 + index * 43;
  const width = (200 * value) / teamMax;
  draw(teamChart, "text", { x: 0, y: y + 13 }, label);
  draw(teamChart, "rect", { x: 84, y, width, height: 17, class: team === claim ? "claim" : "other" });
  draw(teamChart, "text", { x: 92 + width, y: y + 13 }, number.format(value));
}

for (const [id, entries] of [["weekly-values", weeks], ["teams-values", teams]]) {
  document.getElementById(id).textContent = entries
    .map(({ label, value }) => `${label}: ${number.format(value)} requests`)
    .join(". ");
}
