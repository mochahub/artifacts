import { data } from "./vendor/artifacts-kit/data.js";

const columns = ["Request", "Team", "Subject", "Status", "Owner", "Received", "Review by", "Channel", "Priority", "Notes"];
const columnRow = document.querySelector("#columns");
const rows = document.querySelector("#rows");
const status = document.querySelector("#status");
const retry = document.querySelector("#retry");
const startingCells = JSON.parse(document.querySelector("#starting-cells")?.textContent ?? "{}");
const wide = new Set(["Subject", "Notes"]);
const grid = [];
const pending = new Map();
let saving = false;
let preview = false;
let loaded = false;

function header(row, label, scope) {
  const cell = document.createElement("th");
  cell.textContent = label;
  cell.scope = scope;
  row.append(cell);
  return cell;
}

for (const [column, name] of columns.entries()) {
  header(columnRow, name, "col").classList.toggle("numeric", column === 0);
}

function addRow() {
  const row = grid.length;
  const tr = rows.insertRow();
  header(tr, String(row + 1), "row");
  grid.push(columns.map((name, column) => {
    const key = String.fromCharCode(97 + column) + (row + 1);
    const cell = tr.insertCell();
    cell.dataset.anchor = `cell-${key}`;
    const input = document.createElement("input");
    input.readOnly = true;
    input.maxLength = 160;
    input.setAttribute("aria-label", `${name}, row ${row + 1}`);
    if (column === 0) {
      input.inputMode = "numeric";
      input.className = "numeric";
    }
    if (wide.has(name)) input.className = "wide";
    input.addEventListener("keydown", (event) => navigate(event, row, column));
    input.addEventListener("change", () => {
      if (preview) return;
      pending.set(key, input.value);
      void save();
    });
    cell.append(input);
    return { input, key };
  }));
}

/** At least 20 rows, and enough for every cell there is. */
function fitRows(cells) {
  const last = Math.max(20, ...Object.keys(cells).map((key) => Number(key.slice(1)) || 0));
  while (grid.length < last) addRow();
}
fitRows(startingCells);

function navigate(event, row, column) {
  if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const { key, target } = event;
  const up = key === "ArrowUp";
  const down = key === "ArrowDown" || key === "Enter";
  const left = key === "ArrowLeft" && target.selectionEnd === 0;
  const right = key === "ArrowRight" && target.selectionStart === target.value.length;
  if (!up && !down && !left && !right) return;
  event.preventDefault();
  const next = grid[row + Number(down) - Number(up)]?.[column + Number(right) - Number(left)];
  if (next) next.input.focus();
  else if (key === "Enter") target.blur();
}

function readCells(value) {
  if (value == null) return startingCells;
  if (value.schema !== 1 || !value.cells || typeof value.cells !== "object") {
    throw new Error("Unsupported sheet data");
  }
  return value.cells;
}

async function save() {
  if (saving) return;
  saving = true;
  status.textContent = "Saving…";
  retry.hidden = true;
  try {
    while (pending.size) {
      const updates = new Map(pending);
      await data.shared.update("intake-sheet", (current) => ({
        schema: 1,
        cells: { ...readCells(current), ...Object.fromEntries(updates) },
      }));
      for (const [key, value] of updates) {
        if (pending.get(key) === value) pending.delete(key);
      }
    }
    status.textContent = "Saved";
  } catch {
    status.textContent = "Couldn’t save changes.";
    retry.hidden = false;
  } finally {
    saving = false;
  }
}

retry.addEventListener("click", () => void (loaded ? save() : load()));

async function load() {
  if (window === window.parent && !globalThis.__ARTIFACTS_FIXTURES__) {
    status.textContent = "Open this sheet in the viewer to edit it.";
    return;
  }
  status.textContent = "Loading sheet…";
  retry.hidden = true;
  try {
    const [entry, viewer] = await Promise.all([data.shared.get("intake-sheet"), data.whoami()]);
    const cells = readCells(entry?.value);
    fitRows(cells);
    preview = viewer.kind === "preview";
    for (const { input, key } of grid.flat()) {
      input.value = cells[key] ?? "";
      input.readOnly = !viewer.canWrite && !preview;
    }
    status.textContent = preview ? "Preview edits are temporary." : viewer.canWrite ? "Ready to edit" : "View only";
    if (!viewer.canWrite && !preview) {
      document.querySelector("#instructions").textContent = "You can read this sheet, but not change it.";
    }
    loaded = true;
  } catch {
    status.textContent = "Couldn’t load the sheet.";
    retry.hidden = false;
  }
}

void load();
