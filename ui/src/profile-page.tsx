import { ToggleGroup } from "radix-ui";
import { S } from "../../src/strings";
import { Card } from "./components/ui/card";
import { useTheme } from "./lib/theme";
import { Hint } from "./shared";

export function ProfilePage() {
  const [theme, setTheme] = useTheme();
  return <>
    <h1>{S.profile.open}</h1>
    <Hint>{S.profile.comingSoon}</Hint>
    <Card className="gap-4 p-5">
      <h2 id="profile-theme-title">{S.theme.label}</h2>
      <ToggleGroup.Root type="single" value={theme}
        onValueChange={(value) => {
          if (value === "auto" || value === "light" || value === "dark") setTheme(value);
        }}
        className="segmented-switch self-start" aria-labelledby="profile-theme-title">
        {(["auto", "light", "dark"] as const).map((value) => (
          <ToggleGroup.Item key={value} value={value}>{S.theme[value]}</ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
    </Card>
  </>;
}
