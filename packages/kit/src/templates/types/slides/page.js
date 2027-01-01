const stage = document.querySelector(".stage");
const slides = Array.from(stage.querySelectorAll(".slide"));
const previous = document.querySelector("#previous");
const next = document.querySelector("#next");
const counter = document.querySelector("#counter");

let current = 0;
const move = (offset) => show(current + offset);
function show(index) {
  if (index < 0 || index >= slides.length) return;
  current = index;
  for (const [at, slide] of slides.entries()) slide.hidden = at !== current;
  counter.value = `${current + 1} / ${slides.length}`;
  previous.setAttribute("aria-disabled", String(current === 0));
  next.setAttribute("aria-disabled", String(current === slides.length - 1));
}

// Counts the slides there are, and hides all but the first, whatever the HTML says.
move(0);
previous.addEventListener("click", () => move(-1));
next.addEventListener("click", () => move(1));
document.addEventListener("keydown", (event) => {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  // Presentation remotes send Page Up and Page Down.
  const back = event.key === "ArrowLeft" || event.key === "PageUp";
  if (!back && event.key !== "ArrowRight" && event.key !== "PageDown") return;
  event.preventDefault();
  move(back ? -1 : 1);
});

// Someone opened a comment: turn to the slide it's on.
stage.addEventListener("artifacts:show", (event) => show(slides.indexOf(event.target.closest(".slide"))));

let start;
stage.addEventListener("pointerdown", (event) => {
  if (event.isPrimary && event.pointerType === "touch") {
    start = { x: event.clientX, y: event.clientY };
  }
});
stage.addEventListener("pointercancel", () => { start = undefined; });
stage.addEventListener("pointerup", (event) => {
  if (!event.isPrimary || !start) return;
  const x = event.clientX - start.x;
  const y = event.clientY - start.y;
  start = undefined;
  if (Math.abs(x) > 45 && Math.abs(x) > Math.abs(y)) move(x < 0 ? 1 : -1);
});
