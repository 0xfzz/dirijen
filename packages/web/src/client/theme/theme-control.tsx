// One host-owned theme control for the shell header: the reference's
// ThemeControl, vendored unchanged apart from the import specifiers.
import { useState, type ReactNode } from "react";
import { Monitor, Moon, Sun } from "@phosphor-icons/react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { setThemePreference, storedThemePreference, type ThemePreference } from "./index.ts";

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

// The protected e2e hook is a legacy class, which shadcn's lint will not
// allow on a host Button; a native trigger with the same ghost/icon tokens
// keeps both the hook and one visual vocabulary.
const THEME_BUTTON_CLASS = "app-theme-toggle inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function themeIcon(preference: ThemePreference): ReactNode {
  if (preference === "light") return <Sun aria-hidden="true" />;
  if (preference === "dark") return <Moon aria-hidden="true" />;
  return <Monitor aria-hidden="true" />;
}

/**
 * One host-owned theme control for the shell header. System is a first-class
 * choice that clears storage.
 */
export function ThemeControl() {
  const [preference, setPreference] = useState<ThemePreference>(
    () => storedThemePreference() ?? "system",
  );

  const choose = (next: ThemePreference): void => {
    setThemePreference(next);
    setPreference(next);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={THEME_BUTTON_CLASS}
          aria-label={`Theme: ${preference}`}
          title={`Theme: ${preference}`}
        >
          {themeIcon(preference)}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {THEME_OPTIONS.map((option) => (
          <DropdownMenuItem key={option.value} onSelect={() => choose(option.value)}>
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}