let latest: Promise<unknown> | null = null;

/** Says on the root that the page on screen is about to give way to another (artifact-shell.css). */
export function showOpening(work: Promise<unknown>) {
  latest = work;
  document.documentElement.dataset.opening = "";
  const done = () => {
    if (latest === work) stopOpening();
  };
  work.then(done, done);
}

export function stopOpening() {
  latest = null;
  delete document.documentElement.dataset.opening;
}
