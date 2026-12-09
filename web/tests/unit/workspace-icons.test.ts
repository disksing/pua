import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE_ICON, WORKSPACE_ICONS, workspaceIconOption } from "../../src/models/workspace-icons";

describe("workspace icons", () => {
  it("offers the PUA default followed by the sixteen scene icons", () => {
    expect(WORKSPACE_ICONS[0]).toBe(DEFAULT_WORKSPACE_ICON);
    expect(DEFAULT_WORKSPACE_ICON).toEqual({ id: "", label: "PUA default", src: "/workspace-icons/pua.png" });
    const scenes = WORKSPACE_ICONS.slice(1);
    expect(scenes).toHaveLength(16);
    scenes.forEach((scene, index) => {
      const number = String(index + 1).padStart(2, "0");
      expect(scene.src).toBe(`/workspace-icons/${number}-${scene.id}.png`);
      expect(workspaceIconOption({ icon: scene.id })).toBe(scene);
    });
  });

  it.each([undefined, "", "missing", "pua-yellow", "pua-red", "pua-green", "pua-blue", "pua-purple"])(
    "uses the PUA default for saved icon %s", (icon) => {
      expect(workspaceIconOption({ icon })).toBe(DEFAULT_WORKSPACE_ICON);
    },
  );
});
