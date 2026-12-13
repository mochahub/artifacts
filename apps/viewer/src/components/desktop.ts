import { useEffect, useState } from "preact/hooks";

const mediaHook = (query: string) => {
  const media = matchMedia(query);
  return () => {
    const [matches, setMatches] = useState(media.matches);
    useEffect(() => {
      const update = () => setMatches(media.matches);
      media.addEventListener("change", update);
      update();
      return () => media.removeEventListener("change", update);
    }, []);
    return matches;
  };
};

export const useDesktop = mediaHook("(min-width: 900px) and (pointer: fine)");

/** Wide enough for the rail to sit beside the page, whatever points at it (shell.css draws it there). */
export const useRailWidth = mediaHook("(min-width: 900px)");
