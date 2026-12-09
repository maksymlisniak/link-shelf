import { useEffect, useState } from "react";

type Theme = "system" | "light" | "dark";

function savedTheme(): Theme {
  try {
    const saved = localStorage.getItem("link-shelf-theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  useEffect(() => {
    const sync = (event: Event) =>
      setTheme((event as CustomEvent<Theme>).detail);
    window.addEventListener("linkshelf-theme-change", sync);
    return () => window.removeEventListener("linkshelf-theme-change", sync);
  }, []);
  const changeTheme = (value: Theme) => {
    setTheme(value);
    window.dispatchEvent(
      new window.CustomEvent("linkshelf-theme-change", { detail: value }),
    );
    if (value === "system") delete document.documentElement.dataset.theme;
    else
      document.documentElement.dataset.theme =
        value === "light" ? "bumblebee" : "dark";
    try {
      localStorage.setItem("link-shelf-theme", value);
    } catch {
      /* The theme still applies for this visit. */
    }
  };
  return { theme, changeTheme };
}
