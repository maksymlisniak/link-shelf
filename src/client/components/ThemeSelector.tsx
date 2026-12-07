import { useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

type Theme = "system" | "light" | "dark";

function savedTheme(): Theme {
  try {
    const saved = localStorage.getItem("link-shelf-theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

const ThemeSelector = () => {
  const [theme, setTheme] = useState<Theme>(savedTheme);

  const changeTheme = (value: Theme) => {
    setTheme(value);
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

  return (
    <div
      role="group"
      aria-label="Theme"
      className="flex shrink-0 items-center rounded-full bg-base-200 p-1"
    >
      {(
        [
          ["light", "Light theme", Sun],
          ["dark", "Dark theme", Moon],
          ["system", "System theme", Monitor],
        ] as const
      ).map(([value, label, Icon]) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          aria-pressed={theme === value}
          onClick={() => changeTheme(value)}
          className={`btn btn-circle btn-ghost btn-sm ${theme === value ? "bg-base-100 shadow-sm" : "text-base-content/60"}`}
        >
          <Icon aria-hidden="true" size={16} />
        </button>
      ))}
    </div>
  );
};

export default ThemeSelector;
