import { useEffect, useState } from "preact/hooks";

const desktop = matchMedia("(min-width: 900px) and (pointer: fine)");

export function useDesktop() {
  const [matches, setMatches] = useState(desktop.matches);
  useEffect(() => {
    const update = () => setMatches(desktop.matches);
    desktop.addEventListener("change", update);
    update();
    return () => desktop.removeEventListener("change", update);
  }, []);
  return matches;
}
