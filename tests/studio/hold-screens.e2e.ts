import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { test } from "./fixtures.ts";

describe("hold screens", { session: "host" }, () => {
  test("turns Starting soon on and off without leaving the studio", async ({ app, screen, studio }) => {
    await app.open(`/studio/${studio.id}`);
    await expect(screen.getByRole("button", "Starting soon")).toBeVisible();
    await expect(screen.getByRole("button", "Starting soon")).toHaveAttribute("aria-pressed", "false");

    await screen.getByRole("button", "Starting soon").click();
    await expect(screen.getByRole("button", "Starting soon")).toHaveAttribute("aria-pressed", "true");
    await expect(screen.getByRole("status", "Starting soon")).toBeVisible();

    await screen.getByRole("button", "Be right back").click();
    await expect(screen.getByRole("button", "Be right back")).toHaveAttribute("aria-pressed", "true");
    await expect(screen.getByRole("button", "Starting soon")).toHaveAttribute("aria-pressed", "false");
    await expect(screen.getByRole("status", "Be right back")).toBeVisible();

    await screen.getByRole("button", "Be right back").click();
    await expect(screen.getByRole("button", "Be right back")).toHaveAttribute("aria-pressed", "false");
    await expect(screen.getByRole("status", "Be right back")).not.toBeVisible();
  });
});
